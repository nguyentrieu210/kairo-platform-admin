import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2, Package, Pencil, Plus, SlidersHorizontal } from "lucide-react";
import { api } from "@/lib/apiClient";
import { can, type AdminUser, type CatalogApp, type Plan, type PricingRule } from "@/lib/types";
import { formatMoney, formatNumber } from "@/lib/format";
import { PRICING_RULE_KIND } from "@/lib/labels";
import { PageHeader } from "@/components/PageHeader";
import { TableEmpty, TableSkeleton } from "@/components/DataStates";
import { MoneyInput } from "@/components/MoneyInput";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

/** Gói & giá: catalog app (operator) + gói/feature (billing) + quy tắc giá (billing). */
export default function CatalogScreen({ user }: { user: AdminUser }) {
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Gói & giá" description="Catalog app bán ra, gói theo từng app, feature vào license và quy tắc giảm giá." />
      <Tabs defaultValue="plans">
        <TabsList>
          <TabsTrigger value="plans">Gói &amp; giá</TabsTrigger>
          <TabsTrigger value="apps">Ứng dụng</TabsTrigger>
          <TabsTrigger value="rules">Quy tắc giá</TabsTrigger>
        </TabsList>
        <TabsContent value="plans" className="mt-3"><PlansTab user={user} /></TabsContent>
        <TabsContent value="apps" className="mt-3"><AppsTab user={user} /></TabsContent>
        <TabsContent value="rules" className="mt-3"><RulesTab user={user} /></TabsContent>
      </Tabs>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tab GÓI & GIÁ
// ---------------------------------------------------------------------------
function PlansTab({ user }: { user: AdminUser }) {
  const [appKey, setAppKey] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [editPlan, setEditPlan] = useState<Plan | null>(null);
  const [featuresPlan, setFeaturesPlan] = useState<Plan | null>(null);

  const appsQuery = useQuery({
    queryKey: ["admin", "app-catalog"],
    queryFn: () => api.get<{ items: CatalogApp[] }>("/admin/app-catalog"),
    staleTime: 60_000,
  });
  const plansQuery = useQuery({
    queryKey: ["admin", "plans", { app_key: appKey }],
    queryFn: () => api.get<{ items: Plan[] }>("/admin/plans", { app_key: appKey || undefined }),
  });
  const items = plansQuery.data?.items ?? [];
  const isBilling = can(user.role, "billing_admin");

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <Select value={appKey || "all"} onValueChange={(v) => setAppKey(v === "all" ? "" : v)}>
          <SelectTrigger className="h-9 w-48" aria-label="Lọc theo app">
            <SelectValue placeholder="Ứng dụng" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Mọi ứng dụng</SelectItem>
            {(appsQuery.data?.items ?? []).map((a) => (
              <SelectItem key={a.key} value={a.key}>{a.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        {isBilling && (
          <Button onClick={() => setCreateOpen(true)}>
            <Plus className="mr-1.5 h-4 w-4" aria-hidden /> Tạo gói
          </Button>
        )}
      </div>

      <div className="overflow-hidden rounded-app border bg-card">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>App</TableHead>
                <TableHead>Gói</TableHead>
                <TableHead className="text-right">Giá/tháng</TableHead>
                <TableHead className="text-right">Dùng thử</TableHead>
                <TableHead>Feature</TableHead>
                <TableHead>Đang bán</TableHead>
                <TableHead className="text-right">Thao tác</TableHead>
              </TableRow>
            </TableHeader>
            {plansQuery.isLoading && <TableSkeleton rows={5} cols={7} />}
            {plansQuery.isError && (
              <TableEmpty cols={7} kind="error" description={(plansQuery.error as Error).message} onRetry={() => void plansQuery.refetch()} />
            )}
            {plansQuery.data && items.length === 0 && (
              <TableEmpty
                cols={7}
                kind={appKey ? "filtered" : "empty"}
                description={appKey ? undefined : "Tạo gói đầu tiên để bắt đầu bán."}
                onClearFilter={() => setAppKey("")}
                action={isBilling && !appKey ? <Button size="sm" onClick={() => setCreateOpen(true)}><Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Tạo gói</Button> : undefined}
              />
            )}
            {plansQuery.data && items.length > 0 && (
              <TableBody>
                {items.map((p) => (
                  <TableRow key={p.id}>
                    <TableCell className="font-mono text-[13px]">{p.app_key}</TableCell>
                    <TableCell>
                      <div className="font-medium">{p.name}</div>
                      <div className="text-xs text-muted-foreground">{p.key}</div>
                    </TableCell>
                    <TableCell className="text-right font-medium tabular-nums">{formatMoney(p.price_month)}</TableCell>
                    <TableCell className="text-right tabular-nums">{p.trial_days} ngày</TableCell>
                    <TableCell>
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 text-[13px] text-primary hover:underline"
                        onClick={() => setFeaturesPlan(p)}
                      >
                        <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden />
                        {formatNumber(Object.keys(p.features ?? {}).length)} feature
                      </button>
                    </TableCell>
                    <TableCell>
                      {p.is_active === 1
                        ? <Badge variant="outline" className="border-transparent bg-success/15 text-success">Đang bán</Badge>
                        : <Badge variant="outline" className="border-transparent bg-muted text-muted-foreground">Ngừng bán</Badge>}
                    </TableCell>
                    <TableCell className="text-right">
                      {isBilling && (
                        <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => setEditPlan(p)}>
                          <Pencil className="h-3.5 w-3.5" aria-hidden />
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            )}
          </Table>
        </div>
      </div>

      <PlanFormDialog
        mode="create"
        apps={appsQuery.data?.items ?? []}
        plan={null}
        open={createOpen}
        onOpenChange={setCreateOpen}
      />
      <PlanFormDialog
        mode="edit"
        apps={appsQuery.data?.items ?? []}
        plan={editPlan}
        open={editPlan !== null}
        onOpenChange={(v) => !v && setEditPlan(null)}
      />
      <PlanFeaturesDialog plan={featuresPlan} onClose={() => setFeaturesPlan(null)} />
    </div>
  );
}

/** Tạo/sửa gói. Đổi GIÁ khi sửa = action nguy hiểm → bắt lý do (server audit plan.change_price). */
function PlanFormDialog({
  mode, apps, plan, open, onOpenChange,
}: {
  mode: "create" | "edit"; apps: CatalogApp[]; plan: Plan | null; open: boolean; onOpenChange: (v: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [appKey, setAppKey] = useState("");
  const [key, setKey] = useState("");
  const [name, setName] = useState("");
  const [price, setPrice] = useState<number | null>(null);
  const [trialDays, setTrialDays] = useState(14);
  const [sort, setSort] = useState(0);
  const [active, setActive] = useState(true);
  const [reason, setReason] = useState("");

  useEffect(() => {
    if (open) {
      setAppKey(plan?.app_key ?? "");
      setKey(plan?.key ?? "");
      setName(plan?.name ?? "");
      setPrice(plan?.price_month ?? null);
      setTrialDays(plan?.trial_days ?? 14);
      setSort(plan?.sort ?? 0);
      setActive(plan ? plan.is_active === 1 : true);
      setReason("");
    }
  }, [open, plan]);

  const priceChanged = mode === "edit" && plan !== null && price !== null && price !== plan.price_month;

  const mut = useMutation({
    mutationFn: () =>
      mode === "create"
        ? api.post("/admin/plans", {
            app_key: appKey, key, name: name.trim(), price_month: price ?? 0,
            trial_days: trialDays, sort, is_active: active ? 1 : 0,
          })
        : api.patch(`/admin/plans/${plan?.id}`, {
            name: name.trim(),
            ...(priceChanged ? { price_month: price ?? 0, reason: reason.trim() } : {}),
            trial_days: trialDays,
            sort,
            is_active: active ? 1 : 0,
          }),
    onSuccess: () => {
      toast.success(mode === "create" ? "Đã tạo gói." : "Đã lưu gói.");
      void queryClient.invalidateQueries({ queryKey: ["admin", "plans"] });
      onOpenChange(false);
    },
    onError: (e) => toast.error(e.message),
  });

  const valid =
    (mode === "edit" || (appKey && /^[a-z][a-z0-9_-]{1,30}$/.test(key))) &&
    name.trim().length > 0 &&
    price !== null &&
    (!priceChanged || reason.trim().length > 0);

  return (
    <Dialog open={open} onOpenChange={(v) => !mut.isPending && onOpenChange(v)}>
      <DialogContent className="flex max-h-[85dvh] flex-col sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{mode === "create" ? "Tạo gói" : `Sửa gói — ${plan?.name ?? ""}`}</DialogTitle>
          <DialogDescription>Giá là số nguyên đồng VND/tháng; gói năm áp quy tắc "trả 12 dùng 14" khi bán.</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
          {mode === "create" && (
            <>
              <div className="space-y-1.5">
                <Label>Ứng dụng <span className="text-danger">*</span></Label>
                <Select value={appKey || undefined} onValueChange={setAppKey}>
                  <SelectTrigger><SelectValue placeholder="Chọn app…" /></SelectTrigger>
                  <SelectContent>
                    {apps.map((a) => <SelectItem key={a.key} value={a.key}>{a.name} ({a.key})</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="pl-key">Mã gói <span className="text-danger">*</span></Label>
                <Input id="pl-key" value={key} onChange={(e) => setKey(e.target.value.toLowerCase())} placeholder="pro" className="font-mono text-[13px]" />
              </div>
            </>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="pl-name">Tên gói <span className="text-danger">*</span></Label>
            <Input id="pl-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Chuyên nghiệp" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Giá/tháng <span className="text-danger">*</span></Label>
              <MoneyInput value={price} onChange={setPrice} placeholder="299.000" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pl-trial">Dùng thử (ngày)</Label>
              <Input id="pl-trial" type="number" min={0} max={90} value={trialDays} onChange={(e) => setTrialDays(Math.max(0, Number(e.target.value) || 0))} />
            </div>
          </div>
          <div className="grid grid-cols-2 items-end gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="pl-sort">Thứ tự hiển thị</Label>
              <Input id="pl-sort" type="number" value={sort} onChange={(e) => setSort(Number(e.target.value) || 0)} />
            </div>
            <label className="flex h-9 items-center justify-between gap-2 rounded-md border px-3">
              <span className="text-[13px]">Đang bán</span>
              <Switch checked={active} onCheckedChange={setActive} aria-label="Đang bán" />
            </label>
          </div>
          {priceChanged && (
            <div className="space-y-1.5 rounded-app border border-warning/40 bg-warning/5 p-3">
              <Label htmlFor="pl-reason">
                Lý do đổi giá ({formatMoney(plan?.price_month)} → {formatMoney(price)}) <span className="text-danger">*</span>
              </Label>
              <Textarea id="pl-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Bắt buộc — ghi vào audit." />
            </div>
          )}
        </div>
        <DialogFooter className="shrink-0">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={mut.isPending}>Hủy</Button>
          <Button disabled={!valid || mut.isPending} onClick={() => mut.mutate()}>
            {mut.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden />}
            {mode === "create" ? "Tạo gói" : "Lưu"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Feature của gói (maxUsers, maxStorageMb…) — giá trị vào license ở lần ký kế tiếp. */
function PlanFeaturesDialog({ plan, onClose }: { plan: Plan | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [featureKey, setFeatureKey] = useState("");
  const [featureValue, setFeatureValue] = useState("");

  const query = useQuery({
    queryKey: ["admin", "plan-features", plan?.id],
    queryFn: () => api.get<{ items: { feature_key: string; value: unknown }[] }>(`/admin/plans/${plan?.id}/features`),
    enabled: plan !== null,
  });

  useEffect(() => {
    if (plan) { setFeatureKey(""); setFeatureValue(""); }
  }, [plan]);

  const mut = useMutation({
    mutationFn: () => {
      let value: unknown = featureValue.trim();
      try {
        value = JSON.parse(featureValue);
      } catch {
        /* không phải JSON → giữ nguyên chuỗi */
      }
      return api.post(`/admin/plans/${plan?.id}/features`, { feature_key: featureKey.trim(), value });
    },
    onSuccess: () => {
      toast.success("Đã lưu feature — áp vào license ở lần ký kế tiếp.");
      setFeatureKey("");
      setFeatureValue("");
      void queryClient.invalidateQueries({ queryKey: ["admin", "plan-features", plan?.id] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "plans"] });
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <Dialog open={plan !== null} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="flex max-h-[85dvh] flex-col sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Feature gói — {plan?.name}</DialogTitle>
          <DialogDescription>VD: maxUsers = 10, maxStorageMb = 2048, enabledModules = ["hoadon","kho"].</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
          {query.isLoading && <div className="py-4 text-center"><Loader2 className="mx-auto h-4 w-4 animate-spin text-muted-foreground" aria-hidden /></div>}
          {query.data && query.data.items.length === 0 && <p className="text-[13px] text-muted-foreground">Chưa có feature nào — license sẽ ký không kèm giới hạn.</p>}
          {query.data && query.data.items.length > 0 && (
            <ul className="space-y-1.5">
              {query.data.items.map((f) => (
                <li key={f.feature_key} className="flex items-center justify-between gap-3 rounded-md border px-3 py-1.5 text-[13px]">
                  <span className="font-mono">{f.feature_key}</span>
                  <button
                    type="button"
                    className="truncate font-medium text-primary hover:underline"
                    title="Sửa giá trị"
                    onClick={() => { setFeatureKey(f.feature_key); setFeatureValue(JSON.stringify(f.value)); }}
                  >
                    {JSON.stringify(f.value)}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="space-y-2 rounded-app border p-3">
            <div className="space-y-1.5">
              <Label htmlFor="pf-key">Feature key</Label>
              <Input id="pf-key" value={featureKey} onChange={(e) => setFeatureKey(e.target.value)} placeholder="maxUsers" className="font-mono text-[13px]" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pf-value">Giá trị (số / chuỗi / JSON)</Label>
              <Input id="pf-value" value={featureValue} onChange={(e) => setFeatureValue(e.target.value)} placeholder='10 hoặc ["a","b"]' className="font-mono text-[13px]" />
            </div>
            <Button size="sm" disabled={!featureKey.trim() || !featureValue.trim() || mut.isPending} onClick={() => mut.mutate()}>
              {mut.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden />}
              Lưu feature
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Tab ỨNG DỤNG (app catalog — operator sửa)
// ---------------------------------------------------------------------------
function AppsTab({ user }: { user: AdminUser }) {
  const [formApp, setFormApp] = useState<CatalogApp | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const query = useQuery({
    queryKey: ["admin", "app-catalog"],
    queryFn: () => api.get<{ items: CatalogApp[] }>("/admin/app-catalog"),
  });
  const items = query.data?.items ?? [];
  const isOperator = can(user.role, "operator");

  return (
    <div>
      {isOperator && (
        <div className="mb-3 flex justify-end">
          <Button onClick={() => setCreateOpen(true)}>
            <Plus className="mr-1.5 h-4 w-4" aria-hidden /> Thêm app
          </Button>
        </div>
      )}
      <div className="overflow-hidden rounded-app border bg-card">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>App</TableHead>
                <TableHead>Phiên bản</TableHead>
                <TableHead>Template</TableHead>
                <TableHead className="text-right">Instance</TableHead>
                <TableHead>Trạng thái</TableHead>
                <TableHead className="text-right">Thao tác</TableHead>
              </TableRow>
            </TableHeader>
            {query.isLoading && <TableSkeleton rows={4} cols={6} />}
            {query.isError && <TableEmpty cols={6} kind="error" description={(query.error as Error).message} onRetry={() => void query.refetch()} />}
            {query.data && items.length === 0 && (
              <TableEmpty
                cols={6}
                kind="empty"
                description="Thêm app AppWeb vào catalog để bắt đầu bán (key trùng tên thư mục app)."
                action={isOperator ? <Button size="sm" onClick={() => setCreateOpen(true)}><Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Thêm app</Button> : undefined}
              />
            )}
            {query.data && items.length > 0 && (
              <TableBody>
                {items.map((a) => (
                  <TableRow key={a.id}>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <Package className="h-4 w-4 text-muted-foreground" aria-hidden />
                        <div>
                          <div className="font-medium">{a.name}</div>
                          <div className="text-xs text-muted-foreground">{a.key}{a.description ? ` — ${a.description}` : ""}</div>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="font-mono text-[13px]">{a.current_version ?? "—"}</TableCell>
                    <TableCell className="max-w-[180px] truncate font-mono text-[12px] text-muted-foreground">{a.template_ref ?? "—"}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatNumber(a.instance_count ?? 0)}</TableCell>
                    <TableCell>
                      {a.is_active === 1
                        ? <Badge variant="outline" className="border-transparent bg-success/15 text-success">Đang bán</Badge>
                        : <Badge variant="outline" className="border-transparent bg-muted text-muted-foreground">Ngừng bán</Badge>}
                    </TableCell>
                    <TableCell className="text-right">
                      {isOperator && (
                        <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => setFormApp(a)}>
                          <Pencil className="h-3.5 w-3.5" aria-hidden />
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            )}
          </Table>
        </div>
      </div>
      <AppFormDialog app={null} open={createOpen} onOpenChange={setCreateOpen} />
      <AppFormDialog app={formApp} open={formApp !== null} onOpenChange={(v) => !v && setFormApp(null)} />
    </div>
  );
}

function AppFormDialog({ app, open, onOpenChange }: { app: CatalogApp | null; open: boolean; onOpenChange: (v: boolean) => void }) {
  const queryClient = useQueryClient();
  const [key, setKey] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [repo, setRepo] = useState("");
  const [version, setVersion] = useState("");
  const [templateRef, setTemplateRef] = useState("");
  const [active, setActive] = useState(true);

  useEffect(() => {
    if (open) {
      setKey(app?.key ?? "");
      setName(app?.name ?? "");
      setDescription(app?.description ?? "");
      setRepo(app?.repo ?? "");
      setVersion(app?.current_version ?? "");
      setTemplateRef(app?.template_ref ?? "");
      setActive(app ? app.is_active === 1 : true);
    }
  }, [open, app]);

  const mut = useMutation({
    mutationFn: () =>
      app
        ? api.patch(`/admin/app-catalog/${app.id}`, {
            name: name.trim(),
            description: description.trim() || null,
            repo: repo.trim() || null,
            current_version: version.trim() || null,
            template_ref: templateRef.trim() || null,
            is_active: active ? 1 : 0,
          })
        : api.post("/admin/app-catalog", {
            key, name: name.trim(),
            description: description.trim() || undefined,
            repo: repo.trim() || undefined,
            current_version: version.trim() || undefined,
            template_ref: templateRef.trim() || undefined,
            is_active: active ? 1 : 0,
          }),
    onSuccess: () => {
      toast.success(app ? "Đã lưu app." : "Đã thêm app vào catalog.");
      void queryClient.invalidateQueries({ queryKey: ["admin", "app-catalog"] });
      onOpenChange(false);
    },
    onError: (e) => toast.error(e.message),
  });

  const valid = (app !== null || /^[a-z][a-z0-9-]{1,30}$/.test(key)) && name.trim().length > 0;

  return (
    <Dialog open={open} onOpenChange={(v) => !mut.isPending && onOpenChange(v)}>
      <DialogContent className="flex max-h-[85dvh] flex-col sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{app ? `Sửa app — ${app.name}` : "Thêm app vào catalog"}</DialogTitle>
          <DialogDescription>Key phải trùng định danh app dùng khi provisioning (VD: ketoan, karaokelounge).</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
          {!app && (
            <div className="space-y-1.5">
              <Label htmlFor="ap-key">Key <span className="text-danger">*</span></Label>
              <Input id="ap-key" value={key} onChange={(e) => setKey(e.target.value.toLowerCase())} placeholder="ketoan" className="font-mono text-[13px]" />
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="ap-name">Tên hiển thị <span className="text-danger">*</span></Label>
            <Input id="ap-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="KeToan — Kế toán TT99" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ap-desc">Mô tả</Label>
            <Textarea id="ap-desc" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="ap-version">Phiên bản hiện hành</Label>
              <Input id="ap-version" value={version} onChange={(e) => setVersion(e.target.value)} placeholder="0.42.0" className="font-mono text-[13px]" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ap-repo">Repo</Label>
              <Input id="ap-repo" value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="C:\AppWeb\KeToan" className="font-mono text-[12px]" />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ap-template">Template ref (provisioning)</Label>
            <Input id="ap-template" value={templateRef} onChange={(e) => setTemplateRef(e.target.value)} className="font-mono text-[12px]" />
          </div>
          <label className="flex items-center justify-between gap-2 rounded-md border px-3 py-2">
            <span className="text-[13px]">Đang bán (hiện trong Bán mới)</span>
            <Switch checked={active} onCheckedChange={setActive} aria-label="Đang bán" />
          </label>
        </div>
        <DialogFooter className="shrink-0">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={mut.isPending}>Hủy</Button>
          <Button disabled={!valid || mut.isPending} onClick={() => mut.mutate()}>
            {mut.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden />}
            {app ? "Lưu" : "Thêm app"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Tab QUY TẮC GIÁ (bundle −20% từ app thứ 2 · năm tặng 2 tháng)
// ---------------------------------------------------------------------------
function RulesTab({ user }: { user: AdminUser }) {
  const [editRule, setEditRule] = useState<PricingRule | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const query = useQuery({
    queryKey: ["admin", "pricing-rules"],
    queryFn: () => api.get<{ items: PricingRule[] }>("/admin/pricing-rules"),
  });
  const items = query.data?.items ?? [];
  const isBilling = can(user.role, "billing_admin");

  return (
    <div>
      {isBilling && (
        <div className="mb-3 flex justify-end">
          <Button onClick={() => setCreateOpen(true)}>
            <Plus className="mr-1.5 h-4 w-4" aria-hidden /> Thêm quy tắc
          </Button>
        </div>
      )}
      <div className="overflow-hidden rounded-app border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Loại</TableHead>
              <TableHead>Tham số</TableHead>
              <TableHead>Trạng thái</TableHead>
              <TableHead className="text-right">Thao tác</TableHead>
            </TableRow>
          </TableHeader>
          {query.isLoading && <TableSkeleton rows={2} cols={4} />}
          {query.isError && <TableEmpty cols={4} kind="error" description={(query.error as Error).message} onRetry={() => void query.refetch()} />}
          {query.data && items.length === 0 && (
            <TableEmpty cols={4} kind="empty" description="Chưa có quy tắc giá — hóa đơn tính đúng giá niêm yết." />
          )}
          {query.data && items.length > 0 && (
            <TableBody>
              {items.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="font-medium">{PRICING_RULE_KIND[r.kind] ?? r.kind}</TableCell>
                  <TableCell className="font-mono text-[12.5px] text-muted-foreground">{r.params_json}</TableCell>
                  <TableCell>
                    {r.is_active === 1
                      ? <Badge variant="outline" className="border-transparent bg-success/15 text-success">Đang áp dụng</Badge>
                      : <Badge variant="outline" className="border-transparent bg-muted text-muted-foreground">Tắt</Badge>}
                  </TableCell>
                  <TableCell className="text-right">
                    {isBilling && (
                      <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => setEditRule(r)}>
                        <Pencil className="h-3.5 w-3.5" aria-hidden />
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          )}
        </Table>
      </div>
      <RuleFormDialog rule={null} open={createOpen} onOpenChange={setCreateOpen} />
      <RuleFormDialog rule={editRule} open={editRule !== null} onOpenChange={(v) => !v && setEditRule(null)} />
    </div>
  );
}

/** Sửa quy tắc ảnh hưởng trực tiếp số tiền hóa đơn → reason bắt buộc (server enforce). */
function RuleFormDialog({ rule, open, onOpenChange }: { rule: PricingRule | null; open: boolean; onOpenChange: (v: boolean) => void }) {
  const queryClient = useQueryClient();
  const [kind, setKind] = useState<"bundle_discount" | "annual_bonus">("bundle_discount");
  const [paramsText, setParamsText] = useState("");
  const [active, setActive] = useState(true);
  const [reason, setReason] = useState("");

  useEffect(() => {
    if (open) {
      setKind((rule?.kind as "bundle_discount" | "annual_bonus") ?? "bundle_discount");
      setParamsText(rule?.params_json ?? '{"pct":20,"fromNthApp":2}');
      setActive(rule ? rule.is_active === 1 : true);
      setReason("");
    }
  }, [open, rule]);

  const params = useMemo(() => {
    try {
      const v = JSON.parse(paramsText) as unknown;
      return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }, [paramsText]);

  const mut = useMutation({
    mutationFn: () =>
      rule
        ? api.patch(`/admin/pricing-rules/${rule.id}`, { params, is_active: active ? 1 : 0, reason: reason.trim() })
        : api.post("/admin/pricing-rules", { kind, params, is_active: active ? 1 : 0 }),
    onSuccess: () => {
      toast.success(rule ? "Đã lưu quy tắc giá." : "Đã thêm quy tắc giá.");
      void queryClient.invalidateQueries({ queryKey: ["admin", "pricing-rules"] });
      onOpenChange(false);
    },
    onError: (e) => toast.error(e.message),
  });

  const valid = params !== null && (rule === null || reason.trim().length > 0);

  return (
    <Dialog open={open} onOpenChange={(v) => !mut.isPending && onOpenChange(v)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{rule ? "Sửa quy tắc giá" : "Thêm quy tắc giá"}</DialogTitle>
          <DialogDescription>
            bundle_discount: {"{"}"pct":20,"fromNthApp":2{"}"} · annual_bonus: {"{"}"payMonths":12,"getMonths":14{"}"}.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {!rule && (
            <div className="space-y-1.5">
              <Label>Loại</Label>
              <Select value={kind} onValueChange={(v) => setKind(v as "bundle_discount" | "annual_bonus")}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {Object.entries(PRICING_RULE_KIND).map(([k, v]) => (
                    <SelectItem key={k} value={k}>{v}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="rl-params">Tham số (JSON) <span className="text-danger">*</span></Label>
            <Textarea id="rl-params" rows={3} value={paramsText} onChange={(e) => setParamsText(e.target.value)} className="font-mono text-[12.5px]" />
            {params === null && <p className="text-xs text-danger">JSON chưa hợp lệ (phải là object).</p>}
          </div>
          <label className="flex items-center justify-between gap-2 rounded-md border px-3 py-2">
            <span className="text-[13px]">Đang áp dụng</span>
            <Switch checked={active} onCheckedChange={setActive} aria-label="Đang áp dụng" />
          </label>
          {rule && (
            <div className="space-y-1.5">
              <Label htmlFor="rl-reason">Lý do (bắt buộc — ảnh hưởng tiền hóa đơn) <span className="text-danger">*</span></Label>
              <Textarea id="rl-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={mut.isPending}>Hủy</Button>
          <Button disabled={!valid || mut.isPending} onClick={() => mut.mutate()}>
            {mut.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden />}
            {rule ? "Lưu" : "Thêm quy tắc"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
