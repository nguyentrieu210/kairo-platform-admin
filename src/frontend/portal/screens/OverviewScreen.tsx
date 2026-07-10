import { Link } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowRight, ExternalLink, Loader2, Users } from "lucide-react";
import { api, ApiError } from "@/lib/apiClient";
import type { TenantStatus } from "@/lib/types";
import { daysUntil, formatDate, formatMoney } from "@/lib/format";
import { BILLING_PERIOD, INVOICE_STATUS, SUBSCRIPTION_STATUS } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { StatusBadge } from "@/components/StatusBadge";
import { CardListSkeleton, EmptyState } from "@/components/DataStates";
import { Button } from "@/components/ui/button";
import type { PortalMe } from "../PortalApp";

export type PortalOverview = {
  tenant: { id: string; code: string; name: string; status: TenantStatus; contact_email: string | null; contact_phone: string | null; tax_code: string | null };
  instances: DeskApp[];
  subscriptions: {
    id: string; app_instance_id: string | null; status: string; billing_period: "month" | "year";
    current_period_start: string | null; current_period_end: string | null; cancel_at_period_end: number;
    trial_end: string | null; plan_id: string; plan_key: string; plan_name: string; price_month: number; app_key: string;
  }[];
  unpaid_invoices: { id: string; number: string; status: string; amount: number; currency: string; payment_ref_code: string; issued_at: string | null; due_at: string | null }[];
};

export type DeskApp = {
  id: string; app_key: string; app_name: string | null; base_url: string | null;
  deploy_status: string; health_status: string | null; version: string | null;
  access_level?: "admin" | "member";
};

export type PortalDesk = {
  tenant: { code: string; name: string; status: TenantStatus };
  items: DeskApp[];
};

/**
 * Tổng quan Portal = Kairo Desk (BRD_HUB_SSO §7):
 * - Owner: banner + hóa đơn cần trả + lưới app (SSO 1 chạm) + gói/hạn + lối vào Nhân viên.
 * - Member: banner + lưới app ĐƯỢC CẤP (GET /portal/desk) — không thấy hóa đơn/gói.
 */
export default function OverviewScreen({ me }: { me: PortalMe }) {
  return me.user.is_owner ? <OwnerOverview me={me} /> : <MemberDesk />;
}

/** Bấm tile → POST /sso/launch → mở app bằng ticket (vào thẳng, không login lại). */
function useOpenApp() {
  const launch = useMutation({
    mutationFn: (app_instance_id: string) =>
      api.post<{ launch_url: string }>("/portal/sso/launch", { app_instance_id }),
  });
  const openApp = (id: string) => {
    // Mở tab TRƯỚC khi await (tránh popup-blocker); app đích là của mình nên tin cậy.
    const w = window.open("about:blank", "_blank");
    launch.mutate(id, {
      onSuccess: (d) => {
        if (w) w.location.href = d.launch_url;
        else window.location.href = d.launch_url;
      },
      onError: (e) => {
        w?.close();
        toast.error(e instanceof ApiError ? e.message : "Không mở được ứng dụng, thử lại sau.");
      },
    });
  };
  return { openApp, launching: launch.isPending, launchingId: launch.variables };
}

