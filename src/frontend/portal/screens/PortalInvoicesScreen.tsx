import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, CheckCircle2, ReceiptText, TriangleAlert } from "lucide-react";
import { api } from "@/lib/apiClient";
import { daysUntil, formatDate, formatMoney } from "@/lib/format";
import { INVOICE_STATUS } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { StatusBadge } from "@/components/StatusBadge";
import { CardListSkeleton, EmptyState } from "@/components/DataStates";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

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

/**
 * Hóa đơn & thanh toán — SaaS desktop (panel overlay trên desk):
 * hàng stat tổng quan + bảng hóa đơn, hàng chưa trả nổi bật + nút Thanh toán thẳng.
 */
export default function PortalInvoicesScreen() {
  const navigate = useNavigate();
  const query = useQuery({
    queryKey: ["portal", "invoices"],
    queryFn: () => api.get<{ items: PortalInvoice[] }>("/portal/invoices"),
  });
  const items = query.data?.items ?? [];

  if (query.isLoading) return <CardListSkeleton count={5} />;
  if (query.isError) {
    return <EmptyState kind="error" description={(query.error as Error).message} onRetry={() => void query.refetch()} />;
  }

  const unpaid = items.filter((i) => i.status === "issued" || i.status === "overdue");
  const unpaidTotal = unpaid.reduce((s, i) => s + i.amount, 0);
  const paid = items.filter((i) => i.status === "paid");
  const paidTotal = paid.reduce((s, i) => s + i.amount, 0);

  return (
    <div className="space-y-6">
      {/* Stat tổng quan */}
      <div className="grid gap-3 sm:grid-cols-3">
        <div className={cn(
          "rounded-xl border p-4",
          unpaid.length > 0 ? "border-amber-300/60 bg-amber-50 dark:bg-amber-500/10" : "bg-card",
        )}>
          <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-muted-foreground">
            <TriangleAlert className={cn("h-3.5 w-3.5", unpaid.length > 0 && "text-amber-500")} aria-hidden /> Chờ thanh toán
          </div>
          <div className="mt-1 text-2xl font-bold tabular-nums tracking-tight">{formatMoney(unpaidTotal)}</div>
          <div className="mt-0.5 text-xs text-muted-foreground">{unpaid.length} hóa đơn</div>
        </div>
        <div className="rounded-xl border bg-card p-4">
          <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-muted-foreground">
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" aria-hidden /> Đã thanh toán
          </div>
          <div className="mt-1 text-2xl font-bold tabular-nums tracking-tight">{formatMoney(paidTotal)}</div>
          <div className="mt-0.5 text-xs text-muted-foreground">{paid.length} hóa đơn</div>
        </div>
        <div className="rounded-xl border bg-card p-4">
          <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-muted-foreground">
            <ReceiptText className="h-3.5 w-3.5" aria-hidden /> Tổng hóa đơn
          </div>
          <div className="mt-1 text-2xl font-bold tabular-nums tracking-tight">{items.length}</div>
          <div className="mt-0.5 text-xs text-muted-foreground">toàn bộ lịch sử</div>
        </div>
      </div>

      {items.length === 0 ? (
        <EmptyState kind="empty" title="Chưa có hóa đơn nào" description="Hóa đơn sẽ xuất hiện ở đây khi tới kỳ gia hạn dịch vụ." />
      ) : (
        <div className="overflow-hidden rounded-xl border bg-card">
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="w-[160px]">Số hóa đơn</TableHead>
                <TableHead>Kỳ dịch vụ</TableHead>
                <TableHead>Hạn thanh toán</TableHead>
                <TableHead>Trạng thái</TableHead>
                <TableHead className="text-right">Số tiền</TableHead>
                <TableHead className="w-[130px]" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((inv) => {
                const payable = inv.status === "issued" || inv.status === "overdue";
                const days = daysUntil(inv.due_at);
                return (
                  <TableRow
                    key={inv.id}
                    className={cn("cursor-pointer", payable && "bg-amber-50/60 dark:bg-amber-500/5")}
                    onClick={() => navigate(`/portal/invoices/${inv.id}`)}
                  >
                    <TableCell className="font-mono text-[13px] font-medium">{inv.number}</TableCell>
                    <TableCell className="text-[13px] text-muted-foreground">
                      {inv.period_start ? `${formatDate(inv.period_start)} – ${formatDate(inv.period_end)}` : formatDate(inv.issued_at)}
                    </TableCell>
                    <TableCell className="text-[13px]">
                      {inv.status === "paid" ? (
                        <span className="text-muted-foreground">Đã trả {formatDate(inv.paid_at)}</span>
                      ) : (
                        <>
                          {formatDate(inv.due_at)}
                          {payable && days !== null && (
                            <span className={cn("ml-1 text-xs", days < 0 ? "font-semibold text-red-500" : days <= 3 ? "text-amber-600" : "text-muted-foreground")}>
                              ({days < 0 ? `quá ${-days} ngày` : `còn ${days} ngày`})
                            </span>
                          )}
                        </>
                      )}
                    </TableCell>
                    <TableCell><StatusBadge value={inv.status} map={INVOICE_STATUS} className="text-[10.5px]" /></TableCell>
                    <TableCell className="text-right text-[13.5px] font-bold tabular-nums">{formatMoney(inv.amount)}</TableCell>
                    <TableCell className="text-right">
                      {payable ? (
                        <Button size="sm" className="h-7 px-3 text-xs" onClick={(e) => { e.stopPropagation(); navigate(`/portal/invoices/${inv.id}`); }}>
                          Thanh toán
                        </Button>
                      ) : (
                        <span className="inline-flex items-center gap-0.5 text-xs text-muted-foreground">
                          Xem <ArrowRight className="h-3 w-3" aria-hidden />
                        </span>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
