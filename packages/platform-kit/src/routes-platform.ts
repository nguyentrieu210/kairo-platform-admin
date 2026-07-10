/**
 * routes-platform.ts — router Hono mẫu `/api/platform/*` cho TENANT APP.
 *
 * 7 endpoint chuẩn RULE C (SAAS_PLATFORM_OPERATIONS §6): health / license / version /
 * apply-license / reset-password / maintenance-mode (usage app tự bổ sung theo nghiệp vụ).
 * TẤT CẢ nằm sau verifyPlatformHmac — chỉ control plane (giữ secret transport) gọi được.
 *
 * Cách nhúng (xem README.md):
 *   app.route("/api/platform", createPlatformRoutes({ getDb, getSecrets, publicKeyB64, version }));
 *
 * BẤT BIẾN: reset-token là SECRET — chỉ lưu HASH, không trả trong response, không log (RULE L).
 */
import { Hono } from "hono";
import { verifyPlatformHmac, type PlatformSecrets } from "./verify-hmac";
import { verifyLicenseToken, type LicensePayload } from "./verify-license";

export type PlatformRoutesOptions = {
  /** D1 chứa các bảng của kit (seen_nonces, platform_license, reset_tokens — migrations/kit.sql). */
  getDb: (env: any) => D1Database;
  /** Secret transport HMAC per-tenant (Worker Secrets PLATFORM_HMAC_SECRET_CURRENT/_PREVIOUS). */
  getSecrets: (env: any) => PlatformSecrets;
  /** Public key Ed25519 (SPKI base64) nhúng cứng — để verify license TRƯỚC khi lưu. */
  publicKeyB64: string;
  /** Version app (hiện ở /health + /version) — nên lấy từ hằng build. */
  version?: string;
  /**
   * Hook gửi email reset mật khẩu — app tự nối vào hệ email của mình.
   * Nhận token THÔ (đi thẳng vào email owner, KHÔNG qua control plane — RULE L).
   */
  sendResetEmail?: (args: { email: string; resetToken: string; expiresAt: string }) => Promise<void>;
  /**
   * Khóa/mở user theo email (hub "khóa lan truyền" — TECHNICAL_DESIGN_HUB_SSO):
   * app tự cài (update status + thu hồi sessions khi khóa). Trả false nếu không có user.
   */
  setUserLock?: (env: any, args: { email: string; locked: boolean }) => Promise<boolean>;
};

const enc = new TextEncoder();

function randomHex(bytes: number): string {
  const v = crypto.getRandomValues(new Uint8Array(bytes));
  let s = "";
  for (const b of v) s += b.toString(16).padStart(2, "0");
  return s;
}

async function sha256Hex(data: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(data));
  let s = "";
  for (const b of new Uint8Array(digest)) s += b.toString(16).padStart(2, "0");
  return s;
}

