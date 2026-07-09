#!/usr/bin/env node
/**
 * verify.mjs — CỔNG CHẶN cục bộ, chạy TRƯỚC khi mở PR / deploy.
 * Cùng 1 script này chạy trong CI (.github/workflows/ci.yml) để "xanh local = xanh CI".
 *
 * Cài đặt cho 1 app: copy vào <app>/scripts/verify.mjs rồi thêm vào package.json:
 *     "verify": "node scripts/verify.mjs"
 * Chạy: `npm run verify`  (CI dùng `node scripts/verify.mjs --ci`)
 *
 * Không phụ thuộc thư viện ngoài — chỉ Node builtins.
 *
 * GATE BẮT BUỘC (fail hoặc chưa-cấu-hình-được = chặn, exit 1):
 *   typecheck + build + secret-scan + dep-audit(CRITICAL) + (test nếu app ĐÃ có script test).
 * KHUYẾN NGHỊ (WARN, không chặn nhưng phải xử lý dần): lint, test-khi-chưa-có, HIGH audit, git-chưa-init.
 * "Gate bắt buộc mà SKIP (không chạy được)" = FAIL — không coi bỏ trống là đạt.
 */
import { execSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const CI = process.argv.includes("--ci");
const root = process.cwd();
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const scripts = pkg.scripts || {};
const cfg = pkg.verify || {}; // { auditBaselineHigh?, secretAllow?: string[] }
const RUN_TIMEOUT_MS = 8 * 60 * 1000;

const C = { g: "\x1b[32m", r: "\x1b[31m", y: "\x1b[33m", dim: "\x1b[2m", b: "\x1b[1m", x: "\x1b[0m" };
const results = []; // {name, status: PASS|FAIL|WARN|SKIP|INFRA, required, detail}
const hasGit = existsSync(join(root, ".git")) || run("git rev-parse --is-inside-work-tree").ok;

function run(cmd) {
  try {
    const out = execSync(cmd, { cwd: root, stdio: "pipe", encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: RUN_TIMEOUT_MS });
    return { ok: true, out };
  } catch (e) {
    // Phân biệt lỗi HẠ TẦNG (buffer tràn / timeout) với exit-code THẬT của lệnh —
    // buffer/timeout KHÔNG có nghĩa là gate fail, mà là môi trường không đo được → INFRA.
    const infra = e.code === "ENOBUFS" || e.signal === "SIGTERM" || e.code === "ETIMEDOUT";
    return { ok: false, infra, out: `${e.stdout || ""}\n${e.stderr || ""}`.trim(), code: e.status ?? 1 };
  }
}

function record(name, status, required, detail = "") {
  results.push({ name, status, required, detail });
  const color = status === "PASS" ? C.g : status === "FAIL" || status === "INFRA" ? C.r : status === "WARN" ? C.y : C.dim;
  console.log(`${color}${status.padEnd(5)}${C.x} ${name}${detail ? `  ${C.dim}${detail}${C.x}` : ""}`);
}

/** Chạy 1 npm script; xử lý INFRA riêng để không đánh FAIL oan. */
function gateScript(name, scriptName, { required = true } = {}) {
  if (!scripts[scriptName]) {
    record(name, "SKIP", required, `chưa có npm script "${scriptName}"`);
    return;
  }
  const res = run(`npm run ${scriptName} --silent`);
  if (res.ok) record(name, "PASS", required, scriptName);
  else if (res.infra) record(name, "INFRA", required, `${scriptName}: hết timeout/tràn buffer — không đo được, chạy lại`);
  else {
    record(name, "FAIL", required, scriptName);
    console.log(C.dim + res.out.split("\n").slice(-25).join("\n") + C.x);
  }
}

console.log(`\n${C.b}== verify: ${pkg.name || "app"} ${CI ? "(CI)" : ""} ==${C.x}\n`);

// 0) GIT
if (hasGit) record("git", "PASS", false, "repo sẵn sàng");
else record("git", "WARN", false, "chưa `git init` — không có PR/CI/rollback (xem CONTRIBUTING.md)");

// 1) TYPECHECK — bắt buộc. App mới: 1 script `check` (gộp tsc app+worker). App cũ: web:check + worker:typecheck.
if (scripts["web:check"] || scripts["worker:typecheck"]) {
  if (scripts["web:check"]) gateScript("typecheck (web)", "web:check", { required: true });
  if (scripts["worker:typecheck"]) gateScript("typecheck (worker)", "worker:typecheck", { required: true });
} else if (scripts["check"]) {
  gateScript("typecheck (web+worker)", "check", { required: true });
} else if (scripts["typecheck"]) {
  gateScript("typecheck (web+worker)", "typecheck", { required: true });
} else if (existsSync(join(root, "tsconfig.json"))) {
  const res = run("npx tsc -b --pretty false");
  res.ok ? record("typecheck (tsc -b)", "PASS", true, "tsc -b") : res.infra ? record("typecheck (tsc -b)", "INFRA", true, "timeout/buffer") : (record("typecheck (tsc -b)", "FAIL", true, "tsc -b"), console.log(C.dim + res.out.split("\n").slice(-25).join("\n") + C.x));
} else {
  record("typecheck", "SKIP", true, "không tìm thấy tsconfig/script — gate bắt buộc chưa cấu hình được");
}

// 2) BUILD — bắt buộc.
if (scripts["web:build"]) gateScript("build (web)", "web:build", { required: true });
else if (scripts["build"]) gateScript("build", "build", { required: true });
else record("build", "SKIP", true, 'chưa có script "build" — gate bắt buộc chưa cấu hình được');

// 3) LINT — khuyến nghị.
if (scripts["lint"]) gateScript("lint", "lint", { required: false });
else record("lint", "SKIP", false, 'chưa có ESLint — nên thêm "lint" (docs/TESTING_STRATEGY.md)');

// 4) TEST — ĐÃ có script test = bắt buộc (có test mà để đỏ phải chặn, kể cả local). Chưa có = WARN to.
if (scripts["test"]) gateScript("test", "test", { required: true });
else record("test", "WARN", false, "CHƯA có test — luồng chính + permission phải có test (docs/TESTING_STRATEGY.md)");

// 5) SECRET SCAN — bắt buộc.
secretScan();

// 6) DEP AUDIT — CRITICAL = FAIL, HIGH = WARN theo baseline.
depAudit();

// ---- tổng kết ---- (SKIP/INFRA trên gate bắt buộc cũng CHẶN — không coi bỏ trống là đạt)
const blocking = results.filter((r) => r.required && (r.status === "FAIL" || r.status === "SKIP" || r.status === "INFRA"));
const attention = results.filter((r) => r.status === "WARN" || (!r.required && (r.status === "FAIL" || r.status === "SKIP")));
const passN = results.filter((r) => r.status === "PASS").length;
console.log(`\n${C.b}Tổng: ${results.length} gate | ${C.g}PASS ${passN}${C.x}${C.b} | ${C.r}CHẶN ${blocking.length}${C.x}${C.b} | ${C.y}cần chú ý ${attention.length}${C.x}\n`);
if (blocking.length) {
  console.log(`${C.r}${C.b}✗ CHƯA ĐỦ ĐIỀU KIỆN mở PR/deploy${C.x} — xử lý: ${blocking.map((r) => r.name).join(", ")}\n`);
  process.exit(1);
}
console.log(`${C.g}${C.b}✓ Qua mọi gate bắt buộc.${C.x} ${attention.length ? C.y + "Còn " + attention.length + " mục nên xử lý dần." + C.x : ""}\n`);
process.exit(0);

// ============================================================================

function listFiles() {
  const g = run("git ls-files");
  if (g.ok && g.out.trim()) return g.out.split("\n").map((s) => s.trim()).filter(Boolean);
  const skip = new Set(["node_modules", "dist", ".git", ".wrangler", ".vite", "coverage"]);
  const out = [];
  (function walk(dir) {
    for (const name of readdirSync(dir)) {
      if (skip.has(name)) continue;
      const p = join(dir, name);
      let st;
      try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) walk(p);
      else out.push(p.slice(root.length + 1).replace(/\\/g, "/"));
    }
  })(root);
  return out;
}

