import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { api } from "@/lib/apiClient";
import type { AuditLog } from "@/lib/types";
import { formatDateTime } from "@/lib/format";
import { ROLE_LABEL } from "@/lib/labels";
import { useDebounced } from "@/hooks/useDebounced";
import { PageHeader } from "@/components/PageHeader";
import { TableEmpty, TableSkeleton } from "@/components/DataStates";
import { PagerBar } from "@/components/PagerBar";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const LIMIT = 50;
const COLS = 5;

type AuditResp = { items: AuditLog[]; total: number; limit: number; offset: number };

/** Nhật ký audit APPEND-ONLY — chỉ đọc, không có API sửa/xóa (kể cả super admin). */
export default function AuditScreen() {
  const [params, setParams] = useSearchParams();
  const offset = Math.max(0, Number(params.get("offset") ?? "0") || 0);
  const from = params.get("from") ?? "";
  const to = params.get("to") ?? "";
  const [action, setAction] = useState(params.get("action") ?? "");
  const [actor, setActor] = useState(params.get("actor") ?? "");
  const actionQ = useDebounced(action.trim());
  const actorQ = useDebounced(actor.trim());
  const [detail, setDetail] = useState<AuditLog | null>(null);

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
    if (actionQ !== (params.get("action") ?? "") || actorQ !== (params.get("actor") ?? "")) {
      setParam({ action: actionQ || null, actor: actorQ || null, offset: null });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actionQ, actorQ]);

  const listQuery = useQuery({
    queryKey: ["admin", "audit", { actionQ, actorQ, from, to, offset }],
    queryFn: () =>
      api.get<AuditResp>("/admin/audit", {
        action: actionQ || undefined,
        actor: actorQ || undefined,
        from: from || undefined,
        to: to || undefined,
        limit: LIMIT,
        offset,
      }),
    placeholderData: keepPreviousData,
  });
  const data = listQuery.data;
  const hasFilter = Boolean(actionQ || actorQ || from || to);

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader
        title="Nhật ký (Audit)"
        description="Mọi hành động nhạy cảm: ai / làm gì / khách nào / lý do / IP. Append-only — không sửa, không xóa."
      />

      <div className="mb-3 flex flex-wrap items-end gap-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            value={action}
            onChange={(e) => setAction(e.target.value)}
            placeholder="Lọc action (vd: tenant.)"
            className="h-9 w-52 pl-8 font-mono text-[13px]"
            aria-label="Lọc theo action"
          />
        </div>
        <Input
          value={actor}
          onChange={(e) => setActor(e.target.value)}
          placeholder="Lọc theo người thao tác"
          className="h-9 w-48"
          aria-label="Lọc theo actor"
        />
        <div className="space-y-1">
          <Label htmlFor="au-from" className="text-[11px] text-muted-foreground">Từ ngày</Label>
          <Input id="au-from" type="date" value={from} onChange={(e) => setParam({ from: e.target.value || null, offset: null })} className="h-9 w-40" />
        </div>
        <div className="space-y-1">
          <Label htmlFor="au-to" className="text-[11px] text-muted-foreground">Đến ngày</Label>
          <Input id="au-to" type="date" value={to} onChange={(e) => setParam({ to: e.target.value || null, offset: null })} className="h-9 w-40" />
        </div>
      </div>

      <div className="overflow-hidden rounded-app border bg-card">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Thời điểm</TableHead>
                <TableHead>Người thao tác</TableHead>
                <TableHead>Hành động</TableHead>
                <TableHead>Lý do</TableHead>
                <TableHead>IP</TableHead>
              </TableRow>
            </TableHeader>
            {listQuery.isLoading && <TableSkeleton rows={8} cols={COLS} />}
            {listQuery.isError && (
              <TableEmpty cols={COLS} kind="error" description={(listQuery.error as Error).message} onRetry={() => void listQuery.refetch()} />
            )}
            {data && data.items.length === 0 && (
              <TableEmpty
                cols={COLS}
                kind={hasFilter ? "filtered" : "empty"}
                description={hasFilter ? undefined : "Chưa có bản ghi audit nào."}
                onClearFilter={() => {
                  setAction("");
                  setActor("");
                  setParam({ action: null, actor: null, from: null, to: null, offset: null });
                }}
              />
            )}
            {data && data.items.length > 0 && (
              <TableBody>
                {data.items.map((log) => (
                  <TableRow key={log.id} className="cursor-pointer" onClick={() => setDetail(log)}>
                    <TableCell className="whitespace-nowrap text-[13px]">{formatDateTime(log.created_at)}</TableCell>
                    <TableCell>
                      <div className="max-w-[160px] truncate text-[13px] font-medium">{log.actor}</div>
                      {log.actor_role && <div className="text-xs text-muted-foreground">{ROLE_LABEL[log.actor_role] ?? log.actor_role}</div>}
                    </TableCell>
                    <TableCell className="font-mono text-[12.5px]">{log.action}</TableCell>
                    <TableCell className="max-w-[260px] truncate text-[13px] text-muted-foreground" title={log.reason ?? undefined}>{log.reason ?? "—"}</TableCell>
                    <TableCell className="font-mono text-[12px] text-muted-foreground">{log.ip ?? "—"}</TableCell>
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

      <AuditDetailDialog log={detail} onClose={() => setDetail(null)} />
    </div>
  );
}

function AuditDetailDialog({ log, onClose }: { log: AuditLog | null; onClose: () => void }) {
  const metaPretty = useMemo(() => {
    if (!log?.meta_json) return null;
    try {
      return JSON.stringify(JSON.parse(log.meta_json), null, 2);
    } catch {
      return log.meta_json;
    }
  }, [log?.meta_json]);

  return (
    <Dialog open={log !== null} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="flex max-h-[80dvh] flex-col sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="font-mono text-base">{log?.action}</DialogTitle>
          <DialogDescription>{log ? formatDateTime(log.created_at) : ""}</DialogDescription>
        </DialogHeader>
        {log && (
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto text-[13px]">
            <DetailRow label="Người thao tác" value={`${log.actor}${log.actor_role ? ` (${ROLE_LABEL[log.actor_role] ?? log.actor_role})` : ""}`} />
            <DetailRow label="Khách hàng" value={log.tenant_id ?? "—"} mono />
            <DetailRow label="Đối tượng" value={log.target ?? "—"} mono />
            <DetailRow label="Lý do" value={log.reason ?? "—"} />
            <DetailRow label="IP" value={log.ip ?? "—"} mono />
            <DetailRow label="User agent" value={log.user_agent ?? "—"} />
            {metaPretty && (
              <div>
                <div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Chi tiết (meta)</div>
                <pre className="overflow-x-auto rounded-md border bg-muted/40 p-2 font-mono text-[12px]">{metaPretty}</pre>
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function DetailRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-baseline gap-3">
      <div className="w-28 shrink-0 text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className={mono ? "min-w-0 break-all font-mono text-[12.5px]" : "min-w-0 break-words"}>{value}</div>
    </div>
  );
}
