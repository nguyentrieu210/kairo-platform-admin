import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { api } from "@/lib/apiClient";
import { formatDate, formatMoney } from "@/lib/format";
import { INVOICE_STATUS } from "@/lib/labels";
import { StatusBadge } from "@/components/StatusBadge";
import { CardListSkeleton, EmptyState } from "@/components/DataStates";

export type PortalInvoice = {
  id: string;
  number: string;
  status: string;
  amount: number;
  currency: string;
  payment_ref_code: string;
  period_start?: string | null;
  period_end?: string | null;
  issued_at: string | null;
  due_at: string | null;
  paid_at: string | null;
};

/** Danh sách hóa đơn của khách (không thấy nháp) — chưa trả nổi lên đầu do BE sort created DESC. */
export default function PortalInvoicesScreen() {
  const query = useQuery({
    queryKey: ["portal", "invoices"],
    queryFn: () => api.get<{ items: PortalInvoice[] }>("/portal/invoices"),
  });
  const items = query.data?.items ?? [];

  if (query.isLoading) return <CardListSkeleton count={5} />;
  if (query.isError) {
    return <EmptyState kind="error" description={(query.error as Error).message} onRetry={() => void query.refetch()} />;
  }

  return (
    <div className="space-y-3">
      <h1 className="text-base font-semibold tracking-tight">Hóa đơn</h1>
      {items.length === 0 ? (
        <EmptyState kind="empty" title="Chưa có hóa đơn nào" description="Hóa đơn sẽ xuất hiện ở đây khi tới kỳ gia hạn dịch vụ." />
      ) : (
        <div className="space-y-2">
          {items.map((inv) => (
            <Link key={inv.id} to={`/portal/invoices/${inv.id}`} className="flex items-center gap-3 rounded-app border bg-card p-3.5 hover:shadow-soft">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[13px] font-medium">{inv.number}</span>
                  <StatusBadge value={inv.status} map={INVOICE_STATUS} className="text-[10.5px]" />
                </div>
                <div className="mt-0.5 text-xs text-muted-foreground">
                  {inv.status === "paid" && inv.paid_at
                    ? `Đã thanh toán ${formatDate(inv.paid_at)}`
                    : inv.due_at
                      ? `Hạn thanh toán ${formatDate(inv.due_at)}`
                      : formatDate(inv.issued_at)}
                </div>
              </div>
              <div className="text-[14px] font-bold tabular-nums">{formatMoney(inv.amount)}</div>
              <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
