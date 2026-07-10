#!/usr/bin/env node
/**
 * smoke-api.mjs — QA bảo mật + nghiệp vụ control plane (PHA 6, skill saas-platform).
 * Chạy với worker local: `npx wrangler dev --port 8799` (script TỰ spawn nếu chưa có BASE_URL).
 *
 * Phủ các bất biến RULE SẮT:
 *  - Webhook idempotent: bắn trùng event → KHÔNG nhân đôi payment (bất biến #2)
 *  - RBAC enforce SERVER: viewer bị 403 khi ghi (RULE O)
 *  - reason bắt buộc với action nguy hiểm
 *  - manual_hold: nhận tiền → needs_review, KHÔNG tự unsuspend (bất biến #8)
 *  - Terminate bị gate backup (bất biến #7)
 *  - /api/setup bắt buộc token; executor bắt buộc PROVISIONER_TOKEN
 *  - License Ed25519 ký được bằng LICENSE_PRIVATE_KEY (bất biến #3)
 *
 * Secrets khớp .dev.vars (dev-*). KHÔNG dùng cho môi trường thật.
 */
import { spawn, execSync } from "node:child_process";
import { createHmac, createPrivateKey, createPublicKey, pbkdf2Sync, randomBytes, verify as edVerify } from "node:crypto";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
function devVar(key) {
  const file = join(ROOT, ".dev.vars");
  if (!existsSync(file)) return undefined;
  const m = readFileSync(file, "utf8").match(new RegExp(`^${key}=(.+)$`, "m"));
  return m?.[1]?.trim();
}

const PORT = 8799;
const BASE = process.env.BASE_URL || `http://127.0.0.1:${PORT}`;
// Cho override qua env khi cần trỏ site khác; mặc định khớp .dev.vars (dev-*).
const SETUP_TOKEN = process.env.SMOKE_SETUP_TOKEN || "dev-setup-token";
const PAYOS_KEY = process.env.SMOKE_PAYOS_KEY || "dev-payos-checksum";
const PROVISIONER_TOKEN = process.env.SMOKE_PROVISIONER_TOKEN || "dev-provisioner-token";

let pass = 0, fail = 0;
const failures = [];
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; failures.push(name); console.log(`  ✗ ${name} ${detail}`); }
}

async function req(method, path, { body, token, headers = {} } = {}) {
  const h = { "Content-Type": "application/json", ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON */ }
  return { status: res.status, json };
}

/** Chữ ký webhook payOS: HMAC-SHA256 hex của "key=value&..." sort alphabet từ data. */
function payosSign(data) {
  const qs = Object.keys(data).sort().map((k) => {
    let v = data[k];
    if (v === null || v === undefined) v = "";
    return `${k}=${v}`;
  }).join("&");
  return createHmac("sha256", PAYOS_KEY).update(qs).digest("hex");
}