/** Tạo router /api/platform — mount vào app Hono của tenant. */
export function createPlatformRoutes(opts: PlatformRoutesOptions): Hono {
  const app = new Hono();
  const version = opts.version ?? "0.0.0";

  // Mọi endpoint bên dưới đều yêu cầu HMAC hợp lệ (thứ tự verify cứng — xem verify-hmac.ts).
  app.use("*", verifyPlatformHmac(opts.getDb, opts.getSecrets));

  // ---- GET /health — control plane cron health-check (B2 bước 6) ----
  app.get("/health", async (c) => {
    let dbOk = false;
    try {
      await opts.getDb(c.env).prepare("SELECT 1").first();
      dbOk = true;
    } catch {
      dbOk = false;
    }
    return c.json({ ok: dbOk, version, db: dbOk ? "ok" : "error" }, dbOk ? 200 : 500);
  });

  // ---- GET /license — trả PAYLOAD license hiện tại (KHÔNG trả token/secret) ----
  app.get("/license", async (c) => {
    const row = await opts
      .getDb(c.env)
      .prepare("SELECT payload_json, applied_at, maintenance FROM platform_license WHERE id = 1")
      .first<{ payload_json: string | null; applied_at: string | null; maintenance: number }>();
    let payload: LicensePayload | null = null;
    try {
      payload = row?.payload_json ? (JSON.parse(row.payload_json) as LicensePayload) : null;
    } catch {
      payload = null;
    }
    return c.json({ license: payload, appliedAt: row?.applied_at ?? null, maintenance: !!row?.maintenance });
  });

  // ---- GET /version ----
  app.get("/version", (c) => c.json({ version }));

  // ---- POST /apply-license {license} — verify chữ ký Ed25519 rồi LƯU (provision bước 6 / B1 bước 8b) ----
  app.post("/apply-license", async (c) => {
    let body: { license?: string };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "BAD_REQUEST", message: "Body không hợp lệ." }, 400);
    }
    const token = typeof body?.license === "string" ? body.license : "";
    if (!token) return c.json({ error: "BAD_REQUEST", message: "Thiếu trường license." }, 400);

    // Verify bằng PUBLIC key trước khi lưu — tenant không bao giờ nhận license giả/hết hạn.
    const result = await verifyLicenseToken(opts.publicKeyB64, token);
    if (!result.ok) {
      return c.json({ error: "LICENSE_INVALID", message: "Giấy phép không hợp lệ hoặc đã hết hạn." }, 400);
    }

    const nowIso = new Date().toISOString();
    // UPSERT dòng đơn id=1 — giữ nguyên cờ maintenance đang có.
    await opts
      .getDb(c.env)
      .prepare(
        `INSERT INTO platform_license (id, token, payload_json, applied_at) VALUES (1, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET token = excluded.token, payload_json = excluded.payload_json, applied_at = excluded.applied_at`,
      )
      .bind(token, JSON.stringify(result.payload), nowIso)
      .run();

    return c.json({ applied: true });
  });

  // ---- POST /reset-password {email} — RULE L: token 1 lần TTL 45', chỉ lưu HASH, KHÔNG trả token ----
  app.post("/reset-password", async (c) => {
    let body: { email?: string };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "BAD_REQUEST", message: "Body không hợp lệ." }, 400);
    }
    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    if (!email) return c.json({ error: "BAD_REQUEST", message: "Thiếu trường email." }, 400);

    const db = opts.getDb(c.env);
    const resetToken = randomHex(32); // 32 byte hex — SECRET, sống duy nhất trong email owner
    const tokenHash = await sha256Hex(resetToken); // DB chỉ giữ hash
    const nowIso = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 45 * 60 * 1000).toISOString(); // TTL 45 phút

    // Mỗi lần reset mới VÔ HIỆU mọi token chưa dùng của email đó (§7).
    await db.prepare("UPDATE reset_tokens SET used = 1 WHERE email = ? AND used = 0").bind(email).run();
    await db
      .prepare("INSERT INTO reset_tokens (id, email, token_hash, expires_at, used, created_at) VALUES (?, ?, ?, ?, 0, ?)")
      .bind(randomHex(16), email, tokenHash, expiresAt, nowIso)
      .run();

    // Gửi email cho owner — token thô đi THẲNG vào email, không qua response/log.
    if (opts.sendResetEmail) {
      await opts.sendResetEmail({ email, resetToken, expiresAt });
    }
    // TODO: khi app chưa nối hook sendResetEmail, việc gửi email phải được bổ sung
    // trước khi dùng thật — TUYỆT ĐỐI không "tạm log token ra console" để lấy tay.

    return c.json({ sent: true }); // chỉ flag — KHÔNG BAO GIỜ trả resetToken (RULE L / Bất biến #5)
  });

  // ---- POST /lock-user {email, locked} — hub khóa/mở nhân viên LAN TRUYỀN vào app ----
  // Sau verifyPlatformHmac (chỉ control plane gọi được). App chưa cài hook → 501.
  app.post("/lock-user", async (c) => {
    let body: { email?: string; locked?: boolean };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "BAD_REQUEST", message: "Body không hợp lệ." }, 400);
    }
    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    if (!email || typeof body?.locked !== "boolean") {
      return c.json({ error: "BAD_REQUEST", message: "Thiếu email hoặc locked." }, 400);
    }
    if (!opts.setUserLock) {
      return c.json({ error: "NOT_SUPPORTED", message: "App chưa hỗ trợ khóa lan truyền." }, 501);
    }
    const done = await opts.setUserLock(c.env, { email, locked: body.locked });
    return c.json({ done });
  });

  // ---- POST /maintenance-mode {on} — bật/tắt cờ bảo trì (lưu ở platform_license.maintenance) ----
  app.post("/maintenance-mode", async (c) => {
    let body: { on?: boolean };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "BAD_REQUEST", message: "Body không hợp lệ." }, 400);
    }
    if (typeof body?.on !== "boolean") {
      return c.json({ error: "BAD_REQUEST", message: "Trường on phải là boolean." }, 400);
    }
    await opts
      .getDb(c.env)
      .prepare(
        `INSERT INTO platform_license (id, maintenance) VALUES (1, ?)
         ON CONFLICT(id) DO UPDATE SET maintenance = excluded.maintenance`,
      )
      .bind(body.on ? 1 : 0)
      .run();
    return c.json({ ok: true, maintenance: body.on });
  });

  return app;
}

/**
 * Helper cho app: consume reset-token NGUYÊN TỬ (§7 — UPDATE ... WHERE used=0, chỉ tiến hành
 * khi rowcount=1; chống 2 request cùng dùng 1 link). Trả về email nếu token hợp lệ, null nếu không.
 */
export async function consumeResetToken(db: D1Database, rawToken: string): Promise<string | null> {
  const tokenHash = await sha256Hex(rawToken);
  const nowIso = new Date().toISOString();
  const res = await db
    .prepare("UPDATE reset_tokens SET used = 1 WHERE token_hash = ? AND used = 0 AND expires_at > ?")
    .bind(tokenHash, nowIso)
    .run();
  if ((res.meta?.changes ?? 0) !== 1) return null; // đã dùng / hết hạn / không tồn tại
  const row = await db.prepare("SELECT email FROM reset_tokens WHERE token_hash = ?").bind(tokenHash).first<{ email: string }>();
  return row?.email ?? null;
}
