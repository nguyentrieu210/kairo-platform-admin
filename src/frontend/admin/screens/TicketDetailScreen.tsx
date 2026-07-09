import { useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowLeft, Download, Loader2, Lock, Paperclip, Send } from "lucide-react";
import { api, apiDownload, apiUpload, ApiError } from "@/lib/apiClient";
import { can, type AdminUser, type Ticket, type TicketAttachment, type TicketMessage } from "@/lib/types";
import { formatBytes, formatDateTime } from "@/lib/format";
import { TICKET_PRIORITY, TICKET_STATUS } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { PageHeader } from "@/components/PageHeader";
import { StatusBadge } from "@/components/StatusBadge";
import { EmptyState } from "@/components/DataStates";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

type TicketDetail = { ticket: Ticket; messages: TicketMessage[]; attachments: TicketAttachment[] };

/** Chi tiết ticket: hội thoại (kèm ghi chú nội bộ), đổi trạng thái/ưu tiên, đính kèm. */
export default function TicketDetailScreen({ user }: { user: AdminUser }) {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const detailKey = ["admin", "ticket", id] as const;

  const [reply, setReply] = useState("");
  const [internal, setInternal] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const query = useQuery({
    queryKey: detailKey,
    queryFn: () => api.get<TicketDetail>(`/admin/tickets/${id}`),
    retry: (count, err) => !(err instanceof ApiError && err.status === 403) && count < 2,
  });

  function refresh() {
    void queryClient.invalidateQueries({ queryKey: detailKey });
    void queryClient.invalidateQueries({ queryKey: ["admin", "tickets"] });
  }

  const patchMut = useMutation({
    mutationFn: (body: { status?: string; priority?: string }) => api.patch(`/admin/tickets/${id}`, body),
    onSuccess: () => { toast.success("Đã cập nhật ticket."); refresh(); },
    onError: (e) => toast.error(e.message),
  });

  const replyMut = useMutation({
    mutationFn: () => api.post(`/admin/tickets/${id}/messages`, { body: reply.trim(), internal }),
    onSuccess: () => {
      setReply("");
      setInternal(false);
      refresh();
    },
    onError: (e) => toast.error(e.message),
  });

  const uploadMut = useMutation({
    mutationFn: (file: File) => apiUpload(`/admin/tickets/${id}/attachments`, file, { name: file.name }),
    onSuccess: () => { toast.success("Đã đính kèm tệp."); refresh(); },
    onError: (e) => toast.error(e.message),
  });

  if (query.isLoading) {
    return (
      <div className="mx-auto max-w-3xl space-y-3">
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-24 w-full rounded-app" />
        <Skeleton className="h-24 w-full rounded-app" />
      </div>
    );
  }
  if (query.isError || !query.data) {
    const err = query.error as ApiError | null;
    const forbidden = err instanceof ApiError && err.status === 403;
    return (
      <div className="mx-auto max-w-3xl">
        <EmptyState
          kind={forbidden ? "forbidden" : "error"}
          description={forbidden ? "Nội dung ticket chỉ dành cho vận hành/CSKH — vai trò của bạn chỉ xem được danh sách." : err?.message}
          onRetry={forbidden ? undefined : () => void query.refetch()}
          action={<Button variant="outline" size="sm" onClick={() => navigate("/ho-tro")}><ArrowLeft className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Về danh sách</Button>}
        />
      </div>
    );
  }

  const { ticket, messages, attachments } = query.data;
  const canDownload = can(user.role, "support"); // support + super_admin (audit mọi lượt tải ở server)

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title={ticket.subject}
        description={
          <span className="flex flex-wrap items-center gap-2">
            {ticket.tenant_name} ({ticket.tenant_code}) · tạo {formatDateTime(ticket.created_at)}
          </span>
        }
      >
        <Button variant="outline" size="sm" onClick={() => navigate("/ho-tro")}>
          <ArrowLeft className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Danh sách
        </Button>
      </PageHeader>

      {/* Trạng thái + ưu tiên — đổi là lưu ngay */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Select value={ticket.status} onValueChange={(v) => patchMut.mutate({ status: v })} disabled={patchMut.isPending}>
          <SelectTrigger className="h-8 w-36" aria-label="Trạng thái ticket"><SelectValue /></SelectTrigger>
          <SelectContent>
            {Object.entries(TICKET_STATUS).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={ticket.priority} onValueChange={(v) => patchMut.mutate({ priority: v })} disabled={patchMut.isPending}>
          <SelectTrigger className="h-8 w-36" aria-label="Độ ưu tiên"><SelectValue /></SelectTrigger>
          <SelectContent>
            {Object.entries(TICKET_PRIORITY).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}
          </SelectContent>
        </Select>
        <StatusBadge value={ticket.status} map={TICKET_STATUS} />
        <StatusBadge value={ticket.priority} map={TICKET_PRIORITY} />
      </div>

      {/* Hội thoại */}
      <div className="space-y-3">
        {messages.length === 0 && (
          <p className="rounded-app border border-dashed bg-card px-4 py-6 text-center text-[13px] text-muted-foreground">
            Chưa có trao đổi nào — trả lời bên dưới.
          </p>
        )}
        {messages.map((m) => (
          <div
            key={m.id}
            className={cn(
              "rounded-app border bg-card p-3",
              m.internal === 1 && "border-warning/40 bg-warning/5",
              m.author_type === "customer" && "border-primary/30",
            )}
          >
            <div className="mb-1 flex items-center gap-2 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">
                {m.author_type === "customer" ? "Khách hàng" : m.author ?? "Staff"}
              </span>
              {m.internal === 1 && (
                <span className="inline-flex items-center gap-1 text-warning">
                  <Lock className="h-3 w-3" aria-hidden /> Ghi chú nội bộ — khách không thấy
                </span>
              )}
              <span className="ml-auto">{formatDateTime(m.created_at)}</span>
            </div>
            <div className="whitespace-pre-wrap text-[13.5px]">{m.body}</div>
          </div>
        ))}
      </div>

      {/* Đính kèm */}
      {attachments.length > 0 && (
        <div className="mt-4">
          <h3 className="mb-1.5 text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">Tệp đính kèm</h3>
          <ul className="space-y-1.5">
            {attachments.map((a) => (
              <li key={a.id} className="flex items-center gap-2 rounded-md border bg-card px-3 py-1.5 text-[13px]">
                <Paperclip className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 flex-1 truncate">{a.name}</span>
                <span className="text-xs text-muted-foreground">{formatBytes(a.size)}</span>
                {canDownload && (
                  <Button
                    variant="ghost" size="sm" className="h-7 px-2"
                    aria-label={`Tải ${a.name}`}
                    onClick={() => {
                      apiDownload(`/admin/tickets/attachments/${a.id}/download`, a.name).catch((e: Error) => toast.error(e.message));
                    }}
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Trả lời */}
      <div className="mt-4 rounded-app border bg-card p-3">
        <Textarea
          rows={3}
          value={reply}
          onChange={(e) => setReply(e.target.value)}
          placeholder={internal ? "Ghi chú nội bộ (khách KHÔNG thấy)…" : "Trả lời khách hàng…"}
          className={cn(internal && "border-warning/50 bg-warning/5")}
        />
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-[13px] text-muted-foreground">
            <Switch checked={internal} onCheckedChange={setInternal} aria-label="Ghi chú nội bộ" />
            Ghi chú nội bộ
          </label>
          <input
            ref={fileRef}
            type="file"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) uploadMut.mutate(f);
              e.target.value = "";
            }}
          />
          <Button variant="outline" size="sm" disabled={uploadMut.isPending} onClick={() => fileRef.current?.click()}>
            {uploadMut.isPending ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden /> : <Paperclip className="mr-1.5 h-3.5 w-3.5" aria-hidden />}
            Đính kèm (≤20MB)
          </Button>
          <Button className="ml-auto" size="sm" disabled={!reply.trim() || replyMut.isPending} onClick={() => replyMut.mutate()}>
            {replyMut.isPending ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden /> : <Send className="mr-1.5 h-3.5 w-3.5" aria-hidden />}
            Gửi
          </Button>
        </div>
      </div>
    </div>
  );
}
