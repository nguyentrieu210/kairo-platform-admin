import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2, ShoppingCart, X } from "lucide-react";
import { api } from "@/lib/apiClient";
import { can, type AdminUser, type CatalogApp, type Invoice, type Paged, type Plan, type Subscription } from "@/lib/types";
import { formatDate, formatMoney } from "@/lib/format";
import { BILLING_PERIOD, INVOICE_STATUS, SUBSCRIPTION_STATUS } from "@/lib/labels";
import { searchTenants } from "@/lib/linkSources";
import { PageHeader } from "@/components/PageHeader";
import { StatusBadge } from "@/components/StatusBadge";
import { TableEmpty, TableSkeleton, EmptyState } from "@/components/DataStates";
import { PagerBar } from "@/components/PagerBar";
import { ReasonDialog } from "@/components/ReasonDialog";
import { SearchSelect } from "@/components/SearchSelect";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const LIMIT = 20;
const COLS = 6;

/** Thuê bao & bán mới: danh sách + bán mới (tạo instance + invoice đầu) + đổi gói/hủy cuối kỳ. */
export default function SubscriptionsScreen({ user }: { user: AdminUser }) {
  const [params, setParams] = useSearchParams();
  const status = params.get("status") ?? "";
  const appKey = params.get("app_key") ?? "";
  const tenantId = params.get("tenant_id") ?? "";
  const page = Math.max(1, Number(params.get("page") ?? "1") || 1);
  const [sellOpen, setSellOpen] = useState(false);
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

  // Ctrl+K "Bán mới" / từ màn khách hàng: ?new=1(&tenant_id=…)
  useEffect(() => {
    if (params.get("new") === "1") {
      setSellOpen(true);
      setParam({ new: null });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params]);

  const appsQuery = useQuery({
    queryKey: ["admin", "app-catalog"],
    queryFn: () => api.get<{ items: CatalogApp[] }>("/admin/app-catalog"),
    staleTime: 60_000,
  });

  const listQuery = useQuery({
    queryKey: ["admin", "subscriptions", { status, appKey, tenantId, page }],
    queryFn: () =>
      api.get<Paged<Subscription>>("/admin/subscriptions", {
        status: status || undefined,
        app_key: appKey || undefined,
        tenant_id: tenantId || undefined,
        page,
        limit: LIMIT,
      }),
    placeholderData: keepPreviousData,
  });
  const data = listQuery.data;
  const hasFilter = Boolean(status || appKey || tenantId);
  const isBilling = can(user.role, "billing_admin");

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Thuê bao & bán mới" description="Mỗi thuê bao = 1 app × 1 gói cho 1 khách hàng — bán mới tạo instance + hóa đơn đầu tiên.">
        {isBilling && (
          <Button onClick={() => setSellOpen(true)}>
            <ShoppingCart className="mr-1.5 h-4 w-4" aria-hidden /> Bán mới
          </Button>
        )}
      </PageHeader>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Select value={status || "all"} onValueChange={(v) => setParam({ status: v === "all" ? null : v, page: null })}>
          <SelectTrigger className="h-9 w-44" aria-label="Lọc trạng thái">
            <SelectValue placeholder="Trạng thái" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Tất cả trạng thái</SelectItem>
            {Object.entries(SUBSCRIPTION_STATUS).map(([k, v]) => (
              <SelectItem key={k} value={k}>{v.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={appKey || "all"} onValueChange={(v) => setParam({ app_key: v === "all" ? null : v, page: null })}>
          <SelectTrigger className="h-9 w-44" aria-label="Lọc theo app">
            <SelectValue placeholder="Ứng dụng" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Mọi ứng dụng</SelectItem>
            {(appsQuery.data?.items ?? []).map((a) => (
              <SelectItem key={a.key} value={a.key}>{a.name}</SelectItem>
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
                <TableHead>Khách hàng</TableHead>
                <TableHead>App · gói</TableHead>
                <TableHead>Trạng thái</TableHead>
                <TableHead>Chu kỳ</TableHead>
                <TableHead>Kỳ hiện tại</TableHead>
                <TableHead className="text-right">Giá/tháng</TableHead>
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
                description={hasFilter ? undefined : "Bán thuê bao đầu tiên bằng nút Bán mới."}
                onClearFilter={() => setParam({ status: null, app_key: null, tenant_id: null, page: null })}
                action={
                  !hasFilter && isBilling ? (
                    <Button size="sm" onClick={() => setSellOpen(true)}>
                      <ShoppingCart className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Bán mới
                    </Button>
                  ) : undefined
                }
              />
            )}
            {data && data.items.length > 0 && (
              <TableBody>
                {data.items.map((s) => (
                  <TableRow key={s.id} className="cursor-pointer" onClick={() => setDetailId(s.id)}>
                    <TableCell>
                      <div className="max-w-[200px] truncate font-medium">{s.tenant_name}</div>
                      <div className="text-xs text-muted-foreground">{s.tenant_code}</div>
                    </TableCell>
                    <TableCell>
                      <div className="font-medium">{s.plan_name}</div>
                      <div className="text-xs text-muted-foreground">{s.app_key}</div>
                    </TableCell>
                    <TableCell>
                      <StatusBadge value={s.status} map={SUBSCRIPTION_STATUS} />
                      {s.cancel_at_period_end === 1 && <div className="mt-0.5 text-[11px] text-danger">Hủy cuối kỳ</div>}
                      {s.pending_plan_name && <div className="mt-0.5 text-[11px] text-muted-foreground">Kỳ sau: {s.pending_plan_name}</div>}
                    </TableCell>
                    <TableCell className="text-[13px]">{BILLING_PERIOD[s.billing_period] ?? s.billing_period}</TableCell>
                    <TableCell className="text-[13px]">
                      {s.current_period_start ? `${formatDate(s.current_period_start)} – ${formatDate(s.current_period_end)}` : "Chưa kích hoạt"}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{formatMoney(s.price_month)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            )}
          </Table>
        </div>
      </div>
      {data && <PagerBar page={data.page} limit={data.limit} total={data.total} onPage={(p) => setParam({ page: p <= 1 ? null : String(p) })} />}

      <SellDialog open={sellOpen} onOpenChange={setSellOpen} apps={appsQuery.data?.items ?? []} defaultTenantId={tenantId || null} />
      <SubscriptionDetailDialog user={user} subscriptionId={detailId} onClose={() => setDetailId(null)} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Bán mới: khách → app → gói → chu kỳ (mặc định năm: trả 12 dùng 14)
// ---------------------------------------------------------------------------
function SellDialog({
  open, onOpenChange, apps, defaultTenantId,
}: {
  open: boolean; onOpenChange: (v: boolean) => void; apps: CatalogApp[]; defaultTenantId: string | null;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [tenantId, setTenantId] = useState<string | null>(null);
  const [tenantLabel, setTenantLabel] = useState<string | null>(null);
  const [appKey, setAppKey] = useState("");
  const [planId, setPlanId] = useState("");
  const [period, setPeriod] = useState<"month" | "year">("year");

  useEffect(() => {
    if (open) {
      setTenantId(defaultTenantId);
      setTenantLabel(null);
      setAppKey("");
      setPlanId("");
      setPeriod("year");
    }
  }, [open, defaultTenantId]);

  const plansQuery = useQuery({
    queryKey: ["admin", "plans", { app_key: appKey }],
    queryFn: () => api.get<{ items: Plan[] }>("/admin/plans", { app_key: appKey }),
    enabled: open && !!appKey,
  });
  const plans = useMemo(() => (plansQuery.data?.items ?? []).filter((p) => p.is_active === 1), [plansQuery.data]);
  const plan = plans.find((p) => p.id === planId);
  const estimate = plan ? (period === "year" ? plan.price_month * 12 : plan.price_month) : null;

  const mut = useMutation({
    mutationFn: () =>
      api.post<{ item: Subscription; instance_id: string; invoice: { id?: string; number?: string; amount?: number } }>(
        "/admin/subscriptions",
        { tenant_id: tenantId, app_key: appKey, plan_id: planId, billing_period: period },
      ),
    onSuccess: (r) => {
      toast.success(`Đã bán mới — hóa đơn ${r.invoice?.number ?? "đầu tiên"} đã phát hành, chờ khách thanh toán.`);
      void queryClient.invalidateQueries({ queryKey: ["admin"] });
      onOpenChange(false);
      if (r.invoice?.id) navigate(`/hoa-don?inv=${r.invoice.id}`);
    },
    onError: (e) => toast.error(e.message),
  });

  const valid = !!tenantId && !!appKey && !!planId;

  return (
    <Dialog open={open} onOpenChange={(v) => !mut.isPending && onOpenChange(v)}>
      <DialogContent className="flex max-h-[85dvh] flex-col sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Bán mới thuê bao</DialogTitle>
          <DialogDescription>Tạo instance (nếu chưa có) + hóa đơn đầu tiên hạn 7 ngày — dịch vụ kích hoạt khi tiền về.</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
          <div className="space-y-1.5">
            <Label>Khách hàng <span className="text-danger">*</span></Label>
            <SearchSelect
              value={tenantId}
              valueLabel={tenantLabel}
              onSelect={(opt) => { setTenantId(opt?.value ?? null); setTenantLabel(opt?.label ?? null); }}
              fetcher={searchTenants}
              queryKey="tenants-sell"
              placeholder="Chọn khách hàng…"
            />
          </div>
          <div className="space-y-1.5">
            <Label>Ứng dụng <span className="text-danger">*</span></Label>
            <Select value={appKey || undefined} onValueChange={(v) => { setAppKey(v); setPlanId(""); }}>
              <SelectTrigger><SelectValue placeholder="Chọn app…" /></SelectTrigger>
              <SelectContent>
                {apps.filter((a) => a.is_active === 1).map((a) => (
                  <SelectItem key={a.key} value={a.key}>{a.name} ({a.key})</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>Gói <span className="text-danger">*</span></Label>
            <Select value={planId || undefined} onValueChange={setPlanId} disabled={!appKey || plansQuery.isLoading}>
              <SelectTrigger>
                <SelectValue placeholder={!appKey ? "Chọn app trước" : plansQuery.isLoading ? "Đang tải gói…" : "Chọn gói…"} />
              </SelectTrigger>
              <SelectContent>
                {plans.map((p) => (
                  <SelectItem key={p.id} value={p.id}>{p.name} — {formatMoney(p.price_month)}/tháng</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {appKey && !plansQuery.isLoading && plans.length === 0 && (
              <p className="text-xs text-warning">App này chưa có gói đang bán — tạo gói ở màn Gói &amp; giá trước.</p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label>Chu kỳ thanh toán</Label>
            <RadioGroup value={period} onValueChange={(v) => setPeriod(v as "month" | "year")} className="gap-2">
              <label className="flex items-center gap-2 text-[13px]">
                <RadioGroupItem value="year" /> Theo năm — trả 12 tháng, dùng 14 tháng (khuyến nghị)
              </label>
              <label className="flex items-center gap-2 text-[13px]">
                <RadioGroupItem value="month" /> Theo tháng
              </label>
            </RadioGroup>
          </div>
          {estimate !== null && (
            <div className="rounded-app border bg-muted/30 px-3 py-2 text-[13px]">
              Tạm tính hóa đơn đầu: <span className="font-bold tabular-nums">{formatMoney(estimate)}</span>
              <span className="text-muted-foreground"> (chưa gồm giảm giá combo nhiều app — hệ thống tự áp khi tạo)</span>
            </div>
          )}
        </div>
        <DialogFooter className="shrink-0">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={mut.isPending}>Hủy</Button>
          <Button disabled={!valid || mut.isPending} onClick={() => mut.mutate()}>
            {mut.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden />}
            Bán mới
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Chi tiết thuê bao: hóa đơn của thuê bao + đổi gói + hủy cuối kỳ
// ---------------------------------------------------------------------------
type SubDetail = { item: Subscription; invoices: Invoice[] };

function SubscriptionDetailDialog({ user, subscriptionId, onClose }: { user: AdminUser; subscriptionId: string | null; onClose: () => void }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [changeOpen, setChangeOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);

  const query = useQuery({
    queryKey: ["admin", "subscription", subscriptionId],
    queryFn: () => api.get<SubDetail>(`/admin/subscriptions/${subscriptionId}`),
    enabled: subscriptionId !== null,
  });
  const sub = query.data?.item;
  const isBilling = can(user.role, "billing_admin");

  function refresh() {
    void queryClient.invalidateQueries({ queryKey: ["admin", "subscription", subscriptionId] });
    void queryClient.invalidateQueries({ queryKey: ["admin", "subscriptions"] });
    void queryClient.invalidateQueries({ queryKey: ["admin", "dashboard"] });
  }

  const cancelMut = useMutation({
    mutationFn: (reason: string) => api.post<{ effective_at: string | null }>(`/admin/subscriptions/${subscriptionId}/cancel`, { reason }),
    onSuccess: (r) => {
      toast.success(r.effective_at ? `Đã đặt hủy — hiệu lực tới hết ${formatDate(r.effective_at)}.` : "Đã đặt hủy cuối kỳ.");
      setCancelOpen(false);
      refresh();
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <Dialog open={subscriptionId !== null} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="flex max-h-[85dvh] flex-col sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2">
            {sub ? `${sub.plan_name} · ${sub.app_key}` : "Thuê bao"}
            {sub && <StatusBadge value={sub.status} map={SUBSCRIPTION_STATUS} />}
          </DialogTitle>
          {sub && (
            <DialogDescription>
              {sub.tenant_name} ({sub.tenant_code}) · {BILLING_PERIOD[sub.billing_period] ?? sub.billing_period} · {formatMoney(sub.price_month)}/tháng
            </DialogDescription>
          )}
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
          {query.isLoading && (
            <div className="flex items-center justify-center py-10 text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
            </div>
          )}
          {query.isError && <EmptyState kind="error" description={(query.error as Error).message} onRetry={() => void query.refetch()} />}
          {sub && (
            <>
              <div className="grid grid-cols-2 gap-2 text-[13px]">
                <div className="rounded-app border bg-muted/30 px-3 py-2">
                  <div className="text-[11px] uppercase tracking-wide text-muted-foreground">Kỳ hiện tại</div>
                  <div className="mt-0.5 font-medium">
                    {sub.current_period_start ? `${formatDate(sub.current_period_start)} – ${formatDate(sub.current_period_end)}` : "Chưa kích hoạt (chờ thanh toán)"}
                  </div>
                </div>
                <div className="rounded-app border bg-muted/30 px-3 py-2">
                  <div className="text-[11px] uppercase tracking-wide text-muted-foreground">Ghi chú</div>
                  <div className="mt-0.5 font-medium">
                    {sub.cancel_at_period_end === 1 ? "Hủy cuối kỳ" : sub.pending_plan_name ? `Kỳ sau đổi sang: ${sub.pending_plan_name}` : sub.trial_end ? `Dùng thử tới ${formatDate(sub.trial_end)}` : "—"}
                  </div>
                </div>
              </div>

              <div>
                <h3 className="mb-1.5 text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">Hóa đơn của thuê bao</h3>
                {(query.data?.invoices ?? []).length === 0 ? (
                  <p className="text-[13px] text-muted-foreground">Chưa có hóa đơn.</p>
                ) : (
                  <ul className="space-y-1.5">
                    {(query.data?.invoices ?? []).map((inv) => (
                      <li key={inv.id}>
                        <button
                          type="button"
                          className="flex w-full items-center gap-3 rounded-md border px-3 py-2 text-left text-[13px] hover:bg-muted/50"
                          onClick={() => { onClose(); navigate(`/hoa-don?inv=${inv.id}`); }}
                        >
                          <span className="font-mono">{inv.number}</span>
                          <StatusBadge value={inv.status} map={INVOICE_STATUS} />
                          <span className="ml-auto font-medium tabular-nums">{formatMoney(inv.amount)}</span>
                          <span className="text-xs text-muted-foreground">{formatDate(inv.due_at)}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </div>

        {sub && isBilling && (
          <DialogFooter className="shrink-0 flex-wrap gap-2 border-t pt-3">
            {sub.status === "active" && <Button onClick={() => setChangeOpen(true)}>Đổi gói</Button>}
            {!["cancelled", "expired"].includes(sub.status) && sub.cancel_at_period_end !== 1 && (
              <Button variant="outline" className="text-danger hover:text-danger" onClick={() => setCancelOpen(true)}>Hủy cuối kỳ</Button>
            )}
          </DialogFooter>
        )}

        <ReasonDialog
          open={cancelOpen}
          onOpenChange={setCancelOpen}
          pending={cancelMut.isPending}
          destructive
          title="Hủy thuê bao cuối kỳ"
          description="Khách dùng hết kỳ đã trả rồi mới dừng — không hoàn phần còn lại."
          confirmLabel="Đặt hủy cuối kỳ"
          onConfirm={(reason) => cancelMut.mutate(reason)}
        />
        {sub && <ChangePlanDialog sub={sub} open={changeOpen} onOpenChange={setChangeOpen} onDone={refresh} />}
      </DialogContent>
    </Dialog>
  );
}

/** Đổi gói giữa kỳ: nâng cấp áp ngay + hóa đơn chênh lệch; hạ cấp hiệu lực đầu kỳ sau. */
function ChangePlanDialog({
  sub, open, onOpenChange, onDone,
}: {
  sub: Subscription; open: boolean; onOpenChange: (v: boolean) => void; onDone: () => void;
}) {
  const navigate = useNavigate();
  const [planId, setPlanId] = useState("");
  const [reason, setReason] = useState("");

  useEffect(() => {
    if (open) { setPlanId(""); setReason(""); }
  }, [open]);

  const plansQuery = useQuery({
    queryKey: ["admin", "plans", { app_key: sub.app_key }],
    queryFn: () => api.get<{ items: Plan[] }>("/admin/plans", { app_key: sub.app_key }),
    enabled: open,
  });
  const plans = (plansQuery.data?.items ?? []).filter((p) => p.is_active === 1 && p.id !== sub.plan_id);
  const target = plans.find((p) => p.id === planId);
  const direction = target && sub.price_month !== undefined
    ? target.price_month > (sub.price_month ?? 0) ? "upgrade" : "downgrade"
    : null;

  const mut = useMutation({
    mutationFn: () => api.patch<{ change: string; invoice: { id: string; number: string; amount: number } | null }>(
      `/admin/subscriptions/${sub.id}`,
      { plan_id: planId, reason: reason.trim() || undefined },
    ),
    onSuccess: (r) => {
      if (r.change === "upgrade") {
        toast.success(r.invoice ? `Đã nâng cấp — hóa đơn chênh lệch ${r.invoice.number} (${formatMoney(r.invoice.amount)}).` : "Đã nâng cấp gói.");
        onOpenChange(false);
        onDone();
        if (r.invoice) navigate(`/hoa-don?inv=${r.invoice.id}`);
      } else {
        toast.success("Đã lên lịch hạ gói — hiệu lực từ đầu kỳ sau.");
        onOpenChange(false);
        onDone();
      }
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <Dialog open={open} onOpenChange={(v) => !mut.isPending && onOpenChange(v)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Đổi gói — {sub.app_key}</DialogTitle>
          <DialogDescription>
            Đang dùng: {sub.plan_name} ({formatMoney(sub.price_month)}/tháng). Nâng cấp áp NGAY kèm hóa đơn chênh lệch theo ngày còn lại; hạ cấp hiệu lực đầu kỳ sau.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label>Gói mới <span className="text-danger">*</span></Label>
            <Select value={planId || undefined} onValueChange={setPlanId}>
              <SelectTrigger><SelectValue placeholder={plansQuery.isLoading ? "Đang tải…" : "Chọn gói mới…"} /></SelectTrigger>
              <SelectContent>
                {plans.map((p) => (
                  <SelectItem key={p.id} value={p.id}>{p.name} — {formatMoney(p.price_month)}/tháng</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {direction === "upgrade" && <p className="text-xs text-success">Nâng cấp: áp ngay + hóa đơn chênh lệch (làm tròn nghìn đồng).</p>}
            {direction === "downgrade" && <p className="text-xs text-warning">Hạ cấp: giữ gói hiện tại tới hết kỳ, kỳ sau tự chuyển (không hoàn tiền).</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="cp-reason">Lý do (ghi audit)</Label>
            <Textarea id="cp-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Khách yêu cầu qua …" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={mut.isPending}>Hủy</Button>
          <Button disabled={!planId || mut.isPending} onClick={() => mut.mutate()}>
            {mut.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden />}
            Đổi gói
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
