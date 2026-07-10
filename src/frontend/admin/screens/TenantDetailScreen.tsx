import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  ArrowLeft, ChevronDown, Copy, DatabaseBackup, ExternalLink, HeartPulse, History, KeyRound,
  Loader2, Pencil, ShieldAlert,
} from "lucide-react";
import { api } from "@/lib/apiClient";
import {
  can, type AdminUser, type AppInstance, type HealthCheck, type Invoice, type LifecycleEvent,
  type Subscription, type Tenant, type TenantDomain,
} from "@/lib/types";
import { formatDate, formatDateTime, formatMoney, timeAgo } from "@/lib/format";
import {
  BILLING_PERIOD, DEPLOY_STATUS, INVOICE_STATUS, RUNTIME_KIND, SUBSCRIPTION_STATUS, SUSPEND_REASON,
  TENANT_STATUS, statusMeta,
} from "@/lib/labels";
import { cn } from "@/lib/utils";
import { PageHeader } from "@/components/PageHeader";
import { StatusBadge } from "@/components/StatusBadge";
import { EmptyState, TableSkeleton } from "@/components/DataStates";
import { ReasonDialog } from "@/components/ReasonDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

type TenantDetail = {
  item: Tenant;
  instances: AppInstance[];
  domains: TenantDomain[];
  subscriptions: Subscription[];
  invoices: Invoice[];
  lifecycle: LifecycleEvent[];
};

type LifecycleAction = "suspend" | "unsuspend" | "hold" | "unhold" | "schedule" | "terminate";

