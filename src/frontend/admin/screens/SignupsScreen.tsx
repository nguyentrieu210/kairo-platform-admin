import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Phone } from "lucide-react";
import { api } from "@/lib/apiClient";
import type { AdminUser } from "@/lib/types";
import { formatDateTime } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { TableEmpty, TableSkeleton } from "@/components/DataStates";
import { PagerBar } from "@/components/PagerBar";
import { Badge } from "@/components/ui/badge";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const LIMIT = 50;
const COLS = 6;

type Signup = {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  company: string | null;
  interest_app: string | null;
  note: string | null;
  status: "new" | "contacted" | "converted" | "spam";
  source: string;
  created_at: string;
};
type SignupResp = { items: Signup[]; total: number; limit: number; offset: number };

const STATUS_LABEL: Record<Signup["status"], string> = {
  new: "Mới", contacted: "Đã liên hệ", converted: "Đã chốt", spam: "Spam",
};
const STATUS_VARIANT: Record<Signup["status"], "default" | "secondary" | "outline" | "destructive"> = {
  new: "default", contacted: "secondary", converted: "outline", spam: "destructive",
};
/** Đổi trạng thái lead: cần operator/billing_admin/super_admin (khớp BE). */
const CAN_EDIT_ROLES = new Set(["super_admin", "operator", "billing_admin"]);

/** Lead từ landing công khai — nguồn bán hàng, xử lý theo trạng thái Mới → Đã liên hệ → Đã chốt. */
export default function SignupsScreen({ user }: { user: AdminUser }) {
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const offset = Math.max(0, Number(params.get("offset") ?? "0") || 0);
  const [status, setStatus] = useState(params.get("status") ?? "all");
  const canEdit = CAN_EDIT_ROLES.has(user.role);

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
    queryKey: ["admin", "signups", { status, offset }],
    queryFn: () =>
      api.get<SignupResp>("/admin/signups", {
        status: status === "all" ? undefined : status,
        limit: LIMIT,
        offset,
      }),
    placeholderData: keepPreviousData,
  });

  const patchStatus = useMutation({
    mutationFn: ({ id, next }: { id: string; next: Signup["status"] }) =>
      api.patch<{ updated: boolean }>(`/admin/signups/${id}`, { status: next }),
    onSuccess: () => {
      toast.success("Đã cập nhật trạng thái.");
      void queryClient.invalidateQueries({ queryKey: ["admin", "signups"] });
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const data = listQuery.data;

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader
        title="Đăng ký mới"
        description="Khách để lại thông tin từ landing bán hàng (/landing) — gọi lại trong 24h làm việc rồi chuyển trạng thái."
      />

      <div className="mb-3 flex items-center gap-2">
        <Select value={status} onValueChange={(v) => { setStatus(v); setParam({ status: v === "all" ? null : v, offset: null }); }}>
          <SelectTrigger className="h-9 w-44"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Tất cả trạng thái</SelectItem>
            <SelectItem value="new">Mới</SelectItem>
            <SelectItem value="contacted">Đã liên hệ</SelectItem>
            <SelectItem value="converted">Đã chốt</SelectItem>
            <SelectItem value="spam">Spam</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="overflow-hidden rounded-app border bg-card">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Thời điểm</TableHead>
                <TableHead>Khách</TableHead>
                <TableHead>Liên hệ</TableHead>
                <TableHead>Quan tâm</TableHead>
                <TableHead>Ghi chú</TableHead>
                <TableHead className="w-40">Trạng thái</TableHead>
              </TableRow>
            </TableHeader>
            {listQuery.isLoading && <TableSkeleton rows={8} cols={COLS} />}
            {listQuery.isError && (
              <TableEmpty cols={COLS} kind="error" description={(listQuery.error as Error).message} onRetry={() => void listQuery.refetch()} />
            )}
            {data && data.items.length === 0 && (
              <TableEmpty
                cols={COLS}
                kind={status !== "all" ? "filtered" : "empty"}
                description={status !== "all" ? undefined : "Chưa có đăng ký nào từ landing."}
                onClearFilter={() => { setStatus("all"); setParam({ status: null, offset: null }); }}
              />
            )}
            {data && data.items.length > 0 && (
              <TableBody>
                {data.items.map((s) => (
                  <TableRow key={s.id}>
                    <TableCell className="whitespace-nowrap text-[13px]">{formatDateTime(s.created_at)}</TableCell>
                    <TableCell>
                      <div className="text-[13px] font-medium">{s.name}</div>
                      {s.company && <div className="max-w-[180px] truncate text-xs text-muted-foreground">{s.company}</div>}
                    </TableCell>
                    <TableCell>
                      <a href={`tel:${s.phone}`} className="inline-flex items-center gap-1 font-mono text-[13px] text-primary hover:underline">
                        <Phone className="size-3" /> {s.phone}
                      </a>
                      {s.email && <div className="max-w-[180px] truncate text-xs text-muted-foreground">{s.email}</div>}
                    </TableCell>
                    <TableCell className="text-[13px]">{s.interest_app ?? "—"}</TableCell>
                    <TableCell className="max-w-[240px] truncate text-[13px] text-muted-foreground" title={s.note ?? undefined}>{s.note ?? "—"}</TableCell>
                    <TableCell>
                      {canEdit ? (
                        <Select
                          value={s.status}
                          onValueChange={(v) => patchStatus.mutate({ id: s.id, next: v as Signup["status"] })}
                          disabled={patchStatus.isPending}
                        >
                          <SelectTrigger className="h-8 w-36 text-[13px]"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            {(Object.keys(STATUS_LABEL) as Signup["status"][]).map((k) => (
                              <SelectItem key={k} value={k}>{STATUS_LABEL[k]}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : (
                        <Badge variant={STATUS_VARIANT[s.status]}>{STATUS_LABEL[s.status]}</Badge>
                      )}
                    </TableCell>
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
    </div>
  );
}
