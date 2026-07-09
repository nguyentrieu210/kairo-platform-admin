import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../types";
import { ok } from "../lib/respond";
import { ApiError } from "../lib/errors";
import { parseBody, parseQuery } from "../lib/validate";
import { one, all, run } from "../lib/db";
import { genId } from "../lib/id";
import { nowIso } from "../lib/time";
import { writeAudit } from "../lib/audit";
import { adminAuth, requireRole } from "../middleware/auth";

/**
 * /api/admin/tickets — support tickets (ma trận §8):
 * - Danh sách (metadata/subject): mọi role đã đăng nhập.
 * - Chi tiết + trả lời + attachment: super_admin / operator / support.
 * - TẢI attachment: CHỈ super_admin | support — billing_admin/viewer KHÔNG tải
 *   (attachment = "dữ liệu khách", bất biến #9: audit MỌI lượt tải).
 * Upload đi thẳng R2 (env.FILES) — không presign (R2 presign cần S3 API riêng).
 */
const tickets = new Hono<AppEnv>();
tickets.use("*", adminAuth);

const TICKET_STATUSES = ["open", "pending", "resolved", "closed"] as const;
const TICKET_PRIORITIES = ["low", "normal", "high", "urgent"] as const;

/** Role được xem nội dung/trả lời ticket (billing_admin/viewer chỉ thấy subject ở list). */
const canWorkTickets = requireRole("operator", "support");

type TicketRow = { id: string; tenant_id: string; status: string };

async function getTicket(db: D1Database, id: string): Promise<TicketRow> {
  const t = await one<TicketRow>(db, "SELECT id, tenant_id, status FROM support_tickets WHERE id = ?", id);
  if (!t) throw new ApiError("TICKET_NOT_FOUND", 404);
  return t;
}

