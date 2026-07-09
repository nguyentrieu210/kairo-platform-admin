/** Kiểu dữ liệu FE — bám shape THẬT của response worker (src/worker/routes/*.ts). */

export type AdminRole = "super_admin" | "operator" | "billing_admin" | "support" | "viewer";

export type AdminUser = { id: string; email: string; name: string; role: AdminRole };

export type PortalUser = { id: string; tenant_id: string; email: string; name: string; is_owner: number };

export type PortalTenant = { code: string; name: string; status: TenantStatus };

export type TenantStatus =
  | "trial" | "active" | "past_due" | "grace" | "limited"
  | "suspended" | "cancelled" | "terminated" | "manual_hold";

export type Tenant = {
  id: string;
  code: string;
  name: string;
  contact_email: string | null;
  contact_phone: string | null;
  tax_code: string | null;
  status: TenantStatus;
  pre_hold_status?: TenantStatus | null;
  suspend_reason: "overdue" | "operational" | null;
  terminated_scheduled_at: string | null;
  retained_until?: string | null;
  data_permanent: number;
  notes?: string | null;
  created_at: string;
  updated_at: string;
  // Chỉ có ở GET list:
  instance_count?: number;
  active_subscriptions?: number;
  nearest_period_end?: string | null;
};

export type AppInstance = {
  id: string;
  app_key: string;
  app_name?: string | null;
  runtime_kind: "wfp" | "legacy_worker";
  worker_name?: string | null;
  dispatch_script_name?: string | null;
  version: string | null;
  deploy_status: "pending" | "provisioning" | "deployed" | "healthy" | "failed" | "rolled_back";
  health_status: string | null;
  healthy_at: string | null;
  base_url: string | null;
  created_at: string;
};

export type TenantDomain = {
  id: string;
  app_instance_id: string | null;
  domain: string;
  is_primary: number;
  verified_at: string | null;
};

export type SubscriptionStatus = "trialing" | "pending_payment" | "active" | "past_due" | "cancelled" | "expired";

export type Subscription = {
  id: string;
  tenant_id: string;
  app_instance_id: string | null;
  plan_id: string;
  pending_plan_id?: string | null;
  status: SubscriptionStatus;
  billing_period: "month" | "year";
  current_period_start: string | null;
  current_period_end: string | null;
  cancel_at_period_end: number;
  trial_end: string | null;
  created_at?: string;
  // Join:
  tenant_code?: string;
  tenant_name?: string;
  tenant_status?: TenantStatus;
  app_key?: string;
  plan_key?: string;
  plan_name?: string;
  price_month?: number;
  pending_plan_name?: string | null;
  deploy_status?: string | null;
  base_url?: string | null;
};

export type InvoiceStatus = "draft" | "issued" | "paid" | "overdue" | "void" | "refunded";

export type Invoice = {
  id: string;
  tenant_id: string;
  subscription_id: string | null;
  number: string;
  status: InvoiceStatus;
  amount: number;
  currency: string;
  payment_ref_code: string;
  period_start: string | null;
  period_end: string | null;
  issued_at: string | null;
  due_at: string | null;
  paid_at: string | null;
  created_at: string;
  tenant_code?: string;
  tenant_name?: string;
  tenant_status?: TenantStatus;
};

export type InvoiceItem = {
  id: string;
  description: string;
  qty: number;
  unit_amount: number;
  amount: number;
  meta_json?: string | null;
};

export type Payment = {
  id: string;
  tenant_id: string | null;
  invoice_id: string | null;
  provider: "payos" | "sepay" | "manual";
  method: "gateway" | "bank_transfer";
  status: "pending" | "succeeded" | "failed" | "refunded";
  amount: number;
  currency?: string;
  gateway_ref: string | null;
  needs_review: number;
  review_note: string | null;
  matched_by: string | null;
  paid_at: string | null;
  created_at: string;
  invoice_number?: string | null;
  invoice_status?: string | null;
  invoice_amount?: number | null;
  tenant_code?: string | null;
  tenant_name?: string | null;
};

export type CatalogApp = {
  id: string;
  key: string;
  name: string;
  description: string | null;
  repo: string | null;
  current_version: string | null;
  template_ref: string | null;
  is_active: number;
  instance_count?: number;
  created_at: string;
};

export type Plan = {
  id: string;
  app_key: string;
  key: string;
  name: string;
  price_month: number;
  currency?: string;
  trial_days: number;
  is_active: number;
  sort: number;
  features?: Record<string, unknown>;
};