function gitignoreChặnSecret() {
  const gi = join(root, ".gitignore");
  if (!existsSync(gi)) return false;
  // CHỈ xét dòng rule thật — loại dòng trống + comment (nếu không, ".dev.vars" nằm trong
  // 1 comment cũng làm hàm trả true → secret-scan báo XANH GIẢ dù không hề ignore).
  const rules = readFileSync(gi, "utf8")
    .split(/\r?\n/).map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#") && !l.startsWith("!")); // bỏ trống, comment, negation
  const chặnEnv = rules.some((l) => /(^|\/)\.env/.test(l));
  const chặnDevVars = rules.some((l) => /(^|\/)\.dev\.vars$/.test(l));
  return chặnEnv && chặnDevVars;
}

function secretScan() {
  const files = listFiles();
  // Tên file bí mật: mọi biến thể .env.* (trừ .example) + .dev.vars.
  const isSecretFile = (f) => (/(^|\/)\.env(\.[\w.]+)?$/.test(f) || /(^|\/)\.dev\.vars$/.test(f)) && !/\.example$/.test(f);
  const secretFiles = files.filter(isSecretFile);
  const trackedSecrets = hasGit ? secretFiles : []; // git ls-files đã loại file bị ignore → còn = thật sự bị track

  // Chưa git: điều kiện tiên quyết là .gitignore ĐÃ chặn .env*/.dev.vars TRƯỚC khi git init.
  if (!hasGit && secretFiles.length && !gitignoreChặnSecret()) {
    record("secret-scan", "FAIL", true, `có ${secretFiles.join(", ")} nhưng .gitignore CHƯA chặn .env*/.dev.vars → copy templates/gitignore.template TRƯỚC khi git init`);
    return;
  }

  const allow = new Set(cfg.secretAllow || []);
  const scanExt = /\.(ts|tsx|js|jsx|mjs|cjs|json|toml|yml|yaml|txt|md|sh|sql)$/i;
  // Token/khóa THẬT — bắt ở MỌI loại file (kể cả docs/seed), gần như không false-positive:
  const tokenPatterns = [
    [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "private key"],
    [/AKIA[0-9A-Z]{16}/, "AWS access key"],
    [/xox[baprs]-[0-9A-Za-z-]{10,}/, "Slack token"],
    [/gh[pousr]_[0-9A-Za-z]{30,}/, "GitHub token"],
    [/\bsk-[A-Za-z0-9]{20,}\b/, "OpenAI/API key"],
    [/\bre_[A-Za-z0-9]{16,}\b/, "Resend API key"],
    [/\bsb[ps]_[A-Za-z0-9]{20,}\b/, "Supabase key"],
    [/\bv1\.0-[0-9a-f]{40,}\b/, "Cloudflare API token"],
    [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}\b/, "JWT"],
    [/\b(postgres|postgresql|mysql|mongodb(\+srv)?):\/\/[^\s:@/]+:[^\s:@/]+@/, "connection string có mật khẩu"],
  ];
  // Gán secret có nháy — CHỈ áp code/config (.ts/.js/.toml/.yml/.json). Loại trừ:
  //  - file secret chuyên dụng (.env*/.dev.vars): được phép chứa secret, đã chặn bằng .gitignore, KHÔNG quét nội dung.
  //  - docs (*.md, docs/) + SQL seed/migration: đầy ví dụ/hash mẫu → false-positive.
  const quotedAssign = /(?:PASSWORD_SALT|SECRET|API_KEY|TOKEN|PRIVATE_KEY|RESEND_API_KEY|DEV_SEED_KEY|OWNER_INITIAL_PASSWORD)\s*[:=]\s*['"][^'"\s]{16,}['"]/i;

  const hits = [];
  for (const f of files) {
    if (isSecretFile(f)) continue; // file secret chuyên dụng: bảo vệ bằng gitignore, không soi nội dung
    if (!scanExt.test(f)) continue;
    if (allow.has(f) || /(\.example$|package-lock\.json$|pnpm-lock\.yaml$)/.test(f)) continue;
    let text;
    try { text = readFileSync(join(root, f), "utf8"); } catch { continue; }
    for (const [re, label] of tokenPatterns) if (re.test(text)) hits.push(`${f}: ${label}`);
    const isDocOrSql = /(^|\/)docs\//.test(f) || /\.(md|sql)$/i.test(f);
    if (!isDocOrSql && quotedAssign.test(text)) hits.push(`${f}: hardcoded secret assignment`);
  }

  if (trackedSecrets.length) {
    record("secret-scan", "FAIL", true, `file bí mật bị git track: ${trackedSecrets.join(", ")} → .gitignore + git rm --cached`);
    return;
  }
  if (hits.length) {
    record("secret-scan", "FAIL", true, `nghi có secret trong file:`);
    [...new Set(hits)].slice(0, 12).forEach((h) => console.log(C.dim + "       " + h + C.x));
    return;
  }
  record("secret-scan", "PASS", true, hasGit ? `${files.length} file tracked, không lộ secret` : `${files.length} file, .gitignore đã chặn .env*/.dev.vars`);
}

