import { Hono } from "hono";
import type { AppEnv, Env } from "../types";
import { ok, fail } from "../lib/respond";
import { one, run } from "../lib/db";
import { genId } from "../lib/id";
import { nowIso } from "../lib/time";
import { writeAudit } from "../lib/audit";
import { applyPaymentSuccess } from "../lib/billing";
import { verifyWebhookSignature, type PayosWebhookBody } from "../lib/payos";
import { createSystemTicket, sendNotification } from "../lib/notify";

/**
 * /api/webhooks/{payos,sepay} — RULE F, thứ tự CỨNG (TECHNICAL_DESIGN B1):
 *  1. Verify chữ ký/API key           sai → 401, KHÔNG ghi gì
 *  2. INSERT payment_webhooks         UNIQUE(provider,event_id) lỗi → 200, DỪNG (idempotent)
 *  3..7 Match invoice + guard UPDATE status!='paid' (credit chỉ khi rowcount=1)
 *  8. applyPaymentSuccess (trừ manual_hold — needs_review + ticket high, KHÔNG unsuspend)
 *  9. Mọi exception sau bước 2 → payment_webhooks.status='error' + error_msg, VẪN trả 200
 *     (đã dedup; xử lý lại bằng tay từ hàng đợi đối soát).
 * BẤT BIẾN #5: không log signature/secret/nội dung nhạy cảm.
 */
const webhooks = new Hono<AppEnv>();

type InvoiceRow = {
  id: string;
  tenant_id: string;
  subscription_id: string | null;
  number: string;
  status: string;
  amount: number;
};

/** Ghi payment từ webhook (giữ 1 chỗ cho cả 2 provider). */
async function insertPayment(
  db: D1Database,
  args: {
    tenantId: string | null;
    invoiceId: string | null;
    provider: "payos" | "sepay";
    amount: number;
    gatewayRef: string | null;
    needsReview: 0 | 1;
    reviewNote?: string | null;
    matchedBy?: string | null;
  },
): Promise<string> {
  const id = genId("pay");
  const now = nowIso();
  await run(
    db,
    `INSERT INTO payments (id, tenant_id, invoice_id, provider, method, status, amount, gateway_ref, needs_review, review_note, matched_by, paid_at, created_at, updated_at)
     VALUES (?,?,?,?,?, 'succeeded', ?,?,?,?,?,?,?,?)`,
    id, args.tenantId, args.invoiceId, args.provider,
    args.provider === "payos" ? "gateway" : "bank_transfer",
    args.amount, args.gatewayRef, args.needsReview, args.reviewNote ?? null,
    args.matchedBy ?? null, now, now, now,
  );
  return id;
}

/**
 * Nhánh chung sau khi đã match được invoice payable + đúng tiền:
 * payments succeeded → guard UPDATE invoice paid → manual_hold? → applyPaymentSuccess.
 */
