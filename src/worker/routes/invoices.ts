import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../types";
import { ok } from "../lib/respond";
import { ApiError } from "../lib/errors";
import { parseBody, parseQuery } from "../lib/validate";
import { one, all, run } from "../lib/db";
import { genId } from "../lib/id";
import { nowIso, expiryIso } from "../lib/time";
import { writeAudit } from "../lib/audit";
import { adminAuth, requireRole, requireReason } from "../middleware/auth";
import { nextInvoiceNumber, applyPaymentSuccess } from "../lib/billing";
import { createSystemTicket } from "../lib/notify";

/**
 * /api/admin/invoices — hóa đơn (BRD §7.6): tạo tay/issue/void/refund + ghi nhận CK tay.
 * Sửa: billing_admin. Đọc: mọi role. Void/refund = action nguy hiểm → reason + audit.
 */
const invoices = new Hono<AppEnv>();

invoices.use("*", adminAuth);

const DAY_MS = 86400000;

type InvoiceRow = {
  id: string;
  tenant_id: string;
  subscription_id: string | null;
  number: string;
  status: string;
  amount: number;
  payment_ref_code: string;
  due_at: string | null;
};

function reqMeta(c: { req: { header: (k: string) => string | undefined } }) {
  return { ip: c.req.header("cf-connecting-ip") ?? null, user_agent: c.req.header("user-agent") ?? null };
}

