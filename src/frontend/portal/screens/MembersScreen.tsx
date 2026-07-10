import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AppWindow, Check, Copy, KeyRound, Lock, LockOpen, Loader2, UserPlus } from "lucide-react";
import { api, ApiError } from "@/lib/apiClient";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import { CardListSkeleton, EmptyState } from "@/components/DataStates";
import { ReasonDialog } from "@/components/ReasonDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import type { DeskApp, PortalDesk } from "./OverviewScreen";

/**
 * Nhân viên (OWNER-ONLY — BRD_HUB_SSO §7 màn 2): mời (mật khẩu tạm hiện 1 lần),
 * khóa/mở (reason bắt buộc khi khóa), đặt lại mật khẩu, cấp/thu ứng dụng (grants).
 * Member gọi API các màn này bị 403 từ requireOwner — UI này chỉ render cho owner.
 */

type MemberRow = {
  id: string; email: string; name: string; is_owner: number; is_active: number;
  must_change_password: number; last_login_at: string | null; created_at: string; grant_count: number;
};

type GrantRow = {
  id: string; app_instance_id: string; access_level: "admin" | "member";
  created_at: string; revoked_at: string | null; revoke_reason: string | null;
  app_key: string; app_name: string | null;
};

const MEMBERS_KEY = ["portal", "members"] as const;