async function creditInvoice(
  env: Env,
  inv: InvoiceRow,
  args: { provider: "payos" | "sepay"; amount: number; gatewayRef: string | null },
): Promise<string> {
  const db = env.CONTROL_DB;
  const paymentId = await insertPayment(db, {
    tenantId: inv.tenant_id, invoiceId: inv.id, provider: args.provider,
    amount: args.amount, gatewayRef: args.gatewayRef, needsReview: 0, matchedBy: "auto",
  });

  // Bước 6 — guard chống double-credit (race 2 webhook / webhook + CK tay).
  const now = nowIso();
  const r = await run(db, "UPDATE invoices SET status='paid', paid_at=?, updated_at=? WHERE id=? AND status!='paid'", now, now, inv.id);
  if ((r.meta?.changes ?? 0) !== 1) {
    await run(db, "UPDATE payments SET needs_review=1, review_note=?, updated_at=? WHERE id=?",
      "Hóa đơn đã paid trước đó (webhook trùng/race) — cần đối soát.", nowIso(), paymentId);
    return "duplicate_credit_blocked";
  }

  // Bước 7 — tenant đang manual_hold: tiền ghi nhận, KHÔNG unsuspend (RULE F.7).
  const tenant = await one<{ status: string }>(db, "SELECT status FROM tenants WHERE id = ?", inv.tenant_id);
  if (tenant?.status === "manual_hold") {
    await run(db, "UPDATE payments SET needs_review=1, review_note=?, updated_at=? WHERE id=?",
      "Tenant đang manual_hold — chờ super admin review, không tự mở dịch vụ.", nowIso(), paymentId);
    await createSystemTicket(db, {
      tenantId: inv.tenant_id, priority: "high",
      subject: `Tenant manual_hold thanh toán hóa đơn ${inv.number} — cần review trước khi mở dịch vụ`,
    });
    return "paid_on_hold";
  }

  // Bước 8 — gia hạn + license + đưa tenant về active từ mọi state nợ.
  await applyPaymentSuccess(env, { invoiceId: inv.id, actor: "webhook" });

  // Bước 9 — notify khách + audit (dedup theo invoice — 1 lần cho mỗi hóa đơn).
  await sendNotification(db, {
    tenantId: inv.tenant_id, channel: "email", eventKey: "payment_succeeded",
    dedupKey: `payment_succeeded:${inv.id}`,
    payload: { invoice_number: inv.number, amount: inv.amount, message: "Đã nhận thanh toán — dịch vụ được gia hạn/kích hoạt." },
  });
  await writeAudit(db, {
    actor: "webhook", action: "payment.webhook_credit", tenant_id: inv.tenant_id, target: inv.id,
    meta: { provider: args.provider, invoice: inv.number, amount: args.amount },
  });
  return "credited";
}

