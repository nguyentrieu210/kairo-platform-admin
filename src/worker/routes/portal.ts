import { Hono } from "hono";
import { setCookie, deleteCookie } from "hono/cookie";
import { z } from "zod";
import type { AppEnv } from "../types";
import { ok } from "../lib/respond";
import { ApiError } from "../lib/errors";
import { parseBody } from "../lib/validate";
import { one, all, run } from "../lib/db";
import { genId } from "../lib/id";
import { nowIso } from "../lib/time";
import { verifyPassword, hashPassword } from "../lib/password";
import { createPortalSession, revokePortalSession } from "../lib/session";
import { portalAuth, requireOwner, PORTAL_COOKIE } from "../middleware/auth";
import { writeAudit } from "../lib/audit";
import { createPaymentLink } from "../lib/payos";
import hubRoutes from "./portal-hub";

/**
 * /api/portal — Customer Portal (id.gpcds.site), session portal_users.
 * SCOPE CỨNG: sau portalAuth, MỌI query đều WHERE tenant_id = portalUser.tenant_id —
 * KHÔNG BAO GIỜ nhận tenant_id từ client (bất biến #1: khách chỉ thấy tenant mình).
 * BẤT BIẾN #6: suspended/limited vẫn XEM được mọi thứ + pay-intent (đường thoát thanh toán);
 * chỉ manual_hold mới khóa pay-intent (RULE F — hold nhận tiền phải review tay).
 */
const portal = new Hono<AppEnv>();

// ---------------------------------------------------------------------------
// AUTH — login KHÔNG cần session; phần còn lại sau portalAuth
// ---------------------------------------------------------------------------
const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
  /** Email tồn tại ở NHIỀU tenant → client gửi thêm tenant_code để chọn. */
  tenant_code: z.string().optional(),
});

portal.post("/auth/login", async (c) => {
  const body = await parseBody(c, loginSchema);
  const db = c.env.CONTROL_DB;
  const pepper = c.env.PASSWORD_SALT ?? "";

  // Email KHÔNG unique toàn cục (UNIQUE(tenant_id,email)) → tìm toàn cục rồi lọc theo tenant_code.
  let rows = await all<{
    id: string; tenant_id: string; email: string; name: string; is_owner: number; is_active: number;
    must_change_password: number; password_hash: string;
    tenant_code: string; tenant_name: string; tenant_status: string;
  }>(
    db,
    `SELECT u.id, u.tenant_id, u.email, u.name, u.is_owner, u.is_active, u.must_change_password, u.password_hash,
            t.code AS tenant_code, t.name AS tenant_name, t.status AS tenant_status
       FROM portal_users u JOIN tenants t ON t.id = u.tenant_id
      WHERE u.email = ?`,
    body.email.toLowerCase(),
  );
  if (body.tenant_code) rows = rows.filter((r) => r.tenant_code === body.tenant_code);

  // Chống user-enumeration (như routes/auth.ts): LUÔN chạy verify ít nhất 1 lần,
  // trạng thái khóa chỉ lộ SAU khi mật khẩu đúng.
  if (rows.length === 0) {
    await verifyPassword(body.password, undefined, pepper);
    throw new ApiError("INVALID_CREDENTIALS", 401);
  }
  const matches: typeof rows = [];
  for (const r of rows) {
    if (await verifyPassword(body.password, r.password_hash, pepper)) matches.push(r);
  }
  if (matches.length === 0) throw new ApiError("INVALID_CREDENTIALS", 401);
  // Cùng email+mật khẩu ở nhiều tenant → bắt chọn tenant_code (chỉ lộ với người CÓ mật khẩu đúng).
  if (matches.length > 1) throw new ApiError("PORTAL_TENANT_AMBIGUOUS", 409);

  const u = matches[0];
  if (!u.is_active) throw new ApiError("ACCOUNT_LOCKED", 403);
  // terminated = dịch vụ đã chấm dứt — chặn login; suspended/limited/manual_hold VẪN vào
  // được để xem hóa đơn + thanh toán (bất biến #6: owner không bao giờ mất cửa xem).
  if (u.tenant_status === "terminated") {
    throw new ApiError("ACCOUNT_LOCKED", 403, "Dịch vụ đã chấm dứt. Liên hệ hỗ trợ để khôi phục dữ liệu.");
  }

  const { token, expiresAt } = await createPortalSession(db, u.id, {
    ip: c.req.header("cf-connecting-ip"), userAgent: c.req.header("user-agent"),
  });
  await run(db, "UPDATE portal_users SET last_login_at = ? WHERE id = ?", nowIso(), u.id);
  setCookie(c, PORTAL_COOKIE, token, {
    httpOnly: true, secure: true, sameSite: "Lax", path: "/", expires: new Date(expiresAt),
  });
  return ok(c as never, {
    token,
    user: {
      id: u.id, email: u.email, name: u.name, is_owner: u.is_owner,
      must_change_password: u.must_change_password,
    },
    tenant: { code: u.tenant_code, name: u.tenant_name, status: u.tenant_status },
  });
});

