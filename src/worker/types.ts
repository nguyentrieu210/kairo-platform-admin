import type { Context } from "hono";

/**
 * Bindings từ wrangler.toml — control plane AppWeb.
 * CONTROL_DB (appweb-control) là DB duy nhất của control plane; KHÔNG trộn dữ liệu nghiệp vụ khách.
 * (Tên cố ý KHÁC "PLATFORM_DB" — mỗi tenant app có PLATFORM_DB nội bộ riêng của nó.)
 */
export type Env = {
  CONTROL_DB: D1Database;
  FILES: R2Bucket;
  /** KV mapping hostname → user Worker script (appweb-dispatch đọc, control plane ghi). */
  DISPATCH_MAP: KVNamespace;
  APP_VERSION?: string;
  PORTAL_HOST?: string;
  /** Pepper trộn vào mật khẩu (wrangler secret put PASSWORD_SALT). */
  PASSWORD_SALT?: string;
  /** Bảo vệ /api/setup (wrangler secret put SETUP_TOKEN). BẮT BUỘC ở prod. */
  SETUP_TOKEN?: string;
  /** Khóa PRIVATE Ed25519 ký license (PKCS8 base64). Tenant chỉ giữ public key. Bất biến #3. */
  LICENSE_PRIVATE_KEY?: string;
  /** Khóa PRIVATE Ed25519 ký SSO ticket Hub (PKCS8 base64) — RIÊNG khỏi key license. */
  SSO_PRIVATE_KEY?: string;
  /** payOS: verify webhook + tạo payment link. */
  PAYOS_CLIENT_ID?: string;
  PAYOS_API_KEY?: string;
  PAYOS_CHECKSUM_KEY?: string;
  /** SePay: Apikey header của webhook đối soát. */
  SEPAY_WEBHOOK_APIKEY?: string;
  /** Token executor provisioning báo tiến độ (POST /api/admin/jobs/:id/report). */
  PROVISIONER_TOKEN?: string;
};

/** 5 role control plane — ma trận RBAC ở SAAS_PLATFORM_OPERATIONS.md §8, enforce ở SERVER. */
export type PlatformRole = "super_admin" | "operator" | "billing_admin" | "support" | "viewer";

/** User control plane đã xác thực (không bao giờ gồm password_hash). */
export type AuthUser = {
  id: string;
  email: string;
  name: string;
  role: PlatformRole;
};

/** User Portal (khách) đã xác thực — scope CỨNG theo tenant_id của session. */
export type PortalUser = {
  id: string;
  tenant_id: string;
  email: string;
  name: string;
  is_owner: number;
};

export type Variables = {
  user: AuthUser;
  portalUser: PortalUser;
  sessionToken: string;
};

export type AppContext = Context<{ Bindings: Env; Variables: Variables }>;
export type AppEnv = { Bindings: Env; Variables: Variables };

/** Trạng thái lifecycle tenant (RULE H). */
export type TenantStatus =
  | "trial" | "active" | "past_due" | "grace" | "limited"
  | "suspended" | "cancelled" | "terminated" | "manual_hold";
