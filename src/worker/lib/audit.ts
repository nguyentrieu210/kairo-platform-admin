import { genId } from "./id";
import { nowIso } from "./time";
import { run } from "./db";

/**
 * Ghi platform_audit_logs (APPEND-ONLY — không bao giờ UPDATE/DELETE, không có API sửa/xóa).
 * BẤT BIẾN #5: meta_json CẤM chứa secret/signature/nonce/token/mật khẩu tạm.
 * Action nguy hiểm (suspend/terminate/refund/reset-password/đổi giá/manual_hold) BẮT BUỘC reason.
 */
export async function writeAudit(
  db: D1Database,
  args: {
    actor: string; // platform_users.id | 'cron' | 'webhook' | 'provisioner'
    actor_role?: string | null;
    action: string; // vd 'tenant.suspend', 'invoice.refund'
    tenant_id?: string | null;
    target?: string | null;
    reason?: string | null;
    ip?: string | null;
    user_agent?: string | null;
    meta?: unknown;
  },
): Promise<void> {
  await run(
    db,
    `INSERT INTO platform_audit_logs (id, actor, actor_role, action, tenant_id, target, reason, ip, user_agent, meta_json, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    genId("aud"),
    args.actor,
    args.actor_role ?? null,
    args.action,
    args.tenant_id ?? null,
    args.target ?? null,
    args.reason ?? null,
    args.ip ?? null,
    args.user_agent ?? null,
    args.meta === undefined ? null : JSON.stringify(args.meta),
    nowIso(),
  );
}
