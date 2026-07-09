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
import { adminAuth, requireRole, requireReason } from "../middleware/auth";

/**
 * Catalog app + gói & giá + pricing rules (mount gốc /api/admin):
 * - /app-catalog: operator sửa, mọi role đọc.
 * - /plans, /plans/:id/features, /pricing-rules: billing_admin sửa, mọi role đọc.
 * Đổi giá = action nguy hiểm → reason bắt buộc + audit (RULE O).
 */
const catalog = new Hono<AppEnv>();

// KHÔNG dùng use("*") vì file này mount ở gốc /api/admin — middleware "*" sẽ dính sang
// cả các module khác cùng mount gốc (vd /jobs/:id/report auth bằng PROVISIONER_TOKEN).
for (const p of ["/app-catalog", "/plans", "/pricing-rules"]) {
  catalog.use(p, adminAuth);
  catalog.use(`${p}/*`, adminAuth);
}

// ---------------------------------------------------------------------------
// App catalog
// ---------------------------------------------------------------------------
catalog.get("/app-catalog", async (c) => {
  const items = await all(
    c.env.CONTROL_DB,
    `SELECT ac.*,
            (SELECT COUNT(*) FROM app_instances ai WHERE ai.app_key = ac.key) AS instance_count
       FROM app_catalog ac ORDER BY ac.key ASC`,
  );
  return ok(c as never, { items });
});

const appCreateSchema = z.object({
  key: z.string().trim().toLowerCase().regex(/^[a-z][a-z0-9-]{1,30}$/),
  name: z.string().trim().min(1).max(255),
  description: z.string().max(1000).optional(),
  repo: z.string().max(255).optional(),
  current_version: z.string().max(64).optional(),
  template_ref: z.string().max(255).optional(),
  is_active: z.union([z.literal(0), z.literal(1)]).optional(),
});

catalog.post("/app-catalog", requireRole("operator"), async (c) => {
  const db = c.env.CONTROL_DB;
  const user = c.get("user");
  const body = await parseBody(c, appCreateSchema);
  const dup = await one<{ id: string }>(db, "SELECT id FROM app_catalog WHERE key = ?", body.key);
  if (dup) throw new ApiError("UNIQUE_CONFLICT", 409, "Ứng dụng đã có trong catalog.");

  const id = genId("app");
  const now = nowIso();
  await run(
    db,
    `INSERT INTO app_catalog (id, key, name, description, repo, current_version, template_ref, is_active, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    id, body.key, body.name, body.description ?? null, body.repo ?? null,
    body.current_version ?? null, body.template_ref ?? null, body.is_active ?? 1, now, now,
  );
  await writeAudit(db, { actor: user.id, actor_role: user.role, action: "catalog.create", target: id, meta: { key: body.key } });
  return ok(c as never, { item: await one(db, "SELECT * FROM app_catalog WHERE id = ?", id) }, 201);
});

const appPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(255).optional(),
    description: z.string().max(1000).nullable().optional(),
    repo: z.string().max(255).nullable().optional(),
    current_version: z.string().max(64).nullable().optional(),
    template_ref: z.string().max(255).nullable().optional(),
    is_active: z.union([z.literal(0), z.literal(1)]).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "Không có trường nào để cập nhật." });

catalog.patch("/app-catalog/:id", requireRole("operator"), async (c) => {
  const db = c.env.CONTROL_DB;
  const user = c.get("user");
  const id = c.req.param("id");
  const before = await one(db, "SELECT * FROM app_catalog WHERE id = ?", id);
  if (!before) throw new ApiError("APP_NOT_FOUND", 404);
  const body = await parseBody(c, appPatchSchema);

  const sets: string[] = [];
  const params: unknown[] = [];
  for (const key of ["name", "description", "repo", "current_version", "template_ref", "is_active"] as const) {
    if (body[key] !== undefined) {
      sets.push(`${key} = ?`);
      params.push(body[key]);
    }
  }
  sets.push("updated_at = ?");
  params.push(nowIso(), id);
  await run(db, `UPDATE app_catalog SET ${sets.join(", ")} WHERE id = ?`, ...params);
  await writeAudit(db, { actor: user.id, actor_role: user.role, action: "catalog.update", target: id, meta: { fields: Object.keys(body) } });
  return ok(c as never, { item: await one(db, "SELECT * FROM app_catalog WHERE id = ?", id) });
});

// ---------------------------------------------------------------------------
// Plans (gói theo TỪNG app — UNIQUE(app_key, key)) + features
// ---------------------------------------------------------------------------
const planListSchema = z.object({ app_key: z.string().trim().optional() });

catalog.get("/plans", async (c) => {
  const db = c.env.CONTROL_DB;
  const query = parseQuery(c, planListSchema);
  const items = await all<Record<string, unknown> & { id: string }>(
    db,
    query.app_key
      ? "SELECT * FROM plans WHERE app_key = ? ORDER BY app_key, sort"
      : "SELECT * FROM plans ORDER BY app_key, sort",
    ...(query.app_key ? [query.app_key] : []),
  );
  // Gắn features vào từng plan (1 query, group phía JS — dữ liệu nhỏ).
  const features = await all<{ plan_id: string; feature_key: string; value_json: string }>(
    db, "SELECT plan_id, feature_key, value_json FROM plan_features",
  );
  const byPlan = new Map<string, Record<string, unknown>>();
  for (const f of features) {
    const m = byPlan.get(f.plan_id) ?? {};
    m[f.feature_key] = JSON.parse(f.value_json);
    byPlan.set(f.plan_id, m);
  }
  return ok(c as never, { items: items.map((p) => ({ ...p, features: byPlan.get(p.id) ?? {} })) });
});

const planCreateSchema = z.object({
  app_key: z.string().trim().min(1),
  key: z.string().trim().toLowerCase().regex(/^[a-z][a-z0-9_-]{1,30}$/),
  name: z.string().trim().min(1).max(255),
  price_month: z.number().int().min(0), // INTEGER đồng VND
  trial_days: z.number().int().min(0).max(90).optional(),
  is_active: z.union([z.literal(0), z.literal(1)]).optional(),
  sort: z.number().int().optional(),
});

catalog.post("/plans", requireRole("billing_admin"), async (c) => {
  const db = c.env.CONTROL_DB;
  const user = c.get("user");
  const body = await parseBody(c, planCreateSchema);
  const app = await one<{ key: string }>(db, "SELECT key FROM app_catalog WHERE key = ?", body.app_key);
  if (!app) throw new ApiError("APP_NOT_FOUND", 404);
  const dup = await one<{ id: string }>(db, "SELECT id FROM plans WHERE app_key = ? AND key = ?", body.app_key, body.key);
  if (dup) throw new ApiError("UNIQUE_CONFLICT", 409, "Gói này đã tồn tại cho app.");

  const id = genId("pln");
  const now = nowIso();
  await run(
    db,
    `INSERT INTO plans (id, app_key, key, name, price_month, trial_days, is_active, sort, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    id, body.app_key, body.key, body.name, body.price_month,
    body.trial_days ?? 14, body.is_active ?? 1, body.sort ?? 0, now, now,
  );
  await writeAudit(db, {
    actor: user.id, actor_role: user.role, action: "plan.create", target: id,
    meta: { app_key: body.app_key, key: body.key, price_month: body.price_month },
  });
  return ok(c as never, { item: await one(db, "SELECT * FROM plans WHERE id = ?", id) }, 201);
});

const planPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(255).optional(),
    price_month: z.number().int().min(0).optional(),
    trial_days: z.number().int().min(0).max(90).optional(),
    is_active: z.union([z.literal(0), z.literal(1)]).optional(),
    sort: z.number().int().optional(),
    reason: z.string().optional(),
  })
  .refine((v) => Object.keys(v).some((k) => k !== "reason"), { message: "Không có trường nào để cập nhật." });

