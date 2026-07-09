import { genId } from "./id";
import { nowIso } from "./time";
import { one, run } from "./db";
import { ApiError } from "./errors";
import { writeAudit } from "./audit";
import type { Env, TenantStatus } from "../types";

/**
 * Máy trạng thái tenant lifecycle (RULE H) — MỌI chuyển đổi đi qua transitionTenant():
 * ghi tenant_lifecycle_events + platform_audit_logs + cập nhật KV DISPATCH_MAP.
 * manual_hold: lưu pre_hold_status khi vào; ra hold do người review (KHÔNG do payment).
 */
const ALLOWED: Record<TenantStatus, TenantStatus[]> = {
  trial: ["active", "limited", "cancelled", "manual_hold"],
  active: ["past_due", "cancelled", "suspended", "manual_hold"],
  past_due: ["active", "grace", "limited", "suspended", "cancelled", "manual_hold"],
  grace: ["active", "limited", "suspended", "cancelled", "manual_hold"],
  limited: ["active", "suspended", "cancelled", "manual_hold"],
  suspended: ["active", "cancelled", "terminated", "manual_hold"],
  cancelled: ["active", "terminated", "manual_hold"], // active = reactivate trong countdown
  terminated: [],
  manual_hold: ["trial", "active", "past_due", "grace", "limited", "suspended", "cancelled"],
};

export type TenantRow = {
  id: string;
  code: string;
  name: string;
  status: TenantStatus;
  pre_hold_status: string | null;
  suspend_reason: string | null;
  data_permanent: number;
  terminated_scheduled_at: string | null;
};

export async function getTenant(db: D1Database, id: string): Promise<TenantRow> {
  const t = await one<TenantRow>(
    db,
    "SELECT id, code, name, status, pre_hold_status, suspend_reason, data_permanent, terminated_scheduled_at FROM tenants WHERE id = ?",
    id,
  );
  if (!t) throw new ApiError("TENANT_NOT_FOUND", 404);
  return t;
}

/** Cập nhật KV DISPATCH_MAP cho MỌI instance wfp của tenant (dispatch chặn tại cửa). */
async function syncDispatchStatus(env: Env, tenant: TenantRow, toStatus: TenantStatus): Promise<void> {
  const res = await env.CONTROL_DB.prepare(
    `SELECT ai.dispatch_script_name AS script, ai.app_key, td.domain
       FROM app_instances ai LEFT JOIN tenant_domains td ON td.app_instance_id = ai.id
      WHERE ai.tenant_id = ? AND ai.runtime_kind = 'wfp' AND ai.dispatch_script_name IS NOT NULL`,
  ).bind(tenant.id).all<{ script: string; app_key: string; domain: string | null }>();
  for (const row of res.results ?? []) {
    if (!row.domain) continue;
    await env.DISPATCH_MAP.put(
      `host:${row.domain}`,
      JSON.stringify({ script: row.script, tenantId: tenant.id, appKey: row.app_key, status: toStatus }),
    );
  }
}

/**
 * Chuyển trạng thái tenant. Ném INVALID_TRANSITION nếu cạnh không hợp lệ.
 * Gate terminate (backup verified, super_admin, data_permanent) do ROUTE kiểm trước khi gọi.
 */
export async function transitionTenant(
  env: Env,
  tenantId: string,
  to: TenantStatus,
  args: {
    actor: string;
    actor_role?: string | null;
    reason: string;
    suspend_reason?: "overdue" | "operational" | null;
    ip?: string | null;
    user_agent?: string | null;
  },
): Promise<TenantRow> {
  const db = env.CONTROL_DB;
  const t = await getTenant(db, tenantId);
  if (t.status === to) return t; // idempotent
  if (!ALLOWED[t.status]?.includes(to)) {
    throw new ApiError("INVALID_TRANSITION", 409, `Không thể chuyển ${t.status} → ${to}.`);
  }

  const now = nowIso();
  if (to === "manual_hold") {
    // Lưu trạng thái trước hold để review trả về đúng chỗ (RULE H).
    await run(db, "UPDATE tenants SET status='manual_hold', pre_hold_status=?, updated_at=? WHERE id=?", t.status, now, tenantId);
  } else if (t.status === "manual_hold") {
    await run(db, "UPDATE tenants SET status=?, pre_hold_status=NULL, updated_at=? WHERE id=?", to, now, tenantId);
  } else if (to === "suspended") {
    await run(
      db,
      "UPDATE tenants SET status='suspended', suspend_reason=?, updated_at=? WHERE id=?",
      args.suspend_reason ?? "operational", now, tenantId,
    );
  } else if (to === "active") {
    await run(db, "UPDATE tenants SET status='active', suspend_reason=NULL, terminated_scheduled_at=NULL, updated_at=? WHERE id=?", now, tenantId);
  } else {
    await run(db, "UPDATE tenants SET status=?, updated_at=? WHERE id=?", to, now, tenantId);
  }

  await run(
    db,
    "INSERT INTO tenant_lifecycle_events (id, tenant_id, from_status, to_status, reason, actor, created_at) VALUES (?,?,?,?,?,?,?)",
    genId("lce"), tenantId, t.status, to, args.reason, args.actor, now,
  );
  await writeAudit(db, {
    actor: args.actor,
    actor_role: args.actor_role,
    action: `tenant.${to}`,
    tenant_id: tenantId,
    target: tenantId,
    reason: args.reason,
    ip: args.ip,
    user_agent: args.user_agent,
    meta: { from: t.status, to },
  });
  await syncDispatchStatus(env, t, to);
  return { ...t, status: to };
}
