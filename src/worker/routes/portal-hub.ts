import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../types";
import { ok } from "../lib/respond";
import { ApiError } from "../lib/errors";
import { parseBody } from "../lib/validate";
import { one, all, run } from "../lib/db";
import { genId } from "../lib/id";
import { nowIso } from "../lib/time";
import { hashPassword } from "../lib/password";
import { requireOwner, requireReason } from "../middleware/auth";
import { writeAudit } from "../lib/audit";
import { signSsoTicket } from "../lib/sso";
import { callTenant } from "../lib/hmac";

/**
 * Hub cổng ứng dụng (Kairo Desk) — BRD_HUB_SSO.md + TECHNICAL_DESIGN_HUB_SSO.md.
 * Mount TRONG portal.ts SAU portalAuth → mọi route đã có session, scope cứng tenant_id.
 * - /desk + /sso/launch: mọi user hub (member chỉ thấy/mở app ĐƯỢC CẤP).
 * - /members/*: requireOwner — owner tự quản nhân viên, platform không làm thay.
 * Ma trận quyền BRD §6 enforce SERVER; audit mọi action (BẤT BIẾN #5: không log mật khẩu tạm).
 */
const hub = new Hono<AppEnv>();

/** Mật khẩu tạm CSPRNG 12 ký tự — bỏ ký tự dễ nhầm (0/O, 1/l/I). Hiện đúng 1 lần cho owner. */
function tempPassword(): string {
  const chars = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const out: string[] = [];
  const rand = crypto.getRandomValues(new Uint8Array(24));
  for (const b of rand) {
    if (out.length >= 12) break;
    if (b < chars.length * 4) out.push(chars[b % chars.length]); // rejection sampling nhẹ, đủ đều
  }
  while (out.length < 12) out.push(chars[crypto.getRandomValues(new Uint8Array(1))[0] % chars.length]);
  return out.join("");
}

function actorMeta(c: { req: { header: (k: string) => string | undefined } }) {
  return { ip: c.req.header("cf-connecting-ip") ?? null, user_agent: c.req.header("user-agent") ?? null };
}

/**
 * KHÓA LAN TRUYỀN: khóa/mở user cùng email trong MỌI app của tenant qua HMAC
 * POST /api/platform/lock-user (kit). Best-effort — app offline/chưa hỗ trợ KHÔNG
 * chặn thao tác ở cổng (cổng đã chặn SSO); kết quả per-app trả về để ghi audit.
 */
async function propagateUserLock(
  db: D1Database,
  tenantId: string,
  email: string,
  locked: boolean,
): Promise<Record<string, string>> {
  const tenant = await one<{ code: string }>(db, "SELECT code FROM tenants WHERE id = ?", tenantId);
  const instances = await all<{ id: string; base_url: string | null; app_key: string }>(
    db, "SELECT id, base_url, app_key FROM app_instances WHERE tenant_id = ? AND base_url IS NOT NULL", tenantId,
  );
  const results: Record<string, string> = {};
  for (const ins of instances) {
    try {
      const r = await callTenant(db, ins, tenant?.code ?? "", "POST", "/api/platform/lock-user", { email, locked });
      results[ins.app_key] = r.status === 200
        ? ((r.json as { done?: boolean })?.done ? (locked ? "locked" : "unlocked") : "no_user")
        : `http_${r.status}`;
    } catch {
      results[ins.app_key] = "unreachable";
    }
  }
  return results;
}

// ---------------------------------------------------------------------------
// GET /desk — lưới tile: owner = MỌI app tenant; member = chỉ app có grant sống.
// ---------------------------------------------------------------------------
hub.get("/desk", async (c) => {
  const db = c.env.CONTROL_DB;
  const pu = c.get("portalUser");
  const tenant = await one<{ code: string; name: string; status: string }>(
    db, "SELECT code, name, status FROM tenants WHERE id = ?", pu.tenant_id,
  );
  const items = pu.is_owner
    ? await all(
        db,
        `SELECT ai.id, ai.app_key, ac.name AS app_name, ai.base_url, ai.deploy_status, ai.health_status,
                ai.version, 'admin' AS access_level
           FROM app_instances ai LEFT JOIN app_catalog ac ON ac.key = ai.app_key
          WHERE ai.tenant_id = ? ORDER BY ai.created_at`,
        pu.tenant_id,
      )
    : await all(
        db,
        `SELECT ai.id, ai.app_key, ac.name AS app_name, ai.base_url, ai.deploy_status, ai.health_status,
                ai.version, g.access_level
           FROM hub_app_grants g
           JOIN app_instances ai ON ai.id = g.app_instance_id
           LEFT JOIN app_catalog ac ON ac.key = ai.app_key
          WHERE g.portal_user_id = ? AND g.revoked_at IS NULL AND ai.tenant_id = ?
          ORDER BY ai.created_at`,
        pu.id, pu.tenant_id,
      );
  return ok(c as never, { tenant, items });
});