// ---------------------------------------------------------------------------
// POST /payos — cổng chính (VietQR động).
// ---------------------------------------------------------------------------
webhooks.post("/payos", async (c) => {
  const raw = await c.req.text();
  let body: PayosWebhookBody;
  try {
    body = JSON.parse(raw) as PayosWebhookBody;
  } catch {
    return fail(c as never, "BAD_REQUEST", 400);
  }

  // Bước 1 — verify chữ ký (HMAC-SHA256 trên body.data). Sai → 401, không ghi gì.
  if (!(await verifyWebhookSignature(c.env.PAYOS_CHECKSUM_KEY, body))) {
    return fail(c as never, "WEBHOOK_INVALID_SIGNATURE", 401);
  }
  const db = c.env.CONTROL_DB;
  const data = body.data!;

  // Bước 2 — INSERT payment_webhooks ĐẦU TIÊN. event_id = orderCode + reference/thời gian GD.
  const eventId = `${String(data.orderCode ?? "")}:${String(data.reference ?? data.transactionDateTime ?? "")}`;
  const whId = genId("pwh");
  try {
    await run(
      db,
      "INSERT INTO payment_webhooks (id, provider, event_id, payload_json, status, created_at) VALUES (?,?,?,?,'received',?)",
      whId, "payos", eventId, raw, nowIso(),
    );
  } catch (e) {
    // UNIQUE = retry của payOS cho event đã nhận → 200 để provider ngừng gửi lại, DỪNG.
    if (String(e).includes("UNIQUE")) return ok(c as never, { deduped: true });
    throw e; // DB hỏng thật sự → 500 để provider retry sau
  }

  try {
    let outcome: string;
    const amount = Number(data.amount ?? 0);
    const gatewayRef = String(data.reference ?? data.paymentLinkId ?? "");
    // Bước 3-4 — match invoice qua payment_ref_code = 'AW' + orderCode.
    const refCode = `AW${String(data.orderCode ?? "")}`;
    const inv = await one<InvoiceRow>(
      db,
      "SELECT id, tenant_id, subscription_id, number, status, amount FROM invoices WHERE payment_ref_code = ? AND status IN ('issued','overdue')",
      refCode,
    );

    if (!inv) {
      // 4a — không thấy hóa đơn chờ thu: ghi nhận needs_review + ticket normal.
      // (Tra thêm invoice cùng ref ở trạng thái khác để còn biết tenant nào.)
      const anyInv = await one<{ tenant_id: string; number: string }>(
        db, "SELECT tenant_id, number FROM invoices WHERE payment_ref_code = ?", refCode,
      );
      await insertPayment(db, {
        tenantId: anyInv?.tenant_id ?? null, invoiceId: null, provider: "payos",
        amount, gatewayRef, needsReview: 1,
        reviewNote: `Không tìm thấy hóa đơn chờ thu cho mã ${refCode}.`,
      });
      if (anyInv) {
        await createSystemTicket(db, {
          tenantId: anyInv.tenant_id, priority: "normal",
          subject: `Tiền payOS không khớp: mã ${refCode} (hóa đơn ${anyInv.number} không ở trạng thái chờ thu)`,
        });
      }
      outcome = "unmatched";
    } else if (amount !== inv.amount) {
      // 4b — lệch tiền: KHÔNG credit, hàng đợi đối soát + ticket high.
      await insertPayment(db, {
        tenantId: inv.tenant_id, invoiceId: inv.id, provider: "payos",
        amount, gatewayRef, needsReview: 1,
        reviewNote: `Lệch tiền: hóa đơn ${inv.amount} đ, nhận ${amount} đ.`,
      });
      await createSystemTicket(db, {
        tenantId: inv.tenant_id, priority: "high",
        subject: `Lệch tiền payOS hóa đơn ${inv.number}: nhận ${amount} đ / cần ${inv.amount} đ`,
      });
      outcome = "amount_mismatch";
    } else {
      // 4c → 5-9.
      outcome = await creditInvoice(c.env, inv, { provider: "payos", amount, gatewayRef });
    }

    await run(db, "UPDATE payment_webhooks SET status='processed', processed_at=? WHERE id=?", nowIso(), whId);
    return ok(c as never, { outcome });
  } catch (e) {
    // Đã dedup ở bước 2 → trả 200 để provider không dội; xử lý lại bằng tay (re-process).
    await run(db, "UPDATE payment_webhooks SET status='error', error_msg=? WHERE id=?", String(e).slice(0, 500), whId);
    return ok(c as never, { outcome: "error_logged" });
  }
});

// ---------------------------------------------------------------------------
// POST /sepay — kênh ĐỐI SOÁT (BRD §9.2): payOS đã credit cùng ref → chỉ ghi bản khớp,
// guard rowcount tự chặn credit lần 2; chưa credit → xử lý như payos.
// ---------------------------------------------------------------------------
type SepayBody = {
  id?: number | string;
  transferType?: string; // 'in' | 'out'
  transferAmount?: number;
  content?: string;
  description?: string;
  referenceCode?: string;
  gateway?: string;
};