// Từ đây trở xuống: bắt buộc session Portal — scope cứng tenant_id của session.
portal.use("*", portalAuth);

// Hub cổng ứng dụng (desk + SSO launch + quản nhân viên/grants) — routes/portal-hub.ts.
portal.route("/", hubRoutes);

portal.post("/auth/logout", async (c) => {
  await revokePortalSession(c.env.CONTROL_DB, c.get("sessionToken"));
  deleteCookie(c, PORTAL_COOKIE, { path: "/" });
  return ok(c as never, { done: true });
});

portal.get("/auth/me", async (c) => {
  const pu = c.get("portalUser");
  const tenant = await one<{ code: string; name: string; status: string }>(
    c.env.CONTROL_DB, "SELECT code, name, status FROM tenants WHERE id = ?", pu.tenant_id,
  );
  return ok(c as never, { user: pu, tenant });
});

const changePwSchema = z.object({ current_password: z.string().min(1), new_password: z.string().min(10) });

portal.post("/auth/change-password", async (c) => {
  const body = await parseBody(c, changePwSchema);
  const db = c.env.CONTROL_DB;
  const pu = c.get("portalUser");
  const row = await one<{ password_hash: string }>(db, "SELECT password_hash FROM portal_users WHERE id = ?", pu.id);
  if (!(await verifyPassword(body.current_password, row?.password_hash, c.env.PASSWORD_SALT ?? ""))) {
    throw new ApiError("INVALID_CREDENTIALS", 401);
  }
  await run(
    db,
    "UPDATE portal_users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?",
    await hashPassword(body.new_password, c.env.PASSWORD_SALT ?? ""), nowIso(), pu.id,
  );
  // Đổi mật khẩu → thu hồi mọi phiên của user này (đăng nhập lại bằng mật khẩu mới).
  await run(db, "DELETE FROM portal_sessions WHERE portal_user_id = ?", pu.id);
  await writeAudit(db, { actor: pu.id, action: "portal.change_password", tenant_id: pu.tenant_id, target: pu.id });
  return ok(c as never, { done: true });
});

// ---------------------------------------------------------------------------
// GET /overview — app đang thuê + gói/hạn + hóa đơn chưa trả (BRD §7 Portal màn 2)
// ---------------------------------------------------------------------------
portal.get("/overview", requireOwner, async (c) => {
  const db = c.env.CONTROL_DB;
  const tid = c.get("portalUser").tenant_id;
  const tenant = await one(
    db, "SELECT id, code, name, status, contact_email, contact_phone, tax_code FROM tenants WHERE id = ?", tid,
  );
  const instances = await all(
    db,
    `SELECT ai.id, ai.app_key, ac.name AS app_name, ai.base_url, ai.deploy_status, ai.health_status, ai.version
       FROM app_instances ai LEFT JOIN app_catalog ac ON ac.key = ai.app_key
      WHERE ai.tenant_id = ? ORDER BY ai.created_at`,
    tid,
  );
  const subscriptions = await all(
    db,
    `SELECT s.id, s.app_instance_id, s.status, s.billing_period, s.current_period_start, s.current_period_end,
            s.cancel_at_period_end, s.trial_end,
            p.id AS plan_id, p.key AS plan_key, p.name AS plan_name, p.price_month, p.app_key
       FROM subscriptions s JOIN plans p ON p.id = s.plan_id
      WHERE s.tenant_id = ? ORDER BY s.created_at`,
    tid,
  );
  const unpaidInvoices = await all(
    db,
    `SELECT id, number, status, amount, currency, payment_ref_code, issued_at, due_at
       FROM invoices WHERE tenant_id = ? AND status IN ('issued','overdue') ORDER BY due_at`,
    tid,
  );
  return ok(c as never, { tenant, instances, subscriptions, unpaid_invoices: unpaidInvoices });
});