catalog.patch("/plans/:id", requireRole("billing_admin"), async (c) => {
  const db = c.env.CONTROL_DB;
  const user = c.get("user");
  const id = c.req.param("id");
  const before = await one<{ price_month: number }>(db, "SELECT * FROM plans WHERE id = ?", id);
  if (!before) throw new ApiError("PLAN_NOT_FOUND", 404);
  const body = await parseBody(c, planPatchSchema);

  // Đổi giá niêm yết = action nguy hiểm (RULE O) → reason bắt buộc + audit riêng.
  const priceChanged = body.price_month !== undefined && body.price_month !== before.price_month;
  if (priceChanged) requireReason(body);

  const sets: string[] = [];
  const params: unknown[] = [];
  for (const key of ["name", "price_month", "trial_days", "is_active", "sort"] as const) {
    if (body[key] !== undefined) {
      sets.push(`${key} = ?`);
      params.push(body[key]);
    }
  }
  sets.push("updated_at = ?");
  params.push(nowIso(), id);
  await run(db, `UPDATE plans SET ${sets.join(", ")} WHERE id = ?`, ...params);

  await writeAudit(db, {
    actor: user.id, actor_role: user.role,
    action: priceChanged ? "plan.change_price" : "plan.update",
    target: id, reason: body.reason ?? null,
    ip: c.req.header("cf-connecting-ip"), user_agent: c.req.header("user-agent"),
    meta: priceChanged ? { old_price: before.price_month, new_price: body.price_month } : { fields: Object.keys(body) },
  });
  return ok(c as never, { item: await one(db, "SELECT * FROM plans WHERE id = ?", id) });
});

catalog.get("/plans/:id/features", async (c) => {
  const db = c.env.CONTROL_DB;
  const id = c.req.param("id");
  if (!(await one(db, "SELECT id FROM plans WHERE id = ?", id))) throw new ApiError("PLAN_NOT_FOUND", 404);
  const items = await all<{ feature_key: string; value_json: string }>(
    db, "SELECT feature_key, value_json FROM plan_features WHERE plan_id = ? ORDER BY feature_key", id,
  );
  return ok(c as never, { items: items.map((f) => ({ feature_key: f.feature_key, value: JSON.parse(f.value_json) })) });
});

