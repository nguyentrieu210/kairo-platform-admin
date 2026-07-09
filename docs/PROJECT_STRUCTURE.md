# PROJECT STRUCTURE — Platform Admin

- `src/frontend/` — 1 SPA 2 mặt (phân nhánh tại `App.tsx`):
  - `lib/` apiClient (2 phiên admin/portal, Bearer+cookie, upload/download) · types (bám shape worker) · labels (nhãn VN + màu badge) · format (VND, dd/MM/yyyy) · linkSources (fetcher SearchSelect).
  - `components/` dùng chung: DataStates (skeleton/empty 4 trạng thái), StatusBadge, ReasonDialog (action nguy hiểm bắt lý do), MoneyInput, PagerBar, SearchSelect (Link field), PageHeader + `components/ui/` shadcn.
  - `admin/` AdminApp (me/401→Login) · AdminShell (sidebar+Ctrl+K) · `screens/` 13 màn.
  - `portal/` PortalApp · PortalLogin · PortalShell (bottom-nav) · `screens/` 7 màn mobile-first.
- `src/worker/` — Hono API: `routes/` 15 modules (auth, tenants, subscriptions, invoices, payments, webhooks, catalog, dunning, jobs+executor, ops, tickets, users, audit, portal, setup) · `lib/` (hmac, license Ed25519, lifecycle, billing, cron, audit…) · `middleware/auth.ts` (RBAC 5 role).
- `migrations/control/` — CONTROL_DB 30 bảng · `packages/platform-kit/` SDK nhúng vào tenant app · `dispatch/` + `scripts/provision.mjs` executor · `scripts/verify.mjs` gate + `scripts/smoke-api.mjs` QA 33 checks.
