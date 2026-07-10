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
 *   PLATFORM_URL           https://admin.kairo.vn
 *   PROVISIONER_TOKEN      secret riêng để gọi /api/admin/jobs/executor/* (không phải session)
 * Tùy chọn:
 *   WORKER_MODE            'dispatch' (mặc định — Workers for Platforms) | 'standalone'
 *                          (chưa mua WFP: deploy Worker THƯỜNG qua `npx wrangler` — máy chạy
 *                          executor phải có wrangler đã `wrangler login` OAuth; wrangler được
 *                          gọi KHÔNG kèm CLOUDFLARE_API_TOKEN để dùng OAuth có đủ quyền
 *                          custom domain / R2 / assets).
 *   DISPATCH_NAMESPACE     mặc định appweb-tenants (chỉ dùng ở mode dispatch)
 *   BASE_DOMAIN            mặc định gpcds.site
 *
 * Chạy:  node scripts/provision.mjs        (xử lý lần lượt job chờ, hết job thì thoát)
 *
 * BẤT BIẾN log: KHÔNG in HMAC secret / SETUP_TOKEN / PASSWORD_SALT ra console — chỉ in
 * "(đã sinh…)". Giá trị per-tenant ghi vào scripts/.tenants-secrets.local.md (gitignore).
 */