function AppTiles({ items, emptyDescription }: { items: DeskApp[]; emptyDescription: string }) {
  const { openApp, launching, launchingId } = useOpenApp();
  if (items.length === 0) {
    return <EmptyState kind="empty" title="Chưa có ứng dụng" description={emptyDescription} />;
  }
  return (
    <div className="space-y-2">
      {items.map((ins) => {
        const ready = ins.deploy_status === "healthy" && !!ins.base_url;
        const busy = launching && launchingId === ins.id;
        return (
          <div key={ins.id} className="flex items-center gap-3 rounded-app border bg-card p-3.5">
            <div className="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-primary/10 text-[13px] font-bold text-primary">
              {(ins.app_name ?? ins.app_key).slice(0, 1).toUpperCase()}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-[13.5px] font-semibold">{ins.app_name ?? ins.app_key}</span>
                {ins.access_level === "admin" && (
                  <span className="rounded bg-locked/10 px-1 text-[10px] font-medium text-locked">Quản trị</span>
                )}
              </div>
              <div className="text-xs text-muted-foreground">
                {ins.version ? `v${ins.version} · ` : ""}
                {ready || ins.health_status === "ok" ? (
                  <span className="text-success">Đang chạy tốt</span>
                ) : ins.deploy_status === "pending" || ins.deploy_status === "provisioning" ? (
                  "Đang khởi tạo…"
                ) : ins.health_status && ins.health_status !== "ok" ? (
                  <span className="text-warning">Đang được kiểm tra</span>
                ) : (
                  "—"
                )}
              </div>
            </div>
            <Button size="sm" onClick={() => openApp(ins.id)} disabled={!ready || busy}>
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <>Mở <ExternalLink className="ml-1 h-3 w-3" aria-hidden /></>}
            </Button>
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// MEMBER — desk thuần: chỉ app được cấp (BE /portal/desk đã lọc theo grants).
// ---------------------------------------------------------------------------
function MemberDesk() {
  const query = useQuery({
    queryKey: ["portal", "desk"],
    queryFn: () => api.get<PortalDesk>("/portal/desk"),
    staleTime: 30_000,
  });
  if (query.isLoading) return <CardListSkeleton count={3} />;
  if (query.isError || !query.data) {
    return <EmptyState kind="error" description={(query.error as Error | null)?.message} onRetry={() => void query.refetch()} />;
  }
  const d = query.data;
  return (
    <div className="space-y-4">
      <StatusBanner status={d.tenant.status} hasUnpaid={false} ownerOnlyBilling />
      <section>
        <h2 className="mb-2 text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">Ứng dụng của bạn</h2>
        <AppTiles items={d.items} emptyDescription="Bạn chưa được cấp ứng dụng nào. Liên hệ chủ tài khoản công ty để được cấp quyền." />
      </section>
      <p className="pt-2 text-center text-[11px] text-muted-foreground">
        Mã khách hàng: <span className="font-mono">{d.tenant.code}</span>
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// OWNER — desk + hóa đơn cần trả + gói/hạn + lối vào quản lý nhân viên.
// ---------------------------------------------------------------------------
function OwnerOverview({ me }: { me: PortalMe }) {
  const query = useQuery({
    queryKey: ["portal", "overview"],
    queryFn: () => api.get<PortalOverview>("/portal/overview"),
    staleTime: 30_000,
  });
  const d = query.data;

  if (query.isLoading) return <CardListSkeleton count={4} />;
  if (query.isError || !d) {
    return <EmptyState kind="error" description={(query.error as Error | null)?.message} onRetry={() => void query.refetch()} />;
  }

  const status = d.tenant.status;

  return (
    <div className="space-y-4">
      <StatusBanner status={status} hasUnpaid={d.unpaid_invoices.length > 0} />

      {/* Hóa đơn cần thanh toán */}
      {d.unpaid_invoices.length > 0 && (
        <section>
          <h2 className="mb-2 text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">Cần thanh toán</h2>
          <div className="space-y-2">
            {d.unpaid_invoices.map((inv) => {
              const days = daysUntil(inv.due_at);
              return (
                <Link
                  key={inv.id}
                  to={`/portal/invoices/${inv.id}`}
                  className="flex items-center gap-3 rounded-app border border-warning/40 bg-card p-3.5 hover:shadow-soft"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[13px] font-medium">{inv.number}</span>
                      <StatusBadge value={inv.status} map={INVOICE_STATUS} className="text-[10.5px]" />
                    </div>
                    <div className="mt-0.5 text-xs text-muted-foreground">
                      Hạn {formatDate(inv.due_at)}
                      {days !== null && (
                        <span className={cn("ml-1", days < 0 ? "text-danger" : days <= 3 ? "text-warning" : "")}>
                          ({days < 0 ? `quá ${-days} ngày` : `còn ${days} ngày`})
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-[15px] font-bold tabular-nums">{formatMoney(inv.amount)}</div>
                    <div className="inline-flex items-center gap-0.5 text-xs font-medium text-primary">
                      Thanh toán <ArrowRight className="h-3 w-3" aria-hidden />
                    </div>
                  </div>
                </Link>
              );
            })}
          </div>
        </section>
      )}

      {/* Ứng dụng của bạn — SSO 1 chạm */}
      <section>
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">Ứng dụng của bạn</h2>
          <Button variant="ghost" size="sm" asChild>
            <Link to="/portal/members"><Users className="mr-1 h-3.5 w-3.5" aria-hidden /> Nhân viên</Link>
          </Button>
        </div>
        <AppTiles items={d.instances} emptyDescription="Liên hệ Kairo để được tư vấn và kích hoạt ứng dụng đầu tiên." />
      </section>

      {/* Gói & hạn dùng */}
      {d.subscriptions.length > 0 && (
        <section>
          <h2 className="mb-2 text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">Gói &amp; hạn dùng</h2>
          <div className="space-y-2">
            {d.subscriptions.map((s) => {
              const days = daysUntil(s.current_period_end);
              return (
                <div key={s.id} className="rounded-app border bg-card p-3.5">
                  <div className="flex items-center gap-2">
                    <span className="text-[13.5px] font-semibold">{s.plan_name}</span>
                    <span className="text-xs text-muted-foreground">({s.app_key})</span>
                    <StatusBadge value={s.status} map={SUBSCRIPTION_STATUS} className="ml-auto text-[10.5px]" />
                  </div>
                  <div className="mt-1 text-xs text-muted-foreground">
                    {formatMoney(s.price_month)}/tháng · {BILLING_PERIOD[s.billing_period] ?? s.billing_period}
                    {s.current_period_end && (
                      <>
                        {" · dùng tới "}
                        <span className={cn("font-medium", days !== null && days <= 7 ? "text-warning" : "text-foreground")}>
                          {formatDate(s.current_period_end)}
                        </span>
                        {days !== null && days >= 0 && ` (còn ${days} ngày)`}
                      </>
                    )}
                    {s.cancel_at_period_end === 1 && <span className="text-danger"> · sẽ dừng cuối kỳ</span>}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="mt-2 text-right">
            <Button variant="ghost" size="sm" asChild>
              <Link to="/portal/plans">Xem gói &amp; nâng cấp <ArrowRight className="ml-1 h-3.5 w-3.5" aria-hidden /></Link>
            </Button>
          </div>
        </section>
      )}

      <p className="pt-2 text-center text-[11px] text-muted-foreground">
        Mã khách hàng: <span className="font-mono">{me.tenant.code}</span>
      </p>
    </div>
  );
}

/** Banner trạng thái dịch vụ — suspended/limited vẫn thanh toán được (đường thoát). */
function StatusBanner({ status, hasUnpaid, ownerOnlyBilling = false }: { status: TenantStatus; hasUnpaid: boolean; ownerOnlyBilling?: boolean }) {
  if (status === "active" || status === "trial") return null;
  const cfg: Record<string, { className: string; text: string }> = {
    past_due: { className: "border-warning/40 bg-warning/10 text-warning", text: "Có hóa đơn quá hạn — vui lòng thanh toán để dịch vụ không bị gián đoạn." },
    grace: { className: "border-warning/40 bg-warning/10 text-warning", text: "Dịch vụ đang trong thời gian ân hạn — thanh toán sớm để tránh bị giới hạn." },
    limited: { className: "border-orange-500/40 bg-orange-500/10 text-orange-600 dark:text-orange-400", text: "Dịch vụ đang ở chế độ CHỈ ĐỌC do quá hạn — thanh toán để mở lại đầy đủ." },
    suspended: { className: "border-danger/40 bg-danger/10 text-danger", text: "Dịch vụ đang tạm khóa. Thanh toán hóa đơn để tự động mở lại, hoặc liên hệ hỗ trợ." },
    manual_hold: { className: "border-locked/40 bg-locked/10 text-locked", text: "Tài khoản đang được rà soát — thanh toán tạm khóa, vui lòng liên hệ hỗ trợ." },
    cancelled: { className: "border-border bg-muted text-muted-foreground", text: "Dịch vụ đã hủy. Liên hệ hỗ trợ nếu muốn kích hoạt lại." },
    terminated: { className: "border-border bg-muted text-muted-foreground", text: "Dịch vụ đã chấm dứt." },
  };
  const c = cfg[status];
  if (!c) return null;
  return (
    <div className={cn("rounded-app border px-3.5 py-2.5 text-[13px] font-medium", c.className)}>
      {c.text}
      {hasUnpaid && status !== "manual_hold" && (
        <Link to="/portal/invoices" className="ml-1 underline underline-offset-2">Xem hóa đơn →</Link>
      )}
      {ownerOnlyBilling && <span className="ml-1">Liên hệ chủ tài khoản công ty để xử lý.</span>}
    </div>
  );
}