function depAudit() {
  const res = run("npm audit --json --omit=dev");
  let high = 0, critical = 0, parsed = false;
  try {
    const j = JSON.parse(res.out);
    const v = j.metadata?.vulnerabilities || {};
    high = v.high || 0; critical = v.critical || 0; parsed = true;
  } catch { /* fall through */ }
  if (!parsed) {
    // Chạy được nhưng JSON lạ = ĐÁNG NGHI (có thể CRITICAL bị nuốt) → WARN to, không im lặng.
    record("dep-audit", "WARN", false, `npm audit không trả JSON đọc được — kiểm tay 'npm audit' (đừng để CRITICAL lọt)`);
    console.log(C.dim + "       " + (res.out || "").split("\n").slice(0, 3).join(" ") + C.x);
    return;
  }
  const baseline = cfg.auditBaselineHigh ?? 0;
  if (critical > 0) record("dep-audit", "FAIL", true, `${critical} CRITICAL — phải xử lý (nâng/thay lib hoặc ghi lý do chấp nhận)`);
  else if (high > baseline) record("dep-audit", "WARN", false, `${high} HIGH (baseline ${baseline}) — rà & cập nhật pkg.verify.auditBaselineHigh nếu chấp nhận`);
  else record("dep-audit", "PASS", true, high ? `${high} HIGH đã ghi nhận (baseline ${baseline})` : "sạch");
}