webhooks.post("/sepay", async (c) => {
  const raw = await c.req.text();

  // Bước 1 — SePay auth bằng header Authorization: Apikey <key>. Sai → 401, không ghi gì.
  const want = c.env.SEPAY_WEBHOOK_APIKEY;
  if (!want || c.req.header("authorization") !== `Apikey ${want}`) {
    return fail(c as never, "WEBHOOK_INVALID_SIGNATURE", 401);
  }

  let body: SepayBody;
  try {
    body = JSON.parse(raw) as SepayBody;
  } catch {
    return fail(c as never, "BAD_REQUEST", 400);
  }

  const db = c.env.CONTROL_DB;
  // Bước 2 — INSERT payment_webhooks ĐẦU TIÊN (event_id = id giao dịch SePay).
  const whId = genId("pwh");
  try {
    await run(
      db,
      "INSERT INTO payment_webhooks (id, provider, event_id, payload_json, status, created_at) VALUES (?,?,?,?,'received',?)",
      whId, "sepay", String(body.id ?? ""), raw, nowIso(),
    );
  } catch (e) {
    if (String(e).includes("UNIQUE")) return ok(c as never, { deduped: true });
    throw e;
  }

  try {
    // Chỉ quan tâm tiền VÀO — tiền ra không phải doanh thu.
    if (body.transferType !== "in") {
      await run(db, "UPDATE payment_webhooks SET status='ignored', processed_at=? WHERE id=?", nowIso(), whId);
      return ok(c as never, { outcome: "ignored_not_in" });
    }

    let outcome: string;
    const amount = Number(body.transferAmount ?? 0);
    const gatewayRef = String(body.referenceCode ?? body.id ?? "");
    // Tìm mã CK AW<number> trong nội dung chuyển khoản.
    const refMatch = /AW\d+/.exec(String(body.content ?? body.description ?? ""));

    if (!refMatch) {
      await insertPayment(db, {
        tenantId: null, invoiceId: null, provider: "sepay",
        amount, gatewayRef, needsReview: 1,
        reviewNote: "Không tìm thấy mã CK AW... trong nội dung chuyển khoản.",
      });
      outcome = "no_ref_code";
    } else {
      const inv = await one<InvoiceRow>(
        db,
        "SELECT id, tenant_id, subscription_id, number, status, amount FROM invoices WHERE payment_ref_code = ?",
        refMatch[0],
      );
      if (!inv) {
        await insertPayment(db, {
          tenantId: null, invoiceId: null, provider: "sepay",
          amount, gatewayRef, needsReview: 1,
          reviewNote: `Mã ${refMatch[0]} không khớp hóa đơn nào.`,
        });
        outcome = "unmatched";
      } else if (inv.status === "paid") {
        // Invoice ĐÃ paid (thường do payOS về trước) → chỉ ghi bản đối soát, KHÔNG credit.
        await insertPayment(db, {
          tenantId: inv.tenant_id, invoiceId: inv.id, provider: "sepay",
          amount, gatewayRef, needsReview: 0, matchedBy: "auto",
          reviewNote: "Đối soát SePay khớp payOS",
        });
        outcome = "reconciled";
      } else if (!["issued", "overdue"].includes(inv.status)) {
        await insertPayment(db, {
          tenantId: inv.tenant_id, invoiceId: inv.id, provider: "sepay",
          amount, gatewayRef, needsReview: 1,
          reviewNote: `Hóa đơn ${inv.number} đang ở trạng thái ${inv.status} — không thể thu.`,
        });
        await createSystemTicket(db, {
          tenantId: inv.tenant_id, priority: "normal",
          subject: `Tiền SePay vào hóa đơn ${inv.number} (${inv.status}) — cần đối soát tay`,
        });
        outcome = "invoice_not_payable";
      } else if (amount !== inv.amount) {
        await insertPayment(db, {
          tenantId: inv.tenant_id, invoiceId: inv.id, provider: "sepay",
          amount, gatewayRef, needsReview: 1,
          reviewNote: `Lệch tiền: hóa đơn ${inv.amount} đ, nhận ${amount} đ.`,
        });
        await createSystemTicket(db, {
          tenantId: inv.tenant_id, priority: "high",
          subject: `Lệch tiền SePay hóa đơn ${inv.number}: nhận ${amount} đ / cần ${inv.amount} đ`,
        });
        outcome = "amount_mismatch";
      } else {
        // Chưa ai credit → SePay là nguồn thu chính cho giao dịch này (CK tay thẳng ngân hàng).
        outcome = await creditInvoice(c.env, inv, { provider: "sepay", amount, gatewayRef });
      }
    }

    await run(db, "UPDATE payment_webhooks SET status='processed', processed_at=? WHERE id=?", nowIso(), whId);
    return ok(c as never, { outcome });
  } catch (e) {
    await run(db, "UPDATE payment_webhooks SET status='error', error_msg=? WHERE id=?", String(e).slice(0, 500), whId);
    return ok(c as never, { outcome: "error_logged" });
  }
});

export default webhooks;
