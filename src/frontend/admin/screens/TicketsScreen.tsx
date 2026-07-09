import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ChevronLeft, ChevronRight, Loader2, Plus, X } from "lucide-react";
import { api } from "@/lib/apiClient";
import { can, type AdminUser, type Ticket } from "@/lib/types";
import { timeAgo } from "@/lib/format";
import { TICKET_PRIORITY, TICKET_STATUS } from "@/lib/labels";
import { searchTenants } from "@/lib/linkSources";
import { PageHeader } from "@/components/PageHeader";
import { StatusBadge } from "@/components/StatusBadge";
import { TableEmpty, TableSkeleton } from "@/components/DataStates";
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

const LIMIT = 50;
const COLS = 5;

type TicketsResp = { items: Ticket[]; limit: number; offset: number };

/** Hỗ trợ: hàng đợi ticket. billing/viewer chỉ thấy tiêu đề; nội dung: operator/support/super. */
export default function TicketsScreen({ user }: { user: AdminUser }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const status = params.get("status") ?? "";
  const priority = params.get("priority") ?? "";
  const tenantId = params.get("tenant_id") ?? "";
  const offset = Math.max(0, Number(params.get("offset") ?? "0") || 0);
  const [createOpen, setCreateOpen] = useState(false);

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
    if (params.get("new") === "1") {
      setCreateOpen(true);
      setParam({ new: null });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params]);

  const listQuery = useQuery({
    queryKey: ["admin", "tickets", { status, priority, tenantId, offset }],
    queryFn: () =>
      api.get<TicketsResp>("/admin/tickets", {
        status: status || undefined,
        priority: priority || undefined,
        tenant_id: tenantId || undefined,
        limit: LIMIT,
        offset,
      }),
    placeholderData: keepPreviousData,
  });
  const data = listQuery.data;
  const hasFilter = Boolean(status || priority || tenantId);
  const canWork = can(user.role, "operator", "support");

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Hỗ trợ" description="Ticket từ Customer Portal, hệ thống tự sinh (đối soát/health) và staff tạo thay khách.">
        {canWork && (
          <Button onClick={() => setCreateOpen(true)}>
            <Plus className="mr-1.5 h-4 w-4" aria-hidden /> Tạo ticket
          </Button>
        )}
      </PageHeader>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Select value={status || "all"} onValueChange={(v) => setParam({ status: v === "all" ? null : v, offset: null })}>
          <SelectTrigger className="h-9 w-36" aria-label="Trạng thái"><SelectValue placeholder="Trạng thái" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Mọi trạng thái</SelectItem>
            {Object.entries(TICKET_STATUS).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={priority || "all"} onValueChange={(v) => setParam({ priority: v === "all" ? null : v, offset: null })}>
          <SelectTrigger className="h-9 w-40" aria-label="Độ ưu tiên"><SelectValue placeholder="Độ ưu tiên" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Mọi độ ưu tiên</SelectItem>
            {Object.entries(TICKET_PRIORITY).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}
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
                <TableHead>Tiêu đề</TableHead>
                <TableHead>Khách hàng</TableHead>
                <TableHead>Trạng thái</TableHead>
                <TableHead>Ưu tiên</TableHead>
                <TableHead>Cập nhật</TableHead>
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
                title={hasFilter ? undefined : "Không có ticket nào 🎉"}
                description={hasFilter ? undefined : "Khách hàng chưa gửi yêu cầu hỗ trợ nào."}
                onClearFilter={() => setParam({ status: null, priority: null, tenant_id: null, offset: null })}
              />
            )}
            {data && data.items.length > 0 && (
              <TableBody>
                {data.items.map((t) => (
                  <TableRow
                    key={t.id}
                    className={canWork ? "cursor-pointer" : undefined}
                    onClick={() => canWork && navigate(`/ho-tro/${t.id}`)}
                  >
                    <TableCell>
                      <div className="max-w-[320px] truncate font-medium">{t.subject}</div>
                      <div className="text-xs text-muted-foreground">
                        {t.created_by_type === "system" ? "Hệ thống tự sinh" : t.created_by_type === "customer" ? "Khách gửi từ Portal" : "Staff tạo"}
                        {t.assignee ? ` · phụ trách: ${t.assignee}` : ""}
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="max-w-[180px] truncate">{t.tenant_name}</div>
                      <div className="text-xs text-muted-foreground">{t.tenant_code}</div>
                    </TableCell>
                    <TableCell><StatusBadge value={t.status} map={TICKET_STATUS} /></TableCell>
                    <TableCell><StatusBadge value={t.priority} map={TICKET_PRIORITY} /></TableCell>
                    <TableCell className="whitespace-nowrap text-[13px] text-muted-foreground">{timeAgo(t.updated_at)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            )}
          </Table>
        </div>
      </div>

      {/* API không trả total — phân trang tiến/lùi theo offset */}
      {data && (data.offset > 0 || data.items.length === LIMIT) && (
        <div className="flex items-center justify-end gap-1.5 px-1 py-2">
          <Button
            variant="outline" size="sm" className="h-7 px-2"
            disabled={offset <= 0}
            onClick={() => setParam({ offset: offset - LIMIT <= 0 ? null : String(offset - LIMIT) })}
            aria-label="Trang trước"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden />
          </Button>
          <Button
            variant="outline" size="sm" className="h-7 px-2"
            disabled={data.items.length < LIMIT}
            onClick={() => setParam({ offset: String(offset + LIMIT) })}
            aria-label="Trang sau"
          >
            <ChevronRight className="h-4 w-4" aria-hidden />
          </Button>
        </div>
      )}

      <CreateTicketDialog open={createOpen} onOpenChange={setCreateOpen} defaultTenantId={tenantId || null} />
    </div>
  );
}

function CreateTicketDialog({
  open, onOpenChange, defaultTenantId,
}: {
  open: boolean; onOpenChange: (v: boolean) => void; defaultTenantId: string | null;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [tenantId, setTenantId] = useState<string | null>(null);
  const [tenantLabel, setTenantLabel] = useState<string | null>(null);
  const [subject, setSubject] = useState("");
  const [priority, setPriority] = useState<"low" | "normal" | "high" | "urgent">("normal");
  const [body, setBody] = useState("");

  useEffect(() => {
    if (open) {
      setTenantId(defaultTenantId);
      setTenantLabel(null);
      setSubject("");
      setPriority("normal");
      setBody("");
    }
  }, [open, defaultTenantId]);

  const mut = useMutation({
    mutationFn: () =>
      api.post<{ id: string }>("/admin/tickets", {
        tenant_id: tenantId,
        subject: subject.trim(),
        priority,
        body: body.trim() || undefined,
      }),
    onSuccess: (r) => {
      toast.success("Đã tạo ticket.");
      void queryClient.invalidateQueries({ queryKey: ["admin", "tickets"] });
      onOpenChange(false);
      navigate(`/ho-tro/${r.id}`);
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <Dialog open={open} onOpenChange={(v) => !mut.isPending && onOpenChange(v)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Tạo ticket (thay khách / ghi nhận kênh ngoài)</DialogTitle>
          <DialogDescription>Khách gọi điện/Zalo — ghi nhận vào đây để theo dõi tập trung.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label>Khách hàng <span className="text-danger">*</span></Label>
            <SearchSelect
              value={tenantId}
              valueLabel={tenantLabel}
              onSelect={(opt) => { setTenantId(opt?.value ?? null); setTenantLabel(opt?.label ?? null); }}
              fetcher={searchTenants}
              queryKey="tenants-ticket"
              placeholder="Chọn khách hàng…"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="tk-subject">Tiêu đề <span className="text-danger">*</span></Label>
            <Input id="tk-subject" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="VD: Không đăng nhập được sau khi đổi mật khẩu" />
          </div>
          <div className="space-y-1.5">
            <Label>Độ ưu tiên</Label>
            <Select value={priority} onValueChange={(v) => setPriority(v as typeof priority)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {Object.entries(TICKET_PRIORITY).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="tk-body">Nội dung ban đầu</Label>
            <Textarea id="tk-body" rows={3} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Mô tả vấn đề khách gặp…" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={mut.isPending}>Hủy</Button>
          <Button disabled={!tenantId || !subject.trim() || mut.isPending} onClick={() => mut.mutate()}>
            {mut.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden />}
            Tạo ticket
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