// ---------------------------------------------------------------------------
// Hóa đơn — xem + pay-intent + poll status
// ---------------------------------------------------------------------------
portal.get("/invoices", requireOwner, async (c) => {
  const tid = c.get("portalUser").tenant_id;
  // Khách KHÔNG thấy hóa đơn nháp (draft là việc nội bộ của billing_admin).
  const items = await all(
    c.env.CONTROL_DB,
    `SELECT id, number, status, amount, currency, payment_ref_code, period_start, period_end, issued_at, due_at, paid_at
       FROM invoices WHERE tenant_id = ? AND status != 'draft' ORDER BY created_at DESC`,
    tid,
  );
  return ok(c as never, { items });
});

type InvoiceRow = {
  id: string; number: string; status: string; amount: number; currency: string;
  payment_ref_code: string; period_start: string | null; period_end: string | null;
  issued_at: string | null; due_at: string | null; paid_at: string | null;
};

async function getTenantInvoice(db: D1Database, tenantId: string, id: string): Promise<InvoiceRow> {
  // WHERE tenant_id=? — hóa đơn tenant khác trả 404 như không tồn tại (không lộ sự tồn tại).
  const inv = await one<InvoiceRow>(
    db,
    `SELECT id, number, status, amount, currency, payment_ref_code, period_start, period_end, issued_at, due_at, paid_at
       FROM invoices WHERE id = ? AND tenant_id = ? AND status != 'draft'`,
    id, tenantId,
  );
  if (!inv) throw new ApiError("INVOICE_NOT_FOUND", 404);
  return inv;
}

portal.get("/invoices/:id", requireOwner, async (c) => {
  const db = c.env.CONTROL_DB;
  const tid = c.get("portalUser").tenant_id;
  const invoice = await getTenantInvoice(db, tid, c.req.param("id"));
  const items = await all(
    db, "SELECT id, description, qty, unit_amount, amount FROM invoice_items WHERE invoice_id = ? ORDER BY created_at", invoice.id,
  );
  return ok(c as never, { invoice, items });
});

/**
 * POST /invoices/:id/pay-intent — trả thông tin thanh toán: mã CK + (nếu có payOS) VietQR động.
 * RULE F: manual_hold → 409 TENANT_ON_HOLD (khóa nút gia hạn khi hold);
 * suspended/limited/past_due VẪN được — đây là đường thoát thanh toán (bất biến #6).
 */
portal.post("/invoices/:id/pay-intent", requireOwner, async (c) => {
  const db = c.env.CONTROL_DB;
  const pu = c.get("portalUser");
  const inv = await getTenantInvoice(db, pu.tenant_id, c.req.param("id"));
  if (inv.status === "paid") throw new ApiError("INVOICE_ALREADY_PAID", 409);
  if (inv.status !== "issued" && inv.status !== "overdue") throw new ApiError("INVOICE_NOT_PAYABLE", 409);

  const tenant = await one<{ status: string }>(db, "SELECT status FROM tenants WHERE id = ?", pu.tenant_id);
  if (tenant?.status === "manual_hold") throw new ApiError("TENANT_ON_HOLD", 409);

  const result: {
    payment_ref_code: string;
    amount: number;
    currency: string;
    qr_note: string;
    checkout_url?: string;
    qr_code?: string;
  } = {
    payment_ref_code: inv.payment_ref_code,
    amount: inv.amount,
    currency: inv.currency,
    // Nội dung CK bắt buộc — webhook match tiền theo payment_ref_code + đúng số tiền (RULE F).
    qr_note: inv.payment_ref_code,
  };

  // Có cấu hình payOS → tạo payment-link/VietQR động; lỗi thì vẫn trả thông tin CK tay.
  if (c.env.PAYOS_CLIENT_ID) {
    try {
      const origin = new URL(c.req.url).origin;
      // orderCode payOS = phần số trong payment_ref_code sau 'AW' (map ngược ở webhook).
      const orderCode = Number(inv.payment_ref_code.replace(/^AW/, ""));
      const link = await createPaymentLink(c.env, {
        orderCode,
        amount: inv.amount,
        description: inv.payment_ref_code,
        returnUrl: `${origin}/portal/invoices/${inv.id}?payment=return`,
        cancelUrl: `${origin}/portal/invoices/${inv.id}?payment=cancel`,
      });
      if (link.checkoutUrl) result.checkout_url = link.checkoutUrl;
      if (link.qrCode) result.qr_code = link.qrCode;
    } catch {
      // payOS lỗi/không cấu hình đủ — khách vẫn chuyển khoản tay theo qr_note.
    }
  }
  return ok(c as never, result);
});

