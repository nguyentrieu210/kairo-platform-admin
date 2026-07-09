import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Banknote, HeartPulse, ReceiptText, Rocket } from "lucide-react";
import { api } from "@/lib/apiClient";
import type { AdminUser, DashboardData } from "@/lib/types";
import { formatMoney, formatNumber } from "@/lib/format";
import { TENANT_STATUS, statusMeta } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState, StatCardsSkeleton } from "@/components/DataStates";
import { Badge } from "@/components/ui/badge";

const STATUS_ORDER = ["trial", "active", "past_due", "grace", "limited", "suspended", "manual_hold", "cancelled", "terminated"];

/** Tổng quan control plane: doanh thu, khách hàng theo trạng thái, hàng đợi cần chú ý. */
export default function DashboardScreen({ user }: { user: AdminUser }) {
  const query = useQuery({
    queryKey: ["admin", "dashboard"],
    queryFn: () => api.get<DashboardData>("/admin/dashboard"),
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
  const d = query.data;

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Tổng quan" description={`Chào ${user.name} — tình hình nền tảng lúc này.`} />

      {query.isLoading && (
        <div className="space-y-4">
          <StatCardsSkeleton count={4} />
          <StatCardsSkeleton count={4} />
        </div>
      )}
      {query.isError && (
        <EmptyState kind="error" description={(query.error as Error).message} onRetry={() => void query.refetch()} />
      )}

      {d && (
        <div className="space-y-5">
          {/* KPI doanh thu */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard label="MRR (doanh thu/tháng)" value={formatMoney(d.mrr)} accent />
            <StatCard label="ARR (doanh thu/năm)" value={formatMoney(d.arr)} />
            <StatCard label="Thuê bao đang hiệu lực" value={formatNumber(d.active_subscriptions)} />
            <StatCard
              label="Thuê bao hết hạn trong 30 ngày"
              value={formatNumber(d.expiring_30d)}
              warn={d.expiring_30d > 0}
              to="/thue-bao?status=active"
            />
          </div>

          {/* Hàng đợi cần chú ý */}
          <section>
            <h2 className="mb-2 text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">Cần chú ý</h2>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <AttentionCard
                to="/hoa-don?status=overdue"
                icon={ReceiptText}
                label="Hóa đơn quá hạn"
                value={d.overdue_invoices.count}
                sub={d.overdue_invoices.count > 0 ? formatMoney(d.overdue_invoices.amount) : "Không có khoản nào quá hạn"}
              />
              <AttentionCard
                to="/thanh-toan?needs_review=1"
                icon={Banknote}
                label="Thanh toán chờ đối soát"
                value={d.payments_needs_review}
                sub={d.payments_needs_review > 0 ? "Cần gán hóa đơn / review" : "Hàng đợi trống"}
              />
              <AttentionCard
                to="/van-hanh"
                icon={HeartPulse}
                label="Instance không khỏe"
                value={d.unhealthy_instances}
                sub={d.unhealthy_instances > 0 ? "Kiểm tra health / rollback" : "Tất cả instance khỏe mạnh"}
              />
              <AttentionCard
                to="/jobs"
                icon={Rocket}
                label="Job provisioning"
                value={d.jobs.pending + d.jobs.running}
                sub={`${formatNumber(d.jobs.pending)} chờ chạy · ${formatNumber(d.jobs.running)} đang chạy`}
                neutral
              />
            </div>
          </section>

          {/* Khách hàng theo trạng thái lifecycle */}
          <section>
            <h2 className="mb-2 text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">
              Khách hàng theo trạng thái · tổng {formatNumber(Object.values(d.tenants_by_status).reduce((s, n) => s + n, 0))}
            </h2>
            <div className="flex flex-wrap gap-2">
              {STATUS_ORDER.filter((s) => (d.tenants_by_status[s] ?? 0) > 0).map((s) => {
                const meta = statusMeta(TENANT_STATUS, s);
                return (
                  <Link key={s} to={`/khach-hang?status=${s}`} className="group">
                    <Badge variant="outline" className={cn("gap-1.5 px-2.5 py-1 text-[12.5px] font-medium group-hover:ring-2 group-hover:ring-primary/20", meta.className)}>
                      {meta.label}
                      <span className="font-bold tabular-nums">{formatNumber(d.tenants_by_status[s])}</span>
                    </Badge>
                  </Link>
                );
              })}
              {Object.keys(d.tenants_by_status).length === 0 && (
                <EmptyState
                  kind="empty"
                  title="Chưa có khách hàng nào"
                  description="Tạo khách hàng đầu tiên ở màn Khách hàng, sau đó bán thuê bao ở màn Thuê bao & bán mới."
                  className="w-full"
                />
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

function StatCard({ label, value, accent, warn, to }: { label: string; value: string; accent?: boolean; warn?: boolean; to?: string }) {
  const body = (
    <div className={cn("rounded-app border bg-card p-4 transition-shadow", to && "hover:shadow-soft")}>
      <div className="text-[12.5px] text-muted-foreground">{label}</div>
      <div className={cn("mt-1 text-xl font-bold tabular-nums tracking-tight", accent && "text-primary", warn && "text-warning")}>{value}</div>
    </div>
  );
  return to ? <Link to={to}>{body}</Link> : body;
}

function AttentionCard({
  to,
  icon: Icon,
  label,
  value,
  sub,
  neutral,
}: {
  to: string;
  icon: typeof ReceiptText;
  label: string;
  value: number;
  sub?: string;
  neutral?: boolean;
}) {
  const hot = value > 0 && !neutral;
  return (
    <Link to={to} className={cn("rounded-app border bg-card p-4 transition-shadow hover:shadow-soft", hot && "border-danger/40")}>
      <div className="flex items-center gap-2 text-[12.5px] text-muted-foreground">
        <Icon className={cn("h-4 w-4", hot && "text-danger")} aria-hidden />
        {label}
      </div>
      <div className={cn("mt-1 text-xl font-bold tabular-nums tracking-tight", hot && "text-danger")}>{formatNumber(value)}</div>
      {sub && <div className="mt-0.5 text-[12px] text-muted-foreground">{sub}</div>}
    </Link>
  );
}
