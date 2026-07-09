#!/usr/bin/env node
/**
 * provision.mjs — EXECUTOR provisioning chạy NGOÀI Worker (máy quản trị / CI).
 *
 * RULE I / Bất biến #10: token Cloudflare account-level KHÔNG BAO GIỜ nằm trong Worker
 * phục vụ khách — script này cầm token, đọc job từ control plane, thực thi qua
 * Cloudflare REST API rồi báo tiến độ về (TECHNICAL_DESIGN §B3).
 *
 * Env cần (process.env hoặc file `.provisioner.env` cạnh script — KHÔNG COMMIT,
 * đã chặn trong .gitignore):
 *   CLOUDFLARE_API_TOKEN   token account-level (D1 edit + Workers Scripts edit)
 *   CLOUDFLARE_ACCOUNT_ID  account id
 *   PLATFORM_URL           https://admin.gpcds.site
 *   PROVISIONER_TOKEN      secret riêng để gọi /api/admin/jobs/executor/* (không phải session)
 * Tùy chọn:
 *   DISPATCH_NAMESPACE     mặc định appweb-tenants
 *   BASE_DOMAIN            mặc định gpcds.site
 *
 * Chạy:  node scripts/provision.mjs        (xử lý lần lượt job chờ, hết job thì thoát)
 *
 * BẤT BIẾN log: KHÔNG in HMAC secret ra console — chỉ in "(đã sinh, gửi control plane)".
 */

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CF_API = "https://api.cloudflare.com/client/v4";

// ============================ Cấu hình ============================

/** Đọc file .provisioner.env (KEY=VALUE, dòng # là comment) — không ghi đè env đã có. */
function loadEnvFile() {
  const file = path.join(__dirname, ".provisioner.env");
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim();
    if (!(key in process.env)) process.env[key] = value;
  }
}
loadEnvFile();

const CFG = {
  apiToken: process.env.CLOUDFLARE_API_TOKEN,
  accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
  platformUrl: (process.env.PLATFORM_URL || "").replace(/\/+$/, ""),
  provisionerToken: process.env.PROVISIONER_TOKEN,
  namespace: process.env.DISPATCH_NAMESPACE || "appweb-tenants",
  baseDomain: process.env.BASE_DOMAIN || "gpcds.site",
};

const missing = [
  ["CLOUDFLARE_API_TOKEN", CFG.apiToken],
  ["CLOUDFLARE_ACCOUNT_ID", CFG.accountId],
  ["PLATFORM_URL", CFG.platformUrl],
  ["PROVISIONER_TOKEN", CFG.provisionerToken],
]
  .filter(([, v]) => !v)
  .map(([k]) => k);
if (missing.length) {
  console.error(`✗ Thiếu biến môi trường: ${missing.join(", ")} (đặt trong env hoặc scripts/.provisioner.env — file này KHÔNG commit).`);
  process.exit(1);
}

// ============================ HTTP helpers ============================