/** GET /invoices/:id/status — Portal poll sau khi quét QR (webhook về → status='paid'). */
portal.get("/invoices/:id/status", requireOwner, async (c) => {
  const inv = await getTenantInvoice(c.env.CONTROL_DB, c.get("portalUser").tenant_id, c.req.param("id"));
  return ok(c as never, { status: inv.status, paid_at: inv.paid_at });
});

// ---------------------------------------------------------------------------
// GET /usage — snapshot mới nhất per instance của tenant mình
// ---------------------------------------------------------------------------
portal.get("/usage", requireOwner, async (c) => {
  const tid = c.get("portalUser").tenant_id;
  const items = await all(
    c.env.CONTROL_DB,
    `SELECT us.app_instance_id, us.captured_at, us.users_count, us.storage_mb, us.records_count,
            ai.app_key, ac.name AS app_name
       FROM tenant_usage_snapshots us
       JOIN app_instances ai ON ai.id = us.app_instance_id
       LEFT JOIN app_catalog ac ON ac.key = ai.app_key
      WHERE us.tenant_id = ?
        AND us.captured_at = (
              SELECT MAX(u2.captured_at) FROM tenant_usage_snapshots u2
               WHERE u2.app_instance_id = us.app_instance_id
            )
      ORDER BY ai.app_key`,
    tid,
  );
  return ok(c as never, { items });
});

// ---------------------------------------------------------------------------
// GET /plans — gói ĐANG BÁN của các app tenant mình đang thuê (để chọn khi yêu cầu đổi gói).
// Chỉ đọc, scope theo app của tenant — không lộ catalog app khác.
// ---------------------------------------------------------------------------
portal.get("/plans", requireOwner, async (c) => {
  const tid = c.get("portalUser").tenant_id;
  const items = await all(
    c.env.CONTROL_DB,
    `SELECT p.id, p.app_key, p.key, p.name, p.price_month, p.trial_days, p.sort
       FROM plans p
      WHERE p.is_active = 1
        AND p.app_key IN (SELECT app_key FROM app_instances WHERE tenant_id = ?)
      ORDER BY p.app_key, p.sort`,
    tid,
  );
  return ok(c as never, { items });
});

// ---------------------------------------------------------------------------
// POST /plan-change-request — yêu cầu đổi gói = ticket cho billing_admin duyệt (BRD §7 Portal màn 4)
// ---------------------------------------------------------------------------
const planChangeSchema = z.object({
  subscription_id: z.string().min(1),
  to_plan_id: z.string().min(1),
  note: z.string().max(2000).optional(),
});

