import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2, Plus, X } from "lucide-react";
import { api } from "@/lib/apiClient";
import { can, type AdminRole, type AdminUser, type BackupJob, type UsageSnapshot } from "@/lib/types";
import { formatBytes, formatDate, formatDateTime, formatMb, formatNumber, timeAgo } from "@/lib/format";
import { BACKUP_KIND, BACKUP_STATUS, ROLE_LABEL } from "@/lib/labels";
import { PageHeader } from "@/components/PageHeader";
import { StatusBadge } from "@/components/StatusBadge";
import { TableEmpty, TableSkeleton } from "@/components/DataStates";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

/** Vận hành: sao lưu, usage snapshot các instance, tài khoản quản trị (5 role). */
export default function OpsScreen({ user }: { user: AdminUser }) {
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Vận hành" description="Sao lưu dữ liệu khách, mức sử dụng các instance và tài khoản quản trị nền tảng." />
      <Tabs defaultValue="backups">
        <TabsList>
          <TabsTrigger value="backups">Sao lưu</TabsTrigger>
          <TabsTrigger value="usage">Mức sử dụng</TabsTrigger>
          <TabsTrigger value="users">Tài khoản quản trị</TabsTrigger>
        </TabsList>
        <TabsContent value="backups" className="mt-3"><BackupsTab /></TabsContent>
        <TabsContent value="usage" className="mt-3"><UsageTab /></TabsContent>
        <TabsContent value="users" className="mt-3"><UsersTab user={user} /></TabsContent>
      </Tabs>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tab SAO LƯU
// ---------------------------------------------------------------------------
function BackupsTab() {
  const [params, setParams] = useSearchParams();
  const kind = params.get("kind") ?? "";
  const status = params.get("status") ?? "";
  const tenantId = params.get("tenant_id") ?? "";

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

  const query = useQuery({
    queryKey: ["admin", "backups", { kind, status, tenantId }],
    queryFn: () =>
      api.get<{ items: BackupJob[] }>("/admin/backups", {
        kind: kind || undefined,
        status: status || undefined,
        tenant_id: tenantId || undefined,
        limit: 100,
      }),
    placeholderData: keepPreviousData,
    refetchInterval: (q) => (q.state.data?.items.some((b) => b.status === "pending" || b.status === "running") ? 10_000 : false),
  });
  const items = query.data?.items ?? [];
  const hasFilter = Boolean(kind || status || tenantId);

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Select value={kind || "all"} onValueChange={(v) => setParam({ kind: v === "all" ? null : v })}>
          <SelectTrigger className="h-9 w-44" aria-label="Loại sao lưu"><SelectValue placeholder="Loại" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Mọi loại</SelectItem>
            {Object.entries(BACKUP_KIND).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={status || "all"} onValueChange={(v) => setParam({ status: v === "all" ? null : v })}>
          <SelectTrigger className="h-9 w-40" aria-label="Trạng thái"><SelectValue placeholder="Trạng thái" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Mọi trạng thái</SelectItem>
            {Object.entries(BACKUP_STATUS).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}
          </SelectContent>
        </Select>
        {tenantId && (
          <Badge variant="outline" className="h-9 gap-1.5 rounded-md px-2.5 text-[12.5px] font-normal">
            Lọc theo 1 khách hàng
            <button type="button" aria-label="Bỏ lọc khách hàng" onClick={() => setParam({ tenant_id: null })}>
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
                <TableHead>Loại</TableHead>
                <TableHead>Trạng thái</TableHead>
                <TableHead className="text-right">Dung lượng</TableHead>
                <TableHead>Giữ tới</TableHead>
              </TableRow>
            </TableHeader>
            {query.isLoading && <TableSkeleton rows={5} cols={6} />}
            {query.isError && <TableEmpty cols={6} kind="error" description={(query.error as Error).message} onRetry={() => void query.refetch()} />}
            {query.data && items.length === 0 && (
              <TableEmpty
                cols={6}
                kind={hasFilter ? "filtered" : "empty"}
                description={hasFilter ? undefined : "Đặt lệnh sao lưu từ trang chi tiết khách hàng (menu Hành động)."}
                onClearFilter={() => setParam({ kind: null, status: null, tenant_id: null })}
              />
            )}
            {query.data && items.length > 0 && (
              <TableBody>
                {items.map((b) => (
                  <TableRow key={b.id}>
                    <TableCell className="whitespace-nowrap text-[13px]" title={formatDateTime(b.created_at)}>{timeAgo(b.created_at)}</TableCell>
                    <TableCell>
                      <div className="max-w-[180px] truncate font-medium">{b.tenant_name}</div>
                      <div className="text-xs text-muted-foreground">{b.tenant_code}</div>
                    </TableCell>
                    <TableCell className="text-[13px]">{BACKUP_KIND[b.kind] ?? b.kind}</TableCell>
                    <TableCell>
                      <StatusBadge value={b.status} map={BACKUP_STATUS} />
                      {b.status === "succeeded" && (b.size_bytes ?? 0) <= 0 && (
                        <div className="mt-0.5 text-[11px] text-danger">Size 0 — KHÔNG tính là backup hợp lệ</div>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{formatBytes(b.size_bytes)}</TableCell>
                    <TableCell className="text-[13px]">{b.retained_until ? formatDate(b.retained_until) : "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            )}
          </Table>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tab MỨC SỬ DỤNG (snapshot mới nhất per instance)
// ---------------------------------------------------------------------------
function UsageTab() {
  const query = useQuery({
    queryKey: ["admin", "usage"],
    queryFn: () => api.get<{ items: UsageSnapshot[] }>("/admin/usage"),
  });
  const items = query.data?.items ?? [];

  return (
    <div className="overflow-hidden rounded-app border bg-card">
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Khách hàng</TableHead>
              <TableHead>App</TableHead>
              <TableHead className="text-right">Người dùng</TableHead>
              <TableHead className="text-right">Lưu trữ</TableHead>
              <TableHead className="text-right">Bản ghi</TableHead>
              <TableHead>Chụp lúc</TableHead>
            </TableRow>
          </TableHeader>
          {query.isLoading && <TableSkeleton rows={5} cols={6} />}
          {query.isError && <TableEmpty cols={6} kind="error" description={(query.error as Error).message} onRetry={() => void query.refetch()} />}
          {query.data && items.length === 0 && (
            <TableEmpty cols={6} kind="empty" description="Chưa có snapshot nào — cron thu thập usage từ các instance qua HMAC API." />
          )}
          {query.data && items.length > 0 && (
            <TableBody>
              {items.map((u) => (
                <TableRow key={u.id}>
                  <TableCell>
                    <div className="max-w-[200px] truncate font-medium">{u.tenant_name}</div>
                    <div className="text-xs text-muted-foreground">{u.tenant_code}</div>
                  </TableCell>
                  <TableCell className="text-[13px]">{u.app_name ?? u.app_key}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatNumber(u.users_count)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMb(u.storage_mb)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatNumber(u.records_count)}</TableCell>
                  <TableCell className="whitespace-nowrap text-[13px] text-muted-foreground">{formatDateTime(u.captured_at)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          )}
        </Table>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tab TÀI KHOẢN QUẢN TRỊ (5 role — mutation: super_admin)
// ---------------------------------------------------------------------------
type PlatformUserRow = {
  id: string;
  email: string;
  name: string;
  role: AdminRole;
  is_active: number;
  must_change_password: number;
  last_login_at: string | null;
  created_at: string;
};

const ROLES: AdminRole[] = ["super_admin", "operator", "billing_admin", "support", "viewer"];

function UsersTab({ user }: { user: AdminUser }) {
  const [createOpen, setCreateOpen] = useState(false);
  const [editUser, setEditUser] = useState<PlatformUserRow | null>(null);
  const query = useQuery({
    queryKey: ["admin", "users"],
    queryFn: () => api.get<{ items: PlatformUserRow[] }>("/admin/users"),
  });
  const items = query.data?.items ?? [];
  const isSuper = can(user.role);

  return (
    <div>
      {isSuper && (
        <div className="mb-3 flex justify-end">
          <Button onClick={() => setCreateOpen(true)}>
            <Plus className="mr-1.5 h-4 w-4" aria-hidden /> Cấp tài khoản
          </Button>
        </div>
      )}
      <div className="overflow-hidden rounded-app border bg-card">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Tài khoản</TableHead>
                <TableHead>Vai trò</TableHead>
                <TableHead>Trạng thái</TableHead>
                <TableHead>Đăng nhập gần nhất</TableHead>
                <TableHead className="text-right">Thao tác</TableHead>
              </TableRow>
            </TableHeader>
            {query.isLoading && <TableSkeleton rows={4} cols={5} />}
            {query.isError && <TableEmpty cols={5} kind="error" description={(query.error as Error).message} onRetry={() => void query.refetch()} />}
            {query.data && items.length > 0 && (
              <TableBody>
                {items.map((u) => (
                  <TableRow key={u.id}>
                    <TableCell>
                      <div className="font-medium">{u.name}</div>
                      <div className="text-xs text-muted-foreground">{u.email}</div>
                    </TableCell>
                    <TableCell className="text-[13px]">{ROLE_LABEL[u.role] ?? u.role}</TableCell>
                    <TableCell>
                      {u.is_active === 1
                        ? <Badge variant="outline" className="border-transparent bg-success/15 text-success">Hoạt động</Badge>
                        : <Badge variant="outline" className="border-transparent bg-danger/15 text-danger">Đã khóa</Badge>}
                      {u.must_change_password === 1 && <div className="mt-0.5 text-[11px] text-warning">Chờ đổi mật khẩu lần đầu</div>}
                    </TableCell>
                    <TableCell className="text-[13px] text-muted-foreground">{u.last_login_at ? timeAgo(u.last_login_at) : "Chưa đăng nhập"}</TableCell>
                    <TableCell className="text-right">
                      {isSuper && (
                        <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => setEditUser(u)}>Quản lý</Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            )}
          </Table>
        </div>
      </div>
      <CreateUserDialog open={createOpen} onOpenChange={setCreateOpen} />
      <ManageUserDialog target={editUser} me={user} onClose={() => setEditUser(null)} />
    </div>
  );
}

function CreateUserDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const queryClient = useQueryClient();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState<AdminRole>("viewer");
  const [password, setPassword] = useState("");

  useEffect(() => {
    if (open) { setEmail(""); setName(""); setRole("viewer"); setPassword(""); }
  }, [open]);

  const mut = useMutation({
    mutationFn: () => api.post("/admin/users", { email: email.trim(), name: name.trim(), role, password }),
    onSuccess: () => {
      toast.success("Đã cấp tài khoản — người dùng phải đổi mật khẩu ở lần đăng nhập đầu.");
      void queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
      onOpenChange(false);
    },
    onError: (e) => toast.error(e.message),
  });

  const valid = email.includes("@") && name.trim().length > 0 && password.length >= 10;

  return (
    <Dialog open={open} onOpenChange={(v) => !mut.isPending && onOpenChange(v)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Cấp tài khoản quản trị</DialogTitle>
          <DialogDescription>Không có self-signup — chỉ super admin cấp tài khoản tại đây.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="us-name">Họ tên <span className="text-danger">*</span></Label>
            <Input id="us-name" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="us-email">Email <span className="text-danger">*</span></Label>
            <Input id="us-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label>Vai trò</Label>
            <Select value={role} onValueChange={(v) => setRole(v as AdminRole)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {ROLES.map((r) => <SelectItem key={r} value={r}>{ROLE_LABEL[r]}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="us-password">Mật khẩu tạm (≥10 ký tự) <span className="text-danger">*</span></Label>
            <Input id="us-password" type="text" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" className="font-mono text-[13px]" />
            <p className="text-xs text-muted-foreground">Gửi cho người dùng qua kênh an toàn — hệ thống bắt đổi ngay lần đầu đăng nhập.</p>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={mut.isPending}>Hủy</Button>
          <Button disabled={!valid || mut.isPending} onClick={() => mut.mutate()}>
            {mut.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden />}
            Cấp tài khoản
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ManageUserDialog({ target, me, onClose }: { target: PlatformUserRow | null; me: AdminUser; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [role, setRole] = useState<AdminRole>("viewer");
  const [active, setActive] = useState(true);
  const [newPassword, setNewPassword] = useState("");

  useEffect(() => {
    if (target) {
      setRole(target.role);
      setActive(target.is_active === 1);
      setNewPassword("");
    }
  }, [target]);

  function refresh() {
    void queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
  }

  const patchMut = useMutation({
    mutationFn: () => api.patch(`/admin/users/${target?.id}`, { role, is_active: active ? 1 : 0 }),
    onSuccess: () => { toast.success("Đã cập nhật tài khoản — mọi phiên của tài khoản bị thu hồi."); refresh(); onClose(); },
    onError: (e) => toast.error(e.message),
  });
  const resetMut = useMutation({
    mutationFn: () => api.post(`/admin/users/${target?.id}/reset-password`, { new_password: newPassword }),
    onSuccess: () => { toast.success("Đã đặt lại mật khẩu — người dùng phải đổi ở lần đăng nhập kế."); refresh(); onClose(); },
    onError: (e) => toast.error(e.message),
  });

  const isSelf = target?.id === me.id;

  return (
    <Dialog open={target !== null} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Quản lý tài khoản — {target?.name}</DialogTitle>
          <DialogDescription>{target?.email}{isSelf ? " (chính bạn)" : ""}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label>Vai trò</Label>
            <Select value={role} onValueChange={(v) => setRole(v as AdminRole)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {ROLES.map((r) => <SelectItem key={r} value={r}>{ROLE_LABEL[r]}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <label className="flex items-center justify-between gap-2 rounded-md border px-3 py-2">
            <span className="text-[13px]">Đang hoạt động (tắt = khóa đăng nhập)</span>
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} className="h-4 w-4 accent-primary" aria-label="Hoạt động" />
          </label>
          <Button
            className="w-full"
            disabled={patchMut.isPending || (role === target?.role && active === (target?.is_active === 1))}
            onClick={() => patchMut.mutate()}
          >
            {patchMut.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden />}
            Lưu vai trò / trạng thái
          </Button>

          <div className="space-y-1.5 border-t pt-3">
            <Label htmlFor="mu-password">Đặt lại mật khẩu (≥10 ký tự)</Label>
            <div className="flex gap-2">
              <Input id="mu-password" type="text" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} autoComplete="off" className="font-mono text-[13px]" />
              <Button variant="outline" disabled={newPassword.length < 10 || resetMut.isPending} onClick={() => resetMut.mutate()}>
                {resetMut.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden />}
                Đặt lại
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