/** Gọi Cloudflare REST API — ném Error kèm mã lỗi CF khi success=false. */
async function cf(method, apiPath, body) {
  const headers = { Authorization: `Bearer ${CFG.apiToken}` };
  let payload;
  if (body instanceof FormData) {
    payload = body; // multipart — fetch tự đặt boundary
  } else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${CF_API}${apiPath}`, { method, headers, body: payload });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* body không phải JSON */
  }
  if (!res.ok || (data && data.success === false)) {
    const errs = (data?.errors || []).map((e) => `${e.code}: ${e.message}`).join("; ");
    throw new Error(`Cloudflare API ${method} ${apiPath} → HTTP ${res.status}${errs ? ` (${errs})` : ""}`);
  }
  return data?.result ?? data;
}

/** Gọi control plane (PlatformAdmin) với PROVISIONER_TOKEN. */
async function platform(method, p, body) {
  const res = await fetch(`${CFG.platformUrl}${p}`, {
    method,
    headers: {
      "x-provisioner-token": CFG.provisionerToken,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* 204 hoặc body rỗng */
  }
  if (!res.ok && res.status !== 204) {
    throw new Error(`Control plane ${method} ${p} → HTTP ${res.status}${data?.message ? ` (${data.message})` : ""}`);
  }
  return { status: res.status, data };
}

/** Báo tiến độ 1 bước về control plane — lỗi report không làm gãy job (chỉ warn). */
async function report(jobId, step, status, data) {
  try {
    await platform("POST", `/api/admin/jobs/executor/${jobId}/report`, { step, status, ...(data !== undefined ? { data } : {}) });
  } catch (err) {
    console.warn(`  ⚠ Không báo được tiến độ bước "${step}": ${err.message}`);
  }
}

async function finish(jobId, status, error) {
  try {
    await platform("POST", `/api/admin/jobs/executor/${jobId}/finish`, { status, ...(error ? { error } : {}) });
  } catch (err) {
    console.warn(`  ⚠ Không báo được finish job: ${err.message}`);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ============================ Cloudflare D1 / Workers ============================

/** Tìm D1 theo tên chính xác (để idempotent: retry job tái dùng DB đã tạo — B3 bước 1). */
async function findD1ByName(name) {
  const list = await cf("GET", `/accounts/${CFG.accountId}/d1/database?name=${encodeURIComponent(name)}&per_page=100`);
  const arr = Array.isArray(list) ? list : [];
  return arr.find((d) => d.name === name) ?? null;
}

async function createD1(name) {
  const result = await cf("POST", `/accounts/${CFG.accountId}/d1/database`, { name });
  return result; // { uuid, name, ... }
}

async function deleteD1(uuid) {
  await cf("DELETE", `/accounts/${CFG.accountId}/d1/database/${uuid}`);
}

async function d1Query(uuid, sql) {
  await cf("POST", `/accounts/${CFG.accountId}/d1/database/${uuid}/query`, { sql });
}

/**
 * Tách file SQL thành từng câu theo ';' — ĐƠN GIẢN, đủ cho migrations chuẩn AppWeb.
 * TODO cải tiến: parser thật (hiện KHÔNG xử lý ';' bên trong string literal / trigger
 * BEGIN...END — migrations có trigger thì gộp tay hoặc nâng cấp hàm này).
 */
function splitSqlStatements(sqlText) {
  const noComments = sqlText
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
  return noComments
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** Chạy toàn bộ file .sql trong 1 thư mục (sort theo tên) vào 1 D1. */
async function runMigrationsDir(uuid, dir, label) {
  if (!existsSync(dir)) {
    console.log(`  · Bỏ qua migrations ${label}: thư mục không tồn tại (${dir})`);
    return 0;
  }
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  let total = 0;
  for (const file of files) {
    const statements = splitSqlStatements(readFileSync(path.join(dir, file), "utf8"));
    for (const stmt of statements) {
      await d1Query(uuid, stmt);
      total++;
    }
    console.log(`  · ${label}: đã chạy ${file} (${statements.length} câu)`);
  }
  return total;
}

/** Upload user Worker vào dispatch namespace (multipart metadata + module ESM). */
async function uploadTenantScript(scriptName, { distFile, bindings, tags, compatibilityDate }) {
  const content = readFileSync(distFile);
  const metadata = {
    main_module: "worker.js",
    compatibility_date: compatibilityDate || "2026-07-01",
    bindings,
    // script tags (≤8) để lọc/quản trong namespace: tenant, app, plan (A2)
    tags: (tags || []).filter(Boolean).slice(0, 8),
  };
  const fd = new FormData();
  fd.append("metadata", JSON.stringify(metadata));
  fd.append("worker.js", new Blob([content], { type: "application/javascript+module" }), "worker.js");
  await cf(
    "PUT",
    `/accounts/${CFG.accountId}/workers/dispatch/namespaces/${CFG.namespace}/scripts/${scriptName}`,
    fd,
  );
}

async function deleteTenantScript(scriptName) {
  await cf("DELETE", `/accounts/${CFG.accountId}/workers/dispatch/namespaces/${CFG.namespace}/scripts/${scriptName}`);
}

// ============================ Xử lý 1 job provision ============================

async function processProvisionJob(job) {
  const jobId = job.id;
  const data = job.data || {};
  // Chấp nhận cả camelCase lẫn snake_case từ control plane (BE đang hoàn thiện song song).
  const tenantCode = data.tenantCode ?? data.tenant_code ?? job.tenantCode ?? job.tenant_code;
  const appKey = data.appKey ?? data.app_key ?? job.appKey ?? job.app_key;
  const planKey = data.planKey ?? data.plan_key ?? "";
  if (!tenantCode || !appKey) throw new Error("Job thiếu tenantCode/appKey trong data — kiểm tra payload deploy_jobs.");

  // Đường dẫn app template: từ job data, hoặc quy ước ../<repo> (repo nằm cạnh PlatformAdmin trong C:\AppWeb).
  const repoName = data.repo ?? data.template_ref ?? data.templateRef ?? appKey;
  const repoDir = data.repoPath ? path.resolve(data.repoPath) : path.resolve(__dirname, "..", "..", repoName);
  const distFile = data.distFile ? path.resolve(data.distFile) : path.join(repoDir, "dist", "worker.js");

  const scriptName = `t-${tenantCode}-${appKey}`;
  const domain = `${tenantCode}.${CFG.baseDomain}`;
  const baseUrl = `https://${domain}`;

  console.log(`\n=== Job ${jobId}: provision ${appKey} cho tenant "${tenantCode}" (${domain}) ===`);

  // Sổ tài nguyên đã tạo trong LẦN CHẠY NÀY — để rollback ngược thứ tự khi fail.
  // D1 tái dùng (đã tồn tại trước job) KHÔNG bị xóa khi rollback.
  const created = { d1: [], script: null };

  try {
    // ---- Bước 1: tạo 2 D1 (platform + customer) — idempotent, tái dùng nếu đã có ----
    const dbIds = {};
    for (const suffix of ["platform", "customer"]) {
      const name = `t-${tenantCode}-${appKey}-${suffix}`;
      const existing = await findD1ByName(name);
      if (existing) {
        console.log(`  ✓ D1 ${name} đã tồn tại — tái dùng (${existing.uuid})`);
        dbIds[suffix] = existing.uuid;
        created.d1.push({ name, uuid: existing.uuid, reused: true });
      } else {
        const db = await createD1(name);
        console.log(`  ✓ Đã tạo D1 ${name} (${db.uuid})`);
        dbIds[suffix] = db.uuid;
        created.d1.push({ name, uuid: db.uuid, reused: false });
      }
    }
    await report(jobId, "create_d1", "succeeded", { app_platform_db_id: dbIds.platform, customer_db_id: dbIds.customer });

    // ---- Bước 2: chạy migrations (đọc SQL từ app template) ----
    // Quy ước: <repo>/migrations/platform + <repo>/migrations/customer; nếu không có
    // cấu trúc đó thì toàn bộ <repo>/migrations vào DB customer. Job data override được.
    const platformDir = data.platformMigrationsDir
      ? path.resolve(data.platformMigrationsDir)
      : path.join(repoDir, "migrations", "platform");
    const customerDir = data.customerMigrationsDir
      ? path.resolve(data.customerMigrationsDir)
      : path.join(repoDir, "migrations", "customer");
    let ran = 0;
    if (existsSync(platformDir) || existsSync(customerDir)) {
      ran += await runMigrationsDir(dbIds.platform, platformDir, "platform-db");
      ran += await runMigrationsDir(dbIds.customer, customerDir, "customer-db");
    } else {
      ran += await runMigrationsDir(dbIds.customer, path.join(repoDir, "migrations"), "customer-db");
    }
    // Bảng tenant-side của platform-kit (seen_nonces/platform_license/reset_tokens) vào DB platform của app.
    const kitSql = path.resolve(__dirname, "..", "packages", "platform-kit", "migrations", "kit.sql");
    if (existsSync(kitSql)) {
      for (const stmt of splitSqlStatements(readFileSync(kitSql, "utf8"))) {
        await d1Query(dbIds.platform, stmt);
        ran++;
      }
      console.log("  · platform-db: đã chạy kit.sql (bảng platform-kit)");
    }
    if (ran === 0) throw new Error(`Không tìm thấy migration SQL nào trong ${repoDir} — kiểm tra app template.`);
    await report(jobId, "migrate", "succeeded", { statements: ran });

    // ---- Bước 3: upload user Worker vào dispatch namespace ----
    if (!existsSync(distFile)) {
      throw new Error(`Không tìm thấy bundle đã build: ${distFile} — chạy build ở repo app template (${repoName}) trước, hoặc truyền distFile trong job data.`);
    }
    // Sinh secret HMAC TRƯỚC upload để bind luôn vào script (secret_text) — không cần call thứ 2.
    const hmacSecret = randomBytes(32).toString("hex");
    const bindings = [
      { type: "d1", name: data.platformDbBinding ?? "PLATFORM_DB", id: dbIds.platform },
      { type: "d1", name: data.customerDbBinding ?? "DB", id: dbIds.customer },
      { type: "secret_text", name: "PLATFORM_HMAC_SECRET_CURRENT", text: hmacSecret },
      { type: "plain_text", name: "TENANT_CODE", text: tenantCode },
      ...(Array.isArray(data.extraBindings) ? data.extraBindings : []),
    ];
    await uploadTenantScript(scriptName, {
      distFile,
      bindings,
      tags: [tenantCode, appKey, planKey],
      compatibilityDate: data.compatibilityDate,
    });
    created.script = scriptName;
    console.log(`  ✓ Đã upload user Worker ${scriptName} vào namespace ${CFG.namespace}`);
    console.log("  ✓ HMAC secret per-tenant: (đã sinh, gửi control plane)"); // KHÔNG in giá trị
    await report(jobId, "upload_worker", "succeeded", { dispatch_script_name: scriptName });

    // ---- Bước 4: register — control plane tự ghi DB (tenant_hmac_keys, app_instances) + KV DISPATCH_MAP ----
    await report(jobId, "register", "succeeded", {
      customer_db_id: dbIds.customer,
      app_platform_db_id: dbIds.platform,
      dispatch_script_name: scriptName,
      base_url: baseUrl,
      domain,
      hmac_key_id: "k1",
      hmac_secret: hmacSecret, // đi trong body HTTPS tới control plane — KHÔNG log
    });
    console.log("  ✓ Đã gửi thông tin đăng ký (DB id, script, domain, HMAC) về control plane");

    // ---- Bước 5: health check qua dispatch (retry 5 lần × 10s; KV cần control plane ghi mapping ở bước 4) ----
    let healthy = false;
    for (let attempt = 1; attempt <= 5; attempt++) {
      try {
        const res = await fetch(`${baseUrl}/api/platform/health`);
        // 200 = OK; 401 = Worker sống + HMAC đang enforce (executor không ký HMAC) → coi là đạt.
        if (res.status === 200 || res.status === 401) {
          healthy = true;
          console.log(`  ✓ Health check đạt (HTTP ${res.status}) sau ${attempt} lần thử`);
          break;
        }
        console.log(`  · Health check lần ${attempt}/5: HTTP ${res.status} — thử lại sau 10s`);
      } catch (err) {
        console.log(`  · Health check lần ${attempt}/5 lỗi mạng (${err.message}) — thử lại sau 10s`);
      }
      if (attempt < 5) await sleep(10_000);
    }
    if (!healthy) throw new Error("Health check thất bại sau 5 lần — kiểm tra KV DISPATCH_MAP đã có mapping và wildcard DNS.");
    await report(jobId, "health_check", "succeeded", { base_url: baseUrl });

    // ---- Bước 6: finish ----
    await finish(jobId, "succeeded");
    console.log(`=== ✓ Job ${jobId} HOÀN TẤT — ${baseUrl} sẵn sàng ===`);
  } catch (err) {
    console.error(`  ✗ Job ${jobId} FAIL: ${err.message}`);
    // ---- Rollback ngược thứ tự (best-effort — B3): script trước, rồi D1 do lần chạy này tạo ----
    if (created.script) {
      try {
        await deleteTenantScript(created.script);
        console.log(`  ↩ Rollback: đã xóa script ${created.script}`);
      } catch (e) {
        console.error(`  ⚠ Rollback script ${created.script} lỗi: ${e.message} — dọn tay qua tenant_resources.`);
      }
    }
    for (const db of [...created.d1].reverse()) {
      if (db.reused) {
        console.log(`  ↩ Giữ nguyên D1 ${db.name} (tồn tại từ trước job — không xóa)`);
        continue;
      }
      try {
        await deleteD1(db.uuid);
        console.log(`  ↩ Rollback: đã xóa D1 ${db.name}`);
      } catch (e) {
        console.error(`  ⚠ Rollback D1 ${db.name} lỗi: ${e.message} — dọn tay qua tenant_resources.`);
      }
    }
    await finish(jobId, "failed", err.message);
    throw err;
  }
}