export type PricingRule = {
  id: string;
  kind: "bundle_discount" | "annual_bonus";
  params_json: string;
  is_active: number;
  created_at: string;
};

export type LifecycleEvent = {
  id: string;
  from_status: string | null;
  to_status: string;
  reason: string | null;
  actor: string;
  created_at: string;
};

export type DeployJob = {
  id: string;
  tenant_id: string;
  app_key: string;
  kind: "provision" | "deploy" | "rollback" | "terminate_cleanup";
  target_version: string | null;
  status: "pending" | "running" | "succeeded" | "failed" | "rolled_back";
  current_step: string | null;
  steps_json: string | null;
  started_at?: string | null;
  finished_at?: string | null;
  error_msg?: string | null;
  created_at: string;
  tenant_code?: string;
  tenant_name?: string;
};

export type JobStep = { step: string; status: "running" | "succeeded" | "failed"; at: string; error?: string };

export type Ticket = {
  id: string;
  tenant_id: string;
  app_instance_id: string | null;
  subject: string;
  status: "open" | "pending" | "resolved" | "closed";
  priority: "low" | "normal" | "high" | "urgent";
  assignee: string | null;
  created_by: string;
  created_by_type: "customer" | "staff" | "system";
  created_at: string;
  updated_at: string;
  tenant_code?: string;
  tenant_name?: string;
};

export type TicketMessage = {
  id: string;
  author?: string;
  author_type: "customer" | "staff";
  body: string;
  internal?: number;
  created_at: string;
};

export type TicketAttachment = {
  id: string;
  message_id: string | null;
  name: string;
  size: number;
  content_type: string | null;
  created_at: string;
};

export type AuditLog = {
  id: string;
  actor: string;
  actor_role: string | null;
  action: string;
  tenant_id: string | null;
  target: string | null;
  reason: string | null;
  ip: string | null;
  user_agent: string | null;
  meta_json: string | null;
  created_at: string;
};

export type NotificationLog = {
  id: string;
  tenant_id: string | null;
  channel: "email" | "in_app";
  event_key: string;
  dedup_key: string;
  payload_json: string | null;
  status: "queued" | "sent" | "failed";
  sent_at: string | null;
  created_at: string;
  tenant_code?: string | null;
  tenant_name?: string | null;
};

export type DunningPreviewItem = {
  tenant_id: string;
  tenant_name: string;
  subscription_id: string;
  invoice_id: string;
  invoice_number: string;
  amount: number;
  due_at: string | null;
  billing_period: string;
  milestone: string;
  milestone_date: string;
  due_now: boolean;
  message: string;
};

export type UsageSnapshot = {
  id: string;
  tenant_id: string;
  app_instance_id: string;
  captured_at: string;
  users_count: number | null;
  storage_mb: number | null;
  records_count: number | null;
  extra_json: string | null;
  tenant_code?: string;
  tenant_name?: string;
  app_key?: string;
  app_name?: string | null;
};

export type BackupJob = {
  id: string;
  tenant_id: string;
  app_instance_id: string | null;
  kind: "manual" | "scheduled" | "pre_migration" | "pre_terminate";
  status: "pending" | "running" | "succeeded" | "failed";
  file_key: string | null;
  size_bytes: number | null;
  retained_until: string | null;
  finished_at: string | null;
  created_at: string;
  tenant_code?: string;
  tenant_name?: string;
};

export type HealthCheck = {
  id: string;
  checked_at: string;
  ok: number;
  http_status: number | null;
  latency_ms: number | null;
  version: string | null;
  error: string | null;
};

export type DashboardData = {
  tenants_by_status: Record<string, number>;
  mrr: number;
  arr: number;
  active_subscriptions: number;
  overdue_invoices: { count: number; amount: number };
  expiring_30d: number;
  jobs: { pending: number; running: number };
  unhealthy_instances: number;
  payments_needs_review: number;
};

export type Paged<T> = { items: T[]; total: number; page: number; limit: number };
export type OffsetPaged<T> = { items: T[]; total?: number; limit: number; offset: number };

/** RBAC phía UI (ẩn nút) — backend vẫn là chốt chặn thật. super_admin luôn qua. */
export function can(role: AdminRole | undefined, ...roles: AdminRole[]): boolean {
  if (!role) return false;
  return role === "super_admin" || roles.includes(role);
}
