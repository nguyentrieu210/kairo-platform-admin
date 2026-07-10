import { useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowLeft, CheckCircle2, Copy, CreditCard, Loader2, ShieldCheck } from "lucide-react";
import { api, ApiError } from "@/lib/apiClient";
import { formatDate, formatMoney } from "@/lib/format";
import { INVOICE_STATUS } from "@/lib/labels";
import { StatusBadge } from "@/components/StatusBadge";
import { CardListSkeleton, EmptyState } from "@/components/DataStates";
import { Button } from "@/components/ui/button";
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

/**
 * Chi tiết hóa đơn — SaaS 2 cột: trái = hóa đơn + dòng chi tiết; phải = panel thanh toán
 * INLINE (payOS nếu có + CK tay theo mã), poll tự xác nhận khi tiền về. Không dialog.
 */
export default function PortalInvoiceDetailScreen() {
  const { id = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const queryClient = useQueryClient();
  const [intent, setIntent] = useState<PayIntent | null>(null);
  // Poll khi: đã tạo mã thanh toán, hoặc vừa quay về từ payOS (?payment=return).
  const [polling, setPolling] = useState(params.get("payment") === "return");

  const query = useQuery({
    queryKey: ["portal", "invoice", id],
    queryFn: () => api.get<InvoiceDetail>(`/portal/invoices/${id}`),
  });
  const inv = query.data?.invoice;
  const payable = inv?.status === "issued" || inv?.status === "overdue";

  const statusQuery = useQuery({
    queryKey: ["portal", "invoice-status", id],
    queryFn: () => api.get<{ status: string; paid_at: string | null }>(`/portal/invoices/${id}/status`),
    enabled: polling && payable === true,
    refetchInterval: 4_000,
  });
  useEffect(() => {
    if (statusQuery.data?.status === "paid") {
      setPolling(false);
      setIntent(null);
      toast.success("Đã nhận thanh toán — dịch vụ được gia hạn. Cảm ơn bạn! 🎉");
      void queryClient.invalidateQueries({ queryKey: ["portal"] });
    }
  }, [statusQuery.data?.status, queryClient]);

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

  const lineItems = query.data?.items ?? [];

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-3">
        <Button variant="outline" size="sm" asChild>
          <Link to="/portal/invoices"><ArrowLeft className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Danh sách</Link>
        </Button>
        <h2 className="font-mono text-[15px] font-semibold tracking-tight">{inv.number}</h2>
        <StatusBadge value={inv.status} map={INVOICE_STATUS} />
      </div>

      <div className="grid gap-5 lg:grid-cols-[1fr,360px]">
        {/* Cột trái: hóa đơn */}
        <div className="space-y-4">
          <div className="rounded-xl border bg-card p-5">
            <div className="text-[12.5px] font-medium uppercase tracking-wide text-muted-foreground">Tổng tiền</div>
            <div className="mt-1 text-3xl font-bold tabular-nums tracking-tight">{formatMoney(inv.amount)}</div>
            <dl className="mt-4 grid gap-x-8 gap-y-2 text-[13px] sm:grid-cols-2">
              <div className="flex justify-between gap-2 sm:block">
                <dt className="text-muted-foreground">Ngày phát hành</dt>
                <dd className="font-medium sm:mt-0.5">{formatDate(inv.issued_at)}</dd>
              </div>
              <div className="flex justify-between gap-2 sm:block">
                <dt className="text-muted-foreground">Hạn thanh toán</dt>
                <dd className="font-medium sm:mt-0.5">{formatDate(inv.due_at)}</dd>
              </div>
              {inv.period_start && (
                <div className="flex justify-between gap-2 sm:block">
                  <dt className="text-muted-foreground">Kỳ dịch vụ</dt>
                  <dd className="font-medium sm:mt-0.5">{formatDate(inv.period_start)} – {formatDate(inv.period_end)}</dd>
                </div>
              )}
              <div className="flex justify-between gap-2 sm:block">
                <dt className="text-muted-foreground">Mã thanh toán</dt>
                <dd className="font-mono font-medium sm:mt-0.5">{inv.payment_ref_code}</dd>
              </div>
            </dl>
          </div>

          <div className="overflow-hidden rounded-xl border bg-card">
            <div className="border-b px-5 py-3 text-[12.5px] font-semibold uppercase tracking-wide text-muted-foreground">Chi tiết dịch vụ</div>
            <ul className="divide-y">
              {lineItems.map((it) => (
                <li key={it.id} className="flex items-start justify-between gap-3 px-5 py-3 text-[13.5px]">
                  <span className="min-w-0 flex-1">{it.description}{it.qty > 1 ? ` × ${it.qty}` : ""}</span>
                  <span className="font-semibold tabular-nums">{formatMoney(it.amount)}</span>
                </li>
              ))}
              <li className="flex items-center justify-between gap-3 bg-muted/40 px-5 py-3 text-[13.5px] font-bold">
                <span>Tổng cộng</span>
                <span className="tabular-nums">{formatMoney(inv.amount)}</span>
              </li>
            </ul>
          </div>
        </div>

        {/* Cột phải: panel thanh toán inline */}
        <div className="space-y-3 lg:sticky lg:top-0">
          {inv.status === "paid" ? (
            <div className="rounded-xl border border-emerald-300/60 bg-emerald-50 p-5 text-center dark:bg-emerald-500/10">
              <CheckCircle2 className="mx-auto h-9 w-9 text-emerald-500" aria-hidden />
              <div className="mt-2 text-[15px] font-semibold">Đã thanh toán</div>
              <div className="mt-0.5 text-[13px] text-muted-foreground">
                {inv.paid_at ? `Nhận tiền ${formatDate(inv.paid_at)}` : ""} — dịch vụ đã được gia hạn. Cảm ơn bạn!
              </div>
            </div>
          ) : payable ? (
            <div className="rounded-xl border bg-card p-5">
              <div className="text-[12.5px] font-semibold uppercase tracking-wide text-muted-foreground">Thanh toán</div>
              {!intent ? (
                <>
                  <p className="mt-2 text-[13px] text-muted-foreground">
                    Hệ thống tự xác nhận và gia hạn dịch vụ NGAY khi nhận được tiền.
                  </p>
                  <Button className="mt-4 w-full" size="lg" disabled={intentMut.isPending} onClick={() => intentMut.mutate()}>
                    {intentMut.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden /> : <CreditCard className="mr-2 h-4 w-4" aria-hidden />}
                    Thanh toán {formatMoney(inv.amount)}
                  </Button>
                </>
              ) : (
                <div className="mt-3 space-y-3">
                  {intent.checkout_url && (
                    <Button className="w-full" size="lg" asChild>
                      <a href={intent.checkout_url} target="_blank" rel="noreferrer">
                        <CreditCard className="mr-2 h-4 w-4" aria-hidden /> Thanh toán qua payOS (QR/thẻ)
                      </a>
                    </Button>
                  )}
                  <div className="rounded-lg border p-3.5">
                    <div className="mb-2 text-[13px] font-semibold">{intent.checkout_url ? "Hoặc chuyển khoản thủ công" : "Chuyển khoản ngân hàng"}</div>
                    <div className="space-y-2.5 text-[13px]">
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
                        <span className="text-muted-foreground">Nội dung CK</span>
                        <span className="inline-flex items-center gap-1.5 font-mono font-bold">
                          {intent.qr_note}
                          <button type="button" aria-label="Sao chép nội dung CK" className="text-muted-foreground hover:text-foreground" onClick={() => copy(intent.qr_note, "nội dung CK")}>
                            <Copy className="h-3.5 w-3.5" aria-hidden />
                          </button>
                        </span>
                      </div>
                    </div>
                    <p className="mt-2.5 rounded-md bg-amber-50 px-2.5 py-2 text-[11.5px] leading-snug text-amber-700 dark:bg-amber-500/10 dark:text-amber-400">
                      Chuyển ĐÚNG số tiền và ĐÚNG nội dung <span className="font-mono font-semibold">{intent.qr_note}</span> để hệ thống tự khớp — sai nội dung sẽ phải đối soát tay (chậm hơn).
                    </p>
                  </div>
                  <div className="flex items-center justify-center gap-2 text-[12.5px] text-muted-foreground">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                    Đang chờ tiền về — trang tự cập nhật khi thanh toán thành công.
                  </div>
                </div>
              )}
              <div className="mt-4 flex items-center justify-center gap-1.5 border-t pt-3 text-[11.5px] text-muted-foreground">
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden /> Xác nhận tự động qua webhook ngân hàng — an toàn &amp; tức thì
              </div>
            </div>
          ) : (
            <div className="rounded-xl border bg-card p-5 text-center text-[13px] text-muted-foreground">
              Hóa đơn ở trạng thái không thể thanh toán.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