// ---------------------------------------------------------------------------
// GET / — danh sách (mọi role; chỉ metadata)
// ---------------------------------------------------------------------------
const listSchema = z.object({
  status: z.enum(TICKET_STATUSES).optional(),
  priority: z.enum(TICKET_PRIORITIES).optional(),
  tenant_id: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

tickets.get("/", async (c) => {
  const q = parseQuery(c, listSchema);
  const where: string[] = [];
  const params: unknown[] = [];
  if (q.status) { where.push("st.status = ?"); params.push(q.status); }
  if (q.priority) { where.push("st.priority = ?"); params.push(q.priority); }
  if (q.tenant_id) { where.push("st.tenant_id = ?"); params.push(q.tenant_id); }
  const items = await all(
    c.env.CONTROL_DB,
    `SELECT st.*, t.code AS tenant_code, t.name AS tenant_name
       FROM support_tickets st JOIN tenants t ON t.id = st.tenant_id
       ${where.length ? "WHERE " + where.join(" AND ") : ""}
      ORDER BY st.updated_at DESC LIMIT ? OFFSET ?`,
    ...params, q.limit, q.offset,
  );
  return ok(c as never, { items, limit: q.limit, offset: q.offset });
});

// ---------------------------------------------------------------------------
// GET /attachments/:id/download — CHỈ super_admin | support + audit mọi lượt (bất biến #9)
// (đăng ký TRƯỚC /:id — path 3 đoạn nên không đụng, để đây cho rõ nhóm quyền)
// ---------------------------------------------------------------------------
tickets.get("/attachments/:id/download", requireRole("support"), async (c) => {
  const db = c.env.CONTROL_DB;
  const me = c.get("user");
  const att = await one<{
    id: string; ticket_id: string; file_key: string; name: string; size: number; content_type: string | null; tenant_id: string;
  }>(
    db,
    `SELECT ta.id, ta.ticket_id, ta.file_key, ta.name, ta.size, ta.content_type, st.tenant_id
       FROM ticket_attachments ta JOIN support_tickets st ON st.id = ta.ticket_id
      WHERE ta.id = ?`,
    c.req.param("id"),
  );
  if (!att) throw new ApiError("ATTACHMENT_NOT_FOUND", 404);
  const obj = await c.env.FILES.get(att.file_key);
  if (!obj) throw new ApiError("ATTACHMENT_NOT_FOUND", 404);

  // BẤT BIẾN #9: attachment là dữ liệu khách — audit MỌI lượt tải, ai/khi nào/tệp gì.
  await writeAudit(db, {
    actor: me.id, actor_role: me.role, action: "ticket.attachment_download",
    tenant_id: att.tenant_id, target: att.id,
    ip: c.req.header("cf-connecting-ip"), user_agent: c.req.header("user-agent"),
    meta: { ticket_id: att.ticket_id, name: att.name, size: att.size },
  });

  const asciiName = att.name.replace(/[^\x20-\x7E]/g, "_").replace(/"/g, "'");
  return new Response(obj.body, {
    headers: {
      "Content-Type": att.content_type ?? "application/octet-stream",
      "Content-Disposition": `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(att.name)}`,
    },
  });
});

// ---------------------------------------------------------------------------
// GET /:id — chi tiết + messages + attachments (operator/support/super_admin)
// ---------------------------------------------------------------------------
tickets.get("/:id", canWorkTickets, async (c) => {
  const db = c.env.CONTROL_DB;
  const ticket = await one(
    db,
    `SELECT st.*, t.code AS tenant_code, t.name AS tenant_name
       FROM support_tickets st JOIN tenants t ON t.id = st.tenant_id WHERE st.id = ?`,
    c.req.param("id"),
  );
  if (!ticket) throw new ApiError("TICKET_NOT_FOUND", 404);
  // Staff thấy CẢ ghi chú nội bộ (internal=1) — Portal khách thì bị lọc (routes/portal.ts).
  const messages = await all(
    db, "SELECT id, author, author_type, body, internal, created_at FROM ticket_messages WHERE ticket_id = ? ORDER BY created_at",
    c.req.param("id"),
  );
  const attachments = await all(
    db, "SELECT id, message_id, name, size, content_type, created_at FROM ticket_attachments WHERE ticket_id = ? ORDER BY created_at",
    c.req.param("id"),
  );
  return ok(c as never, { ticket, messages, attachments });
});

// ---------------------------------------------------------------------------
// POST / — staff tạo thay khách (hoặc ghi nhận từ kênh ngoài)
// ---------------------------------------------------------------------------
const createSchema = z.object({
  tenant_id: z.string().min(1),
  subject: z.string().min(1).max(300),
  priority: z.enum(TICKET_PRIORITIES).default("normal"),
  app_instance_id: z.string().optional(),
  body: z.string().optional(),
  assignee: z.string().optional(),
});

tickets.post("/", canWorkTickets, async (c) => {
  const body = await parseBody(c, createSchema);
  const db = c.env.CONTROL_DB;
  const me = c.get("user");
  const tenant = await one<{ id: string }>(db, "SELECT id FROM tenants WHERE id = ?", body.tenant_id);
  if (!tenant) throw new ApiError("TENANT_NOT_FOUND", 404);
  if (body.app_instance_id) {
    const inst = await one<{ id: string }>(
      db, "SELECT id FROM app_instances WHERE id = ? AND tenant_id = ?", body.app_instance_id, body.tenant_id,
    );
    if (!inst) throw new ApiError("INSTANCE_NOT_FOUND", 404);
  }
  const now = nowIso();
  const id = genId("tck");
  await run(
    db,
    `INSERT INTO support_tickets (id, tenant_id, app_instance_id, subject, status, priority, assignee, created_by, created_by_type, created_at, updated_at)
     VALUES (?,?,?,?,'open',?,?,?,'staff',?,?)`,
    id, body.tenant_id, body.app_instance_id ?? null, body.subject, body.priority, body.assignee ?? null, me.id, now, now,
  );
  if (body.body) {
    await run(
      db,
      "INSERT INTO ticket_messages (id, ticket_id, author, author_type, body, internal, created_at) VALUES (?,?,?,'staff',?,0,?)",
      genId("msg"), id, me.id, body.body, now,
    );
  }
  await writeAudit(db, {
    actor: me.id, actor_role: me.role, action: "ticket.create", tenant_id: body.tenant_id, target: id,
    meta: { subject: body.subject, priority: body.priority },
  });
  return ok(c as never, { id }, 201);
});

// ---------------------------------------------------------------------------
// PATCH /:id — status / priority / assignee
// ---------------------------------------------------------------------------
const patchSchema = z.object({
  status: z.enum(TICKET_STATUSES).optional(),
  priority: z.enum(TICKET_PRIORITIES).optional(),
  assignee: z.string().nullable().optional(),
});

tickets.patch("/:id", canWorkTickets, async (c) => {
  const body = await parseBody(c, patchSchema);
  const db = c.env.CONTROL_DB;
  const ticket = await getTicket(db, c.req.param("id"));
  const sets: string[] = [];
  const vals: unknown[] = [];
  if (body.status !== undefined) { sets.push("status = ?"); vals.push(body.status); }
  if (body.priority !== undefined) { sets.push("priority = ?"); vals.push(body.priority); }
  if (body.assignee !== undefined) { sets.push("assignee = ?"); vals.push(body.assignee); }
  if (!sets.length) throw new ApiError("VALIDATION_ERROR", 400, "Không có trường nào để cập nhật.");
  await run(db, `UPDATE support_tickets SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`, ...vals, nowIso(), ticket.id);
  const updated = await one(db, "SELECT * FROM support_tickets WHERE id = ?", ticket.id);
  return ok(c as never, { ticket: updated });
});

// ---------------------------------------------------------------------------
// POST /:id/messages — trả lời (internal=1 là ghi chú nội bộ, khách không thấy)
// ---------------------------------------------------------------------------
const messageSchema = z.object({
  body: z.string().min(1),
  internal: z.boolean().default(false),
});

tickets.post("/:id/messages", canWorkTickets, async (c) => {
  const body = await parseBody(c, messageSchema);
  const db = c.env.CONTROL_DB;
  const me = c.get("user");
  const ticket = await getTicket(db, c.req.param("id"));
  const now = nowIso();
  const id = genId("msg");
  await run(
    db,
    "INSERT INTO ticket_messages (id, ticket_id, author, author_type, body, internal, created_at) VALUES (?,?,?,'staff',?,?,?)",
    id, ticket.id, me.id, body.body, body.internal ? 1 : 0, now,
  );
  await run(db, "UPDATE support_tickets SET updated_at = ? WHERE id = ?", now, ticket.id);
  return ok(c as never, { id }, 201);
});

// ---------------------------------------------------------------------------
// POST /:id/attachments?name=<tên tệp>[&message_id=...] — upload THẲNG body vào R2
// ---------------------------------------------------------------------------
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024; // 20MB

tickets.post("/:id/attachments", canWorkTickets, async (c) => {
  const db = c.env.CONTROL_DB;
  const me = c.get("user");
  const ticket = await getTicket(db, c.req.param("id"));
  const rawName = c.req.query("name");
  if (!rawName) throw new ApiError("VALIDATION_ERROR", 400, "Thiếu tham số ?name=<tên tệp>.");
  // Chống path traversal trong key R2.
  const safeName = rawName.replace(/[\\/]/g, "_").slice(0, 150);
  const messageId = c.req.query("message_id") ?? null;

  const buf = await c.req.arrayBuffer();
  if (buf.byteLength === 0) throw new ApiError("VALIDATION_ERROR", 400, "Tệp rỗng.");
  if (buf.byteLength > MAX_ATTACHMENT_BYTES) {
    throw new ApiError("VALIDATION_ERROR", 400, "Tệp quá lớn (tối đa 20MB).");
  }
  const contentType = c.req.header("content-type") ?? "application/octet-stream";
  const attId = genId("att");
  const fileKey = `tickets/${ticket.id}/${attId}-${safeName}`;
  await c.env.FILES.put(fileKey, buf, { httpMetadata: { contentType } });

  const now = nowIso();
  await run(
    db,
    "INSERT INTO ticket_attachments (id, ticket_id, message_id, file_key, name, size, content_type, created_at) VALUES (?,?,?,?,?,?,?,?)",
    attId, ticket.id, messageId, fileKey, safeName, buf.byteLength, contentType, now,
  );
  await run(db, "UPDATE support_tickets SET updated_at = ? WHERE id = ?", now, ticket.id);
  await writeAudit(db, {
    actor: me.id, actor_role: me.role, action: "ticket.attachment_upload",
    tenant_id: ticket.tenant_id, target: attId,
    meta: { ticket_id: ticket.id, name: safeName, size: buf.byteLength },
  });
  return ok(c as never, { id: attId, name: safeName, size: buf.byteLength }, 201);
});

export default tickets;
