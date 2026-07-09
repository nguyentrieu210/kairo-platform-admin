#!/usr/bin/env node
/**
 * smoke-api.mjs — STUB khung smoke test API PlatformAdmin.
 * Agent BE sẽ hoàn thiện khi các route control plane chốt xong — file này tồn tại
 * để `npm run test:api` không nổ vì thiếu file.
 */

const BASE_URL = (process.env.BASE_URL || "http://127.0.0.1:8792").replace(/\/+$/, "");

/** Helper gọi API — trả {status, json}; các test sẽ dùng chung. */
async function req(method, path, body, headers = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* body rỗng/không phải JSON */
  }
  return { status: res.status, json };
}
void req; // giữ helper cho các test sắp viết — tránh cảnh báo unused

// TODO — danh sách test sẽ có (theo TECHNICAL_DESIGN §A4/§B1):
// - [ ] GET  /api/health → 200 {version, db ok}
// - [ ] POST /api/setup (SETUP_TOKEN) tạo super_admin đầu — chạy lại phải bị chặn
// - [ ] POST /api/admin/auth/login sai/đúng → 401/200 + session
// - [ ] RBAC: viewer bị 403 khi POST tenants; billing_admin sửa được plans
// - [ ] CRUD tenants → subscriptions → invoices (number + payment_ref_code UNIQUE)
// - [ ] Webhook payOS idempotent: cùng event_id lần 2 → 200 nhưng KHÔNG credit lần 2
// - [ ] Webhook lệch tiền → payments.needs_review=1, invoice KHÔNG paid
// - [ ] Executor: GET /api/admin/jobs/executor/next (x-provisioner-token) + report/finish
// - [ ] Dunning run tay: dedup notification_logs (chạy 2 lần → vẫn 1 log/mốc)
// - [ ] Audit log append-only: không có API sửa/xóa

console.log(`smoke-api: chưa có test — khung chờ agent BE hoàn thiện (BASE_URL=${BASE_URL}).`);
process.exit(0);
