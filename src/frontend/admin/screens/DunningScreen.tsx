import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2, Play } from "lucide-react";
import { api } from "@/lib/apiClient";
import { can, type AdminUser, type DunningPreviewItem, type NotificationLog, type Paged } from "@/lib/types";
import { formatDate, formatDateTime, formatMoney } from "@/lib/format";
import { NOTIFY_CHANNEL, NOTIFY_STATUS } from "@/lib/labels";
import { PageHeader } from "@/components/PageHeader";
import { StatusBadge } from "@/components/StatusBadge";
import { TableEmpty, TableSkeleton } from "@/components/DataStates";
import { PagerBar } from "@/components/PagerBar";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

const LIMIT = 20;

/** Nhắc nợ: lịch mốc sắp gửi (T-7/3/1 + D+1/3/7) + log đã gửi + chạy tay bù lỡ. */
export default function DunningScreen({ user }: { user: AdminUser }) {
  const [runOpen, setRunOpen] = useState(false);
  const queryClient = useQueryClient();

  const runMut = useMutation({
    mutationFn: () => api.post<{ summary: Record<string, unknown> }>("/admin/dunning/run"),
    onSuccess: (r) => {
      const s = r.summary;
      const parts = Object.entries(s)
        .filter(([, v]) => typeof v === "number")
        .map(([k, v]) => `${k}: ${String(v)}`)
        .join(" · ");
      toast.success(`Đã chạy 1 lượt cron nhắc nợ.${parts ? ` ${parts}` : ""}`);
      setRunOpen(false);
      void queryClient.invalidateQueries({ queryKey: ["admin", "dunning"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "dashboard"] });
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Nhắc nợ" description="Mốc nhắc T-7/T-3/T-1 trước hạn và D+1/D+3/D+7 sau hạn — mỗi mốc gửi đúng 1 lần (dedup).">
        {can(user.role, "operator") && (
          <Button variant="outline" onClick={() => setRunOpen(true)}>
            <Play className="mr-1.5 h-4 w-4" aria-hidden /> Chạy cron ngay
          </Button>
        )}
      </PageHeader>

      <Tabs defaultValue="preview">
        <TabsList>
          <TabsTrigger value="preview">Sắp gửi</TabsTrigger>
          <TabsTrigger value="log">Đã gửi</TabsTrigger>
        </TabsList>
        <TabsContent value="preview" className="mt-3"><PreviewTab /></TabsContent>
        <TabsContent value="log" className="mt-3"><LogTab /></TabsContent>
      </Tabs>

      <AlertDialog open={runOpen} onOpenChange={(v) => !runMut.isPending && setRunOpen(v)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Chạy 1 lượt cron nhắc nợ ngay?</AlertDialogTitle>
            <AlertDialogDescription>
              Dùng để bù lượt lỡ hoặc kiểm thử. An toàn chạy nhiều lần — các mốc đã gửi được dedup, không gửi trùng.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={runMut.isPending}>Hủy</AlertDialogCancel>
            <AlertDialogAction disabled={runMut.isPending} onClick={(e) => { e.preventDefault(); runMut.mutate(); }}>
              {runMut.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden />}
              Chạy ngay
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function PreviewTab() {
  const query = useQuery({
    queryKey: ["admin", "dunning", "preview"],
    queryFn: () => api.get<{ items: DunningPreviewItem[]; today: string }>("/admin/dunning/preview"),
    staleTime: 30_000,
  });
  const items = query.data?.items ?? [];

  return (
    <div className="overflow-hidden rounded-app border bg-card">
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Mốc</TableHead>
              <TableHead>Ngày gửi</TableHead>
              <TableHead>Khách hàng</TableHead>
              <TableHead>Hóa đơn</TableHead>
              <TableHead className="text-right">Số tiền</TableHead>
              <TableHead>Hạn thanh toán</TableHead>
            </TableRow>
          </TableHeader>
          {query.isLoading && <TableSkeleton rows={5} cols={6} />}
          {query.isError && <TableEmpty cols={6} kind="error" description={(query.error as Error).message} onRetry={() => void query.refetch()} />}
          {query.data && items.length === 0 && (
            <TableEmpty cols={6} kind="empty" title="Không còn mốc nào chờ gửi 🎉" description="Mọi hóa đơn chờ thu đều đã được nhắc đủ mốc." />
          )}
          {query.data && items.length > 0 && (
            <TableBody>
              {items.map((it) => (
                <TableRow key={`${it.invoice_id}-${it.milestone}`}>
                  <TableCell>
                    <span className="font-mono text-[13px] font-semibold">{it.milestone}</span>
                    {it.due_now && (
                      <Badge variant="outline" className="ml-2 border-transparent bg-warning/15 text-[10px] text-warning">Lượt cron tới sẽ gửi</Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-[13px]">{formatDate(it.milestone_date)}</TableCell>
                  <TableCell className="max-w-[200px] truncate font-medium">{it.tenant_name}</TableCell>
                  <TableCell className="font-mono text-[13px]" title={it.message}>{it.invoice_number}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(it.amount)}</TableCell>
                  <TableCell className="text-[13px]">{formatDate(it.due_at)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          )}
        </Table>
      </div>
    </div>
  );
}

function LogTab() {
  const [params, setParams] = useSearchParams();
  const channel = params.get("channel") ?? "";
  const status = params.get("status") ?? "";
  const page = Math.max(1, Number(params.get("page") ?? "1") || 1);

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
    queryKey: ["admin", "dunning", "log", { channel, status, page }],
    queryFn: () =>
      api.get<Paged<NotificationLog>>("/admin/dunning/log", {
        channel: channel || undefined,
        status: status || undefined,
        page,
        limit: LIMIT,
      }),
    placeholderData: keepPreviousData,
  });
  const data = query.data;
  const hasFilter = Boolean(channel || status);

  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-2">
        <Select value={channel || "all"} onValueChange={(v) => setParam({ channel: v === "all" ? null : v, page: null })}>
          <SelectTrigger className="h-9 w-36" aria-label="Kênh gửi"><SelectValue placeholder="Kênh" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Mọi kênh</SelectItem>
            {Object.entries(NOTIFY_CHANNEL).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={status || "all"} onValueChange={(v) => setParam({ status: v === "all" ? null : v, page: null })}>
          <SelectTrigger className="h-9 w-40" aria-label="Trạng thái gửi"><SelectValue placeholder="Trạng thái" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Mọi trạng thái</SelectItem>
            {Object.entries(NOTIFY_STATUS).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>

      <div className="overflow-hidden rounded-app border bg-card">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Thời điểm</TableHead>
                <TableHead>Khách hàng</TableHead>
                <TableHead>Sự kiện</TableHead>
                <TableHead>Kênh</TableHead>
                <TableHead>Trạng thái</TableHead>
              </TableRow>
            </TableHeader>
            {query.isLoading && <TableSkeleton rows={6} cols={5} />}
            {query.isError && <TableEmpty cols={5} kind="error" description={(query.error as Error).message} onRetry={() => void query.refetch()} />}
            {data && data.items.length === 0 && (
              <TableEmpty
                cols={5}
                kind={hasFilter ? "filtered" : "empty"}
                description={hasFilter ? undefined : "Chưa gửi thông báo nhắc nợ nào."}
                onClearFilter={() => setParam({ channel: null, status: null, page: null })}
              />
            )}
            {data && data.items.length > 0 && (
              <TableBody>
                {data.items.map((n) => (
                  <TableRow key={n.id}>
                    <TableCell className="whitespace-nowrap text-[13px]">{formatDateTime(n.sent_at ?? n.created_at)}</TableCell>
                    <TableCell>
                      <div className="max-w-[200px] truncate font-medium">{n.tenant_name ?? "—"}</div>
                      {n.tenant_code && <div className="text-xs text-muted-foreground">{n.tenant_code}</div>}
                    </TableCell>
                    <TableCell className="font-mono text-[12.5px]" title={n.dedup_key}>{n.event_key}</TableCell>
                    <TableCell className="text-[13px]">{NOTIFY_CHANNEL[n.channel] ?? n.channel}</TableCell>
                    <TableCell><StatusBadge value={n.status} map={NOTIFY_STATUS} /></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            )}
          </Table>
        </div>
      </div>
      {data && <PagerBar page={data.page} limit={data.limit} total={data.total} onPage={(p) => setParam({ page: p <= 1 ? null : String(p) })} />}
    </div>
  );
}