async function waitHealthy(tries = 60) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return true;
    } catch { /* chưa lên */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

async function main() {
  // Spawn wrangler dev nếu chưa có server (BASE_URL đặt sẵn thì dùng luôn).
  let dev = null;
  if (!process.env.BASE_URL) {
    console.log(`Khởi động wrangler dev :${PORT} (config STAGING — wrangler.toml prod có custom domain,`);
    console.log(`dev local sẽ giả lập hostname admin.gpcds.site và dính middleware 301 redirect)...`);
    // Local D1 của config staging (appweb-control-staging) — chạy đủ migrations (idempotent;
    // ALTER của 0004 fail khi chạy lại → nuốt lỗi).
    for (const f of ["0001_init.sql", "0002_signups.sql", "0003_catalog_public.sql", "0004_hub_sso.sql"]) {
      try {
        execSync(`npx wrangler d1 execute appweb-control-staging -c wrangler.staging.toml --local --file=./migrations/control/${f}`, { cwd: ROOT, stdio: "ignore" });
      } catch { /* đã áp trước đó */ }
    }
    dev = spawn("npx", ["wrangler", "dev", "-c", "wrangler.staging.toml", "--port", String(PORT)], {
      cwd: new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]):/, "$1:"),
      shell: true, stdio: "ignore", detached: false,
    });
  }
  try {
    if (!(await waitHealthy())) { console.error("Worker không lên được — dừng."); process.exit(1); }
    const uniq = Date.now().toString(36);

    console.log("\n— Setup & Auth —");
    const noToken = await req("POST", "/api/setup", { body: { email: "a@b.c", password: "x".repeat(12), name: "X" } });
    check("setup không token → 403", noToken.status === 403);
    const adminEmail = "admin@appweb.local";
    const adminPw = "SmokeAdmin#2026";
    const setup = await req("POST", "/api/setup", {
      body: { email: adminEmail, password: adminPw, name: "Smoke Admin" },
      headers: { "X-Setup-Token": SETUP_TOKEN },
    });
    check("setup có token → 201/409(đã setup)", setup.status === 201 || (setup.status === 409 && setup.json?.error?.code === "ALREADY_SETUP"));

    const badLogin = await req("POST", "/api/admin/auth/login", { body: { email: adminEmail, password: "sai-mat-khau-123" } });
    check("login sai mật khẩu → 401", badLogin.status === 401 && badLogin.json?.error?.code === "INVALID_CREDENTIALS");
    const login = await req("POST", "/api/admin/auth/login", { body: { email: adminEmail, password: adminPw } });
    check("login đúng → token + role super_admin", login.status === 200 && login.json?.data?.user?.role === "super_admin");
    const sa = login.json.data.token;

    console.log("\n— RBAC enforce SERVER —");
    const viewerEmail = `viewer-${uniq}@appweb.local`;
    const mkViewer = await req("POST", "/api/admin/users", { token: sa, body: { email: viewerEmail, name: "Viewer", role: "viewer", password: "ViewerPw#2026" } });
    check("tạo user viewer (super_admin) → 201", mkViewer.status === 201);
    const vLogin = await req("POST", "/api/admin/auth/login", { body: { email: viewerEmail, password: "ViewerPw#2026" } });
    const vt = vLogin.json?.data?.token;
    check("viewer login được", vLogin.status === 200 && !!vt);
    const vRead = await req("GET", "/api/admin/tenants", { token: vt });
    check("viewer GET tenants → 200", vRead.status === 200);
    const vWrite = await req("POST", "/api/admin/tenants", { token: vt, body: { code: `x-${uniq}`, name: "Hack" } });
    check("viewer POST tenants → 403 (chặn ở SERVER)", vWrite.status === 403);
    const vUser = await req("POST", "/api/admin/users", { token: vt, body: { email: "h@x.vn", name: "H", role: "super_admin", password: "HackerPw#2026" } });
    check("viewer tạo user → 403", vUser.status === 403);
    const lastSA = await req("PATCH", `/api/admin/users/${login.json.data.user.id}`, { token: sa, body: { is_active: 0 } });
    check("khóa super_admin cuối cùng → 409", lastSA.status === 409);

    console.log("\n— Bán mới (KeToan pilot) —");
    const t1 = await req("POST", "/api/admin/tenants", { token: sa, body: { code: `smoke-${uniq}`, name: `Khách Smoke ${uniq}`, contact_email: "kh@test.vn" } });
    check("tạo tenant → 201", t1.status === 201, JSON.stringify(t1.json));
    const tenantId = t1.json?.data?.item?.id;
    const noReason = await req("POST", `/api/admin/tenants/${tenantId}/suspend`, { token: sa, body: {} });
    check("suspend thiếu reason → 400 MISSING_REASON", noReason.status === 400 && noReason.json?.error?.code === "MISSING_REASON");

    const plans = await req("GET", "/api/admin/plans?app_key=ketoan", { token: sa });
    const planList = plans.json?.data?.items ?? plans.json?.data ?? [];
    const basic = (Array.isArray(planList) ? planList : []).find((p) => p.key === "basic" && p.app_key === "ketoan");
    check("có plan ketoan/basic 149k", !!basic && basic.price_month === 149000);

    const sale = await req("POST", "/api/admin/subscriptions", { token: sa, body: { tenant_id: tenantId, app_key: "ketoan", plan_id: basic?.id, billing_period: "year" } });
    check("bán mới → 200/201", sale.status === 200 || sale.status === 201, JSON.stringify(sale.json?.error ?? ""));
    const invs = await req("GET", `/api/admin/invoices?tenant_id=${tenantId}`, { token: sa });
    const invList = invs.json?.data?.items ?? [];
    const inv1 = invList[0];
    check("invoice issued + có mã CK AW…", !!inv1 && inv1.status === "issued" && /^AW\d+$/.test(inv1.payment_ref_code), JSON.stringify(invList).slice(0, 200));
    check("giá năm = 12 tháng × 149k", !!inv1 && inv1.amount === 149000 * 12, `amount=${inv1?.amount}`);

    console.log("\n— Webhook payOS idempotent (bất biến #2) —");
    const orderCode = Number(inv1.payment_ref_code.slice(2));
    const data1 = { orderCode, amount: inv1.amount, description: inv1.payment_ref_code, reference: `FT${uniq}A`, transactionDateTime: new Date().toISOString() };
    const wh1 = await req("POST", "/api/webhooks/payos", { body: { code: "00", desc: "success", success: true, data: data1, signature: payosSign(data1) } });
    check("webhook hợp lệ → 200", wh1.status === 200, JSON.stringify(wh1.json));
    const invAfter = await req("GET", `/api/admin/invoices/${inv1.id}`, { token: sa });
    const invPaid = invAfter.json?.data?.item;
    check("invoice → paid", invPaid?.status === "paid");
    const tAfter = await req("GET", `/api/admin/tenants/${tenantId}`, { token: sa });
    const tenantAfter = tAfter.json?.data?.item;
    check("tenant → active sau thanh toán", tenantAfter?.status === "active", `status=${tenantAfter?.status}`);

    const whDup = await req("POST", "/api/webhooks/payos", { body: { code: "00", desc: "success", success: true, data: data1, signature: payosSign(data1) } });
    check("webhook TRÙNG event → 200 (không lỗi)", whDup.status === 200);
    const pays = await req("GET", `/api/admin/payments?invoice_id=${inv1.id}`, { token: sa });
    const payList = (pays.json?.data?.items ?? []).filter((p) => p.invoice_id === inv1.id && p.status === "succeeded");
    check("KHÔNG nhân đôi payment (vẫn 1)", payList.length === 1, `count=${payList.length}`);

    const badSig = await req("POST", "/api/webhooks/payos", { body: { code: "00", success: true, data: { ...data1, reference: `FT${uniq}B` }, signature: "0".repeat(64) } });
    check("webhook sai chữ ký → 401", badSig.status === 401);

    console.log("\n— Lệch tiền & manual_hold (bất biến #8) —");
    const t2 = await req("POST", "/api/admin/tenants", { token: sa, body: { code: `smoke2-${uniq}`, name: "Khách Hold" } });
    const tenant2 = t2.json?.data?.item?.id;
    await req("POST", "/api/admin/subscriptions", { token: sa, body: { tenant_id: tenant2, app_key: "ketoan", plan_id: basic?.id, billing_period: "month" } });
    const invs2 = await req("GET", `/api/admin/invoices?tenant_id=${tenant2}`, { token: sa });
    const inv2 = (invs2.json?.data?.items ?? [])[0];
    const oc2 = Number(inv2.payment_ref_code.slice(2));

    const wrongAmt = { orderCode: oc2, amount: inv2.amount - 50000, description: inv2.payment_ref_code, reference: `FT${uniq}C`, transactionDateTime: new Date().toISOString() };
    const whWrong = await req("POST", "/api/webhooks/payos", { body: { code: "00", success: true, data: wrongAmt, signature: payosSign(wrongAmt) } });
    check("webhook LỆCH TIỀN → 200 nhưng KHÔNG credit", whWrong.status === 200);
    const inv2After = await req("GET", `/api/admin/invoices/${inv2.id}`, { token: sa });
    check("invoice vẫn issued (không paid)", inv2After.json?.data?.item?.status === "issued");
    const reviewQ = await req("GET", "/api/admin/payments?needs_review=1", { token: sa });
    check("payment lệch vào hàng đợi đối soát", (reviewQ.json?.data?.items ?? []).some((p) => p.gateway_ref === `FT${uniq}C` || p.amount === inv2.amount - 50000));

    const hold = await req("POST", `/api/admin/tenants/${tenant2}/hold`, { token: sa, body: { reason: "Smoke test manual hold" } });
    check("đặt manual_hold (có reason) → 200", hold.status === 200, JSON.stringify(hold.json?.error ?? ""));
    const okAmt = { orderCode: oc2, amount: inv2.amount, description: inv2.payment_ref_code, reference: `FT${uniq}D`, transactionDateTime: new Date().toISOString() };
    await req("POST", "/api/webhooks/payos", { body: { code: "00", success: true, data: okAmt, signature: payosSign(okAmt) } });
    const t2After = await req("GET", `/api/admin/tenants/${tenant2}`, { token: sa });
    const t2Status = t2After.json?.data?.item?.status;
    check("manual_hold nhận tiền → VẪN manual_hold (không tự mở)", t2Status === "manual_hold", `status=${t2Status}`);
    const reviewQ2 = await req("GET", "/api/admin/payments?needs_review=1", { token: sa });
    check("tiền vào hold nằm ở needs_review", (reviewQ2.json?.data?.items ?? []).some((p) => p.gateway_ref === `FT${uniq}D`));

    console.log("\n— Terminate gate + executor + license —");
    const term = await req("POST", `/api/admin/tenants/${tenant2}/terminate`, { token: sa, body: { reason: "Smoke terminate" } });
    check("terminate bị gate (backup/countdown/hold)", term.status >= 400 && ["TERMINATE_NEEDS_BACKUP", "TERMINATE_TOO_EARLY", "INVALID_TRANSITION", "TERMINATE_DATA_PERMANENT"].includes(term.json?.error?.code), `code=${term.json?.error?.code}`);

    const exNo = await req("GET", "/api/admin/jobs/executor/next", {});
    check("executor không token → 403", exNo.status === 403);
    const exYes = await req("GET", "/api/admin/jobs/executor/next", { headers: { "x-provisioner-token": PROVISIONER_TOKEN } });
    check("executor đúng token → 200", exYes.status === 200, `status=${exYes.status}`);

    const subs1 = await req("GET", `/api/admin/subscriptions?tenant_id=${tenantId}`, { token: sa });
    const sub1 = (subs1.json?.data?.items ?? [])[0];
    const resign = await req("POST", `/api/admin/licenses/${sub1?.id}/resign`, { token: sa });
    check("ký license Ed25519 (applied=false vì tenant chưa chạy)", resign.status === 200 && resign.json?.data?.applied === false, JSON.stringify(resign.json?.error ?? ""));

    const audit = await req("GET", "/api/admin/audit?action=tenant.", { token: sa });
    check("audit log có vết tenant.*", (audit.json?.data?.items ?? []).length > 0);

    // -----------------------------------------------------------------------
    // Hub cổng ứng dụng + SSO (BRD_HUB_SSO §6): ma trận quyền owner/member +
    // ticket Ed25519 đúng khuôn. Seed owner + instance thẳng vào D1 local
    // (portal user chưa có API tạo — giống cách seed thật ở provisioning).
    // -----------------------------------------------------------------------
    console.log("\n— Hub + SSO —");
    const pepper = devVar("PASSWORD_SALT") ?? "dev-pepper";
    const ownerEmail = `owner-${uniq}@smoke.vn`;
    const ownerPw = "OwnerSmoke#2026";
    const salt = randomBytes(16);
    const pwHash = `pbkdf2$100000$${salt.toString("base64")}$${pbkdf2Sync(ownerPw + pepper, salt, 100000, 32, "sha256").toString("base64")}`;
    const nowIso = new Date().toISOString();
    const instId = `ins_smk${uniq}`;
    const seedSql = [
      `INSERT INTO portal_users (id, tenant_id, email, name, password_hash, is_owner, must_change_password, is_active, created_at, updated_at) VALUES ('pou_smk${uniq}', '${tenantId}', '${ownerEmail}', 'Owner Smoke', '${pwHash}', 1, 0, 1, '${nowIso}', '${nowIso}');`,
      `INSERT INTO app_instances (id, tenant_id, app_key, runtime_kind, deploy_status, base_url, created_at, updated_at) VALUES ('${instId}', '${tenantId}', 'ketoan-smk', 'legacy_worker', 'healthy', 'https://smoke-app.example.com', '${nowIso}', '${nowIso}');`,
    ].join("\n");
    const seedFile = join(ROOT, "scripts", ".smoke-hub-seed.sql");
    writeFileSync(seedFile, seedSql);
    try {
      execSync("npx wrangler d1 execute appweb-control-staging -c wrangler.staging.toml --local --file=./scripts/.smoke-hub-seed.sql", { cwd: ROOT, stdio: "ignore" });
    } finally {
      unlinkSync(seedFile);
    }

    const oLogin = await req("POST", "/api/portal/auth/login", { body: { email: ownerEmail, password: ownerPw } });
    check("owner login portal → 200 + is_owner", oLogin.status === 200 && oLogin.json?.data?.user?.is_owner === 1, `status=${oLogin.status}`);
    const ot = oLogin.json?.data?.token;

    const oDesk = await req("GET", "/api/portal/desk", { token: ot });
    const oTile = (oDesk.json?.data?.items ?? []).find((i) => i.id === instId);
    check("desk owner thấy app (access admin)", !!oTile && oTile.access_level === "admin");

    const oLaunch = await req("POST", "/api/portal/sso/launch", { token: ot, body: { app_instance_id: instId } });
    const launchUrl = oLaunch.json?.data?.launch_url ?? "";
    check("owner launch → 200 + #ticket=", oLaunch.status === 200 && launchUrl.includes("/sso#ticket="), `status=${oLaunch.status}`);

    // Verify ticket đúng khuôn + đúng chữ ký (public key suy từ SSO_PRIVATE_KEY dev).
    let ticketOk = false, ticketPayload = null;
    try {
      const ticket = launchUrl.split("#ticket=")[1];
      const [pB64, sB64] = ticket.split(".");
      const payloadBytes = Buffer.from(pB64, "base64url");
      ticketPayload = JSON.parse(payloadBytes.toString("utf8"));
      const ssoPriv = createPrivateKey({ key: Buffer.from(devVar("SSO_PRIVATE_KEY"), "base64"), format: "der", type: "pkcs8" });
      ticketOk = edVerify(null, payloadBytes, createPublicKey(ssoPriv), Buffer.from(sB64, "base64url"));
    } catch { ticketOk = false; }
    check("ticket chữ ký Ed25519 hợp lệ", ticketOk);
    check(
      "ticket payload đúng (aud/email/TTL 120s/admin)",
      ticketPayload?.aud === `ketoan-smk:smoke-${uniq}` && ticketPayload?.email === ownerEmail
        && ticketPayload?.exp - ticketPayload?.iat === 120 && ticketPayload?.accessLevel === "admin" && ticketPayload?.iss === "kairo-platform",
      JSON.stringify({ aud: ticketPayload?.aud, lvl: ticketPayload?.accessLevel }),
    );

    const invite = await req("POST", "/api/portal/members", { token: ot, body: { email: `nv-${uniq}@smoke.vn`, name: "NV Smoke" } });
    check("owner mời member → 201 + mật khẩu tạm", invite.status === 201 && typeof invite.json?.data?.temp_password === "string");
    const memberId = invite.json?.data?.id;
    const mLogin = await req("POST", "/api/portal/auth/login", { body: { email: `nv-${uniq}@smoke.vn`, password: invite.json?.data?.temp_password } });
    check("member login bằng mật khẩu tạm → 200", mLogin.status === 200, `status=${mLogin.status}`);
    const mt = mLogin.json?.data?.token;

    const mDesk0 = await req("GET", "/api/portal/desk", { token: mt });
    check("desk member CHƯA cấp → rỗng", mDesk0.status === 200 && (mDesk0.json?.data?.items ?? []).length === 0);
    const mLaunch0 = await req("POST", "/api/portal/sso/launch", { token: mt, body: { app_instance_id: instId } });
    check("member launch chưa cấp → 403", mLaunch0.status === 403);
    const mMembers = await req("GET", "/api/portal/members", { token: mt });
    check("member gọi API quản nhân viên → 403 (requireOwner)", mMembers.status === 403);
    const mOverview = await req("GET", "/api/portal/overview", { token: mt });
    const mInvoices = await req("GET", "/api/portal/invoices", { token: mt });
    check("member xem overview/hóa đơn → 403 (owner-only)", mOverview.status === 403 && mInvoices.status === 403);

    const g1 = await req("POST", `/api/portal/members/${memberId}/grants`, { token: ot, body: { app_instance_id: instId, access_level: "member" } });
    check("owner cấp app → 201", g1.status === 201, `status=${g1.status}`);
    const g2 = await req("POST", `/api/portal/members/${memberId}/grants`, { token: ot, body: { app_instance_id: instId, access_level: "admin" } });
    check("cấp trùng → 409 GRANT_EXISTS", g2.status === 409 && g2.json?.error?.code === "GRANT_EXISTS");

    const mDesk1 = await req("GET", "/api/portal/desk", { token: mt });
    const mTile = (mDesk1.json?.data?.items ?? []).find((i) => i.id === instId);
    check("desk member sau cấp → thấy app (member)", !!mTile && mTile.access_level === "member");
    const mLaunch1 = await req("POST", "/api/portal/sso/launch", { token: mt, body: { app_instance_id: instId } });
    let mLvl = null;
    try {
      mLvl = JSON.parse(Buffer.from(mLaunch1.json?.data?.launch_url.split("#ticket=")[1].split(".")[0], "base64url").toString("utf8")).accessLevel;
    } catch { /* fail bên dưới */ }
    check("member launch → 200 + ticket accessLevel=member", mLaunch1.status === 200 && mLvl === "member");

    const grantId = g1.json?.data?.id;
    const rv = await req("POST", `/api/portal/members/${memberId}/grants/${grantId}/revoke`, { token: ot, body: { reason: "Smoke thu hồi" } });
    const mLaunch2 = await req("POST", "/api/portal/sso/launch", { token: mt, body: { app_instance_id: instId } });
    check("thu hồi grant → member launch 403", rv.status === 200 && mLaunch2.status === 403);

    const lk = await req("POST", `/api/portal/members/${memberId}/lock`, { token: ot, body: { reason: "Smoke khóa" } });
    const mDesk2 = await req("GET", "/api/portal/desk", { token: mt });
    check("khóa member → phiên chết ngay (401)", lk.status === 200 && mDesk2.status === 401);

    const hubUsers = await req("GET", `/api/admin/tenants/${tenantId}/hub-users`, { token: sa });
    check(
      "admin xem hub-users (read-only) → users+grants",
      hubUsers.status === 200 && (hubUsers.json?.data?.users ?? []).length >= 2 && (hubUsers.json?.data?.grants ?? []).length >= 1,
    );

    console.log(`\nKẾT QUẢ: ${pass} PASS / ${fail} FAIL`);
    if (fail) { console.log("Fail:", failures.join(" | ")); process.exitCode = 1; }
  } finally {
    if (dev) {
      // Diệt cả cây tiến trình wrangler (Windows: taskkill theo PID cha).
      try { process.platform === "win32" ? spawn("taskkill", ["/pid", String(dev.pid), "/T", "/F"], { shell: true }) : dev.kill("SIGTERM"); } catch { /* ignore */ }
    }
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
