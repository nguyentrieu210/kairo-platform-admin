import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ChevronRight, Loader2, Plus } from "lucide-react";
import { api } from "@/lib/apiClient";
import { timeAgo } from "@/lib/format";
import { TICKET_PRIORITY, TICKET_STATUS } from "@/lib/labels";
import { StatusBadge } from "@/components/StatusBadge";
import { CardListSkeleton, EmptyState } from "@/components/DataStates";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export type PortalTicket = {
  id: string;
  subject: string;
  status: string;
  priority: string;
  created_by_type: string;
  created_at: string;
  updated_at: string;
};

/** Hỗ trợ Portal: danh sách yêu cầu + gửi yêu cầu mới. */
export default function SupportScreen() {
  const [createOpen, setCreateOpen] = useState(false);
  const query = useQuery({
    queryKey: ["portal", "tickets"],
    queryFn: () => api.get<{ items: PortalTicket[] }>("/portal/tickets"),
  });
  const items = query.data?.items ?? [];

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h1 className="text-base font-semibold tracking-tight">Hỗ trợ</h1>
        <Button size="sm" onClick={() => setCreateOpen(true)}>
          <Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Gửi yêu cầu
        </Button>
      </div>

      {query.isLoading && <CardListSkeleton count={4} />}
      {query.isError && <EmptyState kind="error" description={(query.error as Error).message} onRetry={() => void query.refetch()} />}
      {query.data && items.length === 0 && (
        <EmptyState
          kind="empty"
          title="Chưa có yêu cầu nào"
          description="Gặp vấn đề khi dùng app? Gửi yêu cầu — đội hỗ trợ sẽ phản hồi sớm nhất."
          action={<Button size="sm" onClick={() => setCreateOpen(true)}><Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Gửi yêu cầu</Button>}
        />
      )}
      {query.data && items.length > 0 && (
        <div className="space-y-2">
          {items.map((t) => (
            <Link key={t.id} to={`/portal/support/${t.id}`} className="flex items-center gap-3 rounded-app border bg-card p-3.5 hover:shadow-soft">
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13.5px] font-medium">{t.subject}</div>
                <div className="mt-1 flex items-center gap-2">
                  <StatusBadge value={t.status} map={TICKET_STATUS} className="text-[10.5px]" />
                  <StatusBadge value={t.priority} map={TICKET_PRIORITY} className="text-[10.5px]" />
                  <span className="text-[11px] text-muted-foreground">{timeAgo(t.updated_at)}</span>
                </div>
              </div>
              <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            </Link>
          ))}
        </div>
      )}

      <CreateTicketDialog open={createOpen} onOpenChange={setCreateOpen} />
    </div>
  );
}

function CreateTicketDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [priority, setPriority] = useState<"low" | "normal" | "high">("normal");

  const mut = useMutation({
    mutationFn: () => api.post<{ id: string }>("/portal/tickets", { subject: subject.trim(), body: body.trim(), priority }),
    onSuccess: (r) => {
      toast.success("Đã gửi yêu cầu — đội hỗ trợ sẽ phản hồi sớm.");
      void queryClient.invalidateQueries({ queryKey: ["portal", "tickets"] });
      onOpenChange(false);
      setSubject("");
      setBody("");
      setPriority("normal");
      navigate(`/portal/support/${r.id}`);
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <Dialog open={open} onOpenChange={(v) => !mut.isPending && onOpenChange(v)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Gửi yêu cầu hỗ trợ</DialogTitle>
          <DialogDescription>Mô tả càng rõ (kèm bước tái hiện) thì xử lý càng nhanh.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="pts-subject">Tiêu đề <span className="text-danger">*</span></Label>
            <Input id="pts-subject" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="VD: Không xuất được báo cáo tháng 6" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="pts-body">Nội dung <span className="text-danger">*</span></Label>
            <Textarea id="pts-body" rows={4} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Bạn đang làm gì, gặp lỗi gì, trên màn hình nào…" />
          </div>
          <div className="space-y-1.5">
            <Label>Mức độ</Label>
            <Select value={priority} onValueChange={(v) => setPriority(v as typeof priority)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="low">Thấp — góp ý/câu hỏi</SelectItem>
                <SelectItem value="normal">Bình thường</SelectItem>
                <SelectItem value="high">Cao — ảnh hưởng công việc</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={mut.isPending}>Hủy</Button>
          <Button disabled={!subject.trim() || !body.trim() || mut.isPending} onClick={() => mut.mutate()}>
            {mut.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden />}
            Gửi yêu cầu
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
