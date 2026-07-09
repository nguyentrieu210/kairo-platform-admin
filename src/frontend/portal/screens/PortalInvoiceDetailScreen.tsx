import { useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowLeft, CheckCircle2, Copy, CreditCard, Loader2 } from "lucide-react";
import { api, ApiError } from "@/lib/apiClient";
import { formatDate, formatMoney } from "@/lib/format";
import { INVOICE_STATUS } from "@/lib/labels";
import { StatusBadge } from "@/components/StatusBadge";
import { CardListSkeleton, EmptyState } from "@/components/DataStates";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import type { PortalInvoice } from "./PortalInvoicesScreen";

type InvoiceDetail = {
  invoice: PortalInvoice;
  items: { id: string; description: string; qty: number; unit_amount: number; amount: number }[];
};

type PayIntent = {
  payment_ref_code: string;
  amount: number;
  currency: string;
  qr_note: string;
  checkout_url?: string;
  qr_code?: string;
};

/** Chi tiết hóa đơn + thanh toán: payOS (nếu có) hoặc CK tay theo mã; poll tự xác nhận khi tiền về. */
export default function PortalInvoiceDetailScreen() {
  const { id = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const queryClient = useQueryClient();
  const [intent, setIntent] = useState<PayIntent | null>(null);
  const [payOpen, setPayOpen] = useState(false);
  // Poll khi: đang mở hộp thanh toán, hoặc vừa quay về từ payOS (?payment=return).
  const [polling, setPolling] = useState(params.get("payment") === "return");

  const query = useQuery({
    queryKey: ["portal", "invoice", id],
    queryFn: () => api.get<InvoiceDetail>(`/portal/invoices/${id}`),
  });
  const inv = query.data?.invoice;
  const payable = inv?.status === "issued" || inv?.status === "overdue";

  // Poll trạng thái — webhook về là hóa đơn chuyển paid.
  const statusQuery = useQuery({
    queryKey: ["portal", "invoice-status", id],
    queryFn: () => api.get<{ status: string; paid_at: string | null }>(`/portal/invoices/${id}/status`),
    enabled: polling && payable === true,
    refetchInterval: 4_000,
  });
  useEffect(() => {
    if (statusQuery.data?.status === "paid") {
      setPolling(false);
      setPayOpen(false);
      toast.success("Đã nhận thanh toán — dịch vụ được gia hạn. Cảm ơn bạn! 🎉");
      void queryClient.invalidateQueries({ queryKey: ["portal"] });
    }
  }, [statusQuery.data?.status, queryClient]);

  // Vừa quay về từ payOS: dọn query param, giữ polling một lúc.
  useEffect(() => {
    const p = params.get("payment");
    if (p) {
      if (p === "cancel") toast.info("Bạn đã hủy phiên thanh toán — có thể thanh toán lại bất cứ lúc nào.");
      setParams((prev) => {
        const next = new URLSearchParams(prev);
        next.delete("payment");
        return next;
      }, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const intentMut = useMutation({
    mutationFn: () => api.post<PayIntent>(`/portal/invoices/${id}/pay-intent`),
    onSuccess: (r) => {
      setIntent(r);
      setPayOpen(true);
      setPolling(true);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === "TENANT_ON_HOLD") {
        toast.error("Tài khoản đang được rà soát — thanh toán tạm khóa, vui lòng liên hệ hỗ trợ.");
        return;
      }
      toast.error(e.message);
    },
  });

  function copy(text: string, label: string) {
    void navigator.clipboard.writeText(text).then(
      () => toast.success(`Đã sao chép ${label}.`),
      () => toast.error("Không sao chép được — chọn tay và copy."),
    );
  }

  if (query.isLoading) return <CardListSkeleton count={3} />;
  if (query.isError || !inv) {
    return (
      <EmptyState
        kind="error"
        description={(query.error as Error | null)?.message}
        onRetry={() => void query.refetch()}
        action={<Button variant="outline" size="sm" asChild><Link to="/portal/invoices"><ArrowLeft className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Về danh sách</Link></Button>}
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="icon" asChild aria-label="Quay lại">
          <Link to="/portal/invoices"><ArrowLeft className="h-4 w-4" aria-hidden /></Link>
        </Button>
        <h1 className="font-mono text-base font-semibold tracking-tight">{inv.number}</h1>
        <StatusBadge value={inv.status} map={INVOICE_STATUS} className="ml-auto" />
      </div>

      {polling && payable && (
        <div className="flex items-center gap-2 rounded-app border border-primary/40 bg-primary/5 px-3.5 py-2.5 text-[13px] text-primary">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          Đang chờ xác nhận thanh toán — trang tự cập nhật khi tiền về.
        </div>
      )}

      {inv.status === "paid" && (
        <div className="flex items-center gap-2 rounded-app border border-success/40 bg-success/10 px-3.5 py-2.5 text-[13px] font-medium text-success">
          <CheckCircle2 className="h-4 w-4" aria-hidden />
          Đã thanh toán {inv.paid_at ? formatDate(inv.paid_at) : ""} — cảm ơn bạn!
        </div>
      )}

      <div className="rounded-app border bg-card p-4">
        <div className="flex items-baseline justify-between">
          <span className="text-[13px] text-muted-foreground">Số tiền</span>
          <span className="text-xl font-bold tabular-nums">{formatMoney(inv.amount)}</span>
        </div>
        <div className="mt-1 flex items-baseline justify-between text-[13px]">
          <span className="text-muted-foreground">Hạn thanh toán</span>
          <span className="font-medium">{formatDate(inv.due_at)}</span>
        </div>
        {inv.period_start && (
          <div className="mt-1 flex items-baseline justify-between text-[13px]">
            <span className="text-muted-foreground">Kỳ dịch vụ</span>
            <span className="font-medium">{formatDate(inv.period_start)} – {formatDate(inv.period_end)}</span>
          </div>
        )}
      </div>

      <div className="rounded-app border bg-card">
        <div className="border-b px-4 py-2.5 text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">Chi tiết</div>
        <ul className="divide-y">
          {(query.data?.items ?? []).map((it) => (
            <li key={it.id} className="flex items-start justify-between gap-3 px-4 py-2.5 text-[13px]">
              <span className="min-w-0 flex-1">{it.description}{it.qty > 1 ? ` × ${it.qty}` : ""}</span>
              <span className="font-medium tabular-nums">{formatMoney(it.amount)}</span>
            </li>
          ))}
        </ul>
      </div>

      {payable && (
        <Button className="w-full" size="lg" disabled={intentMut.isPending} onClick={() => intentMut.mutate()}>
          {intentMut.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden /> : <CreditCard className="mr-2 h-4 w-4" aria-hidden />}
          Thanh toán {formatMoney(inv.amount)}
        </Button>
      )}

      {/* Hộp thanh toán: payOS (nếu có) + CK tay theo mã — nội dung CK PHẢI đúng mã */}
      <Dialog open={payOpen} onOpenChange={setPayOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Thanh toán hóa đơn {inv.number}</DialogTitle>
            <DialogDescription>Hệ thống tự xác nhận và gia hạn ngay khi nhận được tiền.</DialogDescription>
          </DialogHeader>
          {intent && (
            <div className="space-y-3">
              {intent.checkout_url && (
                <Button className="w-full" size="lg" asChild>
                  <a href={intent.checkout_url} target="_blank" rel="noreferrer">
                    <CreditCard className="mr-2 h-4 w-4" aria-hidden /> Thanh toán qua payOS (QR/thẻ)
                  </a>
                </Button>
              )}
              <div className="rounded-app border p-3">
                <div className="mb-2 text-[13px] font-semibold">{intent.checkout_url ? "Hoặc chuyển khoản thủ công" : "Chuyển khoản ngân hàng"}</div>
                <div className="space-y-2 text-[13px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">Số tiền</span>
                    <span className="inline-flex items-center gap-1.5 font-bold tabular-nums">
                      {formatMoney(intent.amount)}
                      <button type="button" aria-label="Sao chép số tiền" className="text-muted-foreground hover:text-foreground" onClick={() => copy(String(intent.amount), "số tiền")}>
                        <Copy className="h-3.5 w-3.5" aria-hidden />
                      </button>
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">Nội dung CK (bắt buộc)</span>
                    <span className="inline-flex items-center gap-1.5 font-mono font-bold">
                      {intent.qr_note}
                      <button type="button" aria-label="Sao chép nội dung CK" className="text-muted-foreground hover:text-foreground" onClick={() => copy(intent.qr_note, "nội dung CK")}>
                        <Copy className="h-3.5 w-3.5" aria-hidden />
                      </button>
                    </span>
                  </div>
                </div>
                <p className="mt-2 text-[11.5px] text-warning">
                  Chuyển ĐÚNG số tiền và ĐÚNG nội dung "{intent.qr_note}" để hệ thống tự khớp — sai nội dung sẽ phải đối soát tay (chậm hơn).
                </p>
              </div>
              <div className="flex items-center justify-center gap-2 text-[12.5px] text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                Đang chờ tiền về — hộp này tự đóng khi thanh toán thành công.
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