portal.post("/plan-change-request", requireOwner, async (c) => {
  const body = await parseBody(c, planChangeSchema);
  const db = c.env.CONTROL_DB;
  const pu = c.get("portalUser");
  const sub = await one<{ id: string; app_instance_id: string; plan_name: string; app_key: string }>(
    db,
    `SELECT s.id, s.app_instance_id, p.name AS plan_name, p.app_key
       FROM subscriptions s JOIN plans p ON p.id = s.plan_id
      WHERE s.id = ? AND s.tenant_id = ?`,
    body.subscription_id, pu.tenant_id,
  );
  if (!sub) throw new ApiError("SUBSCRIPTION_NOT_FOUND", 404);
  const toPlan = await one<{ id: string; name: string; app_key: string }>(
    db, "SELECT id, name, app_key FROM plans WHERE id = ? AND is_active = 1", body.to_plan_id,
  );
  if (!toPlan) throw new ApiError("PLAN_NOT_FOUND", 404);
  if (toPlan.app_key !== sub.app_key) throw new ApiError("PLAN_APP_MISMATCH", 400);

  const now = nowIso();
  const ticketId = genId("tck");
  await run(
    db,
    `INSERT INTO support_tickets (id, tenant_id, app_instance_id, subject, status, priority, created_by, created_by_type, created_at, updated_at)
     VALUES (?,?,?,?,'open','normal',?,'customer',?,?)`,
    ticketId, pu.tenant_id, sub.app_instance_id,
    `Yêu cầu đổi gói: ${sub.plan_name} → ${toPlan.name}`, pu.id, now, now,
  );
  await run(
    db,
    "INSERT INTO ticket_messages (id, ticket_id, author, author_type, body, internal, created_at) VALUES (?,?,?,'customer',?,0,?)",
    genId("msg"), ticketId, pu.id,
    `Khách hàng yêu cầu đổi gói từ "${sub.plan_name}" sang "${toPlan.name}".${body.note ? `\nGhi chú: ${body.note}` : ""}`,
    now,
  );
  await writeAudit(db, {
    actor: pu.id, action: "portal.plan_change_request", tenant_id: pu.tenant_id, target: ticketId,
    meta: { subscription_id: sub.id, to_plan_id: toPlan.id },
  });
  return ok(c as never, { ticket_id: ticketId }, 201);
});

// ---------------------------------------------------------------------------
// Tickets — khách chỉ thấy ticket tenant mình, KHÔNG thấy ghi chú nội bộ (internal=1)
// ---------------------------------------------------------------------------
portal.get("/tickets", async (c) => {
  const tid = c.get("portalUser").tenant_id;
  const items = await all(
    c.env.CONTROL_DB,
    "SELECT id, subject, status, priority, created_by_type, created_at, updated_at FROM support_tickets WHERE tenant_id = ? ORDER BY updated_at DESC",
    tid,
  );
  return ok(c as never, { items });
});

async function getTenantTicket(db: D1Database, tenantId: string, id: string) {
  const t = await one<{ id: string; status: string }>(
    db, "SELECT id, status FROM support_tickets WHERE id = ? AND tenant_id = ?", id, tenantId,
  );
  if (!t) throw new ApiError("TICKET_NOT_FOUND", 404);
  return t;
}

portal.get("/tickets/:id", async (c) => {
  const db = c.env.CONTROL_DB;
  const tid = c.get("portalUser").tenant_id;
  const ticket = await one(
    db,
    "SELECT id, subject, status, priority, created_by_type, created_at, updated_at FROM support_tickets WHERE id = ? AND tenant_id = ?",
    c.req.param("id"), tid,
  );
  if (!ticket) throw new ApiError("TICKET_NOT_FOUND", 404);
  // LỌC internal=1: ghi chú nội bộ của staff — khách TUYỆT ĐỐI không thấy.
  const messages = await all(
    db,
    "SELECT id, author_type, body, created_at FROM ticket_messages WHERE ticket_id = ? AND internal = 0 ORDER BY created_at",
    c.req.param("id"),
  );
  const attachments = await all(
    db, "SELECT id, name, size, content_type, created_at FROM ticket_attachments WHERE ticket_id = ? ORDER BY created_at",
    c.req.param("id"),
  );
  return ok(c as never, { ticket, messages, attachments });
});

const portalTicketSchema = z.object({
  subject: z.string().min(1).max(300),
  body: z.string().min(1),
  // Khách không tự đặt 'urgent' — mức khẩn do staff đánh giá.
  priority: z.enum(["low", "normal", "high"]).default("normal"),
  app_instance_id: z.string().optional(),
});