/** Hồ sơ khách hàng 360°: thông tin, lifecycle, instances, domains, thuê bao, hóa đơn, timeline. */
export default function TenantDetailScreen({ user }: { user: AdminUser }) {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const detailKey = ["admin", "tenant", id] as const;

  const query = useQuery({
    queryKey: detailKey,
    queryFn: () => api.get<TenantDetail>(`/admin/tenants/${id}`),
  });

  const [action, setAction] = useState<LifecycleAction | null>(null);
  const [suspendReason, setSuspendReason] = useState<"overdue" | "operational">("operational");
  const [unholdTo, setUnholdTo] = useState<"pre_hold" | "active">("pre_hold");
  const [scheduleDate, setScheduleDate] = useState("");
  const [editOpen, setEditOpen] = useState(false);
  const [resetPwOpen, setResetPwOpen] = useState(false);
  const [backupOpen, setBackupOpen] = useState(false);

  function refresh() {
    void queryClient.invalidateQueries({ queryKey: detailKey });
    void queryClient.invalidateQueries({ queryKey: ["admin", "tenants"] });
    void queryClient.invalidateQueries({ queryKey: ["admin", "dashboard"] });
  }

  const lifecycleMut = useMutation({
    mutationFn: ({ path, body }: { path: string; body: unknown }) => api.post(`/admin/tenants/${id}${path}`, body),
    onSuccess: () => {
      toast.success("Đã cập nhật trạng thái khách hàng.");
      setAction(null);
      refresh();
    },
    onError: (e) => toast.error(e.message),
  });

  function confirmLifecycle(reason: string) {
    if (action === "suspend") lifecycleMut.mutate({ path: "/suspend", body: { reason, suspend_reason: suspendReason } });
    else if (action === "unsuspend") lifecycleMut.mutate({ path: "/unsuspend", body: { reason } });
    else if (action === "hold") lifecycleMut.mutate({ path: "/hold", body: { reason } });
    else if (action === "unhold") lifecycleMut.mutate({ path: "/unhold", body: { reason, to_status: unholdTo } });
    else if (action === "schedule")
      lifecycleMut.mutate({
        path: "/schedule-terminate",
        body: { reason, ...(scheduleDate ? { scheduled_at: new Date(`${scheduleDate}T00:00:00`).toISOString() } : {}) },
      });
    else if (action === "terminate") lifecycleMut.mutate({ path: "/terminate", body: { reason } });
  }

  if (query.isLoading) {
    return (
      <div className="mx-auto max-w-6xl">
        <div className="overflow-hidden rounded-app border bg-card">
          <Table><TableSkeleton rows={6} cols={4} /></Table>
        </div>
      </div>
    );
  }
  if (query.isError || !query.data) {
    return (
      <div className="mx-auto max-w-6xl">
        <EmptyState
          kind="error"
          description={(query.error as Error | null)?.message}
          onRetry={() => void query.refetch()}
          action={<Button variant="outline" size="sm" onClick={() => navigate("/khach-hang")}><ArrowLeft className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Về danh sách</Button>}
        />
      </div>
    );
  }

  const { item: t, instances, domains, subscriptions, invoices, lifecycle } = query.data;
  const isOperator = can(user.role, "operator");
  const isSuper = can(user.role);

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader
        title={t.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs">{t.code}</span>
            <StatusBadge value={t.status} map={TENANT_STATUS} />
            {t.suspend_reason && <span className="text-xs">Lý do khóa: {SUSPEND_REASON[t.suspend_reason] ?? t.suspend_reason}</span>}
            {t.data_permanent === 1 && (
              <Badge variant="outline" className="border-transparent bg-locked/15 text-locked">
                <ShieldAlert className="mr-1 h-3 w-3" aria-hidden /> Dữ liệu vĩnh viễn
              </Badge>
            )}
          </span>
        }
      >
        <Button variant="outline" size="sm" onClick={() => navigate("/khach-hang")}>
          <ArrowLeft className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Danh sách
        </Button>
        {can(user.role, "operator", "billing_admin") && (
          <Button variant="outline" size="sm" onClick={() => setEditOpen(true)}>
            <Pencil className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Sửa
          </Button>
        )}
        {(isOperator || can(user.role, "support")) && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm">
                Hành động <ChevronDown className="ml-1.5 h-3.5 w-3.5" aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              <DropdownMenuLabel>Vòng đời dịch vụ</DropdownMenuLabel>
              {isOperator && t.status !== "suspended" && !["manual_hold", "terminated", "cancelled"].includes(t.status) && (
                <DropdownMenuItem onClick={() => setAction("suspend")}>Tạm khóa (suspend)</DropdownMenuItem>
              )}
              {isOperator && t.status === "suspended" && (
                <DropdownMenuItem onClick={() => setAction("unsuspend")}>Mở khóa (unsuspend)</DropdownMenuItem>
              )}
              {isOperator && !["manual_hold", "terminated"].includes(t.status) && (
                <DropdownMenuItem onClick={() => setAction("hold")}>Tạm giữ để review (manual hold)</DropdownMenuItem>
              )}
              {isSuper && t.status === "manual_hold" && (
                <DropdownMenuItem onClick={() => setAction("unhold")}>Gỡ tạm giữ (unhold)</DropdownMenuItem>
              )}
              {isSuper && t.status !== "terminated" && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => { setScheduleDate(""); setAction("schedule"); }}>
                    Đặt lịch ngừng dịch vụ…
                  </DropdownMenuItem>
                  <DropdownMenuItem className="text-danger focus:text-danger" onClick={() => setAction("terminate")}>
                    Ngừng dịch vụ (terminate)
                  </DropdownMenuItem>
                </>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuLabel>Vận hành</DropdownMenuLabel>
              {isOperator && (
                <DropdownMenuItem onClick={() => setBackupOpen(true)}>
                  <DatabaseBackup className="mr-2 h-3.5 w-3.5" aria-hidden /> Yêu cầu sao lưu dữ liệu
                </DropdownMenuItem>
              )}
              {can(user.role, "support") && (
                <DropdownMenuItem onClick={() => setResetPwOpen(true)}>
                  <KeyRound className="mr-2 h-3.5 w-3.5" aria-hidden /> Gửi reset mật khẩu chủ app
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </PageHeader>

      {t.terminated_scheduled_at && t.status !== "terminated" && (
        <div className="mb-4 rounded-app border border-danger/40 bg-danger/5 px-4 py-2.5 text-[13px] text-danger">
          Đã đặt lịch ngừng dịch vụ vào <strong>{formatDate(t.terminated_scheduled_at)}</strong> — khách còn cửa kích hoạt lại trước ngày này.
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {/* Cột trái: thông tin + timeline */}
        <div className="space-y-4">
          <section className="rounded-app border bg-card p-4">
            <h2 className="mb-3 text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">Thông tin liên hệ</h2>
            <dl className="space-y-2 text-[13px]">
              <InfoRow label="Email" value={t.contact_email} />
              <InfoRow label="Điện thoại" value={t.contact_phone} />
              <InfoRow label="Mã số thuế" value={t.tax_code} />
              <InfoRow label="Ngày tạo" value={formatDate(t.created_at)} />
              {t.retained_until && <InfoRow label="Giữ backup tới" value={formatDate(t.retained_until)} />}
              {t.notes && (
                <div>
                  <dt className="text-muted-foreground">Ghi chú</dt>
                  <dd className="mt-0.5 whitespace-pre-wrap">{t.notes}</dd>
                </div>
              )}
            </dl>
          </section>

          <section className="rounded-app border bg-card p-4">
            <h2 className="mb-3 text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">Lịch sử trạng thái</h2>
            {lifecycle.length === 0 && <p className="text-[13px] text-muted-foreground">Chưa có chuyển trạng thái nào.</p>}
            <ol className="space-y-3">
              {lifecycle.map((ev) => (
                <li key={ev.id} className="relative border-l-2 border-border pl-3">
                  <div className="text-[13px]">
                    {ev.from_status ? (
                      <>
                        <span className="text-muted-foreground">{statusMeta(TENANT_STATUS, ev.from_status).label}</span>
                        <span className="mx-1 text-muted-foreground">→</span>
                      </>
                    ) : null}
                    <span className="font-medium">{statusMeta(TENANT_STATUS, ev.to_status).label}</span>
                  </div>
                  {ev.reason && <div className="text-xs text-muted-foreground">Lý do: {ev.reason}</div>}
                  <div className="text-[11px] text-muted-foreground">{ev.actor} · {timeAgo(ev.created_at)}</div>
                </li>
              ))}
            </ol>
          </section>
        </div>

        {/* Cột phải (2/3): instances, người dùng hub, thuê bao, hóa đơn, domains */}
        <div className="space-y-4 lg:col-span-2">
          <InstancesSection tenantId={id} instances={instances} user={user} onChanged={refresh} />

          <HubUsersSection tenantId={id} />

          <section className="rounded-app border bg-card">
            <header className="flex items-center justify-between border-b px-4 py-2.5">
              <h2 className="text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">Thuê bao</h2>
              <Button variant="ghost" size="sm" className="h-7 text-xs" asChild>
                <Link to={`/thue-bao?tenant_id=${id}`}>Xem tất cả</Link>
              </Button>
            </header>
            {subscriptions.length === 0 ? (
              <p className="px-4 py-6 text-center text-[13px] text-muted-foreground">
                Chưa có thuê bao — bán mới ở màn <Link className="text-primary hover:underline" to={`/thue-bao?new=1&tenant_id=${id}`}>Thuê bao &amp; bán mới</Link>.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Gói</TableHead>
                      <TableHead>Trạng thái</TableHead>
                      <TableHead>Chu kỳ</TableHead>
                      <TableHead>Kỳ hiện tại</TableHead>
                      <TableHead className="text-right">Giá/tháng</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {subscriptions.map((s) => (
                      <TableRow key={s.id}>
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
                </Table>
              </div>
            )}
          </section>

          <section className="rounded-app border bg-card">
            <header className="flex items-center justify-between border-b px-4 py-2.5">
              <h2 className="text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">Hóa đơn gần nhất</h2>
              <Button variant="ghost" size="sm" className="h-7 text-xs" asChild>
                <Link to={`/hoa-don?tenant_id=${id}`}>Xem tất cả</Link>
              </Button>
            </header>
            {invoices.length === 0 ? (
              <p className="px-4 py-6 text-center text-[13px] text-muted-foreground">Chưa có hóa đơn nào.</p>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Số HĐ</TableHead>
                      <TableHead>Trạng thái</TableHead>
                      <TableHead className="text-right">Số tiền</TableHead>
                      <TableHead>Hạn thanh toán</TableHead>
                      <TableHead>Đã thu</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {invoices.map((inv) => (
                      <TableRow key={inv.id} className="cursor-pointer" onClick={() => navigate(`/hoa-don?tenant_id=${id}&inv=${inv.id}`)}>
                        <TableCell className="font-mono text-[13px]">{inv.number}</TableCell>
                        <TableCell><StatusBadge value={inv.status} map={INVOICE_STATUS} /></TableCell>
                        <TableCell className="text-right tabular-nums">{formatMoney(inv.amount)}</TableCell>
                        <TableCell className="text-[13px]">{formatDate(inv.due_at)}</TableCell>
                        <TableCell className="text-[13px]">{inv.paid_at ? formatDate(inv.paid_at) : "—"}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </section>

          <section className="rounded-app border bg-card p-4">
            <h2 className="mb-2 text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">Tên miền</h2>
            {domains.length === 0 ? (
              <p className="text-[13px] text-muted-foreground">Chưa gắn tên miền nào (gắn khi provisioning).</p>
            ) : (
              <ul className="space-y-1.5 text-[13px]">
                {domains.map((dm) => (
                  <li key={dm.id} className="flex items-center gap-2">
                    <a className="font-mono text-primary hover:underline" href={`https://${dm.domain}`} target="_blank" rel="noreferrer">
                      {dm.domain}
                    </a>
                    {dm.is_primary === 1 && <Badge variant="outline" className="border-transparent bg-primary/10 text-[10px] text-primary">Chính</Badge>}
                    {!dm.verified_at && <span className="text-xs text-warning">chưa xác minh</span>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>

      {/* Dialog lifecycle — reason bắt buộc, audit ở server */}
      <ReasonDialog
        open={action !== null}
        onOpenChange={(v) => !v && setAction(null)}
        pending={lifecycleMut.isPending}
        destructive={action === "terminate" || action === "suspend" || action === "schedule"}
        title={
          action === "suspend" ? "Tạm khóa dịch vụ" :
          action === "unsuspend" ? "Mở khóa dịch vụ" :
          action === "hold" ? "Tạm giữ để review (manual hold)" :
          action === "unhold" ? "Gỡ tạm giữ" :
          action === "schedule" ? "Đặt lịch ngừng dịch vụ" :
          "Ngừng dịch vụ (terminate)"
        }
        description={
          action === "suspend" ? "Khách sẽ bị chặn ghi dữ liệu ngay. Tiền về sau đó sẽ tự mở nếu khóa vì quá hạn." :
          action === "unsuspend" ? "Mở lại toàn bộ dịch vụ cho khách." :
          action === "hold" ? "Đóng băng để review (nghi gian lận/tranh chấp). Tiền về trong lúc giữ sẽ vào hàng đợi đối soát, KHÔNG tự mở." :
          action === "unhold" ? "Chỉ super admin. Chọn trạng thái trả về sau khi review." :
          action === "schedule" ? "Khách sẽ chuyển về Đã hủy (nếu chưa) và bị ngừng hẳn vào ngày đã đặt — mặc định sau 30 ngày." :
          "KHÔNG THỂ HOÀN TÁC ở tầng dịch vụ. Yêu cầu đã có backup pre-terminate thành công; app dữ liệu vĩnh viễn cần 2 super admin xác nhận trong 24 giờ."
        }
        confirmLabel={action === "terminate" ? "Ngừng dịch vụ" : "Xác nhận"}
        extra={
          action === "suspend" ? (
            <div className="space-y-1.5">
              <Label>Loại khóa</Label>
              <Select value={suspendReason} onValueChange={(v) => setSuspendReason(v as "overdue" | "operational")}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="operational">Vận hành/khác — chỉ người gỡ được</SelectItem>
                  <SelectItem value="overdue">Quá hạn thanh toán — tiền về tự mở</SelectItem>
                </SelectContent>
              </Select>
            </div>
          ) : action === "unhold" ? (
            <RadioGroup value={unholdTo} onValueChange={(v) => setUnholdTo(v as "pre_hold" | "active")} className="gap-2">
              <label className="flex items-center gap-2 text-[13px]">
                <RadioGroupItem value="pre_hold" /> Trả về trạng thái trước khi giữ{t.pre_hold_status ? ` (${statusMeta(TENANT_STATUS, t.pre_hold_status).label})` : ""}
              </label>
              <label className="flex items-center gap-2 text-[13px]">
                <RadioGroupItem value="active" /> Mở hẳn (Đang hoạt động)
              </label>
            </RadioGroup>
          ) : action === "schedule" ? (
            <div className="space-y-1.5">
              <Label htmlFor="td-schedule-date">Ngày ngừng (bỏ trống = sau 30 ngày)</Label>
              <Input id="td-schedule-date" type="date" value={scheduleDate} onChange={(e) => setScheduleDate(e.target.value)} />
            </div>
          ) : undefined
        }
        onConfirm={confirmLifecycle}
      />

      <EditTenantDialog user={user} tenant={t} open={editOpen} onOpenChange={setEditOpen} onSaved={refresh} />
      <ResetOwnerPasswordDialog tenantId={id} defaultEmail={t.contact_email ?? ""} open={resetPwOpen} onOpenChange={setResetPwOpen} />
      <RequestBackupDialog tenantId={id} instances={instances} open={backupOpen} onOpenChange={setBackupOpen} />
    </div>
  );
}

function InfoRow({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="truncate text-right font-medium">{value || "—"}</dd>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Instances: deploy/health + check-health + lịch sử + rotate HMAC
// ---------------------------------------------------------------------------
function InstancesSection({
  tenantId,
  instances,
  user,
  onChanged,
}: {
  tenantId: string;
  instances: AppInstance[];
  user: AdminUser;
  onChanged: () => void;
}) {
  const [historyFor, setHistoryFor] = useState<AppInstance | null>(null);
  const [rotateFor, setRotateFor] = useState<AppInstance | null>(null);
  const [rotated, setRotated] = useState<{ key_id: string; secret: string } | null>(null);

  const healthMut = useMutation({
    mutationFn: (instanceId: string) =>
      api.post<{ ok: boolean; http_status: number | null; latency_ms: number; version: string | null; error: string | null }>(
        `/admin/instances/${instanceId}/check-health`,
      ),
    onSuccess: (r) => {
      if (r.ok) toast.success(`Instance khỏe mạnh — ${r.latency_ms}ms${r.version ? ` · v${r.version}` : ""}`);
      else toast.error(`Instance lỗi: ${r.error ?? `HTTP ${r.http_status}`}`);
      onChanged();
    },
    onError: (e) => toast.error(e.message),
  });

  const rotateMut = useMutation({
    mutationFn: ({ instanceId, reason }: { instanceId: string; reason: string }) =>
      api.post<{ key_id: string; secret: string; note: string }>(`/admin/instances/${instanceId}/hmac-rotate`, { reason }),
    onSuccess: (r) => {
      setRotateFor(null);
      setRotated({ key_id: r.key_id, secret: r.secret });
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <section className="rounded-app border bg-card">
      <header className="border-b px-4 py-2.5">
        <h2 className="text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">Instance ứng dụng</h2>
      </header>
      {instances.length === 0 ? (
        <p className="px-4 py-6 text-center text-[13px] text-muted-foreground">
          Chưa có instance — instance được tạo khi bán thuê bao và triển khai qua Provisioning.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>App</TableHead>
                <TableHead>Triển khai</TableHead>
                <TableHead>Health</TableHead>
                <TableHead>URL</TableHead>
                <TableHead className="text-right">Thao tác</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {instances.map((ins) => (
                <TableRow key={ins.id}>
                  <TableCell>
                    <div className="font-medium">{ins.app_name ?? ins.app_key}</div>
                    <div className="text-xs text-muted-foreground">
                      {ins.app_key}{ins.version ? ` · v${ins.version}` : ""} · {RUNTIME_KIND[ins.runtime_kind] ?? ins.runtime_kind}
                    </div>
                  </TableCell>
                  <TableCell><StatusBadge value={ins.deploy_status} map={DEPLOY_STATUS} /></TableCell>
                  <TableCell>
                    {ins.health_status ? (
                      <span className={cn("text-[13px] font-medium", ins.health_status === "ok" ? "text-success" : "text-danger")}>
                        {ins.health_status === "ok" ? "OK" : ins.health_status}
                      </span>
                    ) : (
                      <span className="text-[13px] text-muted-foreground">Chưa check</span>
                    )}
                    {ins.healthy_at && <div className="text-[11px] text-muted-foreground">{timeAgo(ins.healthy_at)}</div>}
                  </TableCell>
                  <TableCell>
                    {ins.base_url ? (
                      <a href={ins.base_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[13px] text-primary hover:underline">
                        {ins.base_url.replace(/^https?:\/\//, "")} <ExternalLink className="h-3 w-3" aria-hidden />
                      </a>
                    ) : (
                      "—"
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="inline-flex items-center gap-1">
                      {can(user.role, "operator") && (
                        <Button
                          variant="ghost" size="sm" className="h-7 px-2 text-xs"
                          disabled={healthMut.isPending}
                          onClick={() => healthMut.mutate(ins.id)}
                          title="Kiểm tra health ngay"
                        >
                          {healthMut.isPending && healthMut.variables === ins.id
                            ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                            : <HeartPulse className="h-3.5 w-3.5" aria-hidden />}
                        </Button>
                      )}
                      <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => setHistoryFor(ins)} title="Lịch sử health">
                        <History className="h-3.5 w-3.5" aria-hidden />
                      </Button>
                      {can(user.role) && (
                        <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => setRotateFor(ins)} title="Xoay khóa HMAC">
                          <KeyRound className="h-3.5 w-3.5" aria-hidden />
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <HealthHistoryDialog instance={historyFor} onClose={() => setHistoryFor(null)} />

      <ReasonDialog
        open={rotateFor !== null}
        onOpenChange={(v) => !v && setRotateFor(null)}
        pending={rotateMut.isPending}
        destructive
        title={`Xoay khóa HMAC — ${rotateFor?.app_key ?? ""}`}
        description="Khóa hiện tại chuyển thành previous (còn dùng được trong cửa sổ rotate). Secret MỚI chỉ hiển thị 1 lần duy nhất — chuẩn bị đặt vào tenant Worker ngay."
        confirmLabel="Xoay khóa"
        onConfirm={(reason) => rotateFor && rotateMut.mutate({ instanceId: rotateFor.id, reason })}
      />

      {/* Secret 1-lần: bắt buộc user chủ động đóng sau khi đã lưu */}
      <Dialog open={rotated !== null} onOpenChange={(v) => !v && setRotated(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Khóa HMAC mới — hiển thị 1 lần duy nhất</DialogTitle>
            <DialogDescription>
              Đặt ngay vào tenant Worker (secret <code>PLATFORM_HMAC_SECRET_CURRENT</code>). Đóng hộp thoại này là không xem lại được.
            </DialogDescription>
          </DialogHeader>
          {rotated && (
            <div className="space-y-3">
              <div className="space-y-1">
                <Label>Key ID</Label>
                <div className="rounded-md border bg-muted/50 px-3 py-2 font-mono text-[13px]">{rotated.key_id}</div>
              </div>
              <div className="space-y-1">
                <Label>Secret</Label>
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1 truncate rounded-md border bg-muted/50 px-3 py-2 font-mono text-[13px]">{rotated.secret}</div>
                  <Button
                    variant="outline" size="sm"
                    onClick={() => {
                      void navigator.clipboard.writeText(rotated.secret).then(
                        () => toast.success("Đã sao chép secret."),
                        () => toast.error("Không sao chép được — chọn tay và copy."),
                      );
                    }}
                  >
                    <Copy className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Sao chép
                  </Button>
                </div>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button onClick={() => setRotated(null)}>Tôi đã lưu secret — đóng</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

function HealthHistoryDialog({ instance, onClose }: { instance: AppInstance | null; onClose: () => void }) {
  const query = useQuery({
    queryKey: ["admin", "health-history", instance?.id],
    queryFn: () => api.get<{ items: HealthCheck[] }>(`/admin/instances/${instance?.id}/health-history`),
    enabled: instance !== null,
  });
  return (
    <Dialog open={instance !== null} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="flex max-h-[80dvh] flex-col sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Lịch sử health — {instance?.app_key}</DialogTitle>
          <DialogDescription>50 lần kiểm tra gần nhất.</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {query.isLoading && <div className="py-6 text-center text-sm text-muted-foreground"><Loader2 className="mx-auto h-4 w-4 animate-spin" aria-hidden /></div>}
          {query.isError && <EmptyState kind="error" onRetry={() => void query.refetch()} className="border-0" />}
          {query.data && query.data.items.length === 0 && <p className="py-6 text-center text-[13px] text-muted-foreground">Chưa kiểm tra health lần nào.</p>}
          {query.data && query.data.items.length > 0 && (
            <ul className="space-y-1.5">
              {query.data.items.map((h) => (
                <li key={h.id} className="flex items-center justify-between gap-3 rounded-md border px-3 py-1.5 text-[13px]">
                  <span className={cn("font-medium", h.ok === 1 ? "text-success" : "text-danger")}>{h.ok === 1 ? "OK" : "Lỗi"}</span>
                  <span className="tabular-nums text-muted-foreground">{h.latency_ms !== null ? `${h.latency_ms}ms` : "—"}</span>
                  <span className="text-muted-foreground">{h.version ? `v${h.version}` : "—"}</span>
                  <span className="flex-1 truncate text-right text-xs text-muted-foreground">{h.error ?? formatDateTime(h.checked_at)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Sửa thông tin tenant (PATCH — không đổi code/status)
// ---------------------------------------------------------------------------
function EditTenantDialog({
  user, tenant, open, onOpenChange, onSaved,
}: {
  user: AdminUser; tenant: Tenant; open: boolean; onOpenChange: (v: boolean) => void; onSaved: () => void;
}) {
  const [name, setName] = useState(tenant.name);
  const [email, setEmail] = useState(tenant.contact_email ?? "");
  const [phone, setPhone] = useState(tenant.contact_phone ?? "");
  const [taxCode, setTaxCode] = useState(tenant.tax_code ?? "");
  const [notes, setNotes] = useState(tenant.notes ?? "");
  const [dataPermanent, setDataPermanent] = useState(tenant.data_permanent === 1);

  useEffect(() => {
    if (open) {
      setName(tenant.name);
      setEmail(tenant.contact_email ?? "");
      setPhone(tenant.contact_phone ?? "");
      setTaxCode(tenant.tax_code ?? "");
      setNotes(tenant.notes ?? "");
      setDataPermanent(tenant.data_permanent === 1);
    }
  }, [open, tenant]);

  const mut = useMutation({
    mutationFn: () =>
      api.patch(`/admin/tenants/${tenant.id}`, {
        name: name.trim(),
        contact_email: email.trim() || null,
        contact_phone: phone.trim() || null,
        tax_code: taxCode.trim() || null,
        notes: notes.trim() || null,
        ...(can(user.role) && (dataPermanent ? 1 : 0) !== tenant.data_permanent ? { data_permanent: dataPermanent ? (1 as const) : (0 as const) } : {}),
      }),
    onSuccess: () => {
      toast.success("Đã lưu thông tin khách hàng.");
      onOpenChange(false);
      onSaved();
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <Dialog open={open} onOpenChange={(v) => !mut.isPending && onOpenChange(v)}>
      <DialogContent className="flex max-h-[85dvh] flex-col sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Sửa thông tin khách hàng</DialogTitle>
          <DialogDescription>Mã (slug) và trạng thái không sửa ở đây — trạng thái đi qua các hành động vòng đời.</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
          <div className="space-y-1.5">
            <Label htmlFor="te-name">Tên khách hàng <span className="text-danger">*</span></Label>
            <Input id="te-name" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="te-email">Email liên hệ</Label>
              <Input id="te-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="te-phone">Số điện thoại</Label>
              <Input id="te-phone" value={phone} onChange={(e) => setPhone(e.target.value)} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="te-tax">Mã số thuế</Label>
            <Input id="te-tax" value={taxCode} onChange={(e) => setTaxCode(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="te-notes">Ghi chú</Label>
            <Textarea id="te-notes" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
          {can(user.role) && (
            <label className="flex items-start justify-between gap-3 rounded-app border border-locked/30 bg-locked/5 p-3">
              <span>
                <span className="block text-[13px] font-medium">Dữ liệu vĩnh viễn (cư dân/công an)</span>
                <span className="block text-xs text-muted-foreground">Khóa terminate tự động; cần 2 super admin để ngừng dịch vụ.</span>
              </span>
              <Switch checked={dataPermanent} onCheckedChange={setDataPermanent} aria-label="Dữ liệu vĩnh viễn" />
            </label>
          )}
        </div>
        <DialogFooter className="shrink-0">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={mut.isPending}>Hủy</Button>
          <Button disabled={!name.trim() || mut.isPending} onClick={() => mut.mutate()}>
            {mut.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden />}
            Lưu
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Reset mật khẩu chủ app: tenant tự gửi email — control plane KHÔNG thấy mật khẩu
// ---------------------------------------------------------------------------
function ResetOwnerPasswordDialog({
  tenantId, defaultEmail, open, onOpenChange,
}: {
  tenantId: string; defaultEmail: string; open: boolean; onOpenChange: (v: boolean) => void;
}) {
  const [email, setEmail] = useState(defaultEmail);
  const [reason, setReason] = useState("");

  useEffect(() => {
    if (open) { setEmail(defaultEmail); setReason(""); }
  }, [open, defaultEmail]);

  const mut = useMutation({
    mutationFn: () => api.post<{ sent: boolean }>(`/admin/tenants/${tenantId}/reset-owner-password`, { email: email.trim(), reason: reason.trim() }),
    onSuccess: (r) => {
      if (r.sent) toast.success("Đã yêu cầu app của khách gửi email đặt lại mật khẩu.");
      else toast.error("App của khách không phản hồi — thử lại hoặc kiểm tra health instance.");
      onOpenChange(false);
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <Dialog open={open} onOpenChange={(v) => !mut.isPending && onOpenChange(v)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Gửi reset mật khẩu chủ app</DialogTitle>
          <DialogDescription>
            App của khách tự sinh liên kết đặt lại và gửi thẳng email — mật khẩu KHÔNG đi qua hệ thống này.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="rp-email">Email chủ app <span className="text-danger">*</span></Label>
            <Input id="rp-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="rp-reason">Lý do <span className="text-danger">*</span></Label>
            <Textarea id="rp-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Khách yêu cầu qua ticket #… (ghi vào audit)" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={mut.isPending}>Hủy</Button>
          <Button disabled={!email.trim() || !reason.trim() || mut.isPending} onClick={() => mut.mutate()}>
            {mut.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden />}
            Gửi yêu cầu
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Yêu cầu sao lưu (executor chạy export thật; theo dõi ở màn Vận hành)
// ---------------------------------------------------------------------------
function RequestBackupDialog({
  tenantId, instances, open, onOpenChange,
}: {
  tenantId: string; instances: AppInstance[]; open: boolean; onOpenChange: (v: boolean) => void;
}) {
  const navigate = useNavigate();
  const [kind, setKind] = useState<"manual" | "pre_terminate">("manual");
  const [instanceId, setInstanceId] = useState<string>("all");

  useEffect(() => {
    if (open) { setKind("manual"); setInstanceId("all"); }
  }, [open]);

  const mut = useMutation({
    mutationFn: () =>
      api.post<{ id: string; status: string }>("/admin/backups", {
        tenant_id: tenantId,
        kind,
        ...(instanceId !== "all" ? { app_instance_id: instanceId } : {}),
      }),
    onSuccess: () => {
      toast.success("Đã đặt lệnh sao lưu — theo dõi tiến độ ở màn Vận hành.");
      onOpenChange(false);
      navigate(`/van-hanh?tenant_id=${tenantId}`);
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <Dialog open={open} onOpenChange={(v) => !mut.isPending && onOpenChange(v)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Yêu cầu sao lưu dữ liệu</DialogTitle>
          <DialogDescription>Sao lưu "pre-terminate" là điều kiện bắt buộc trước khi ngừng dịch vụ.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label>Loại sao lưu</Label>
            <Select value={kind} onValueChange={(v) => setKind(v as "manual" | "pre_terminate")}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="manual">Thủ công (định kỳ/tùy nhu cầu)</SelectItem>
                <SelectItem value="pre_terminate">Trước khi ngừng dịch vụ (pre-terminate)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {instances.length > 0 && (
            <div className="space-y-1.5">
              <Label>Instance</Label>
              <Select value={instanceId} onValueChange={setInstanceId}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Tất cả instance</SelectItem>
                  {instances.map((ins) => (
                    <SelectItem key={ins.id} value={ins.id}>{ins.app_name ?? ins.app_key}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={mut.isPending}>Hủy</Button>
          <Button disabled={mut.isPending} onClick={() => mut.mutate()}>
            {mut.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden />}
            Đặt lệnh sao lưu
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Người dùng hub (BRD_HUB_SSO §6/§7): READ-ONLY — owner tự quản trong Portal,
// platform chỉ quan sát (không có nút cấp/thu grant thay khách).
// ---------------------------------------------------------------------------
function HubUsersSection({ tenantId }: { tenantId: string }) {
  const query = useQuery({
    queryKey: ["admin", "tenant", tenantId, "hub-users"],
    queryFn: () =>
      api.get<{
        users: { id: string; email: string; name: string; is_owner: number; is_active: number; must_change_password: number; last_login_at: string | null; created_at: string }[];
        grants: { id: string; portal_user_id: string; app_instance_id: string; access_level: string; created_at: string; revoked_at: string | null; app_key: string; app_name: string | null }[];
      }>(`/admin/tenants/${tenantId}/hub-users`),
  });
  const d = query.data;
  const liveGrants = (d?.grants ?? []).filter((g) => !g.revoked_at);
  return (
    <section className="rounded-app border bg-card">
      <header className="border-b px-4 py-2.5">
        <h2 className="text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">
          Người dùng hub {d ? `(${d.users.length})` : ""}
        </h2>
      </header>
      {query.isLoading ? (
        <p className="px-4 py-6 text-center text-[13px] text-muted-foreground">Đang tải…</p>
      ) : !d || d.users.length === 0 ? (
        <p className="px-4 py-6 text-center text-[13px] text-muted-foreground">Tenant chưa có người dùng cổng nào.</p>
      ) : (
        <ul className="divide-y">
          {d.users.map((u) => {
            const grants = liveGrants.filter((g) => g.portal_user_id === u.id);
            return (
              <li key={u.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-[13px]">
                <div className="min-w-0 flex-1">
                  <span className="font-medium">{u.name}</span>
                  <span className="ml-2 text-xs text-muted-foreground">{u.email}</span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  {u.is_owner === 1 && <span className="rounded bg-locked/10 px-1.5 py-0.5 font-medium text-locked">Owner</span>}
                  {u.is_active === 0 && <span className="rounded bg-danger/10 px-1.5 py-0.5 font-medium text-danger">Đã khóa</span>}
                  {u.is_owner === 0 && (
                    <span className="text-muted-foreground">
                      {grants.length > 0 ? grants.map((g) => `${g.app_name ?? g.app_key} (${g.access_level})`).join(", ") : "chưa cấp app"}
                    </span>
                  )}
                  <span className="text-muted-foreground">· {u.last_login_at ? `đăng nhập ${formatDate(u.last_login_at)}` : "chưa đăng nhập"}</span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