// ---------------------------------------------------------------------------
// POST /sso/launch — ký ticket Ed25519 120s single-use → launch_url (fragment #ticket=).
// ---------------------------------------------------------------------------
const launchSchema = z.object({ app_instance_id: z.string().min(1) });

hub.post("/sso/launch", async (c) => {
  const body = await parseBody(c, launchSchema);
  const db = c.env.CONTROL_DB;
  const pu = c.get("portalUser");

  // Rate-limit 30 lượt/5 phút/user (đếm audit — pattern signups): chặn spam ký ticket.
  const fiveMinAgo = new Date(Date.now() - 5 * 60_000).toISOString();
  const recent = await one<{ n: number }>(
    db,
    "SELECT COUNT(*) AS n FROM platform_audit_logs WHERE actor = ? AND action = 'hub.sso.launch' AND created_at >= ?",
    pu.id, fiveMinAgo,
  );
  if ((recent?.n ?? 0) >= 30) throw new ApiError("RATE_LIMITED", 429, "Bạn thao tác quá nhanh, vui lòng thử lại sau ít phút.");

  // Instance thuộc đúng tenant của session (IDOR → 404 như không tồn tại).
  const inst = await one<{ id: string; app_key: string; base_url: string | null; deploy_status: string }>(
    db, "SELECT id, app_key, base_url, deploy_status FROM app_instances WHERE id = ? AND tenant_id = ?",
    body.app_instance_id, pu.tenant_id,
  );
  if (!inst) throw new ApiError("INSTANCE_NOT_FOUND", 404);
  if (!inst.base_url || inst.deploy_status !== "healthy") {
    throw new ApiError("INSTANCE_NOT_READY", 409, "Ứng dụng chưa sẵn sàng, vui lòng thử lại sau.");
  }

  // Owner mặc nhiên admin; member phải có grant sống.
  let accessLevel: "admin" | "member" = "admin";
  if (!pu.is_owner) {
    const grant = await one<{ access_level: "admin" | "member" }>(
      db,
      "SELECT access_level FROM hub_app_grants WHERE portal_user_id = ? AND app_instance_id = ? AND revoked_at IS NULL",
      pu.id, inst.id,
    );
    if (!grant) throw new ApiError("FORBIDDEN", 403, "Bạn chưa được cấp quyền dùng ứng dụng này.");
    accessLevel = grant.access_level;
  }

  const tenant = await one<{ code: string }>(db, "SELECT code FROM tenants WHERE id = ?", pu.tenant_id);
  if (!tenant) throw new ApiError("INTERNAL", 500);

  const ticket = await signSsoTicket(c.env.SSO_PRIVATE_KEY, {
    aud: `${inst.app_key}:${tenant.code}`,
    tenantCode: tenant.code,
    appKey: inst.app_key,
    email: pu.email,
    name: pu.name,
    accessLevel,
  });
  await writeAudit(db, {
    actor: pu.id, action: "hub.sso.launch", tenant_id: pu.tenant_id, target: inst.id,
    meta: { app_key: inst.app_key, access_level: accessLevel }, ...actorMeta(c),
  });
  // Fragment (#) — không lọt server log/Referer; FE app đọc xong xóa khỏi history ngay.
  const base = inst.base_url.replace(/\/+$/, "");
  return ok(c as never, { launch_url: `${base}/sso#ticket=${ticket}` });
});

// ---------------------------------------------------------------------------
// /members — OWNER-ONLY từ đây trở xuống (BRD §6).
// ---------------------------------------------------------------------------
hub.use("/members", requireOwner);
hub.use("/members/*", requireOwner);