portal.post("/tickets", async (c) => {
  const body = await parseBody(c, portalTicketSchema);
  const db = c.env.CONTROL_DB;
  const pu = c.get("portalUser");
  if (body.app_instance_id) {
    const inst = await one<{ id: string }>(
      db, "SELECT id FROM app_instances WHERE id = ? AND tenant_id = ?", body.app_instance_id, pu.tenant_id,
    );
    if (!inst) throw new ApiError("INSTANCE_NOT_FOUND", 404);
  }
  const now = nowIso();
  const id = genId("tck");
  await run(
    db,
    `INSERT INTO support_tickets (id, tenant_id, app_instance_id, subject, status, priority, created_by, created_by_type, created_at, updated_at)
     VALUES (?,?,?,?,'open',?,?,'customer',?,?)`,
    id, pu.tenant_id, body.app_instance_id ?? null, body.subject, body.priority, pu.id, now, now,
  );
  await run(
    db,
    "INSERT INTO ticket_messages (id, ticket_id, author, author_type, body, internal, created_at) VALUES (?,?,?,'customer',?,0,?)",
    genId("msg"), id, pu.id, body.body, now,
  );
  return ok(c as never, { id }, 201);
});

const portalMessageSchema = z.object({ body: z.string().min(1) });

portal.post("/tickets/:id/messages", async (c) => {
  const body = await parseBody(c, portalMessageSchema);
  const db = c.env.CONTROL_DB;
  const pu = c.get("portalUser");
  const ticket = await getTenantTicket(db, pu.tenant_id, c.req.param("id"));
  const now = nowIso();
  const id = genId("msg");
  await run(
    db,
    "INSERT INTO ticket_messages (id, ticket_id, author, author_type, body, internal, created_at) VALUES (?,?,?,'customer',?,0,?)",
    id, ticket.id, pu.id, body.body, now,
  );
  // Khách trả lời ticket đã resolved/closed → mở lại cho staff xử lý tiếp.
  if (ticket.status === "resolved" || ticket.status === "closed") {
    await run(db, "UPDATE support_tickets SET status = 'open', updated_at = ? WHERE id = ?", now, ticket.id);
  } else {
    await run(db, "UPDATE support_tickets SET updated_at = ? WHERE id = ?", now, ticket.id);
  }
  return ok(c as never, { id }, 201);
});

// ---------------------------------------------------------------------------
// Company — thông tin công ty/MST của tenant mình (BRD §7 Portal màn 7)
// ---------------------------------------------------------------------------
portal.get("/company", async (c) => {
  const tenant = await one(
    c.env.CONTROL_DB,
    "SELECT code, name, contact_email, contact_phone, tax_code, status FROM tenants WHERE id = ?",
    c.get("portalUser").tenant_id,
  );
  return ok(c as never, { company: tenant });
});

const companySchema = z.object({
  name: z.string().min(1).max(300).optional(),
  contact_email: z.string().email().optional(),
  contact_phone: z.string().max(30).optional(),
  tax_code: z.string().max(30).optional(),
});

portal.patch("/company", requireOwner, async (c) => {
  const body = await parseBody(c, companySchema);
  const db = c.env.CONTROL_DB;
  const pu = c.get("portalUser");
  const sets: string[] = [];
  const vals: unknown[] = [];
  for (const key of ["name", "contact_email", "contact_phone", "tax_code"] as const) {
    if (body[key] !== undefined) { sets.push(`${key} = ?`); vals.push(body[key]); }
  }
  if (!sets.length) throw new ApiError("VALIDATION_ERROR", 400, "Không có trường nào để cập nhật.");
  await run(db, `UPDATE tenants SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`, ...vals, nowIso(), pu.tenant_id);
  await writeAudit(db, {
    actor: pu.id, action: "portal.company_update", tenant_id: pu.tenant_id, target: pu.tenant_id,
    meta: { fields: Object.keys(body) },
  });
  const company = await one(
    db, "SELECT code, name, contact_email, contact_phone, tax_code, status FROM tenants WHERE id = ?", pu.tenant_id,
  );
  return ok(c as never, { company });
});

export default portal;
