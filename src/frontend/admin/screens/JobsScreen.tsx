import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2, Plus, RotateCcw, Undo2, X } from "lucide-react";
import { api } from "@/lib/apiClient";
import { can, type AdminUser, type CatalogApp, type DeployJob, type JobStep } from "@/lib/types";
import { formatDateTime, timeAgo } from "@/lib/format";
import { JOB_KIND, JOB_STATUS } from "@/lib/labels";
import { searchTenants } from "@/lib/linkSources";
import { cn } from "@/lib/utils";
import { PageHeader } from "@/components/PageHeader";
import { StatusBadge } from "@/components/StatusBadge";
import { TableEmpty, TableSkeleton, EmptyState } from "@/components/DataStates";
import { PagerBar } from "@/components/PagerBar";
import { ReasonDialog } from "@/components/ReasonDialog";
import { SearchSelect } from "@/components/SearchSelect";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const LIMIT = 50;
const COLS = 6;

type JobsResp = { items: DeployJob[]; total: number; limit: number; offset: number };

/** Provisioning: hàng đợi deploy_jobs — theo dõi bước chạy, retry, rollback, đặt job mới. */
export default function JobsScreen({ user }: { user: AdminUser }) {
  const [params, setParams] = useSearchParams();
  const status = params.get("status") ?? "";
  const kind = params.get("kind") ?? "";
  const tenantId = params.get("tenant_id") ?? "";
  const offset = Math.max(0, Number(params.get("offset") ?? "0") || 0);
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

  const listQuery = useQuery({
    queryKey: ["admin", "jobs", { status, kind, tenantId, offset }],
    queryFn: () =>
      api.get<JobsResp>("/admin/jobs", {
        status: status || undefined,
        kind: kind || undefined,
        tenant_id: tenantId || undefined,
        limit: LIMIT,
        offset,
      }),
    placeholderData: keepPreviousData,
    // Job đang chạy → tự refresh để thấy bước tiến.
    refetchInterval: (q) => (q.state.data?.items.some((j) => j.status === "pending" || j.status === "running") ? 8_000 : false),
  });
  const data = listQuery.data;
  const hasFilter = Boolean(status || kind || tenantId);
  const isOperator = can(user.role, "operator");

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Provisioning" description="Hàng đợi triển khai (provision/deploy/rollback/dọn terminate) — executor chạy ngoài, PlatformAdmin điều phối.">
        {isOperator && (
          <Button onClick={() => setCreateOpen(true)}>
            <Plus className="mr-1.5 h-4 w-4" aria-hidden /> Đặt job
          </Button>
        )}
      </PageHeader>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Select value={status || "all"} onValueChange={(v) => setParam({ status: v === "all" ? null : v, offset: null })}>
          <SelectTrigger className="h-9 w-40" aria-label="Trạng thái"><SelectValue placeholder="Trạng thái" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Mọi trạng thái</SelectItem>
            {Object.entries(JOB_STATUS).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={kind || "all"} onValueChange={(v) => setParam({ kind: v === "all" ? null : v, offset: null })}>
          <SelectTrigger className="h-9 w-40" aria-label="Loại job"><SelectValue placeholder="Loại" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Mọi loại</SelectItem>
            {Object.entries(JOB_KIND).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
          </SelectContent>
        </Select>
        {tenantId && (
          <Badge variant="outline" className="h-9 gap-1.5 rounded-md px-2.5 text-[12.5px] font-normal">
            Lọc theo 1 khách hàng
            <button type="button" aria-label="Bỏ lọc khách hàng" onClick={() => setParam({ tenant_id: null, offset: null })}>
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
                <TableHead>App · loại</TableHead>
                <TableHead>Trạng thái</TableHead>
                <TableHead>Bước hiện tại</TableHead>
                <TableHead>Lỗi</TableHead>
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
                description={hasFilter ? undefined : "Job được đặt tự động khi bán mới/terminate, hoặc đặt tay tại đây."}
                onClearFilter={() => setParam({ status: null, kind: null, tenant_id: null, offset: null })}
              />
            )}
            {data && data.items.length > 0 && (
              <TableBody>
                {data.items.map((j) => (
                  <TableRow key={j.id} className="cursor-pointer" onClick={() => setDetailId(j.id)}>
                    <TableCell className="whitespace-nowrap text-[13px]" title={formatDateTime(j.created_at)}>{timeAgo(j.created_at)}</TableCell>
                    <TableCell>
                      <div className="max-w-[180px] truncate font-medium">{j.tenant_name}</div>
                      <div className="text-xs text-muted-foreground">{j.tenant_code}</div>
                    </TableCell>
                    <TableCell>
                      <div className="font-medium">{j.app_key}</div>
                      <div className="text-xs text-muted-foreground">{JOB_KIND[j.kind] ?? j.kind}{j.target_version ? ` · v${j.target_version}` : ""}</div>
                    </TableCell>
                    <TableCell>
                      <StatusBadge value={j.status} map={JOB_STATUS} />
                      {j.status === "running" && <Loader2 className="ml-1.5 inline h-3 w-3 animate-spin text-primary" aria-hidden />}
                    </TableCell>
                    <TableCell className="font-mono text-[12.5px] text-muted-foreground">{j.current_step ?? "—"}</TableCell>
                    <TableCell className="max-w-[220px] truncate text-[12.5px] text-danger" title={j.error_msg ?? undefined}>{j.error_msg ?? "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            )}
          </Table>
        </div>
      </div>
      {data && (
        <PagerBar
          page={Math.floor(offset / LIMIT) + 1}
          limit={LIMIT}
          total={data.total}
          onPage={(p) => setParam({ offset: p <= 1 ? null : String((p - 1) * LIMIT) })}
        />
      )}

      <CreateJobDialog open={createOpen} onOpenChange={setCreateOpen} />
      <JobDetailDialog user={user} jobId={detailId} onClose={() => setDetailId(null)} />
    </div>
  );
}

function CreateJobDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const queryClient = useQueryClient();
  const [tenantId, setTenantId] = useState<string | null>(null);
  const [tenantLabel, setTenantLabel] = useState<string | null>(null);
  const [appKey, setAppKey] = useState("");
  const [kind, setKind] = useState<"provision" | "deploy" | "rollback" | "terminate_cleanup">("deploy");
  const [version, setVersion] = useState("");

  useEffect(() => {
    if (open) { setTenantId(null); setTenantLabel(null); setAppKey(""); setKind("deploy"); setVersion(""); }
  }, [open]);

  const appsQuery = useQuery({
    queryKey: ["admin", "app-catalog"],
    queryFn: () => api.get<{ items: CatalogApp[] }>("/admin/app-catalog"),
    enabled: open,
    staleTime: 60_000,
  });

  const mut = useMutation({
    mutationFn: () =>
      api.post<{ id: string }>("/admin/jobs", {
        tenant_id: tenantId,
        app_key: appKey,
        kind,
        target_version: version.trim() || undefined,
      }),
    onSuccess: () => {
      toast.success("Đã đặt job — executor sẽ nhận và chạy.");
      void queryClient.invalidateQueries({ queryKey: ["admin", "jobs"] });
      onOpenChange(false);
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <Dialog open={open} onOpenChange={(v) => !mut.isPending && onOpenChange(v)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Đặt job provisioning</DialogTitle>
          <DialogDescription>Executor (provision.mjs) poll hàng đợi và báo tiến độ từng bước về đây.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label>Khách hàng <span className="text-danger">*</span></Label>
            <SearchSelect
              value={tenantId}
              valueLabel={tenantLabel}
              onSelect={(opt) => { setTenantId(opt?.value ?? null); setTenantLabel(opt?.label ?? null); }}
              fetcher={searchTenants}
              queryKey="tenants-job"
              placeholder="Chọn khách hàng…"
            />
          </div>
          <div className="space-y-1.5">
            <Label>Ứng dụng <span className="text-danger">*</span></Label>
            <Select value={appKey || undefined} onValueChange={setAppKey}>
              <SelectTrigger><SelectValue placeholder="Chọn app…" /></SelectTrigger>
              <SelectContent>
                {(appsQuery.data?.items ?? []).filter((a) => a.is_active === 1).map((a) => (
                  <SelectItem key={a.key} value={a.key}>{a.name} ({a.key})</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Loại job</Label>
              <Select value={kind} onValueChange={(v) => setKind(v as typeof kind)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {Object.entries(JOB_KIND).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="jb-version">Phiên bản đích</Label>
              <Input id="jb-version" value={version} onChange={(e) => setVersion(e.target.value)} placeholder="(mặc định bản hiện hành)" className="font-mono text-[13px]" />
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={mut.isPending}>Hủy</Button>
          <Button disabled={!tenantId || !appKey || mut.isPending} onClick={() => mut.mutate()}>
            {mut.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden />}
            Đặt job
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Chi tiết job: timeline bước từ steps_json + retry/rollback. */
function JobDetailDialog({ user, jobId, onClose }: { user: AdminUser; jobId: string | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [rollbackOpen, setRollbackOpen] = useState(false);

  const query = useQuery({
    queryKey: ["admin", "job", jobId],
    queryFn: () => api.get<{ job: DeployJob }>(`/admin/jobs/${jobId}`),
    enabled: jobId !== null,
    refetchInterval: (q) => {
      const s = q.state.data?.job.status;
      return s === "pending" || s === "running" ? 5_000 : false;
    },
  });
  const job = query.data?.job;
  const steps = useMemo<JobStep[]>(() => {
    if (!job?.steps_json) return [];
    try {
      const v = JSON.parse(job.steps_json) as unknown;
      return Array.isArray(v) ? (v as JobStep[]) : [];
    } catch {
      return [];
    }
  }, [job?.steps_json]);

  function refresh() {
    void queryClient.invalidateQueries({ queryKey: ["admin", "jobs"] });
    void queryClient.invalidateQueries({ queryKey: ["admin", "job", jobId] });
  }

  const retryMut = useMutation({
    mutationFn: () => api.post<{ id: string }>(`/admin/jobs/${jobId}/retry`),
    onSuccess: () => { toast.success("Đã tạo job chạy lại (job cũ giữ nguyên vết)."); refresh(); onClose(); },
    onError: (e) => toast.error(e.message),
  });
  const rollbackMut = useMutation({
    mutationFn: (reason: string) => api.post<{ id: string }>(`/admin/jobs/${jobId}/rollback`, { reason }),
    onSuccess: () => { toast.success("Đã đặt job rollback."); setRollbackOpen(false); refresh(); onClose(); },
    onError: (e) => toast.error(e.message),
  });

  const isOperator = can(user.role, "operator");

  return (
    <Dialog open={jobId !== null} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="flex max-h-[85dvh] flex-col sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2">
            {job ? `${JOB_KIND[job.kind] ?? job.kind} · ${job.app_key}` : "Job"}
            {job && <StatusBadge value={job.status} map={JOB_STATUS} />}
          </DialogTitle>
          {job && (
            <DialogDescription>
              {job.tenant_name} ({job.tenant_code}) · đặt {formatDateTime(job.created_at)}
              {job.target_version ? ` · phiên bản v${job.target_version}` : ""}
            </DialogDescription>
          )}
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
          {query.isLoading && <div className="py-8 text-center"><Loader2 className="mx-auto h-5 w-5 animate-spin text-muted-foreground" aria-hidden /></div>}
          {query.isError && <EmptyState kind="error" description={(query.error as Error).message} onRetry={() => void query.refetch()} />}
          {job && (
            <>
              {job.error_msg && (
                <div className="rounded-app border border-danger/40 bg-danger/5 px-3 py-2 text-[13px] text-danger">{job.error_msg}</div>
              )}
              <div>
                <h3 className="mb-1.5 text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">Các bước đã chạy</h3>
                {steps.length === 0 ? (
                  <p className="text-[13px] text-muted-foreground">{job.status === "pending" ? "Chưa chạy — chờ executor nhận job." : "Không có log bước."}</p>
                ) : (
                  <ol className="space-y-1.5">
                    {steps.map((st, i) => (
                      <li key={i} className="flex items-center gap-2 rounded-md border px-3 py-1.5 text-[13px]">
                        <span
                          className={cn(
                            "h-2 w-2 shrink-0 rounded-full",
                            st.status === "succeeded" ? "bg-success" : st.status === "failed" ? "bg-danger" : "bg-primary animate-pulse",
                          )}
                          aria-hidden
                        />
                        <span className="font-mono">{st.step}</span>
                        <span className="ml-auto text-xs text-muted-foreground">{formatDateTime(st.at)}</span>
                        {st.error && <span className="w-full text-xs text-danger">{st.error}</span>}
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            </>
          )}
        </div>
        {job && isOperator && (
          <DialogFooter className="shrink-0 flex-wrap gap-2 border-t pt-3">
            {(job.status === "failed" || job.status === "rolled_back") && (
              <Button disabled={retryMut.isPending} onClick={() => retryMut.mutate()}>
                {retryMut.isPending ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden /> : <RotateCcw className="mr-1.5 h-3.5 w-3.5" aria-hidden />}
                Chạy lại (job mới)
              </Button>
            )}
            {job.status !== "pending" && job.status !== "rolled_back" && (
              <Button variant="outline" className="text-danger hover:text-danger" onClick={() => setRollbackOpen(true)}>
                <Undo2 className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Rollback
              </Button>
            )}
          </DialogFooter>
        )}
        <ReasonDialog
          open={rollbackOpen}
          onOpenChange={setRollbackOpen}
          pending={rollbackMut.isPending}
          destructive
          title="Rollback job"
          description="Tạo job rollback dọn ngược các bước của job gốc (executor xử lý)."
          confirmLabel="Rollback"
          onConfirm={(reason) => rollbackMut.mutate(reason)}
        />
      </DialogContent>
    </Dialog>
  );
}
