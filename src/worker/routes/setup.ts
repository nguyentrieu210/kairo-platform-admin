import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../types";
import { ok } from "../lib/respond";
import { ApiError } from "../lib/errors";
import { parseBody } from "../lib/validate";
import { one, run } from "../lib/db";
import { genId } from "../lib/id";
import { nowIso } from "../lib/time";
import { hashPassword } from "../lib/password";
import { writeAudit } from "../lib/audit";

/**
 * POST /api/setup — bootstrap 1 lần: super_admin đầu tiên + seed app_catalog (adopt 12 app
 * hiện có, BRD §5.9) + plans 149/299/499k/app + pricing_rules (bundle −20%, năm tặng 2 tháng).
 * BẮT BUỘC SETUP_TOKEN (chưa cấu hình → 403, không mở ẩn danh — chuẩn KeToan v0.42).
 * KHÔNG mật khẩu mặc định cứng — email/mật khẩu do người gọi cung cấp (RULES.md).
 */
const setup = new Hono<AppEnv>();

const APPS: { key: string; name: string; worker: string; repo: string }[] = [
  { key: "ketoan", name: "Kế Toán (chuẩn MISA, TT99)", worker: "ketoan-prod", repo: "C:\\AppWeb\\KeToan" },
  { key: "spago", name: "SpaGo — Quản lý Spa", worker: "spago-prod", repo: "C:\\AppWeb\\SpaGo" },
  { key: "gym", name: "Quản lý Gym", worker: "gym-prod", repo: "C:\\AppWeb\\QuanLyGym" },
  { key: "kho", name: "Quản lý Kho", worker: "quan-ly-kho-prod", repo: "C:\\AppWeb\\QuanLyKho" },
  { key: "luutru", name: "Quản lý Lưu trú", worker: "quan-ly-luu-tru-prod", repo: "C:\\AppWeb\\QuanLyLuuTru" },
  { key: "phongkham", name: "Giao việc Phòng khám", worker: "giao-viec-phong-kham-prod", repo: "C:\\AppWeb\\GiaoViecPhongKham" },
  { key: "3b", name: "App 3B", worker: "app-3b", repo: "C:\\AppWeb\\3B" },
  { key: "binhdoan", name: "Bình Đoàn", worker: "binh-doan-prod", repo: "C:\\AppWeb\\BinhDoan" },
  { key: "hkv", name: "HKV", worker: "hkv-prod", repo: "C:\\AppWeb\\HKV" },
  { key: "ngocanh", name: "Ngọc Anh", worker: "ngocanh-prod", repo: "C:\\AppWeb\\NgocAnh" },
  { key: "tuily", name: "Tủi Lý", worker: "tuily-prod", repo: "C:\\AppWeb\\TuiLy" },
];

const PLAN_TIERS = [
  { key: "basic", name: "Cơ bản", price: 149_000, maxUsers: 5, maxStorageMb: 1024, sort: 1 },
  { key: "pro", name: "Chuyên nghiệp", price: 299_000, maxUsers: 15, maxStorageMb: 5120, sort: 2 },
  { key: "premium", name: "Cao cấp", price: 499_000, maxUsers: 50, maxStorageMb: 20480, sort: 3 },
];

const setupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(10),
  name: z.string().min(1),
});

setup.post("/", async (c) => {
  const configured = c.env.SETUP_TOKEN;
  if (!configured) throw new ApiError("FORBIDDEN", 403, "Chưa cấu hình SETUP_TOKEN.");
  if (c.req.header("x-setup-token") !== configured) throw new ApiError("FORBIDDEN", 403);

  const db = c.env.CONTROL_DB;
  const existing = await one(db, "SELECT id FROM platform_users WHERE role='super_admin' LIMIT 1");
  if (existing) throw new ApiError("ALREADY_SETUP", 409);

  const body = await parseBody(c, setupSchema);
  const now = nowIso();
  const userId = genId("usr");
  await run(
    db,
    `INSERT INTO platform_users (id, email, name, password_hash, role, is_active, created_at, updated_at)
     VALUES (?,?,?,?,'super_admin',1,?,?)`,
    userId, body.email.toLowerCase(), body.name,
    await hashPassword(body.password, c.env.PASSWORD_SALT ?? ""), now, now,
  );

  // Seed catalog (idempotent nhờ UNIQUE key + INSERT OR IGNORE).
  for (const a of APPS) {
    await run(
      db,
      `INSERT OR IGNORE INTO app_catalog (id, key, name, repo, template_ref, is_active, created_at, updated_at)
       VALUES (?,?,?,?,?,1,?,?)`,
      genId("app"), a.key, a.name, a.repo, a.worker, now, now,
    );
    for (const t of PLAN_TIERS) {
      const planId = genId("pln");
      const r = await run(
        db,
        `INSERT OR IGNORE INTO plans (id, app_key, key, name, price_month, trial_days, is_active, sort, created_at, updated_at)
         VALUES (?,?,?,?,?,14,1,?,?,?)`,
        planId, a.key, t.key, t.name, t.price, t.sort, now, now,
      );
      if ((r.meta?.changes ?? 0) === 1) {
        await run(db, "INSERT INTO plan_features (id, plan_id, feature_key, value_json, created_at) VALUES (?,?,?,?,?)",
          genId("plf"), planId, "maxUsers", JSON.stringify(t.maxUsers), now);
        await run(db, "INSERT INTO plan_features (id, plan_id, feature_key, value_json, created_at) VALUES (?,?,?,?,?)",
          genId("plf"), planId, "maxStorageMb", JSON.stringify(t.maxStorageMb), now);
      }
    }
  }
  await run(db, "INSERT OR IGNORE INTO pricing_rules (id, kind, params_json, is_active, created_at) VALUES (?,?,?,1,?)",
    genId("prr"), "bundle_discount", JSON.stringify({ pct: 20, fromNthApp: 2 }), now);
  await run(db, "INSERT OR IGNORE INTO pricing_rules (id, kind, params_json, is_active, created_at) VALUES (?,?,?,1,?)",
    genId("prr"), "annual_bonus", JSON.stringify({ payMonths: 12, getMonths: 14 }), now);

  await writeAudit(db, { actor: userId, actor_role: "super_admin", action: "setup.bootstrap", meta: { apps: APPS.length } });
  return ok(c as never, { user_id: userId, apps: APPS.length, plans_per_app: PLAN_TIERS.length }, 201);
});

export default setup;