const featureSchema = z.object({
  feature_key: z.string().trim().min(1).max(64), // maxUsers | maxStorageMb | enabledModules...
  value: z.unknown(), // số/chuỗi/mảng — lưu JSON, license ký nguyên giá trị này
});

catalog.post("/plans/:id/features", requireRole("billing_admin"), async (c) => {
  const db = c.env.CONTROL_DB;
  const user = c.get("user");
  const id = c.req.param("id");
  if (!(await one(db, "SELECT id FROM plans WHERE id = ?", id))) throw new ApiError("PLAN_NOT_FOUND", 404);
  const body = await parseBody(c, featureSchema);

  // Upsert theo UNIQUE(plan_id, feature_key) — feature đổi sẽ vào license ở lần ký kế tiếp.
  await run(
    db,
    `INSERT INTO plan_features (id, plan_id, feature_key, value_json, created_at) VALUES (?,?,?,?,?)
     ON CONFLICT (plan_id, feature_key) DO UPDATE SET value_json = excluded.value_json`,
    genId("plf"), id, body.feature_key, JSON.stringify(body.value ?? null), nowIso(),
  );
  await writeAudit(db, {
    actor: user.id, actor_role: user.role, action: "plan.set_feature", target: id,
    meta: { feature_key: body.feature_key, value: body.value ?? null },
  });
  const items = await all<{ feature_key: string; value_json: string }>(
    db, "SELECT feature_key, value_json FROM plan_features WHERE plan_id = ? ORDER BY feature_key", id,
  );
  return ok(c as never, { items: items.map((f) => ({ feature_key: f.feature_key, value: JSON.parse(f.value_json) })) });
});

// ---------------------------------------------------------------------------
// Pricing rules (bundle −20% từ app thứ 2 · năm tặng 2 tháng)
// ---------------------------------------------------------------------------
catalog.get("/pricing-rules", async (c) => {
  const items = await all(c.env.CONTROL_DB, "SELECT * FROM pricing_rules ORDER BY created_at ASC");
  return ok(c as never, { items });
});

const ruleCreateSchema = z.object({
  kind: z.enum(["bundle_discount", "annual_bonus"]),
  params: z.record(z.string(), z.unknown()), // {"pct":20,"fromNthApp":2} / {"payMonths":12,"getMonths":14}
  is_active: z.union([z.literal(0), z.literal(1)]).optional(),
});

catalog.post("/pricing-rules", requireRole("billing_admin"), async (c) => {
  const db = c.env.CONTROL_DB;
  const user = c.get("user");
  const body = await parseBody(c, ruleCreateSchema);
  const id = genId("prr");
  await run(
    db,
    "INSERT INTO pricing_rules (id, kind, params_json, is_active, created_at) VALUES (?,?,?,?,?)",
    id, body.kind, JSON.stringify(body.params), body.is_active ?? 1, nowIso(),
  );
  await writeAudit(db, { actor: user.id, actor_role: user.role, action: "pricing_rule.create", target: id, meta: body });
  return ok(c as never, { item: await one(db, "SELECT * FROM pricing_rules WHERE id = ?", id) }, 201);
});

const rulePatchSchema = z
  .object({
    params: z.record(z.string(), z.unknown()).optional(),
    is_active: z.union([z.literal(0), z.literal(1)]).optional(),
    reason: z.string().optional(),
  })
  .refine((v) => v.params !== undefined || v.is_active !== undefined, { message: "Không có trường nào để cập nhật." });

catalog.patch("/pricing-rules/:id", requireRole("billing_admin"), async (c) => {
  const db = c.env.CONTROL_DB;
  const user = c.get("user");
  const id = c.req.param("id");
  const before = await one(db, "SELECT * FROM pricing_rules WHERE id = ?", id);
  if (!before) throw new ApiError("NOT_FOUND", 404);
  const body = await parseBody(c, rulePatchSchema);
  // Sửa rule giảm giá ảnh hưởng trực tiếp số tiền hóa đơn → coi như đổi giá: reason bắt buộc.
  const reason = requireReason(body);

  const sets: string[] = [];
  const params: unknown[] = [];
  if (body.params !== undefined) {
    sets.push("params_json = ?");
    params.push(JSON.stringify(body.params));
  }
  if (body.is_active !== undefined) {
    sets.push("is_active = ?");
    params.push(body.is_active);
  }
  params.push(id);
  await run(db, `UPDATE pricing_rules SET ${sets.join(", ")} WHERE id = ?`, ...params);
  await writeAudit(db, {
    actor: user.id, actor_role: user.role, action: "pricing_rule.update", target: id, reason,
    ip: c.req.header("cf-connecting-ip"), user_agent: c.req.header("user-agent"),
    meta: { before, after: body },
  });
  return ok(c as never, { item: await one(db, "SELECT * FROM pricing_rules WHERE id = ?", id) });
});

export default catalog;
