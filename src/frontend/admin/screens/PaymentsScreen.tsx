import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Link2, Loader2, Undo2, X } from "lucide-react";
import { api } from "@/lib/apiClient";
import { can, type AdminUser, type Invoice, type Paged, type Payment } from "@/lib/types";
import { formatDateTime, formatMoney } from "@/lib/format";
import { INVOICE_STATUS, PAYMENT_METHOD, PAYMENT_PROVIDER, PAYMENT_STATUS, statusMeta } from "@/lib/labels";
import { useDebounced } from "@/hooks/useDebounced";
import { cn } from "@/lib/utils";
import { PageHeader } from "@/components/PageHeader";
import { StatusBadge } from "@/components/StatusBadge";
import { TableEmpty, TableSkeleton } from "@/components/DataStates";
import { PagerBar } from "@/components/PagerBar";
import { ReasonDialog } from "@/components/ReasonDialog";
import { SearchSelect, type SearchOption } from "@/components/SearchSelect";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const LIMIT = 20;
const COLS = 7;

const VIEWS = [
  { key: "review", label: "Chờ đối soát" },
  { key: "unmatched", label: "Chưa gán hóa đơn" },
  { key: "all", label: "Tất cả" },
] as const;
type ViewKey = (typeof VIEWS)[number]["key"];

async function searchInvoices(q: string): Promise<SearchOption[]> {
  const res = await api.get<Paged<Invoice>>("/admin/invoices", { q: q || undefined, limit: 10 });
  return res.items.map((inv) => ({
    value: inv.id,
    label: `${inv.number} · ${inv.tenant_name ?? ""} · ${formatMoney(inv.amount)}`,
    hint: statusMeta(INVOICE_STATUS, inv.status).label,
  }));
}