import { existsSync, readFileSync, readdirSync, writeFileSync, unlinkSync, appendFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import os from "node:os";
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
  workerMode: (process.env.WORKER_MODE || "dispatch").toLowerCase(),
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
if (CFG.workerMode !== "dispatch" && CFG.workerMode !== "standalone") {
  console.error(`✗ WORKER_MODE="${CFG.workerMode}" không hợp lệ — chỉ 'dispatch' hoặc 'standalone'.`);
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
    const err = new Error(`Cloudflare API ${method} ${apiPath} → HTTP ${res.status}${errs ? ` (${errs})` : ""}`);
    err.httpStatus = res.status;
    err.cfCodes = (data?.errors || []).map((e) => e.code);
    throw err;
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

// ============================ Wrangler (mode standalone) ============================

/**
 * Chạy `npx wrangler <args>` trong repo app template. CỐ Ý loại CLOUDFLARE_API_TOKEN khỏi
 * env con để wrangler dùng OAuth login sẵn trên máy (token executor chỉ có quyền D1 +
 * Workers Scripts — thiếu quyền custom domain / R2 / assets). CLOUDFLARE_ACCOUNT_ID giữ lại
 * để wrangler khỏi hỏi chọn account (non-interactive).
 */
function runWrangler(args, cwd, { allowFail = false } = {}) {
  const env = { ...process.env, CLOUDFLARE_ACCOUNT_ID: CFG.accountId, WRANGLER_SEND_METRICS: "false", CI: "true" };
  delete env.CLOUDFLARE_API_TOKEN;
  const r = spawnSync(`npx wrangler ${args}`, {
    cwd,
    env,
    shell: true,
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
    timeout: 10 * 60 * 1000,
  });
  const out = `${r.stdout ?? ""}\n${r.stderr ?? ""}`.trim();
  if (r.status !== 0 && !allowFail) {
    throw new Error(`wrangler ${args.split(" ")[0]} thất bại (exit ${r.status}):\n${out.slice(-2500)}`);
  }
  return { code: r.status ?? -1, out };
}

/**
 * Đọc wrangler.toml của app template — lấy phần dùng chung cho MỌI tenant (main,
 * compatibility, assets, tên binding R2, cron, APP_VERSION). Parser tối giản theo section,
 * đủ cho wrangler.toml chuẩn AppWeb (không nest phức tạp).
 */
function parseTemplateWrangler(repoDir) {
  const file = path.join(repoDir, "wrangler.toml");
  if (!existsSync(file)) throw new Error(`Template không có wrangler.toml: ${file}`);
  const tpl = {
    main: "src/worker/index.ts",
    compatibilityDate: "2026-01-01",
    compatibilityFlagsRaw: null, // vd: ["nodejs_compat"] — giữ nguyên văn
    assets: null, // { directory, binding, notFoundHandling }
    r2Bindings: [], // tên binding [[r2_buckets]] của template (vd FILES)
    cronsRaw: null, // vd: ["0 17 * * *"]
    appVersion: null,
  };
  let section = ""; // "" = top-level
  for (const rawLine of readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const sec = line.match(/^\[\[?([a-z0-9_.]+)\]?\]$/i);
    if (sec) {
      section = sec[1];
      if (section === "assets") tpl.assets = { directory: "./dist/frontend", binding: "ASSETS", notFoundHandling: null };
      continue;
    }
    const kv = line.match(/^([A-Za-z0-9_]+)\s*=\s*(.+?)\s*(#.*)?$/);
    if (!kv) continue;
    const key = kv[1];
    const val = kv[2].trim();
    const unquote = (s) => s.replace(/^"(.*)"$/, "$1");
    if (section === "") {
      if (key === "main") tpl.main = unquote(val);
      if (key === "compatibility_date") tpl.compatibilityDate = unquote(val);
      if (key === "compatibility_flags") tpl.compatibilityFlagsRaw = val;
    } else if (section === "assets" && tpl.assets) {
      if (key === "directory") tpl.assets.directory = unquote(val);
      if (key === "binding") tpl.assets.binding = unquote(val);
      if (key === "not_found_handling") tpl.assets.notFoundHandling = unquote(val);
    } else if (section === "r2_buckets") {
      if (key === "binding") tpl.r2Bindings.push(unquote(val));
    } else if (section === "triggers") {
      if (key === "crons") tpl.cronsRaw = val;
    } else if (section === "vars") {
      if (key === "APP_VERSION") tpl.appVersion = unquote(val);
    }
  }
  return tpl;
}

/** Tạo R2 bucket nếu chưa có (REST trước, thiếu quyền thì fallback wrangler OAuth). */
async function ensureR2Bucket(name, repoDir) {
  try {
    await cf("GET", `/accounts/${CFG.accountId}/r2/buckets/${encodeURIComponent(name)}`);
    return { name, reused: true };
  } catch (err) {
    if (err.httpStatus !== 404) {
      // Token REST không đủ quyền R2 → dùng wrangler (OAuth). Tạo trùng → coi là tái dùng.
      const r = runWrangler(`r2 bucket create ${name}`, repoDir, { allowFail: true });
      if (r.code === 0) return { name, reused: false };
      if (/already (exists|owned)/i.test(r.out)) return { name, reused: true };
      throw new Error(`Không tạo được R2 bucket ${name} (REST: ${err.message}; wrangler exit ${r.code}):\n${r.out.slice(-1000)}`);
    }
  }
  await cf("POST", `/accounts/${CFG.accountId}/r2/buckets`, { name });
  return { name, reused: false };
}

async function deleteR2Bucket(name, repoDir) {
  try {
    await cf("DELETE", `/accounts/${CFG.accountId}/r2/buckets/${encodeURIComponent(name)}`);
  } catch {
    runWrangler(`r2 bucket delete ${name}`, repoDir, { allowFail: true });
  }
}

/** Ghi SETUP_TOKEN/PASSWORD_SALT per-tenant vào sổ local (gitignore *.local.md) — KHÔNG log console. */
function recordTenantSecrets(tenantCode, appKey, entries) {
  const file = path.join(__dirname, ".tenants-secrets.local.md");
  if (!existsSync(file)) {
    writeFileSync(
      file,
      "# Sổ secret per-tenant (SINH TỰ ĐỘNG bởi provision.mjs) — KHÔNG COMMIT (gitignore *.local.md)\n" +
        "# Định dạng: tenant | setup_token | password_salt   (kèm app + thời điểm)\n\n",
      "utf8",
    );
  }
  appendFileSync(file, `${tenantCode} | ${entries.SETUP_TOKEN} | ${entries.PASSWORD_SALT}  <!-- app=${appKey} at=${new Date().toISOString()} -->\n`, "utf8");
}

/**
 * MODE STANDALONE — deploy Worker THƯỜNG cho tenant qua wrangler (chưa mua WFP):
 * sinh wrangler.tenant.toml tạm trong repo template → `npx wrangler deploy` (bundle TS +
 * upload assets + custom domain) → `npx wrangler secret bulk` (file JSON tạm, xóa ngay —
 * KHÔNG pipe stdin vì CRLF Windows) → xóa file toml tạm.
 */
async function deployStandaloneWorker({ repoDir, scriptName, tenantCode, appKey, domain, dbIds, data, secrets, created }) {
  const tpl = parseTemplateWrangler(repoDir);
  const mainFile = path.join(repoDir, tpl.main);
  if (!existsSync(mainFile)) throw new Error(`Template thiếu worker entry: ${mainFile}`);
  if (tpl.assets) {
    const assetsDir = path.resolve(repoDir, tpl.assets.directory);
    if (!existsSync(assetsDir)) {
      throw new Error(`Chưa build frontend: thiếu ${assetsDir} — chạy \`npm run build\` trong repo template trước.`);
    }
  }

  // R2 bucket per-tenant cho từng binding template khai (KeToan: FILES → t-<t>-<a>-files).
  const r2Assignments = tpl.r2Bindings.map((binding, i) => ({
    binding,
    bucket: i === 0 ? `t-${tenantCode}-${appKey}-files` : `t-${tenantCode}-${appKey}-${binding.toLowerCase().replace(/_/g, "-")}`,
  }));
  for (const a of r2Assignments) {
    const r = await ensureR2Bucket(a.bucket, repoDir);
    created.r2.push(r);
    console.log(`  ✓ R2 bucket ${a.bucket} ${r.reused ? "đã tồn tại — tái dùng" : "đã tạo"}`);
  }

  // wrangler.tenant.toml — file TẠM trong repo template (xóa ở finally).
  const lines = [
    "# SINH TỰ ĐỘNG bởi PlatformAdmin/scripts/provision.mjs (WORKER_MODE=standalone) — file tạm, KHÔNG commit.",
    `name = "${scriptName}"`,
    `main = "${tpl.main}"`,
    `compatibility_date = "${data.compatibilityDate ?? tpl.compatibilityDate}"`,
  ];
  if (tpl.compatibilityFlagsRaw) lines.push(`compatibility_flags = ${tpl.compatibilityFlagsRaw}`);
  lines.push("workers_dev = false", "");
  if (tpl.assets) {
    lines.push("[assets]", `directory = "${tpl.assets.directory}"`, `binding = "${tpl.assets.binding}"`);
    if (tpl.assets.notFoundHandling) lines.push(`not_found_handling = "${tpl.assets.notFoundHandling}"`);
    lines.push("");
  }
  lines.push("[[routes]]", `pattern = "${domain}"`, "custom_domain = true", "");
  lines.push(
    "[[d1_databases]]",
    `binding = "${data.platformDbBinding ?? "PLATFORM_DB"}"`,
    `database_name = "t-${tenantCode}-${appKey}-platform"`,
    `database_id = "${dbIds.platform}"`,
    "",
    "[[d1_databases]]",
    `binding = "${data.customerDbBinding ?? "CUSTOMER_DB"}"`,
    `database_name = "t-${tenantCode}-${appKey}-customer"`,
    `database_id = "${dbIds.customer}"`,
    "",
  );
  for (const a of r2Assignments) {
    lines.push("[[r2_buckets]]", `binding = "${a.binding}"`, `bucket_name = "${a.bucket}"`, "");
  }
  if (tpl.cronsRaw) lines.push("[triggers]", `crons = ${tpl.cronsRaw}`, "");
  lines.push("[vars]", `APP_VERSION = "${data.appVersion ?? tpl.appVersion ?? "0.0.0"}"`, `TENANT_CODE = "${tenantCode}"`, "");

  const tomlPath = path.join(repoDir, "wrangler.tenant.toml");
  const secretsPath = path.join(os.tmpdir(), `prov-secrets-${scriptName}-${randomBytes(6).toString("hex")}.json`);
  try {
    writeFileSync(tomlPath, lines.join("\n"), "utf8");
    const dep = runWrangler("deploy -c wrangler.tenant.toml", repoDir);
    created.script = scriptName;
    console.log(`  ✓ Đã deploy Worker thường ${scriptName} (custom domain ${domain}) qua wrangler`);
    const tail = dep.out.split(/\r?\n/).slice(-6).join("\n    ");
    if (tail) console.log(`    ${tail}`);

    // Secrets qua `secret bulk` với FILE JSON tạm (không stdin — tránh dính \r Windows), xóa ngay.
    writeFileSync(secretsPath, JSON.stringify(secrets), "utf8");
    runWrangler(`secret bulk "${secretsPath}" -c wrangler.tenant.toml`, repoDir);
    console.log(`  ✓ Đã đặt ${Object.keys(secrets).length} secret (${Object.keys(secrets).join(", ")}) — giá trị KHÔNG log`);
  } finally {
    try { if (existsSync(secretsPath)) unlinkSync(secretsPath); } catch { /* best-effort */ }
    try { if (existsSync(tomlPath)) unlinkSync(tomlPath); } catch { /* best-effort */ }
  }
}

/** Xóa Worker thường (rollback standalone): wrangler trước, REST fallback (token có Workers Scripts edit). */
async function deleteStandaloneWorker(scriptName, repoDir) {
  const r = runWrangler(`delete --name ${scriptName}`, repoDir, { allowFail: true });
  if (r.code === 0) return;
  await cf("DELETE", `/accounts/${CFG.accountId}/workers/scripts/${scriptName}?force=true`);
}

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
 * Tách file SQL thành từng câu theo ';' — scanner theo KÝ TỰ, hiểu string literal
 * ('…' với escape '' và "…") + comment (-- dòng, /* block *​/), nên ';' nằm trong
 * comment/string KHÔNG cắt câu (migrations AppWeb hay chú thích tiếng Việt có ';'
 * ngay trong CREATE TABLE — splitter theo dòng cũ từng vỡ câu ở đây).
 * TODO: chưa xử lý trigger BEGIN...END (migrations có trigger thì gộp tay).
 */
function splitSqlStatements(sqlText) {
  const stmts = [];
  let cur = "";
  let i = 0;
  const n = sqlText.length;
  let quote = null; // "'" | '"' khi đang trong string/identifier
  while (i < n) {
    const ch = sqlText[i];
    if (quote) {
      cur += ch;
      if (ch === quote) {
        if (quote === "'" && sqlText[i + 1] === "'") { cur += "'"; i += 2; continue; } // escape ''
        quote = null;
      }
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; cur += ch; i++; continue; }
    if (ch === "-" && sqlText[i + 1] === "-") { while (i < n && sqlText[i] !== "\n") i++; continue; }
    if (ch === "/" && sqlText[i + 1] === "*") {
      i += 2;
      while (i < n && !(sqlText[i] === "*" && sqlText[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    if (ch === ";") { stmts.push(cur); cur = ""; i++; continue; }
    cur += ch;
    i++;
  }
  stmts.push(cur);
  return stmts.map((s) => s.trim()).filter((s) => s.length > 0);
}

/** Chạy 1 file .sql vào D1 — lỗi câu nào ném Error nêu RÕ file + số câu + đầu câu SQL. */
async function runSqlFile(uuid, filePath, label) {
  const statements = splitSqlStatements(readFileSync(filePath, "utf8"));
  for (let i = 0; i < statements.length; i++) {
    try {
      await d1Query(uuid, statements[i]);
    } catch (err) {
      const head = statements[i].replace(/\s+/g, " ").slice(0, 180);
      throw new Error(`Migration ${label}/${path.basename(filePath)} câu #${i + 1}/${statements.length} lỗi: ${err.message}\n    SQL: ${head}…`);
    }
  }
  return statements.length;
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
    const n = await runSqlFile(uuid, path.join(dir, file), label);
    total += n;
    console.log(`  · ${label}: đã chạy ${file} (${n} câu)`);
  }
  return total;
}

/** Upload user Worker vào dispatch namespace (multipart metadata + module ESM) — mode dispatch. */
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

  // Đường dẫn app template: từ job data, hoặc quy ước ../<repo> (repo nằm cạnh PlatformAdmin
  // trong C:\AppWeb). Thử lần lượt: repoPath tuyệt đối → repo/template_ref (job data hoặc
  // app_catalog.template_ref từ /executor/next) → appKey.
  const repoCandidates = [];
  if (data.repoPath) repoCandidates.push(path.resolve(data.repoPath));
  for (const nm of [data.repo, data.template_ref, data.templateRef, job.template_ref, appKey]) {
    if (nm && typeof nm === "string" && /^[A-Za-z0-9._-]+$/.test(nm)) {
      repoCandidates.push(path.resolve(__dirname, "..", "..", nm));
    }
  }
  const repoDir = repoCandidates.find((p) => existsSync(p));
  if (!repoDir) throw new Error(`Không tìm thấy repo app template — đã thử: ${repoCandidates.join(" ; ")}`);
  const distFile = data.distFile ? path.resolve(data.distFile) : path.join(repoDir, "dist", "worker.js");

  const scriptName = `t-${tenantCode}-${appKey}`;
  const domain = `${tenantCode}.${CFG.baseDomain}`;
  const baseUrl = `https://${domain}`;
  const standalone = CFG.workerMode === "standalone";

  console.log(`\n=== Job ${jobId}: provision ${appKey} cho tenant "${tenantCode}" (${domain}) [mode=${CFG.workerMode}] ===`);

  // Sổ tài nguyên đã tạo trong LẦN CHẠY NÀY — để rollback ngược thứ tự khi fail.
  // D1/R2 tái dùng (đã tồn tại trước job) KHÔNG bị xóa khi rollback.
  const created = { d1: [], r2: [], script: null };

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
      ran += await runSqlFile(dbIds.platform, kitSql, "platform-db(kit)");
      console.log("  · platform-db: đã chạy kit.sql (bảng platform-kit)");
    }
    if (ran === 0) throw new Error(`Không tìm thấy migration SQL nào trong ${repoDir} — kiểm tra app template.`);
    await report(jobId, "migrate", "succeeded", { statements: ran });

    // ---- Bước 3: deploy Worker tenant ----
    // Sinh secret HMAC TRƯỚC deploy; standalone sinh thêm SETUP_TOKEN + PASSWORD_SALT
    // (app template bootstrap owner cần — vd KeToan) và ghi sổ local, KHÔNG log.
    const hmacSecret = randomBytes(32).toString("hex");
    if (standalone) {
      const setupToken = randomBytes(24).toString("hex");
      const passwordSalt = randomBytes(24).toString("hex");
      recordTenantSecrets(tenantCode, appKey, { SETUP_TOKEN: setupToken, PASSWORD_SALT: passwordSalt });
      console.log("  ✓ SETUP_TOKEN + PASSWORD_SALT per-tenant: (đã sinh, ghi scripts/.tenants-secrets.local.md)");
      await deployStandaloneWorker({
        repoDir,
        scriptName,
        tenantCode,
        appKey,
        domain,
        dbIds,
        data,
        created,
        secrets: {
          PLATFORM_HMAC_SECRET_CURRENT: hmacSecret,
          SETUP_TOKEN: setupToken,
          PASSWORD_SALT: passwordSalt,
          ...(data.extraSecrets && typeof data.extraSecrets === "object" ? data.extraSecrets : {}),
        },
      });
    } else {
      if (!existsSync(distFile)) {
        throw new Error(`Không tìm thấy bundle đã build: ${distFile} — chạy build ở repo app template trước, hoặc truyền distFile trong job data.`);
      }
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
    }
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

    // ---- Bước 5: health check ----
    // dispatch: /api/platform/health qua dispatch Worker (cần KV mapping từ bước 4).
    // standalone: /api/health của chính app (app template nào cũng có); custom domain lần đầu
    // cần Cloudflare cấp DNS + cert nên chờ lâu hơn. 200 = OK; 401/403 = Worker sống nhưng
    // gate (HMAC/license) chặn executor — vẫn coi là đạt.
    const healthUrl = standalone ? `${baseUrl}/api/health` : `${baseUrl}/api/platform/health`;
    const maxAttempts = standalone ? 18 : 5;
    let healthy = false;
    let lastStatus = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const res = await fetch(healthUrl);
        lastStatus = res.status;
        if (res.status === 200 || res.status === 401 || res.status === 403) {
          healthy = true;
          console.log(`  ✓ Health check ${healthUrl} đạt (HTTP ${res.status}) sau ${attempt} lần thử`);
          break;
        }
        console.log(`  · Health check lần ${attempt}/${maxAttempts}: HTTP ${res.status} — thử lại sau 10s`);
      } catch (err) {
        console.log(`  · Health check lần ${attempt}/${maxAttempts} lỗi mạng (${err.message}) — thử lại sau 10s`);
      }
      if (attempt < maxAttempts) await sleep(10_000);
    }
    if (!healthy) {
      throw new Error(
        standalone
          ? `Health check ${healthUrl} thất bại sau ${maxAttempts} lần (HTTP cuối: ${lastStatus ?? "lỗi mạng"}) — kiểm tra custom domain/cert trên zone ${CFG.baseDomain}.`
          : "Health check thất bại sau 5 lần — kiểm tra KV DISPATCH_MAP đã có mapping và wildcard DNS.",
      );
    }
    await report(jobId, "health_check", "succeeded", { base_url: baseUrl });

    // ---- Bước 6: finish ----
    await finish(jobId, "succeeded");
    console.log(`=== ✓ Job ${jobId} HOÀN TẤT — ${baseUrl} sẵn sàng ===`);
  } catch (err) {
    console.error(`  ✗ Job ${jobId} FAIL: ${err.message}`);
    // ---- Rollback ngược thứ tự (best-effort — B3): script trước, rồi R2/D1 do lần chạy này tạo ----
    if (created.script) {
      try {
        if (standalone) await deleteStandaloneWorker(created.script, repoDir);
        else await deleteTenantScript(created.script);
        console.log(`  ↩ Rollback: đã xóa script ${created.script}`);
      } catch (e) {
        console.error(`  ⚠ Rollback script ${created.script} lỗi: ${e.message} — dọn tay qua tenant_resources.`);
      }
    }
    for (const b of [...created.r2].reverse()) {
      if (b.reused) {
        console.log(`  ↩ Giữ nguyên R2 ${b.name} (tồn tại từ trước job — không xóa)`);
        continue;
      }
      try {
        await deleteR2Bucket(b.name, repoDir);
        console.log(`  ↩ Rollback: đã xóa R2 bucket ${b.name}`);
      } catch (e) {
        console.error(`  ⚠ Rollback R2 ${b.name} lỗi: ${e.message} — dọn tay qua tenant_resources.`);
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
  console.log(
    `Executor provisioning — control plane: ${CFG.platformUrl} · mode: ${CFG.workerMode}` +
      (CFG.workerMode === "dispatch" ? ` · namespace: ${CFG.namespace}` : " (Worker thường qua wrangler — chưa dùng WFP)"),
  );
  let processed = 0;
  for (;;) {
    // Lấy job kế tiếp — 204/không job → thoát. Control plane bọc body {ok,data:{job}}
    // (lib/respond ok()) — bóc lớp data trước rồi mới đọc job.
    const { status, data } = await platform("GET", "/api/admin/jobs/executor/next");
    const payload = data?.data ?? data;
    const job = payload?.job ?? (payload && payload.id ? payload : null);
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
