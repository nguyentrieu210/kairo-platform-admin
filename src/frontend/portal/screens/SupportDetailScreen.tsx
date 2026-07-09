import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowLeft, Loader2, Paperclip, Send } from "lucide-react";
import { api } from "@/lib/apiClient";
import { formatBytes, formatDateTime } from "@/lib/format";
import { TICKET_PRIORITY, TICKET_STATUS } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { StatusBadge } from "@/components/StatusBadge";
import { CardListSkeleton, EmptyState } from "@/components/DataStates";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { PortalTicket } from "./SupportScreen";

type TicketDetail = {
  ticket: PortalTicket;
  messages: { id: string; author_type: "customer" | "staff"; body: string; created_at: string }[];
  attachments: { id: string; name: string; size: number; content_type: string | null; created_at: string }[];
};

/** Chi tiết yêu cầu hỗ trợ: hội thoại với đội hỗ trợ (không thấy ghi chú nội bộ của staff). */
export default function SupportDetailScreen() {
  const { id = "" } = useParams();
  const queryClient = useQueryClient();
  const [reply, setReply] = useState("");

  const query = useQuery({
    queryKey: ["portal", "ticket", id],
    queryFn: () => api.get<TicketDetail>(`/portal/tickets/${id}`),
    refetchInterval: 30_000, // staff trả lời → khách thấy sớm
  });

  const replyMut = useMutation({
    mutationFn: () => api.post(`/portal/tickets/${id}/messages`, { body: reply.trim() }),
    onSuccess: () => {
      setReply("");
      void queryClient.invalidateQueries({ queryKey: ["portal", "ticket", id] });
      void queryClient.invalidateQueries({ queryKey: ["portal", "tickets"] });
    },
    onError: (e) => toast.error(e.message),
  });

  if (query.isLoading) return <CardListSkeleton count={3} />;
  if (query.isError || !query.data) {
    return (
      <EmptyState
        kind="error"
        description={(query.error as Error | null)?.message}
        onRetry={() => void query.refetch()}
        action={<Button variant="outline" size="sm" asChild><Link to="/portal/support"><ArrowLeft className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Về danh sách</Link></Button>}
      />
    );
  }

  const { ticket, messages, attachments } = query.data;
  const closed = ticket.status === "closed";

  return (
    <div className="space-y-3">
      <div className="flex items-start gap-2">
        <Button variant="ghost" size="icon" asChild aria-label="Quay lại">
          <Link to="/portal/support"><ArrowLeft className="h-4 w-4" aria-hidden /></Link>
        </Button>
        <div className="min-w-0 flex-1">
          <h1 className="text-[15px] font-semibold leading-snug">{ticket.subject}</h1>
          <div className="mt-1 flex items-center gap-2">
            <StatusBadge value={ticket.status} map={TICKET_STATUS} className="text-[10.5px]" />
            <StatusBadge value={ticket.priority} map={TICKET_PRIORITY} className="text-[10.5px]" />
          </div>
        </div>
      </div>

      <div className="space-y-2">
        {messages.map((m) => (
          <div
            key={m.id}
            className={cn(
              "max-w-[92%] rounded-app border p-3",
              m.author_type === "customer" ? "ml-auto border-primary/30 bg-primary/5" : "bg-card",
            )}
          >
            <div className="mb-1 flex items-center justify-between gap-3 text-[11px] text-muted-foreground">
              <span className="font-medium text-foreground">{m.author_type === "customer" ? "Bạn" : "Đội hỗ trợ AppWeb"}</span>
              <span>{formatDateTime(m.created_at)}</span>
            </div>
            <div className="whitespace-pre-wrap text-[13.5px]">{m.body}</div>
          </div>
        ))}
      </div>

      {attachments.length > 0 && (
        <ul className="space-y-1.5">
          {attachments.map((a) => (
            <li key={a.id} className="flex items-center gap-2 rounded-md border bg-card px-3 py-1.5 text-[13px]">
              <Paperclip className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{a.name}</span>
              <span className="text-xs text-muted-foreground">{formatBytes(a.size)}</span>
            </li>
          ))}
        </ul>
      )}

      <div className="rounded-app border bg-card p-3">
        <Textarea
          rows={3}
          value={reply}
          onChange={(e) => setReply(e.target.value)}
          placeholder={closed ? "Yêu cầu đã đóng — trả lời sẽ mở lại yêu cầu." : "Trả lời đội hỗ trợ…"}
        />
        <div className="mt-2 flex justify-end">
          <Button size="sm" disabled={!reply.trim() || replyMut.isPending} onClick={() => replyMut.mutate()}>
            {replyMut.isPending ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden /> : <Send className="mr-1.5 h-3.5 w-3.5" aria-hidden />}
            Gửi
          </Button>
        </div>
      </div>
    </div>
  );
}