// ============================ Vòng chính ============================

async function main() {
  console.log(`Executor provisioning — control plane: ${CFG.platformUrl} · namespace: ${CFG.namespace}`);
  let processed = 0;
  for (;;) {
    // Lấy job kế tiếp — 204/không job → thoát.
    const { status, data } = await platform("GET", "/api/admin/jobs/executor/next");
    const job = data?.job ?? (data && data.id ? data : null);
    if (status === 204 || !job) {
      console.log(processed === 0 ? "Không có job nào chờ — thoát." : `Hết job chờ — đã xử lý ${processed} job.`);
      return;
    }
    if (job.kind !== "provision") {
      // Kind khác (deploy/rollback/terminate_cleanup) chưa hỗ trợ ở executor này.
      console.warn(`Job ${job.id} kind="${job.kind}" chưa được executor hỗ trợ — trả failed để admin xử lý.`);
      await finish(job.id, "failed", `Executor chưa hỗ trợ kind "${job.kind}".`);
      continue;
    }
    try {
      await processProvisionJob(job);
      processed++;
    } catch {
      // Đã rollback + finish(failed) trong processProvisionJob — sang job kế tiếp.
    }
  }
}

main().catch((err) => {
  console.error(`✗ Executor dừng vì lỗi: ${err.message}`);
  process.exit(1);
});