// ---------------------------------------------------------------------------
// GET / — danh sách (filter status/tenant + tìm số hóa đơn/mã CK, phân trang).
// ---------------------------------------------------------------------------
const listQuerySchema = z.object({
  status: z.enum(["draft", "issued", "paid", "overdue", "void", "refunded"]).optional(),
  tenant_id: z.string().trim().optional(),
  q: z.string().trim().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

invoices.get("/", async (c) => {
  const db = c.env.CONTROL_DB;
  const query = parseQuery(c, listQuerySchema);

  const where: string[] = ["1=1"];
  const params: unknown[] = [];
  if (query.status) {
    where.push("i.status = ?");
    params.push(query.status);
  }
  if (query.tenant_id) {
    where.push("i.tenant_id = ?");
    params.push(query.tenant_id);
  }
  if (query.q) {
    where.push("(i.number LIKE ? OR i.payment_ref_code LIKE ?)");
    const like = `%${query.q}%`;
    params.push(like, like);
  }
  const whereSql = where.join(" AND ");
  const total = (await one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM invoices i WHERE ${whereSql}`, ...params))?.n ?? 0;
  const items = await all(
    db,
    `SELECT i.id, i.number, i.status, i.amount, i.currency, i.payment_ref_code, i.subscription_id,
            i.period_start, i.period_end, i.issued_at, i.due_at, i.paid_at, i.created_at,
            t.code AS tenant_code, t.name AS tenant_name, i.tenant_id
       FROM invoices i JOIN tenants t ON t.id = i.tenant_id
      WHERE ${whereSql}
      ORDER BY i.created_at DESC
      LIMIT ? OFFSET ?`,
    ...params, query.limit, (query.page - 1) * query.limit,
  );
  return ok(c as never, { items, total, page: query.page, limit: query.limit });
});

// ---------------------------------------------------------------------------
// GET /:id — chi tiết kèm items + payments.
// ---------------------------------------------------------------------------
invoices.get("/:id", async (c) => {
  const db = c.env.CONTROL_DB;
  const id = c.req.param("id");
  const item = await one(
    db,
    `SELECT i.*, t.code AS tenant_code, t.name AS tenant_name, t.status AS tenant_status
       FROM invoices i JOIN tenants t ON t.id = i.tenant_id WHERE i.id = ?`,
    id,
  );
  if (!item) throw new ApiError("INVOICE_NOT_FOUND", 404);
  const [items, payments] = await Promise.all([
    all(db, "SELECT id, description, qty, unit_amount, amount, meta_json FROM invoice_items WHERE invoice_id = ? ORDER BY created_at", id),
    all(
      db,
      `SELECT id, provider, method, status, amount, gateway_ref, needs_review, review_note, matched_by, paid_at, created_at
         FROM payments WHERE invoice_id = ? ORDER BY created_at DESC`,
      id,
    ),
  ]);
  return ok(c as never, { item, items, payments });
});

// ---------------------------------------------------------------------------
// POST / — tạo hóa đơn tay (items tự do), trạng thái draft — issue mới có hiệu lực.
// ---------------------------------------------------------------------------
const createSchema = z.object({
  tenant_id: z.string().trim().min(1),
  subscription_id: z.string().trim().optional(),
  due_at: z.string().datetime({ offset: true }).optional(),
  items: z.array(z.object({
    description: z.string().trim().min(1).max(500),
    qty: z.number().int().min(1).default(1),
    unit_amount: z.number().int(), // INTEGER đồng VND (âm được — dòng giảm giá)
  })).min(1),
});

invoices.post("/", requireRole("billing_admin"), async (c) => {
  const db = c.env.CONTROL_DB;
  const user = c.get("user");
  const body = await parseBody(c, createSchema);

  const tenant = await one<{ id: string }>(db, "SELECT id FROM tenants WHERE id = ?", body.tenant_id);
  if (!tenant) throw new ApiError("TENANT_NOT_FOUND", 404);
  if (body.subscription_id) {
    const sub = await one<{ id: string; tenant_id: string }>(db, "SELECT id, tenant_id FROM subscriptions WHERE id = ?", body.subscription_id);
    if (!sub || sub.tenant_id !== body.tenant_id) throw new ApiError("SUBSCRIPTION_NOT_FOUND", 404);
  }

  const amount = body.items.reduce((s, it) => s + it.qty * it.unit_amount, 0);
  if (amount <= 0) throw new ApiError("VALIDATION_ERROR", 400, "Tổng tiền hóa đơn phải > 0.");

  const { number, refCode } = await nextInvoiceNumber(db);
  const id = genId("inv");
  const now = nowIso();
  await run(
    db,
    `INSERT INTO invoices (id, tenant_id, subscription_id, number, status, amount, payment_ref_code, due_at, created_at, updated_at)
     VALUES (?,?,?,?,'draft',?,?,?,?,?)`,
    id, body.tenant_id, body.subscription_id ?? null, number, amount, refCode, body.due_at ?? null, now, now,
  );
  for (const it of body.items) {
    await run(
      db,
      "INSERT INTO invoice_items (id, invoice_id, description, qty, unit_amount, amount, created_at) VALUES (?,?,?,?,?,?,?)",
      genId("ivi"), id, it.description, it.qty, it.unit_amount, it.qty * it.unit_amount, now,
    );
  }
  await writeAudit(db, {
    actor: user.id, actor_role: user.role, action: "invoice.create",
    tenant_id: body.tenant_id, target: id, ...reqMeta(c), meta: { number, amount },
  });
  return ok(c as never, { item: await one(db, "SELECT * FROM invoices WHERE id = ?", id) }, 201);
});

// ---------------------------------------------------------------------------
// POST /:id/issue — phát hành (draft → issued). Hạn mặc định +7 ngày nếu chưa đặt.
// ---------------------------------------------------------------------------
invoices.post("/:id/issue", requireRole("billing_admin"), async (c) => {
  const db = c.env.CONTROL_DB;
  const user = c.get("user");
  const id = c.req.param("id");
  const inv = await one<InvoiceRow>(db, "SELECT * FROM invoices WHERE id = ?", id);
  if (!inv) throw new ApiError("INVOICE_NOT_FOUND", 404);
  if (inv.status !== "draft") throw new ApiError("INVOICE_NOT_DRAFT", 409);

  // Body tùy chọn ({due_at}) — issue thường bấm không kèm body.
  const raw = await c.req.json().catch(() => ({}));
  const parsed = z.object({ due_at: z.string().datetime({ offset: true }).optional() }).safeParse(raw);
  const dueAt = (parsed.success ? parsed.data.due_at : undefined) ?? inv.due_at ?? expiryIso(7 * DAY_MS);

  const now = nowIso();
  await run(db, "UPDATE invoices SET status='issued', issued_at=?, due_at=?, updated_at=? WHERE id=? AND status='draft'", now, dueAt, now, id);
  await writeAudit(db, {
    actor: user.id, actor_role: user.role, action: "invoice.issue",
    tenant_id: inv.tenant_id, target: id, ...reqMeta(c), meta: { number: inv.number, due_at: dueAt },
  });
  return ok(c as never, { item: await one(db, "SELECT * FROM invoices WHERE id = ?", id) });
});

// ---------------------------------------------------------------------------
// POST /:id/void — hủy hóa đơn (chỉ issued/overdue). Reason bắt buộc.
// ---------------------------------------------------------------------------
invoices.post("/:id/void", requireRole("billing_admin"), async (c) => {
  const db = c.env.CONTROL_DB;
  const user = c.get("user");
  const id = c.req.param("id");
  const body = await parseBody(c, z.object({ reason: z.string().optional() }));
  const reason = requireReason(body);

  const inv = await one<InvoiceRow>(db, "SELECT * FROM invoices WHERE id = ?", id);
  if (!inv) throw new ApiError("INVOICE_NOT_FOUND", 404);
  if (!["issued", "overdue"].includes(inv.status)) throw new ApiError("INVOICE_NOT_VOIDABLE", 409);

  // Guard status trong WHERE — chống race webhook vừa credit trong lúc admin bấm void.
  const r = await run(db, "UPDATE invoices SET status='void', updated_at=? WHERE id=? AND status IN ('issued','overdue')", nowIso(), id);
  if ((r.meta?.changes ?? 0) !== 1) throw new ApiError("CONFLICT", 409, "Hóa đơn vừa đổi trạng thái — tải lại và kiểm tra.");

  await writeAudit(db, {
    actor: user.id, actor_role: user.role, action: "invoice.void",
    tenant_id: inv.tenant_id, target: id, reason, ...reqMeta(c), meta: { number: inv.number, amount: inv.amount },
  });
  return ok(c as never, { item: await one(db, "SELECT * FROM invoices WHERE id = ?", id) });
});

// ---------------------------------------------------------------------------
// POST /:id/refund — hoàn tiền (chỉ paid): invoice → refunded + payments liên quan → refunded.
// KHÔNG tự thu hồi license/kỳ hạn — vận hành xử lý tiếp theo ngữ cảnh (audit đầy đủ).
// ---------------------------------------------------------------------------
invoices.post("/:id/refund", requireRole("billing_admin"), async (c) => {
  const db = c.env.CONTROL_DB;
  const user = c.get("user");
  const id = c.req.param("id");
  const body = await parseBody(c, z.object({ reason: z.string().optional() }));
  const reason = requireReason(body);

  const inv = await one<InvoiceRow>(db, "SELECT * FROM invoices WHERE id = ?", id);
  if (!inv) throw new ApiError("INVOICE_NOT_FOUND", 404);
  if (inv.status !== "paid") throw new ApiError("INVOICE_NOT_REFUNDABLE", 409);

  const now = nowIso();
  await run(db, "UPDATE invoices SET status='refunded', updated_at=? WHERE id=? AND status='paid'", now, id);
  const pr = await run(db, "UPDATE payments SET status='refunded', updated_at=? WHERE invoice_id=? AND status='succeeded'", now, id);
  await writeAudit(db, {
    actor: user.id, actor_role: user.role, action: "invoice.refund",
    tenant_id: inv.tenant_id, target: id, reason, ...reqMeta(c),
    meta: { number: inv.number, amount: inv.amount, payments_refunded: pr.meta?.changes ?? 0 },
  });
  return ok(c as never, { item: await one(db, "SELECT * FROM invoices WHERE id = ?", id) });
});

// ---------------------------------------------------------------------------
// POST /:id/manual-payment — ghi nhận CK tay (khách chuyển thẳng ngân hàng, không qua cổng).
// Cùng kỷ luật RULE F như webhook: guard UPDATE status!='paid'; manual_hold → needs_review
// + ticket high, KHÔNG applyPaymentSuccess (không tự mở khóa tenant đang bị giữ).
// ---------------------------------------------------------------------------
const manualPaySchema = z.object({
  amount: z.number().int().positive().optional(), // mặc định đúng số tiền hóa đơn
  paid_at: z.string().datetime({ offset: true }).optional(),
  note: z.string().max(500).optional(),
});

invoices.post("/:id/manual-payment", requireRole("billing_admin"), async (c) => {
  const db = c.env.CONTROL_DB;
  const user = c.get("user");
  const id = c.req.param("id");
  const body = await parseBody(c, manualPaySchema);

  const inv = await one<InvoiceRow>(db, "SELECT * FROM invoices WHERE id = ?", id);
  if (!inv) throw new ApiError("INVOICE_NOT_FOUND", 404);
  if (inv.status === "paid") throw new ApiError("INVOICE_ALREADY_PAID", 409);
  if (!["issued", "overdue"].includes(inv.status)) throw new ApiError("INVOICE_NOT_PAYABLE", 409);

  const tenant = await one<{ status: string }>(db, "SELECT status FROM tenants WHERE id = ?", inv.tenant_id);
  const amount = body.amount ?? inv.amount;
  const now = nowIso();
  const paymentId = genId("pay");

  // Lệch tiền → ghi nhận nhưng KHÔNG credit (vào hàng đợi đối soát như webhook nhánh 4b).
  if (amount !== inv.amount) {
    await run(
      db,
      `INSERT INTO payments (id, tenant_id, invoice_id, provider, method, status, amount, gateway_ref, needs_review, review_note, matched_by, paid_at, created_at, updated_at)
       VALUES (?,?,?,'manual','bank_transfer','succeeded',?,NULL,1,?,?,?,?,?)`,
      paymentId, inv.tenant_id, id, amount,
      `Lệch tiền: hóa đơn ${inv.amount} đ, nhận ${amount} đ.${body.note ? ` ${body.note}` : ""}`,
      user.id, body.paid_at ?? now, now, now,
    );
    await createSystemTicket(db, {
      tenantId: inv.tenant_id, priority: "high",
      subject: `Lệch tiền CK tay hóa đơn ${inv.number}: nhận ${amount} đ / cần ${inv.amount} đ`,
      createdBy: user.id, createdByType: "staff",
    });
    await writeAudit(db, {
      actor: user.id, actor_role: user.role, action: "invoice.manual_payment_mismatch",
      tenant_id: inv.tenant_id, target: id, ...reqMeta(c), meta: { payment_id: paymentId, expected: inv.amount, received: amount },
    });
    throw new ApiError("PAYMENT_MISMATCH", 409, undefined, { payment_id: paymentId });
  }

  await run(
    db,
    `INSERT INTO payments (id, tenant_id, invoice_id, provider, method, status, amount, gateway_ref, needs_review, review_note, matched_by, paid_at, created_at, updated_at)
     VALUES (?,?,?,'manual','bank_transfer','succeeded',?,NULL,0,?,?,?,?,?)`,
    paymentId, inv.tenant_id, id, amount, body.note ?? null, user.id, body.paid_at ?? now, now, now,
  );

  // Guard chống double-credit: chỉ đi tiếp khi CHÍNH request này chuyển được sang paid.
  const r = await run(db, "UPDATE invoices SET status='paid', paid_at=?, updated_at=? WHERE id=? AND status!='paid'", body.paid_at ?? now, now, id);
  if ((r.meta?.changes ?? 0) !== 1) {
    await run(db, "UPDATE payments SET needs_review=1, review_note=?, updated_at=? WHERE id=?",
      "Hóa đơn đã paid trước đó (race với webhook) — cần đối soát.", nowIso(), paymentId);
    throw new ApiError("INVOICE_ALREADY_PAID", 409, undefined, { payment_id: paymentId });
  }

  let applied = true;
  if (tenant?.status === "manual_hold") {
    // RULE F.7: tenant đang bị giữ nhận tiền → đánh dấu review + ticket high, KHÔNG unsuspend.
    applied = false;
    await run(db, "UPDATE payments SET needs_review=1, review_note=?, updated_at=? WHERE id=?",
      "Tenant đang manual_hold — tiền đã ghi nhận, chờ super admin review.", nowIso(), paymentId);
    await createSystemTicket(db, {
      tenantId: inv.tenant_id, priority: "high",
      subject: `Tenant manual_hold thanh toán hóa đơn ${inv.number} — cần review trước khi mở dịch vụ`,
      createdBy: user.id, createdByType: "staff",
    });
  } else {
    await applyPaymentSuccess(c.env, { invoiceId: id, actor: user.id });
  }

  await writeAudit(db, {
    actor: user.id, actor_role: user.role, action: "invoice.manual_payment",
    tenant_id: inv.tenant_id, target: id, ...reqMeta(c),
    meta: { payment_id: paymentId, number: inv.number, amount, applied },
  });
  return ok(c as never, {
    item: await one(db, "SELECT * FROM invoices WHERE id = ?", id),
    payment_id: paymentId,
    applied,
  });
});

// ---------------------------------------------------------------------------
// GET /:id/pdf — phase sau (xuất PDF → R2 pdf_file_key).
// ---------------------------------------------------------------------------
invoices.get("/:id/pdf", async () => {
  throw new ApiError("PDF_NOT_IMPLEMENTED", 501, "Chưa hỗ trợ xuất PDF ở bản này.");
});

export default invoices;
