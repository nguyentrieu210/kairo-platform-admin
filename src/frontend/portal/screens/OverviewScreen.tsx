import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, ExternalLink } from "lucide-react";
import { api } from "@/lib/apiClient";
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
  instances: { id: string; app_key: string; app_name: string | null; base_url: string | null; deploy_status: string; health_status: string | null; version: string | null }[];
  subscriptions: {
    id: string; app_instance_id: string | null; status: string; billing_period: "month" | "year";
    current_period_start: string | null; current_period_end: string | null; cancel_at_period_end: number;
    trial_end: string | null; plan_id: string; plan_key: string; plan_name: string; price_month: number; app_key: string;
  }[];
  unpaid_invoices: { id: string; number: string; status: string; amount: number; currency: string; payment_ref_code: string; issued_at: string | null; due_at: string | null }[];
};

/** Tổng quan Portal: cảnh báo trạng thái + hóa đơn cần trả + app đang thuê + gói/hạn. */
export default function OverviewScreen({ me }: { me: PortalMe }) {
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

      {/* Ứng dụng của bạn */}
      <section>
        <h2 className="mb-2 text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">Ứng dụng của bạn</h2>
        {d.instances.length === 0 ? (
          <EmptyState kind="empty" title="Chưa có ứng dụng" description="Liên hệ AppWeb để được tư vấn và kích hoạt ứng dụng đầu tiên." />
        ) : (
          <div className="space-y-2">
            {d.instances.map((ins) => (
              <div key={ins.id} className="flex items-center gap-3 rounded-app border bg-card p-3.5">
                <div className="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-primary/10 text-[13px] font-bold text-primary">
                  {(ins.app_name ?? ins.app_key).slice(0, 1).toUpperCase()}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13.5px] font-semibold">{ins.app_name ?? ins.app_key}</div>
                  <div className="text-xs text-muted-foreground">
                    {ins.version ? `v${ins.version} · ` : ""}
                    {ins.deploy_status === "healthy" || ins.health_status === "ok" ? (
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
                {ins.base_url && (
                  <Button size="sm" variant="outline" asChild>
                    <a href={ins.base_url} target="_blank" rel="noreferrer">
                      Mở app <ExternalLink className="ml-1 h-3 w-3" aria-hidden />
                    </a>
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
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
function StatusBanner({ status, hasUnpaid }: { status: TenantStatus; hasUnpaid: boolean }) {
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
    </div>
  );
}