/** Lấy MEMBER (is_owner=0) thuộc đúng tenant — owner không thao tác lên owner/chính mình. */
async function getTenantMember(db: D1Database, tenantId: string, id: string) {
  const m = await one<{ id: string; email: string; name: string; is_active: number; is_owner: number }>(
    db, "SELECT id, email, name, is_active, is_owner FROM portal_users WHERE id = ? AND tenant_id = ?", id, tenantId,
  );
  if (!m) throw new ApiError("MEMBER_NOT_FOUND", 404);
  if (m.is_owner) throw new ApiError("FORBIDDEN", 403, "Không thể thao tác lên tài khoản chủ.");
  return m;
}

hub.get("/members", async (c) => {
  const db = c.env.CONTROL_DB;
  const pu = c.get("portalUser");
  const items = await all(
    db,
    `SELECT u.id, u.email, u.name, u.is_owner, u.is_active, u.must_change_password, u.last_login_at, u.created_at,
            (SELECT COUNT(*) FROM hub_app_grants g WHERE g.portal_user_id = u.id AND g.revoked_at IS NULL) AS grant_count
       FROM portal_users u WHERE u.tenant_id = ? ORDER BY u.is_owner DESC, u.created_at`,
    pu.tenant_id,
  );
  return ok(c as never, { items });
});

const inviteSchema = z.object({ email: z.string().email(), name: z.string().min(1).max(200) });

hub.post("/members", async (c) => {
  const body = await parseBody(c, inviteSchema);
  const db = c.env.CONTROL_DB;
  const pu = c.get("portalUser");
  const email = body.email.toLowerCase().trim();

  const existed = await one<{ id: string }>(
    db, "SELECT id FROM portal_users WHERE tenant_id = ? AND email = ?", pu.tenant_id, email,
  );
  if (existed) throw new ApiError("EMAIL_EXISTS", 409, "Email này đã có tài khoản trong công ty.");

  // [TÍCH HỢP] email service: khi có, gửi invite-link thay vì hiện mật khẩu tạm (BRD F1).
  const temp = tempPassword();
  const now = nowIso();
  const id = genId("pou");
  await run(
    db,
    `INSERT INTO portal_users (id, tenant_id, email, name, password_hash, is_owner, must_change_password, is_active, invited_by, created_at, updated_at)
     VALUES (?,?,?,?,?,0,1,1,?,?,?)`,
    id, pu.tenant_id, email, body.name.trim(), await hashPassword(temp, c.env.PASSWORD_SALT ?? ""), pu.id, now, now,
  );
  await writeAudit(db, {
    actor: pu.id, action: "hub.member.invite", tenant_id: pu.tenant_id, target: id,
    meta: { email }, ...actorMeta(c),
  });
  // temp_password CHỈ xuất hiện trong response này — không audit, không log (BẤT BIẾN #5).
  return ok(c as never, { id, email, name: body.name.trim(), temp_password: temp }, 201);
});

hub.post("/members/:id/lock", async (c) => {
  const body = await parseBody(c, z.object({ reason: z.string().optional() }));
  const reason = requireReason(body);
  const db = c.env.CONTROL_DB;
  const pu = c.get("portalUser");
  const m = await getTenantMember(db, pu.tenant_id, c.req.param("id"));
  await run(db, "UPDATE portal_users SET is_active = 0, updated_at = ? WHERE id = ?", nowIso(), m.id);
  await run(db, "DELETE FROM portal_sessions WHERE portal_user_id = ?", m.id); // phiên chết ngay
  const apps = await propagateUserLock(db, pu.tenant_id, m.email, true); // khóa lan vào từng app
  await writeAudit(db, {
    actor: pu.id, action: "hub.member.lock", tenant_id: pu.tenant_id, target: m.id, reason,
    meta: { apps }, ...actorMeta(c),
  });
  return ok(c as never, { done: true, apps });
});

hub.post("/members/:id/unlock", async (c) => {
  const db = c.env.CONTROL_DB;
  const pu = c.get("portalUser");
  const m = await getTenantMember(db, pu.tenant_id, c.req.param("id"));
  await run(db, "UPDATE portal_users SET is_active = 1, updated_at = ? WHERE id = ?", nowIso(), m.id);
  const apps = await propagateUserLock(db, pu.tenant_id, m.email, false); // mở lan vào từng app
  await writeAudit(db, {
    actor: pu.id, action: "hub.member.unlock", tenant_id: pu.tenant_id, target: m.id,
    meta: { apps }, ...actorMeta(c),
  });
  return ok(c as never, { done: true, apps });
});