/** Thanh toán & đối soát: hàng đợi needs_review / chưa gán invoice + gán tay + đánh dấu hoàn. */
export default function PaymentsScreen({ user }: { user: AdminUser }) {
  const [params, setParams] = useSearchParams();
  const view: ViewKey = params.get("unmatched") === "1" ? "unmatched" : params.get("needs_review") === "1" ? "review" : "all";
  const provider = params.get("provider") ?? "";
  const status = params.get("status") ?? "";
  const tenantId = params.get("tenant_id") ?? "";
  const page = Math.max(1, Number(params.get("page") ?? "1") || 1);
  const [matchTarget, setMatchTarget] = useState<Payment | null>(null);
  const [refundTarget, setRefundTarget] = useState<Payment | null>(null);

  function setParam(patch: Record<string, string | null>) {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(patch)) {
        if (v === null || v === "") next.delete(k);
        else next.set(k, v);
      }
      return next;
    }, { replace: true });
  }

  function setView(v: ViewKey) {
    setParam({ needs_review: v === "review" ? "1" : null, unmatched: v === "unmatched" ? "1" : null, page: null });
  }

  const listQuery = useQuery({
    queryKey: ["admin", "payments", { view, provider, status, tenantId, page }],
    queryFn: () =>
      api.get<Paged<Payment>>("/admin/payments", {
        needs_review: view === "review" ? "1" : undefined,
        unmatched: view === "unmatched" ? "1" : undefined,
        provider: provider || undefined,
        status: status || undefined,
        tenant_id: tenantId || undefined,
        page,
        limit: LIMIT,
      }),
    placeholderData: keepPreviousData,
  });
  const data = listQuery.data;
  const hasFilter = view !== "all" || Boolean(provider || status || tenantId);
  const isBilling = can(user.role, "billing_admin");

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader
        title="Thanh toán & đối soát"
        description="Tiền về từ payOS/SePay/CK tay — hàng đợi chờ đối soát cần xử lý về 0."
      />

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="flex rounded-md border bg-card p-0.5">
          {VIEWS.map((v) => (
            <button
              key={v.key}
              type="button"
              className={cn(
                "rounded px-3 py-1.5 text-[12.5px] font-medium",
                view === v.key ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:text-foreground",
              )}
              onClick={() => setView(v.key)}
            >
              {v.label}
            </button>
          ))}
        </div>
        <Select value={provider || "all"} onValueChange={(v) => setParam({ provider: v === "all" ? null : v, page: null })}>
          <SelectTrigger className="h-9 w-40" aria-label="Nguồn tiền">
            <SelectValue placeholder="Nguồn" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Mọi nguồn</SelectItem>
            {Object.entries(PAYMENT_PROVIDER).map(([k, v]) => (
              <SelectItem key={k} value={k}>{v}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={status || "all"} onValueChange={(v) => setParam({ status: v === "all" ? null : v, page: null })}>
          <SelectTrigger className="h-9 w-40" aria-label="Trạng thái">
            <SelectValue placeholder="Trạng thái" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Mọi trạng thái</SelectItem>
            {Object.entries(PAYMENT_STATUS).map(([k, v]) => (
              <SelectItem key={k} value={k}>{v.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        {tenantId && (
          <Badge variant="outline" className="h-9 gap-1.5 rounded-md px-2.5 text-[12.5px] font-normal">
            Lọc theo 1 khách hàng
            <button type="button" aria-label="Bỏ lọc khách hàng" onClick={() => setParam({ tenant_id: null, page: null })}>
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          </Badge>
        )}
      </div>

      <div className="overflow-hidden rounded-app border bg-card">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Thời điểm</TableHead>
                <TableHead>Khách hàng</TableHead>
                <TableHead>Nguồn</TableHead>
                <TableHead className="text-right">Số tiền</TableHead>
                <TableHead>Trạng thái</TableHead>
                <TableHead>Hóa đơn</TableHead>
                <TableHead className="text-right">Thao tác</TableHead>
              </TableRow>
            </TableHeader>
            {listQuery.isLoading && <TableSkeleton rows={6} cols={COLS} />}
            {listQuery.isError && (
              <TableEmpty cols={COLS} kind="error" description={(listQuery.error as Error).message} onRetry={() => void listQuery.refetch()} />
            )}
            {data && data.items.length === 0 && (
              <TableEmpty
                cols={COLS}
                kind={hasFilter ? "filtered" : "empty"}
                title={view === "review" ? "Hàng đợi đối soát trống 🎉" : undefined}
                description={view === "review" ? "Không còn giao dịch nào cần xử lý." : "Chưa có giao dịch thanh toán nào."}
                onClearFilter={() => setParam({ needs_review: null, unmatched: null, provider: null, status: null, tenant_id: null, page: null })}
              />
            )}
            {data && data.items.length > 0 && (
              <TableBody>
                {data.items.map((p) => (
                  <TableRow key={p.id}>
                    <TableCell className="whitespace-nowrap text-[13px]">{formatDateTime(p.paid_at ?? p.created_at)}</TableCell>
                    <TableCell>
                      {p.tenant_name ? (
                        <>
                          <div className="max-w-[180px] truncate font-medium">{p.tenant_name}</div>
                          <div className="text-xs text-muted-foreground">{p.tenant_code}</div>
                        </>
                      ) : (
                        <span className="text-[13px] text-muted-foreground">Chưa xác định</span>
                      )}
                    </TableCell>
                    <TableCell className="text-[13px]">
                      {PAYMENT_PROVIDER[p.provider] ?? p.provider}
                      <div className="text-xs text-muted-foreground">{PAYMENT_METHOD[p.method] ?? p.method}</div>
                    </TableCell>
                    <TableCell className="text-right font-medium tabular-nums">{formatMoney(p.amount)}</TableCell>
                    <TableCell>
                      <StatusBadge value={p.status} map={PAYMENT_STATUS} />
                      {p.needs_review === 1 && (
                        <div className="mt-0.5"><Badge variant="outline" className="border-transparent bg-warning/15 text-[10px] text-warning">Chờ đối soát</Badge></div>
                      )}
                      {p.review_note && <div className="mt-0.5 max-w-[220px] truncate text-[11px] text-muted-foreground" title={p.review_note}>{p.review_note}</div>}
                    </TableCell>
                    <TableCell>
                      {p.invoice_number ? (
                        <div className="text-[13px]">
                          <span className="font-mono">{p.invoice_number}</span>
                          {p.invoice_amount !== null && p.invoice_amount !== undefined && p.invoice_amount !== p.amount && (
                            <div className="text-[11px] text-warning">HĐ: {formatMoney(p.invoice_amount)}</div>
                          )}
                        </div>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      {isBilling && (
                        <div className="inline-flex gap-1">
                          {p.status === "succeeded" && (p.invoice_id === null || p.needs_review === 1) && (
                            <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => setMatchTarget(p)}>
                              <Link2 className="mr-1 h-3 w-3" aria-hidden /> Gán HĐ
                            </Button>
                          )}
                          {p.status === "succeeded" && (
                            <Button variant="ghost" size="sm" className="h-7 text-xs text-muted-foreground hover:text-danger" onClick={() => setRefundTarget(p)}>
                              <Undo2 className="mr-1 h-3 w-3" aria-hidden /> Hoàn
                            </Button>
                          )}
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            )}
          </Table>
        </div>
      </div>
      {data && <PagerBar page={data.page} limit={data.limit} total={data.total} onPage={(p) => setParam({ page: p <= 1 ? null : String(p) })} />}

      <MatchPaymentDialog payment={matchTarget} onClose={() => setMatchTarget(null)} />
      <MarkRefundedDialog payment={refundTarget} onClose={() => setRefundTarget(null)} />
    </div>
  );
}

/** Gán tay payment ↔ invoice — khớp tiền + invoice chờ thu sẽ credit ngay (server lo RULE F). */
function MatchPaymentDialog({ payment, onClose }: { payment: Payment | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [invoiceId, setInvoiceId] = useState<string | null>(null);
  const [invoiceLabel, setInvoiceLabel] = useState<string | null>(null);
  const [note, setNote] = useState("");

  useEffect(() => {
    if (payment) { setInvoiceId(null); setInvoiceLabel(null); setNote(""); }
  }, [payment]);

  const mut = useMutation({
    mutationFn: () =>
      api.post<{ credited: boolean }>(`/admin/payments/${payment?.id}/match`, {
        invoice_id: invoiceId,
        note: note.trim() || undefined,
      }),
    onSuccess: (r) => {
      if (r.credited) toast.success("Đã gán và ghi có — dịch vụ được gia hạn.");
      else toast.warning("Đã gán hóa đơn nhưng CHƯA ghi có — xem ghi chú đối soát trên giao dịch.");
      void queryClient.invalidateQueries({ queryKey: ["admin", "payments"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "invoices"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "dashboard"] });
      onClose();
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <Dialog open={payment !== null} onOpenChange={(v) => !v && !mut.isPending && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Gán giao dịch vào hóa đơn</DialogTitle>
          <DialogDescription>
            Giao dịch {payment ? formatMoney(payment.amount) : ""} ({payment ? (PAYMENT_PROVIDER[payment.provider] ?? payment.provider) : ""}
            {payment?.gateway_ref ? ` · ${payment.gateway_ref}` : ""}). Khớp đúng số tiền và hóa đơn đang chờ thu thì hệ thống ghi có ngay.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label>Hóa đơn <span className="text-danger">*</span></Label>
            <SearchSelect
              value={invoiceId}
              valueLabel={invoiceLabel}
              onSelect={(opt) => { setInvoiceId(opt?.value ?? null); setInvoiceLabel(opt?.label ?? null); }}
              fetcher={searchInvoices}
              queryKey="invoices-match"
              placeholder="Tìm theo số HĐ / mã CK…"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="mt-note">Ghi chú đối soát</Label>
            <Textarea id="mt-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="VD: khách ghi sai nội dung CK, đối chiếu sao kê ngày…" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={mut.isPending}>Hủy</Button>
          <Button disabled={!invoiceId || mut.isPending} onClick={() => mut.mutate()}>
            {mut.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden />}
            Gán hóa đơn
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function MarkRefundedDialog({ payment, onClose }: { payment: Payment | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const mut = useMutation({
    mutationFn: (reason: string) => api.post(`/admin/payments/${payment?.id}/mark-refunded`, { reason }),
    onSuccess: () => {
      toast.success("Đã đánh dấu giao dịch đã hoàn tiền.");
      void queryClient.invalidateQueries({ queryKey: ["admin", "payments"] });
      onClose();
    },
    onError: (e) => toast.error(e.message),
  });
  return (
    <ReasonDialog
      open={payment !== null}
      onOpenChange={(v) => !v && onClose()}
      pending={mut.isPending}
      destructive
      title="Đánh dấu đã hoàn tiền"
      description={`Giao dịch ${payment ? formatMoney(payment.amount) : ""} chuyển sang Đã hoàn. Hoàn cả hóa đơn thì dùng nút Hoàn tiền trong chi tiết hóa đơn.`}
      confirmLabel="Đã hoàn tiền"
      onConfirm={(reason) => mut.mutate(reason)}
    />
  );
}
