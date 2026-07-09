import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Copy, Loader2, Plus, Search, Trash2, X } from "lucide-react";
import { api, ApiError } from "@/lib/apiClient";
import {
  can, type AdminUser, type Invoice, type InvoiceItem, type Paged, type Payment, type Subscription,
} from "@/lib/types";
import { formatDate, formatDateTime, formatMoney } from "@/lib/format";
import { INVOICE_STATUS, PAYMENT_PROVIDER, PAYMENT_STATUS } from "@/lib/labels";
import { searchTenants } from "@/lib/linkSources";
import { useDebounced } from "@/hooks/useDebounced";
import { PageHeader } from "@/components/PageHeader";
import { StatusBadge } from "@/components/StatusBadge";
import { TableEmpty, TableSkeleton, EmptyState } from "@/components/DataStates";
import { PagerBar } from "@/components/PagerBar";
import { ReasonDialog } from "@/components/ReasonDialog";
import { MoneyInput } from "@/components/MoneyInput";
import { SearchSelect } from "@/components/SearchSelect";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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

type InvoiceDetail = { item: Invoice; items: InvoiceItem[]; payments: Payment[] };

/** Hóa đơn: danh sách + tạo tay + chi tiết (phát hành / hủy / hoàn tiền / ghi nhận CK tay). */
export default function InvoicesScreen({ user }: { user: AdminUser }) {
  const [params, setParams] = useSearchParams();
  const status = params.get("status") ?? "";
  const tenantId = params.get("tenant_id") ?? "";
  const page = Math.max(1, Number(params.get("page") ?? "1") || 1);
  const [search, setSearch] = useState(params.get("q") ?? "");
  const q = useDebounced(search.trim());
  const [createOpen, setCreateOpen] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);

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

  useEffect(() => {
    if (q !== (params.get("q") ?? "")) setParam({ q: q || null, page: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  // Deep-link ?inv=<id> (từ màn khách hàng) mở thẳng chi tiết.
  useEffect(() => {
    const inv = params.get("inv");
    if (inv) {
      setDetailId(inv);
      setParam({ inv: null });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params]);

  const listQuery = useQuery({
    queryKey: ["admin", "invoices", { status, tenantId, q, page }],
    queryFn: () =>
      api.get<Paged<Invoice>>("/admin/invoices", {
        status: status || undefined,
        tenant_id: tenantId || undefined,
        q: q || undefined,
        page,
        limit: LIMIT,
      }),
    placeholderData: keepPreviousData,
  });
  const data = listQuery.data;
  const hasFilter = Boolean(status || q || tenantId);

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Hóa đơn" description="Toàn bộ hóa đơn nền tảng — phát hành, thu tiền, hủy, hoàn.">
        {can(user.role, "billing_admin") && (
          <Button onClick={() => setCreateOpen(true)}>
            <Plus className="mr-1.5 h-4 w-4" aria-hidden /> Tạo hóa đơn
          </Button>
        )}
      </PageHeader>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Tìm số HĐ, mã CK…"
            className="h-9 w-64 pl-8"
            aria-label="Tìm hóa đơn"
          />
        </div>
        <Select value={status || "all"} onValueChange={(v) => setParam({ status: v === "all" ? null : v, page: null })}>
          <SelectTrigger className="h-9 w-44" aria-label="Lọc trạng thái">
            <SelectValue placeholder="Trạng thái" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Tất cả trạng thái</SelectItem>
            {Object.entries(INVOICE_STATUS).map(([k, v]) => (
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
                <TableHead>Số HĐ</TableHead>
                <TableHead>Khách hàng</TableHead>
                <TableHead>Trạng thái</TableHead>
                <TableHead className="text-right">Số tiền</TableHead>
                <TableHead>Mã CK</TableHead>
                <TableHead>Hạn thanh toán</TableHead>
                <TableHead>Đã thu</TableHead>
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
                description={hasFilter ? undefined : "Hóa đơn được tạo tự động khi bán thuê bao, hoặc tạo tay tại đây."}
                onClearFilter={() => {
                  setSearch("");
                  setParam({ status: null, q: null, tenant_id: null, page: null });
                }}
              />
            )}
            {data && data.items.length > 0 && (
              <TableBody>
                {data.items.map((inv) => (
                  <TableRow key={inv.id} className="cursor-pointer" onClick={() => setDetailId(inv.id)}>
                    <TableCell className="font-mono text-[13px]">{inv.number}</TableCell>
                    <TableCell>
                      <div className="max-w-[220px] truncate font-medium">{inv.tenant_name}</div>
                      <div className="text-xs text-muted-foreground">{inv.tenant_code}</div>
                    </TableCell>
                    <TableCell><StatusBadge value={inv.status} map={INVOICE_STATUS} /></TableCell>
                    <TableCell className="text-right font-medium tabular-nums">{formatMoney(inv.amount)}</TableCell>
                    <TableCell className="font-mono text-[13px]">{inv.payment_ref_code}</TableCell>
                    <TableCell className="text-[13px]">{formatDate(inv.due_at)}</TableCell>
                    <TableCell className="text-[13px]">{inv.paid_at ? formatDate(inv.paid_at) : "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            )}
          </Table>
        </div>
      </div>
      {data && <PagerBar page={data.page} limit={data.limit} total={data.total} onPage={(p) => setParam({ page: p <= 1 ? null : String(p) })} />}

      <CreateInvoiceDialog open={createOpen} onOpenChange={setCreateOpen} onCreated={(id) => setDetailId(id)} defaultTenantId={tenantId || null} />
      <InvoiceDetailDialog user={user} invoiceId={detailId} onClose={() => setDetailId(null)} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tạo hóa đơn tay: chọn khách (Link field) + items tự do; trạng thái nháp
// ---------------------------------------------------------------------------
type DraftItem = { description: string; qty: number; unit_amount: number | null };

function CreateInvoiceDialog({
  open, onOpenChange, onCreated, defaultTenantId,
}: {
  open: boolean; onOpenChange: (v: boolean) => void; onCreated: (id: string) => void; defaultTenantId: string | null;
}) {
  const queryClient = useQueryClient();
  const [tenantId, setTenantId] = useState<string | null>(null);
  const [tenantLabel, setTenantLabel] = useState<string | null>(null);
  const [subscriptionId, setSubscriptionId] = useState<string>("none");
  const [dueDate, setDueDate] = useState("");
  const [items, setItems] = useState<DraftItem[]>([{ description: "", qty: 1, unit_amount: null }]);

  useEffect(() => {
    if (open) {
      setTenantId(defaultTenantId);
      setTenantLabel(null);
      setSubscriptionId("none");
      setDueDate("");
      setItems([{ description: "", qty: 1, unit_amount: null }]);
    }
  }, [open, defaultTenantId]);

  const subsQuery = useQuery({
    queryKey: ["admin", "subscriptions", { tenant_id: tenantId, forInvoice: true }],
    queryFn: () => api.get<Paged<Subscription>>("/admin/subscriptions", { tenant_id: tenantId, limit: 100 }),
    enabled: open && !!tenantId,
  });

  const total = useMemo(() => items.reduce((s, it) => s + (it.unit_amount ?? 0) * it.qty, 0), [items]);
  const valid =
    !!tenantId &&
    items.length > 0 &&
    items.every((it) => it.description.trim().length > 0 && it.unit_amount !== null) &&
    total > 0;

  const mut = useMutation({
    mutationFn: () =>
      api.post<{ item: Invoice }>("/admin/invoices", {
        tenant_id: tenantId,
        subscription_id: subscriptionId !== "none" ? subscriptionId : undefined,
        due_at: dueDate ? new Date(`${dueDate}T23:59:59`).toISOString() : undefined,
        items: items.map((it) => ({ description: it.description.trim(), qty: it.qty, unit_amount: it.unit_amount ?? 0 })),
      }),
    onSuccess: (d) => {
      toast.success(`Đã tạo hóa đơn nháp ${d.item.number}.`);
      void queryClient.invalidateQueries({ queryKey: ["admin", "invoices"] });
      onOpenChange(false);
      onCreated(d.item.id);
    },
    onError: (e) => toast.error(e.message),
  });

  function setItem(idx: number, patch: Partial<DraftItem>) {
    setItems((prev) => prev.map((it, i) => (i === idx ? { ...it, ...patch } : it)));
  }

  return (
    <Dialog open={open} onOpenChange={(v) => !mut.isPending && onOpenChange(v)}>
      <DialogContent className="flex max-h-[85dvh] flex-col sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Tạo hóa đơn</DialogTitle>
          <DialogDescription>Hóa đơn tạo ở trạng thái Nháp — bấm "Phát hành" trong chi tiết để có hiệu lực thu tiền.</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>Khách hàng <span className="text-danger">*</span></Label>
              <SearchSelect
                value={tenantId}
                valueLabel={tenantLabel}
                onSelect={(opt) => {
                  setTenantId(opt?.value ?? null);
                  setTenantLabel(opt?.label ?? null);
                  setSubscriptionId("none");
                }}
                fetcher={searchTenants}
                queryKey="tenants"
                placeholder="Chọn khách hàng…"
              />
            </div>
            <div className="space-y-1.5">
              <Label>Gắn thuê bao (tùy chọn)</Label>
              <Select value={subscriptionId} onValueChange={setSubscriptionId} disabled={!tenantId}>
                <SelectTrigger><SelectValue placeholder="Không gắn" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Không gắn thuê bao</SelectItem>
                  {(subsQuery.data?.items ?? []).map((s) => (
                    <SelectItem key={s.id} value={s.id}>{s.app_key} · {s.plan_name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ci-due">Hạn thanh toán (bỏ trống = +7 ngày khi phát hành)</Label>
            <Input id="ci-due" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} className="w-56" />
          </div>

          <div className="space-y-2">
            <Label>Dòng hàng <span className="text-danger">*</span></Label>
            {items.map((it, idx) => (
              <div key={idx} className="flex items-start gap-2">
                <Input
                  value={it.description}
                  onChange={(e) => setItem(idx, { description: e.target.value })}
                  placeholder="Diễn giải (VD: Phí thuê KeToan gói Chuyên nghiệp 12 tháng)"
                  className="flex-1"
                />
                <Input
                  type="number"
                  min={1}
                  value={it.qty}
                  onChange={(e) => setItem(idx, { qty: Math.max(1, Number(e.target.value) || 1) })}
                  className="w-16 text-right tabular-nums"
                  aria-label="Số lượng"
                />
                <div className="w-40">
                  <MoneyInput value={it.unit_amount} onChange={(v) => setItem(idx, { unit_amount: v })} placeholder="Đơn giá" aria-label="Đơn giá" />
                </div>
                <Button
                  variant="ghost" size="icon" className="h-9 w-9 shrink-0 text-muted-foreground hover:text-danger"
                  aria-label="Xóa dòng"
                  disabled={items.length <= 1}
                  onClick={() => setItems((prev) => prev.filter((_, i) => i !== idx))}
                >
                  <Trash2 className="h-4 w-4" aria-hidden />
                </Button>
              </div>
            ))}
            <div className="flex items-center justify-between">
              <Button variant="outline" size="sm" onClick={() => setItems((prev) => [...prev, { description: "", qty: 1, unit_amount: null }])}>
                <Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Thêm dòng
              </Button>
              <div className="text-[13px]">
                Tổng: <span className="font-bold tabular-nums">{formatMoney(total)}</span>
              </div>
            </div>
          </div>
        </div>
        <DialogFooter className="shrink-0">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={mut.isPending}>Hủy</Button>
          <Button disabled={!valid || mut.isPending} onClick={() => mut.mutate()}>
            {mut.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden />}
            Tạo hóa đơn nháp
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Chi tiết hóa đơn + hành động theo trạng thái
// ---------------------------------------------------------------------------
function InvoiceDetailDialog({ user, invoiceId, onClose }: { user: AdminUser; invoiceId: string | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [voidOpen, setVoidOpen] = useState(false);
  const [refundOpen, setRefundOpen] = useState(false);
  const [manualPayOpen, setManualPayOpen] = useState(false);

  const query = useQuery({
    queryKey: ["admin", "invoice", invoiceId],
    queryFn: () => api.get<InvoiceDetail>(`/admin/invoices/${invoiceId}`),
    enabled: invoiceId !== null,
  });
  const inv = query.data?.item;

  function refresh() {
    void queryClient.invalidateQueries({ queryKey: ["admin", "invoice", invoiceId] });
    void queryClient.invalidateQueries({ queryKey: ["admin", "invoices"] });
    void queryClient.invalidateQueries({ queryKey: ["admin", "payments"] });
    void queryClient.invalidateQueries({ queryKey: ["admin", "dashboard"] });
  }

  const issueMut = useMutation({
    mutationFn: () => api.post(`/admin/invoices/${invoiceId}/issue`, {}),
    onSuccess: () => { toast.success("Đã phát hành hóa đơn."); refresh(); },
    onError: (e) => toast.error(e.message),
  });
  const voidMut = useMutation({
    mutationFn: (reason: string) => api.post(`/admin/invoices/${invoiceId}/void`, { reason }),
    onSuccess: () => { toast.success("Đã hủy hóa đơn."); setVoidOpen(false); refresh(); },
    onError: (e) => toast.error(e.message),
  });
  const refundMut = useMutation({
    mutationFn: (reason: string) => api.post(`/admin/invoices/${invoiceId}/refund`, { reason }),
    onSuccess: () => { toast.success("Đã đánh dấu hoàn tiền hóa đơn."); setRefundOpen(false); refresh(); },
    onError: (e) => toast.error(e.message),
  });

  const isBilling = can(user.role, "billing_admin");

  return (
    <Dialog open={invoiceId !== null} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="flex max-h-[85dvh] flex-col sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2">
            <span className="font-mono">{inv?.number ?? "Hóa đơn"}</span>
            {inv && <StatusBadge value={inv.status} map={INVOICE_STATUS} />}
          </DialogTitle>
          {inv && (
            <DialogDescription>
              {inv.tenant_name} ({inv.tenant_code})
              {inv.period_start && <> · kỳ {formatDate(inv.period_start)} – {formatDate(inv.period_end)}</>}
            </DialogDescription>
          )}
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
          {query.isLoading && (
            <div className="flex items-center justify-center py-10 text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
            </div>
          )}
          {query.isError && <EmptyState kind="error" description={(query.error as Error).message} onRetry={() => void query.refetch()} />}

          {inv && query.data && (
            <>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <MetaBox label="Số tiền" value={formatMoney(inv.amount)} strong />
                <MetaBox
                  label="Mã CK (VietQR)"
                  value={
                    <span className="inline-flex items-center gap-1.5 font-mono">
                      {inv.payment_ref_code}
                      <button
                        type="button" aria-label="Sao chép mã CK" className="text-muted-foreground hover:text-foreground"
                        onClick={() => {
                          void navigator.clipboard.writeText(inv.payment_ref_code).then(
                            () => toast.success("Đã sao chép mã CK."),
                            () => toast.error("Không sao chép được."),
                          );
                        }}
                      >
                        <Copy className="h-3.5 w-3.5" aria-hidden />
                      </button>
                    </span>
                  }
                />
                <MetaBox label="Hạn thanh toán" value={formatDate(inv.due_at)} />
                <MetaBox label="Đã thu" value={inv.paid_at ? formatDateTime(inv.paid_at) : "—"} />
              </div>

              <div className="overflow-hidden rounded-app border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Diễn giải</TableHead>
                      <TableHead className="w-14 text-right">SL</TableHead>
                      <TableHead className="w-32 text-right">Đơn giá</TableHead>
                      <TableHead className="w-32 text-right">Thành tiền</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {query.data.items.map((it) => (
                      <TableRow key={it.id}>
                        <TableCell className="text-[13px]">{it.description}</TableCell>
                        <TableCell className="text-right tabular-nums">{it.qty}</TableCell>
                        <TableCell className="text-right tabular-nums">{formatMoney(it.unit_amount)}</TableCell>
                        <TableCell className="text-right font-medium tabular-nums">{formatMoney(it.amount)}</TableCell>
                      </TableRow>
                    ))}
                    <TableRow className="hover:bg-transparent">
                      <TableCell colSpan={3} className="text-right text-[13px] font-medium">Tổng cộng</TableCell>
                      <TableCell className="text-right font-bold tabular-nums">{formatMoney(inv.amount)}</TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
              </div>

              <div>
                <h3 className="mb-1.5 text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">Giao dịch thanh toán</h3>
                {query.data.payments.length === 0 ? (
                  <p className="text-[13px] text-muted-foreground">Chưa có giao dịch nào cho hóa đơn này.</p>
                ) : (
                  <ul className="space-y-1.5">
                    {query.data.payments.map((p) => (
                      <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border px-3 py-2 text-[13px]">
                        <StatusBadge value={p.status} map={PAYMENT_STATUS} />
                        <span className="font-medium tabular-nums">{formatMoney(p.amount)}</span>
                        <span className="text-muted-foreground">{PAYMENT_PROVIDER[p.provider] ?? p.provider}</span>
                        <span className="text-muted-foreground">{formatDateTime(p.paid_at ?? p.created_at)}</span>
                        {p.needs_review === 1 && <Badge variant="outline" className="border-transparent bg-warning/15 text-warning">Chờ đối soát</Badge>}
                        {p.review_note && <span className="w-full text-xs text-muted-foreground">{p.review_note}</span>}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </div>

        {inv && isBilling && (
          <DialogFooter className="shrink-0 flex-wrap gap-2 border-t pt-3">
            {inv.status === "draft" && (
              <Button disabled={issueMut.isPending} onClick={() => issueMut.mutate()}>
                {issueMut.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden />}
                Phát hành hóa đơn
              </Button>
            )}
            {(inv.status === "issued" || inv.status === "overdue") && (
              <>
                <Button onClick={() => setManualPayOpen(true)}>Ghi nhận CK tay</Button>
                <Button variant="outline" className="text-danger hover:text-danger" onClick={() => setVoidOpen(true)}>Hủy hóa đơn</Button>
              </>
            )}
            {inv.status === "paid" && (
              <Button variant="outline" className="text-danger hover:text-danger" onClick={() => setRefundOpen(true)}>Hoàn tiền</Button>
            )}
          </DialogFooter>
        )}

        <ReasonDialog
          open={voidOpen}
          onOpenChange={setVoidOpen}
          pending={voidMut.isPending}
          destructive
          title={`Hủy hóa đơn ${inv?.number ?? ""}`}
          description="Hóa đơn chuyển sang Đã hủy và không thu tiền nữa."
          confirmLabel="Hủy hóa đơn"
          onConfirm={(reason) => voidMut.mutate(reason)}
        />
        <ReasonDialog
          open={refundOpen}
          onOpenChange={setRefundOpen}
          pending={refundMut.isPending}
          destructive
          title={`Hoàn tiền hóa đơn ${inv?.number ?? ""}`}
          description="Hóa đơn và các giao dịch đã thu chuyển sang Đã hoàn. Kỳ hạn/license KHÔNG tự thu hồi — xử lý tiếp theo ngữ cảnh."
          confirmLabel="Hoàn tiền"
          onConfirm={(reason) => refundMut.mutate(reason)}
        />
        {inv && (
          <ManualPaymentDialog
            invoice={inv}
            open={manualPayOpen}
            onOpenChange={setManualPayOpen}
            onDone={refresh}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function MetaBox({ label, value, strong }: { label: string; value: React.ReactNode; strong?: boolean }) {
  return (
    <div className="rounded-app border bg-muted/30 px-3 py-2">
      <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className={strong ? "mt-0.5 text-[15px] font-bold tabular-nums" : "mt-0.5 text-[13px] font-medium"}>{value}</div>
    </div>
  );
}

/** Ghi nhận chuyển khoản tay — lệch tiền sẽ vào hàng đợi đối soát (backend báo PAYMENT_MISMATCH). */
function ManualPaymentDialog({
  invoice, open, onOpenChange, onDone,
}: {
  invoice: Invoice; open: boolean; onOpenChange: (v: boolean) => void; onDone: () => void;
}) {
  const [amount, setAmount] = useState<number | null>(invoice.amount);
  const [paidDate, setPaidDate] = useState("");
  const [note, setNote] = useState("");

  useEffect(() => {
    if (open) { setAmount(invoice.amount); setPaidDate(""); setNote(""); }
  }, [open, invoice.amount]);

  const mut = useMutation({
    mutationFn: () =>
      api.post<{ payment_id: string; applied: boolean }>(`/admin/invoices/${invoice.id}/manual-payment`, {
        amount: amount ?? undefined,
        paid_at: paidDate ? new Date(`${paidDate}T12:00:00`).toISOString() : undefined,
        note: note.trim() || undefined,
      }),
    onSuccess: (r) => {
      if (r.applied) toast.success("Đã ghi nhận thanh toán và gia hạn dịch vụ.");
      else toast.warning("Đã ghi nhận tiền — khách đang manual hold, chờ super admin review trước khi mở dịch vụ.");
      onOpenChange(false);
      onDone();
    },
    onError: (e) => {
      // Lệch tiền: backend vẫn ghi payment vào hàng đợi đối soát — báo rõ cho kế toán.
      if (e instanceof ApiError && e.code === "PAYMENT_MISMATCH") {
        toast.warning(e.message);
        onOpenChange(false);
        onDone();
        return;
      }
      toast.error(e.message);
    },
  });

  const mismatch = amount !== null && amount !== invoice.amount;

  return (
    <Dialog open={open} onOpenChange={(v) => !mut.isPending && onOpenChange(v)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Ghi nhận CK tay — {invoice.number}</DialogTitle>
          <DialogDescription>Khách chuyển thẳng ngân hàng (không qua cổng). Số tiền hóa đơn: {formatMoney(invoice.amount)}.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label>Số tiền nhận được <span className="text-danger">*</span></Label>
            <MoneyInput value={amount} onChange={setAmount} />
            {mismatch && (
              <p className="text-xs text-warning">
                Lệch với hóa đơn — tiền sẽ được ghi nhận vào hàng đợi đối soát, KHÔNG tự gia hạn.
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="mp-date">Ngày nhận tiền (bỏ trống = hôm nay)</Label>
            <Input id="mp-date" type="date" value={paidDate} onChange={(e) => setPaidDate(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="mp-note">Ghi chú</Label>
            <Textarea id="mp-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Số tham chiếu sao kê, người xác nhận…" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={mut.isPending}>Hủy</Button>
          <Button disabled={amount === null || amount <= 0 || mut.isPending} onClick={() => mut.mutate()}>
            {mut.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden />}
            Ghi nhận
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