hub.post("/members/:id/reset-password", async (c) => {
  const db = c.env.CONTROL_DB;
  const pu = c.get("portalUser");
  const m = await getTenantMember(db, pu.tenant_id, c.req.param("id"));
  const temp = tempPassword();
  await run(
    db, "UPDATE portal_users SET password_hash = ?, must_change_password = 1, updated_at = ? WHERE id = ?",
    await hashPassword(temp, c.env.PASSWORD_SALT ?? ""), nowIso(), m.id,
  );
  await run(db, "DELETE FROM portal_sessions WHERE portal_user_id = ?", m.id);
  await writeAudit(db, {
    actor: pu.id, action: "hub.member.reset_password", tenant_id: pu.tenant_id, target: m.id, ...actorMeta(c),
  });
  return ok(c as never, { temp_password: temp });
});

// ---------------------------------------------------------------------------
// Grants — cấp/thu app cho member.
// ---------------------------------------------------------------------------
hub.get("/members/:id/grants", async (c) => {
  const db = c.env.CONTROL_DB;
  const pu = c.get("portalUser");
  const m = await getTenantMember(db, pu.tenant_id, c.req.param("id"));
  const items = await all(
    db,
    `SELECT g.id, g.app_instance_id, g.access_level, g.created_at, g.revoked_at, g.revoke_reason,
            ai.app_key, ac.name AS app_name
       FROM hub_app_grants g
       JOIN app_instances ai ON ai.id = g.app_instance_id
       LEFT JOIN app_catalog ac ON ac.key = ai.app_key
      WHERE g.portal_user_id = ? ORDER BY g.created_at DESC`,
    m.id,
  );
  return ok(c as never, { items });
});

const grantSchema = z.object({
  app_instance_id: z.string().min(1),
  access_level: z.enum(["admin", "member"]),
});

hub.post("/members/:id/grants", async (c) => {
  const body = await parseBody(c, grantSchema);
  const db = c.env.CONTROL_DB;
  const pu = c.get("portalUser");
  const m = await getTenantMember(db, pu.tenant_id, c.req.param("id"));
  const inst = await one<{ id: string; app_key: string }>(
    db, "SELECT id, app_key FROM app_instances WHERE id = ? AND tenant_id = ?", body.app_instance_id, pu.tenant_id,
  );
  if (!inst) throw new ApiError("INSTANCE_NOT_FOUND", 404);

  const id = genId("hag");
  try {
    await run(
      db,
      `INSERT INTO hub_app_grants (id, tenant_id, portal_user_id, app_instance_id, access_level, granted_by, created_at)
       VALUES (?,?,?,?,?,?,?)`,
      id, pu.tenant_id, m.id, inst.id, body.access_level, pu.id, nowIso(),
    );
  } catch (e) {
    // UNIQUE partial (grant sống đã tồn tại) → 409, không lộ chi tiết D1.
    if (e instanceof Error && e.message.includes("UNIQUE")) {
      throw new ApiError("GRANT_EXISTS", 409, "Nhân viên đã được cấp ứng dụng này rồi.");
    }
    throw e;
  }
  await writeAudit(db, {
    actor: pu.id, action: "hub.grant.create", tenant_id: pu.tenant_id, target: id,
    meta: { portal_user_id: m.id, app_instance_id: inst.id, app_key: inst.app_key, access_level: body.access_level },
    ...actorMeta(c),
  });
  return ok(c as never, { id }, 201);
});

hub.post("/members/:id/grants/:grantId/revoke", async (c) => {
  const body = await parseBody(c, z.object({ reason: z.string().optional() }));
  const reason = requireReason(body);
  const db = c.env.CONTROL_DB;
  const pu = c.get("portalUser");
  const m = await getTenantMember(db, pu.tenant_id, c.req.param("id"));
  const g = await one<{ id: string }>(
    db,
    "SELECT id FROM hub_app_grants WHERE id = ? AND portal_user_id = ? AND tenant_id = ? AND revoked_at IS NULL",
    c.req.param("grantId"), m.id, pu.tenant_id,
  );
  if (!g) throw new ApiError("GRANT_NOT_FOUND", 404);
  await run(db, "UPDATE hub_app_grants SET revoked_at = ?, revoke_reason = ? WHERE id = ?", nowIso(), reason, g.id);
  await writeAudit(db, {
    actor: pu.id, action: "hub.grant.revoke", tenant_id: pu.tenant_id, target: g.id, reason, ...actorMeta(c),
  });
  return ok(c as never, { done: true });
});

export default hub;
