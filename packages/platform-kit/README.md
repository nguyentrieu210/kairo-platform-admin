# @appweb/platform-kit — kit tenant-side cho app AppWeb

Kit nhúng vào MỌI app AppWeb (pilot: **KeToan**) để app nói chuyện được với control plane
**PlatformAdmin** theo đúng RULE SẮT (`C:\AppWeb\docs\SAAS_PLATFORM_OPERATIONS.md` §6/§7/§11):

| File | Vai trò |
|---|---|
| `src/verify-hmac.ts` | Middleware verify HMAC request từ control plane (canonical `METHOD\nPATH\nTENANT\nTIMESTAMP\nNONCE\nhex(SHA256(body))`, cửa sổ 300s, nonce INSERT UNIQUE nguyên tử, rotation 2-khóa) |
| `src/verify-license.ts` | Verify token license Ed25519 (public key nhúng code — token = `base64url(payload).base64url(sig)`) |
| `src/license-gate.ts` | Middleware chặn theo license: hết hạn (grace 72h) / suspended / readOnly / maintenance + quota helpers (`checkMaxUsers`, `checkStorageMb`) |
| `src/routes-platform.ts` | Router `/api/platform/*`: health · license · version · apply-license · reset-password · maintenance-mode |
| `migrations/kit.sql` | DDL 3 bảng tenant-side: `seen_nonces`, `platform_license`, `reset_tokens` |

**Nguyên tắc bất di bất dịch:** license ký khóa BẤT ĐỐI XỨNG — app chỉ giữ **public key**
(không phải secret); transport HMAC là khóa KHÁC, per-tenant; owner **không bao giờ lockout**
(mọi đường `/api/platform`, `/gia-han`, `/api/auth` đi qua gate vô điều kiện); **không log**
secret/nonce/signature/reset-token.

## Nhúng vào 1 app AppWeb — 5 bước

### Bước 1 — Copy migration

Ghép nội dung `migrations/kit.sql` vào bộ migrations của app (DB nội bộ của app — thường là
DB auth mà app gọi `PLATFORM_DB`), rồi chạy như migration bình thường:

```bash
wrangler d1 execute <app-db> --local  --file=./migrations/kit.sql
wrangler d1 execute <app-db> --remote --file=./migrations/kit.sql
```

### Bước 2 — Mount router `/api/platform`

```ts
// src/worker/index.ts của app
import { createPlatformRoutes } from "../../packages/platform-kit/src/routes-platform";
// (đường dẫn tùy cách app vendored kit — copy thư mục packages/platform-kit vào repo app)

app.route(
  "/api/platform",
  createPlatformRoutes({
    getDb: (env) => env.PLATFORM_DB,            // D1 chứa 3 bảng của kit
    getSecrets: (env) => ({
      current: env.PLATFORM_HMAC_SECRET_CURRENT,
      previous: env.PLATFORM_HMAC_SECRET_PREVIOUS, // chỉ tồn tại trong cửa sổ rotate 24–48h
    }),
    publicKeyB64: LICENSE_PUBLIC_KEY,            // hằng nhúng code — bước 4
    version: APP_VERSION,
    sendResetEmail: async ({ email, resetToken, expiresAt }) => {
      // TODO: nối vào hệ email của app — link dạng https://<app>/dat-lai-mat-khau?token=<resetToken>
      // TUYỆT ĐỐI không log resetToken.
    },
  }),
);
```

### Bước 3 — Thêm licenseGate cho route nghiệp vụ

```ts
import { licenseGate, checkMaxUsers } from "../../packages/platform-kit/src/license-gate";

// Mount TRƯỚC các route nghiệp vụ, SAU khi mount /api/platform.
app.use(
  "/api/*",
  licenseGate({
    loadLicense: async (env) => {
      const row = await env.PLATFORM_DB.prepare("SELECT token FROM platform_license WHERE id = 1")
        .first<{ token: string | null }>();
      return row?.token ?? null;
    },
    publicKeyB64: LICENSE_PUBLIC_KEY,
    // mặc định ownerBypassPaths = ["/api/platform", "/gia-han", "/api/auth"]
    // → owner KHÔNG BAO GIỜ lockout (vẫn login + vào màn gia hạn khi suspended).
  }),
);

// Quota tại điểm ghi (ví dụ route tạo user):
const quota = checkMaxUsers(licenseFromContext(c)!, currentUserCount);
if (!quota.ok) return c.json({ error: quota.error, message: quota.message }, 403);
```

### Bước 4 — Đặt secrets + nhúng public key

```bash
# Secret transport per-tenant (executor provision tự đặt cho tenant WFP;
# app legacy đặt tay — giá trị lấy từ control plane, KHÔNG tự bịa):
wrangler secret put PLATFORM_HMAC_SECRET_CURRENT
# Khi rotate: đẩy khóa mới làm CURRENT, khóa cũ chuyển sang PREVIOUS, hết 24–48h thì xóa:
wrangler secret put PLATFORM_HMAC_SECRET_PREVIOUS
```

Public key license **KHÔNG phải secret** — nhúng thẳng vào code app:

```ts
// src/worker/license-key.ts — lấy từ PlatformAdmin (generateLicenseKeyPair, chạy 1 lần lúc setup)
export const LICENSE_PUBLIC_KEY = "MCowBQYDK2VwAyEA..."; // SPKI base64
```

### Bước 5 — Cron dọn `seen_nonces`

D1 không tự TTL — thêm vào `scheduled()` của app (cron sẵn có của app, không tạo cron riêng
per-tenant — trần 250 cron/account):

```ts
import { cleanupSeenNonces } from "../../packages/platform-kit/src/verify-hmac";

async scheduled(event, env, ctx) {
  ctx.waitUntil(cleanupSeenNonces(env.PLATFORM_DB));
}
```

## Typecheck

```bash
cd packages/platform-kit && npx tsc --noEmit
# (dùng typescript + @cloudflare/workers-types + hono từ node_modules của app cha)
```

## Ghi chú an ninh (đọc trước khi sửa kit)

- Mọi nhánh fail của verify-hmac trả **401 cùng message** `"Chữ ký không hợp lệ."` — đừng
  "cải thiện DX" bằng cách trả lý do chi tiết (đó là oracle cho attacker).
- Nonce INSERT **trước** verify chữ ký (spec §6) — đừng đảo thứ tự dù thấy "tốn dòng DB":
  đảo lại là mở cửa sổ replay giữa 2 invocation.
- `verifyLicenseToken` trả `EXPIRED` **kèm payload** (chữ ký đúng) để gate xét grace 72h —
  các code lỗi khác fail-closed, không grace.
- Response `/api/platform/reset-password` chỉ có `{sent:true}` — token đi thẳng email owner.
