import { Hono } from "hono";
import type { AppEnv, Env } from "./types";
import { fromError, ok } from "./lib/respond";
import { runDailyCron } from "./lib/cron";

import authRoutes from "./routes/auth";
import usersRoutes from "./routes/users";
import setupRoutes from "./routes/setup";
import tenantRoutes from "./routes/tenants";
import catalogRoutes from "./routes/catalog";
import subscriptionRoutes from "./routes/subscriptions";
import invoiceRoutes from "./routes/invoices";
import paymentRoutes from "./routes/payments";
import webhookRoutes from "./routes/webhooks";
import dunningRoutes from "./routes/dunning";
import jobRoutes from "./routes/jobs";
import opsRoutes from "./routes/ops";
import ticketRoutes from "./routes/tickets";
import auditRoutes from "./routes/audit";
import portalRoutes from "./routes/portal";
import { publicRoutes, adminSignupRoutes } from "./routes/public";

/**
 * PlatformAdmin — control plane AppWeb (admin.gpcds.site) + Customer Portal (id.gpcds.site).
 * RULE SẮT: RBAC enforce SERVER từng route · audit action nguy hiểm · webhook idempotent ·
 * license Ed25519 · HMAC outbound. Xem docs/BRD.md + docs/TECHNICAL_DESIGN.md.
 */
const app = new Hono<AppEnv>();

app.onError((e, c) => fromError(c as never, e));

// admin.gpcds.site đã dời về admin.kairo.vn (đồng bộ brand Kairo) — 301 toàn bộ.
// Host cổng khách (id.*): vào gốc "/" → /portal (SPA hub nằm dưới path /portal).
const PORTAL_HOSTS = new Set(["id.kairo.vn", "id.gpcds.site"]);
app.use("*", async (c, next) => {
  const url = new URL(c.req.url);
  if (url.hostname === "admin.gpcds.site") {
    url.hostname = "admin.kairo.vn";
    return c.redirect(url.toString(), 301);
  }
  if (PORTAL_HOSTS.has(url.hostname) && url.pathname === "/") {
    url.pathname = "/portal";
    return c.redirect(url.toString(), 302);
  }
  return next();
});

app.get("/api/health", async (c) => {
  let controlDb = "ok";
  try {
    await c.env.CONTROL_DB.prepare("SELECT 1").first();
  } catch {
    controlDb = "error";
  }
  let r2 = "ok";
  try {
    await c.env.FILES.head("__healthcheck__");
  } catch {
    r2 = "error";
  }
  return ok(c as never, { version: c.env.APP_VERSION ?? "dev", control_db: controlDb, r2 });
});

// Bootstrap 1 lần (SETUP_TOKEN bắt buộc ở prod) — tạo super_admin đầu + seed catalog/plans.
app.route("/api/setup", setupRoutes);

// PlatformAdmin API — adminAuth + requireRole áp TRONG từng module.
// ⚠️ THỨ TỰ MOUNT QUAN TRỌNG: jobRoutes (có /executor/* auth bằng PROVISIONER_TOKEN) PHẢI
// đứng TRƯỚC opsRoutes (ops.use("*", adminAuth) mount gốc /api/admin) — đảo thứ tự sẽ làm
// adminAuth chặn executor. catalogRoutes scope auth theo prefix nên an toàn.
app.route("/api/admin/auth", authRoutes);
app.route("/api/admin/users", usersRoutes);
app.route("/api/admin/tenants", tenantRoutes);
app.route("/api/admin", catalogRoutes); // /app-catalog, /plans, /pricing-rules
app.route("/api/admin/subscriptions", subscriptionRoutes);
app.route("/api/admin/invoices", invoiceRoutes);
app.route("/api/admin/payments", paymentRoutes);
app.route("/api/admin/dunning", dunningRoutes);
app.route("/api/admin/jobs", jobRoutes);
app.route("/api/admin", opsRoutes); // /usage, /instances/…, /backups, /licenses/… (SAU jobs!)
app.route("/api/admin/tickets", ticketRoutes);
app.route("/api/admin/audit", auditRoutes);

app.route("/api/admin/signups", adminSignupRoutes);

// Đăng ký từ landing công khai — endpoint public DUY NHẤT (honeypot + rate-limit trong route).
app.route("/api/public", publicRoutes);

// Customer Portal API — portalAuth, scope cứng tenant_id.
app.route("/api/portal", portalRoutes);

// Webhook thanh toán — verify chữ ký provider + idempotent (INSERT event_id UNIQUE ĐẦU TIÊN).
app.route("/api/webhooks", webhookRoutes);

export default {
  fetch: app.fetch,
  /** Cron 2 lượt/ngày (07:00 & 14:00 VN): invoice gia hạn + dunning + lifecycle + backup queue + health. */
  async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(runDailyCron(env));
  },
};
