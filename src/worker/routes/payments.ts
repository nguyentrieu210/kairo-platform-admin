import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../types";
import { ok } from "../lib/respond";
import { ApiError } from "../lib/errors";
import { parseBody, parseQuery } from "../lib/validate";
import { one, all, run } from "../lib/db";
import { nowIso } from "../lib/time";
import { writeAudit } from "../lib/audit";
import { adminAuth, requireRole, requireReason } from "../middleware/auth";
import { applyPaymentSuccess } from "../lib/billing";
import { createSystemTicket } from "../lib/notify";

/**
 * /api/admin/payments — thanh toán & đối soát (BRD §7.7): hàng đợi needs_review/unmatched,
 * gán tay payment ↔ invoice, đánh dấu hoàn tiền. Sửa: billing_admin. Đọc: mọi role.
 */
const payments = new Hono<AppEnv>();

payments.use("*", adminAuth);

function reqMeta(c: { req: { header: (k: string) => string | undefined } }) {
  return { ip: c.req.header("cf-connecting-ip") ?? null, user_agent: c.req.header("user-agent") ?? null };
}

// ---------------------------------------------------------------------------
// GET / — danh sách (filter needs_review / unmatched / provider / status).
// ---------------------------------------------------------------------------
const listQuerySchema = z.object({
  needs_review: z.enum(["0", "1"]).optional(),
  unmatched: z.enum(["0", "1"]).optional(), // 1 = chưa gán invoice
  provider: z.enum(["payos", "sepay", "manual"]).optional(),
  status: z.enum(["pending", "succeeded", "failed", "refunded"]).optional(),
  tenant_id: z.string().trim().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

payments.get("/", async (c) => {
  const db = c.env.CONTROL_DB;
  const query = parseQuery(c, listQuerySchema);

  const where: string[] = ["1=1"];
  const params: unknown[] = [];
  if (query.needs_review) {
    where.push("p.needs_review = ?");
    params.push(Number(query.needs_review));
  }
  if (query.unmatched === "1") where.push("p.invoice_id IS NULL");
  if (query.unmatched === "0") where.push("p.invoice_id IS NOT NULL");
  if (query.provider) {
    where.push("p.provider = ?");
    params.push(query.provider);
  }
  if (query.status) {
    where.push("p.status = ?");
    params.push(query.status);
  }
  if (query.tenant_id) {
    where.push("p.tenant_id = ?");
    params.push(query.tenant_id);
  }
  const whereSql = where.join(" AND ");
  const total = (await one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM payments p WHERE ${whereSql}`, ...params))?.n ?? 0;
  const items = await all(
    db,
    `SELECT p.id, p.tenant_id, p.invoice_id, p.provider, p.method, p.status, p.amount, p.currency,
            p.gateway_ref, p.needs_review, p.review_note, p.matched_by, p.paid_at, p.created_at,
            i.number AS invoice_number, i.status AS invoice_status, i.amount AS invoice_amount,
            t.code AS tenant_code, t.name AS tenant_name
       FROM payments p
       LEFT JOIN invoices i ON i.id = p.invoice_id
       LEFT JOIN tenants t ON t.id = p.tenant_id
      WHERE ${whereSql}
      ORDER BY p.created_at DESC
      LIMIT ? OFFSET ?`,
    ...params, query.limit, (query.page - 1) * query.limit,
  );
  return ok(c as never, { items, total, page: query.page, limit: query.limit });
});

// ---------------------------------------------------------------------------
// POST /:id/match — gán tay payment ↔ invoice (đối soát hàng đợi needs_review/unmatched).
// Khớp tiền + invoice chưa paid → credit qua guard UPDATE + applyPaymentSuccess (RULE F).
// ---------------------------------------------------------------------------
const matchSchema = z.object({
  invoice_id: z.string().trim().min(1),
  note: z.string().max(500).optional(),
});

payments.post("/:id/match", requireRole("billing_admin"), async (c) => {
  const db = c.env.CONTROL_DB;
  const user = c.get("user");
  const id = c.req.param("id");
  const body = await parseBody(c, matchSchema);

  const payment = await one<{
    id: string; invoice_id: string | null; status: string; amount: number; needs_review: number;
  }>(db, "SELECT id, invoice_id, status, amount, needs_review FROM payments WHERE id = ?", id);
  if (!payment) throw new ApiError("PAYMENT_NOT_FOUND", 404);
  if (payment.status !== "succeeded") throw new ApiError("CONFLICT", 409, "Chỉ gán được giao dịch đã nhận tiền thành công.");
  // Đã gán + đã xử lý xong (không còn cờ review) → không cho gán lại (chống credit 2 lần).
  if (payment.invoice_id && payment.needs_review === 0) throw new ApiError("PAYMENT_ALREADY_MATCHED", 409);

  const inv = await one<{ id: string; tenant_id: string; number: string; status: string; amount: number }>(
    db, "SELECT id, tenant_id, number, status, amount FROM invoices WHERE id = ?", body.invoice_id,
  );
  if (!inv) throw new ApiError("INVOICE_NOT_FOUND", 404);

  const now = nowIso();
  await run(
    db,
    "UPDATE payments SET invoice_id=?, tenant_id=?, matched_by=?, updated_at=? WHERE id=?",
    inv.id, inv.tenant_id, user.id, now, id,
  );

  let credited = false;
  let note = body.note ?? null;

  if (["issued", "overdue"].includes(inv.status) && payment.amount === inv.amount) {
    const tenant = await one<{ status: string }>(db, "SELECT status FROM tenants WHERE id = ?", inv.tenant_id);
    if (tenant?.status === "manual_hold") {
      // RULE F.7: tenant đang giữ — tiền gán được nhưng KHÔNG credit/unsuspend, chờ review.
      note = "Tenant đang manual_hold — đã gán invoice, chờ super admin review trước khi mở dịch vụ.";
      await run(db, "UPDATE payments SET needs_review=1, review_note=?, updated_at=? WHERE id=?", note, nowIso(), id);
      await createSystemTicket(db, {
        tenantId: inv.tenant_id, priority: "high",
        subject: `Tenant manual_hold có thanh toán khớp hóa đơn ${inv.number} — cần review`,
        createdBy: user.id, createdByType: "staff",
      });
    } else {
      // Guard chống double-credit (race với webhook đến trễ).
      const r = await run(db, "UPDATE invoices SET status='paid', paid_at=?, updated_at=? WHERE id=? AND status!='paid'", now, now, inv.id);
      if ((r.meta?.changes ?? 0) === 1) {
        await applyPaymentSuccess(c.env, { invoiceId: inv.id, actor: user.id });
        credited = true;
        await run(db, "UPDATE payments SET needs_review=0, review_note=?, updated_at=? WHERE id=?", note, nowIso(), id);
      } else {
        note = "Hóa đơn đã paid trước đó — payment này là bản ghi đối soát, không credit thêm.";
        await run(db, "UPDATE payments SET needs_review=0, review_note=?, updated_at=? WHERE id=?", note, nowIso(), id);
      }
    }
  } else if (inv.status === "paid") {
    // Invoice đã thu đủ (vd payOS đã credit) → payment này chỉ là bản đối soát.
    note = note ?? "Đối soát: hóa đơn đã thanh toán trước đó, không credit thêm.";
    await run(db, "UPDATE payments SET needs_review=0, review_note=?, updated_at=? WHERE id=?", note, nowIso(), id);
  } else {
    // Lệch tiền / invoice chưa phát hành → giữ cờ review để xử lý tiếp.
    note = `Chưa credit: invoice ${inv.status}, tiền ${payment.amount} đ / hóa đơn ${inv.amount} đ.`;
    await run(db, "UPDATE payments SET needs_review=1, review_note=?, updated_at=? WHERE id=?", note, nowIso(), id);
  }

  await writeAudit(db, {
    actor: user.id, actor_role: user.role, action: "payment.match",
    tenant_id: inv.tenant_id, target: id, ...reqMeta(c),
    meta: { invoice: inv.number, credited, note },
  });
  return ok(c as never, {
    item: await one(db, "SELECT * FROM payments WHERE id = ?", id),
    credited,
  });
});

// ---------------------------------------------------------------------------
// POST /:id/mark-refunded — đánh dấu giao dịch đã hoàn cho khách. Reason bắt buộc.
// (Hoàn cả hóa đơn → dùng /invoices/:id/refund; endpoint này chỉ cho từng giao dịch lẻ.)
// ---------------------------------------------------------------------------
payments.post("/:id/mark-refunded", requireRole("billing_admin"), async (c) => {
  const db = c.env.CONTROL_DB;
  const user = c.get("user");
  const id = c.req.param("id");
  const body = await parseBody(c, z.object({ reason: z.string().optional() }));
  const reason = requireReason(body);

  const payment = await one<{ id: string; tenant_id: string | null; status: string; amount: number }>(
    db, "SELECT id, tenant_id, status, amount FROM payments WHERE id = ?", id,
  );
  if (!payment) throw new ApiError("PAYMENT_NOT_FOUND", 404);
  if (payment.status !== "succeeded") throw new ApiError("REFUND_NOT_ALLOWED", 409);

  await run(db, "UPDATE payments SET status='refunded', needs_review=0, updated_at=? WHERE id=? AND status='succeeded'", nowIso(), id);
  await writeAudit(db, {
    actor: user.id, actor_role: user.role, action: "payment.mark_refunded",
    tenant_id: payment.tenant_id, target: id, reason, ...reqMeta(c), meta: { amount: payment.amount },
  });
  return ok(c as never, { item: await one(db, "SELECT * FROM payments WHERE id = ?", id) });
});

export default payments;