export default function MembersScreen() {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: MEMBERS_KEY,
    queryFn: () => api.get<{ items: MemberRow[] }>("/portal/members"),
  });

  const [inviteOpen, setInviteOpen] = useState(false);
  const [tempPw, setTempPw] = useState<{ email: string; password: string; title: string } | null>(null);
  const [lockTarget, setLockTarget] = useState<MemberRow | null>(null);
  const [grantsTarget, setGrantsTarget] = useState<MemberRow | null>(null);

  const refresh = () => void queryClient.invalidateQueries({ queryKey: MEMBERS_KEY });

  const lock = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => api.post(`/portal/members/${id}/lock`, { reason }),
    onSuccess: () => { toast.success("Đã khóa tài khoản nhân viên."); setLockTarget(null); refresh(); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Không khóa được, thử lại."),
  });
  const unlock = useMutation({
    mutationFn: (id: string) => api.post(`/portal/members/${id}/unlock`),
    onSuccess: () => { toast.success("Đã mở khóa tài khoản."); refresh(); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Không mở khóa được, thử lại."),
  });
  const resetPw = useMutation({
    mutationFn: (m: MemberRow) => api.post<{ temp_password: string }>(`/portal/members/${m.id}/reset-password`),
    onSuccess: (d, m) => { setTempPw({ email: m.email, password: d.temp_password, title: "Mật khẩu tạm mới" }); refresh(); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Không đặt lại được mật khẩu, thử lại."),
  });

  if (query.isLoading) return <CardListSkeleton count={4} />;
  if (query.isError || !query.data) {
    return <EmptyState kind="error" description={(query.error as Error | null)?.message} onRetry={() => void query.refetch()} />;
  }
  const items = query.data.items;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-base font-semibold tracking-tight">Nhân viên</h1>
          <p className="text-xs text-muted-foreground">Mời nhân viên và cấp quyền dùng từng ứng dụng.</p>
        </div>
        <Button size="sm" onClick={() => setInviteOpen(true)}>
          <UserPlus className="mr-1 h-3.5 w-3.5" aria-hidden /> Mời
        </Button>
      </div>

      <div className="space-y-2">
        {items.map((m) => (
          <div key={m.id} className={cn("rounded-app border bg-card p-3.5", !m.is_active && "opacity-70")}>
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="truncate text-[13.5px] font-semibold">{m.name}</span>
                  {m.is_owner === 1 && <span className="rounded bg-locked/10 px-1.5 py-0.5 text-[10px] font-medium text-locked">Chủ tài khoản</span>}
                  {!m.is_active && <span className="rounded bg-danger/10 px-1.5 py-0.5 text-[10px] font-medium text-danger">Đã khóa</span>}
                  {m.is_active === 1 && m.must_change_password === 1 && (
                    <span className="rounded bg-warning/10 px-1.5 py-0.5 text-[10px] font-medium text-warning">Chưa đổi mật khẩu</span>
                  )}
                </div>
                <div className="truncate text-xs text-muted-foreground">{m.email}</div>
                <div className="mt-0.5 text-[11px] text-muted-foreground">
                  {m.is_owner === 1 ? "Mặc nhiên dùng mọi ứng dụng" : `${m.grant_count} ứng dụng được cấp`}
                  {m.last_login_at ? ` · đăng nhập ${formatDate(m.last_login_at)}` : " · chưa đăng nhập"}
                </div>
              </div>
            </div>
            {m.is_owner === 0 && (
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                <Button size="sm" variant="outline" onClick={() => setGrantsTarget(m)}>
                  <AppWindow className="mr-1 h-3.5 w-3.5" aria-hidden /> Ứng dụng
                </Button>
                <Button size="sm" variant="outline" onClick={() => resetPw.mutate(m)} disabled={resetPw.isPending}>
                  <KeyRound className="mr-1 h-3.5 w-3.5" aria-hidden /> Đặt lại MK
                </Button>
                {m.is_active === 1 ? (
                  <Button size="sm" variant="outline" className="text-danger" onClick={() => setLockTarget(m)}>
                    <Lock className="mr-1 h-3.5 w-3.5" aria-hidden /> Khóa
                  </Button>
                ) : (
                  <Button size="sm" variant="outline" onClick={() => unlock.mutate(m.id)} disabled={unlock.isPending}>
                    <LockOpen className="mr-1 h-3.5 w-3.5" aria-hidden /> Mở khóa
                  </Button>
                )}
              </div>
            )}
          </div>
        ))}
      </div>

      <InviteDialog
        open={inviteOpen}
        onOpenChange={setInviteOpen}
        onInvited={(r) => { setInviteOpen(false); setTempPw({ email: r.email, password: r.temp_password, title: "Đã tạo tài khoản nhân viên" }); refresh(); }}
      />
      <TempPasswordDialog info={tempPw} onClose={() => setTempPw(null)} />
      <ReasonDialog
        open={!!lockTarget}
        onOpenChange={(o) => !o && setLockTarget(null)}
        title={`Khóa tài khoản ${lockTarget?.name ?? ""}?`}
        description="Nhân viên bị khóa sẽ đăng xuất ngay và không vào được cổng lẫn ứng dụng qua SSO."
        confirmLabel="Khóa tài khoản"
        destructive
        pending={lock.isPending}
        onConfirm={(reason) => lockTarget && lock.mutate({ id: lockTarget.id, reason })}
      />
      {grantsTarget && <GrantsDialog member={grantsTarget} onClose={() => { setGrantsTarget(null); refresh(); }} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
function InviteDialog({ open, onOpenChange, onInvited }: {
  open: boolean; onOpenChange: (o: boolean) => void;
  onInvited: (r: { email: string; temp_password: string }) => void;
}) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const invite = useMutation({
    mutationFn: () => api.post<{ email: string; temp_password: string }>("/portal/members", { name: name.trim(), email: email.trim() }),
    onSuccess: (d) => { setName(""); setEmail(""); onInvited(d); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Không tạo được tài khoản, thử lại."),
  });
  const valid = name.trim().length > 0 && /\S+@\S+\.\S+/.test(email);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Mời nhân viên</DialogTitle>
          <DialogDescription>Tạo tài khoản cổng Kairo cho nhân viên — bạn sẽ nhận mật khẩu tạm để gửi cho họ.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="mb-name">Họ tên</Label>
            <Input id="mb-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Nguyễn Văn A" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="mb-email">Email đăng nhập</Label>
            <Input id="mb-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="nhanvien@congty.vn" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Hủy</Button>
          <Button onClick={() => invite.mutate()} disabled={!valid || invite.isPending}>
            {invite.isPending && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" aria-hidden />} Tạo tài khoản
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
function TempPasswordDialog({ info, onClose }: { info: { email: string; password: string; title: string } | null; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(info?.password ?? "");
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("Không copy được — hãy chép tay.");
    }
  };
  return (
    <Dialog open={!!info} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{info?.title}</DialogTitle>
          <DialogDescription>
            Gửi mật khẩu tạm này cho <span className="font-medium text-foreground">{info?.email}</span>.
            Mật khẩu chỉ hiển thị MỘT LẦN; nhân viên sẽ phải đổi khi đăng nhập lần đầu.
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-2">
          <code className="flex-1 rounded-md border bg-muted px-3 py-2 text-center font-mono text-[15px] font-semibold tracking-wide">
            {info?.password}
          </code>
          <Button size="icon" variant="outline" onClick={() => void copy()} aria-label="Copy mật khẩu">
            {copied ? <Check className="h-4 w-4 text-success" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}
          </Button>
        </div>
        <DialogFooter>
          <Button onClick={onClose}>Đã lưu lại, đóng</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
function GrantsDialog({ member, onClose }: { member: MemberRow; onClose: () => void }) {
  const queryClient = useQueryClient();
  const grantsKey = ["portal", "members", member.id, "grants"] as const;
  const desk = useQuery({ queryKey: ["portal", "desk"], queryFn: () => api.get<PortalDesk>("/portal/desk") });
  const grants = useQuery({ queryKey: grantsKey, queryFn: () => api.get<{ items: GrantRow[] }>(`/portal/members/${member.id}/grants`) });
  const [levels, setLevels] = useState<Record<string, "admin" | "member">>({});
  const [revokeTarget, setRevokeTarget] = useState<{ grant: GrantRow } | null>(null);

  const refresh = () => void queryClient.invalidateQueries({ queryKey: grantsKey });

  const grant = useMutation({
    mutationFn: (args: { app_instance_id: string; access_level: "admin" | "member" }) =>
      api.post(`/portal/members/${member.id}/grants`, args),
    onSuccess: () => { toast.success("Đã cấp ứng dụng."); refresh(); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Không cấp được, thử lại."),
  });
  const revoke = useMutation({
    mutationFn: ({ grantId, reason }: { grantId: string; reason: string }) =>
      api.post(`/portal/members/${member.id}/grants/${grantId}/revoke`, { reason }),
    onSuccess: () => { toast.success("Đã thu hồi quyền dùng app."); setRevokeTarget(null); refresh(); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Không thu hồi được, thử lại."),
  });

  const liveGrantByInstance = new Map<string, GrantRow>();
  for (const g of grants.data?.items ?? []) {
    if (!g.revoked_at) liveGrantByInstance.set(g.app_instance_id, g);
  }
  const apps: DeskApp[] = desk.data?.items ?? [];

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Ứng dụng của {member.name}</DialogTitle>
          <DialogDescription>
            Cấp app là nhân viên mở được từ cổng, KHÔNG cần tạo tài khoản trong app
            (hệ thống tự tạo với quyền tối thiểu). Thu hồi chỉ chặn lối vào từ cổng.
          </DialogDescription>
        </DialogHeader>
        {desk.isLoading || grants.isLoading ? (
          <CardListSkeleton count={2} />
        ) : apps.length === 0 ? (
          <EmptyState kind="empty" title="Công ty chưa có ứng dụng nào" />
        ) : (
          <div className="max-h-[50dvh] space-y-2 overflow-y-auto pr-1">
            {apps.map((app) => {
              const live = liveGrantByInstance.get(app.id);
              const level = levels[app.id] ?? "member";
              return (
                <div key={app.id} className="flex items-center gap-2 rounded-app border bg-card p-3">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-semibold">{app.app_name ?? app.app_key}</div>
                    {live ? (
                      <div className="text-[11px] text-success">
                        Đã cấp · mức {live.access_level === "admin" ? "Quản trị" : "Nhân viên"} · {formatDate(live.created_at)}
                      </div>
                    ) : (
                      <div className="text-[11px] text-muted-foreground">Chưa cấp</div>
                    )}
                  </div>
                  {live ? (
                    <Button size="sm" variant="outline" className="text-danger" onClick={() => setRevokeTarget({ grant: live })}>
                      Thu hồi
                    </Button>
                  ) : (
                    <>
                      <Select value={level} onValueChange={(v) => setLevels((s) => ({ ...s, [app.id]: v as "admin" | "member" }))}>
                        <SelectTrigger className="h-8 w-[110px] text-xs"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="member">Nhân viên</SelectItem>
                          <SelectItem value="admin">Quản trị</SelectItem>
                        </SelectContent>
                      </Select>
                      <Button
                        size="sm"
                        onClick={() => grant.mutate({ app_instance_id: app.id, access_level: level })}
                        disabled={grant.isPending}
                      >
                        Cấp
                      </Button>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Đóng</Button>
        </DialogFooter>
      </DialogContent>
      <ReasonDialog
        open={!!revokeTarget}
        onOpenChange={(o) => !o && setRevokeTarget(null)}
        title={`Thu hồi ${revokeTarget?.grant.app_name ?? revokeTarget?.grant.app_key ?? ""}?`}
        description="Nhân viên sẽ không mở được app này từ cổng nữa. Tài khoản bên trong app (nếu có) giữ nguyên."
        confirmLabel="Thu hồi"
        destructive
        pending={revoke.isPending}
        onConfirm={(reason) => revokeTarget && revoke.mutate({ grantId: revokeTarget.grant.id, reason })}
      />
    </Dialog>
  );
}
