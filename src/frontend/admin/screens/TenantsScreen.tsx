import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2, Plus, Search } from "lucide-react";
import { api } from "@/lib/apiClient";
import { can, type AdminUser, type Paged, type Tenant } from "@/lib/types";
import { formatDate, formatNumber, daysUntil } from "@/lib/format";
import { TENANT_STATUS } from "@/lib/labels";
import { useDebounced } from "@/hooks/useDebounced";
import { cn } from "@/lib/utils";
import { PageHeader } from "@/components/PageHeader";
import { StatusBadge } from "@/components/StatusBadge";
import { TableEmpty, TableSkeleton } from "@/components/DataStates";
import { PagerBar } from "@/components/PagerBar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const LIMIT = 20;
const COLS = 7;

/** "Công ty TNHH Bảo Luân" → "cong-ty-tnhh-bao-luan" (slug hạ tầng: chữ thường/số/gạch ngang). */
function slugify(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/^[^a-z]+/, "")
    .slice(0, 31);
}

const SLUG_RE = /^[a-z][a-z0-9-]{1,30}$/;

/** Sổ khách hàng: filter trạng thái + tìm kiếm + phân trang server-side; tạo mới (operator/billing). */
export default function TenantsScreen({ user }: { user: AdminUser }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const status = params.get("status") ?? "";
  const page = Math.max(1, Number(params.get("page") ?? "1") || 1);
  const [search, setSearch] = useState(params.get("q") ?? "");
  const q = useDebounced(search.trim());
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

  // Đồng bộ ô tìm kiếm vào URL (đổi filter → về trang 1).
  useEffect(() => {
    if (q !== (params.get("q") ?? "")) setParam({ q: q || null, page: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  // Ctrl+K "Tạo khách hàng mới" điều hướng ?new=1.
  useEffect(() => {
    if (params.get("new") === "1") {
      setCreateOpen(true);
      setParam({ new: null });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params]);

  const listQuery = useQuery({
    queryKey: ["admin", "tenants", { status, q, page }],
    queryFn: () =>
      api.get<Paged<Tenant>>("/admin/tenants", {
        status: status || undefined,
        q: q || undefined,
        page,
        limit: LIMIT,
      }),
    placeholderData: keepPreviousData,
  });
  const data = listQuery.data;
  const hasFilter = Boolean(status || q);

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Khách hàng" description="Sổ khách hàng thuê app — trạng thái lifecycle, thuê bao và hạn dùng.">
        {can(user.role, "operator", "billing_admin") && (
          <Button onClick={() => setCreateOpen(true)}>
            <Plus className="mr-1.5 h-4 w-4" aria-hidden /> Tạo khách hàng
          </Button>
        )}
      </PageHeader>

      {/* Bộ lọc */}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Tìm mã, tên, email…"
            className="h-9 w-64 pl-8"
            aria-label="Tìm khách hàng"
          />
        </div>
        <Select value={status || "all"} onValueChange={(v) => setParam({ status: v === "all" ? null : v, page: null })}>
          <SelectTrigger className="h-9 w-48" aria-label="Lọc theo trạng thái">
            <SelectValue placeholder="Trạng thái" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Tất cả trạng thái</SelectItem>
            {Object.entries(TENANT_STATUS).map(([k, v]) => (
              <SelectItem key={k} value={k}>{v.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="overflow-hidden rounded-app border bg-card">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Khách hàng</TableHead>
                <TableHead>Trạng thái</TableHead>
                <TableHead>Liên hệ</TableHead>
                <TableHead className="text-right">App</TableHead>
                <TableHead className="text-right">Thuê bao</TableHead>
                <TableHead>Hết hạn gần nhất</TableHead>
                <TableHead>Ngày tạo</TableHead>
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
                description={hasFilter ? undefined : "Tạo khách hàng đầu tiên để bắt đầu bán thuê bao."}
                onClearFilter={() => {
                  setSearch("");
                  setParam({ status: null, q: null, page: null });
                }}
                action={
                  !hasFilter && can(user.role, "operator", "billing_admin") ? (
                    <Button size="sm" onClick={() => setCreateOpen(true)}>
                      <Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Tạo khách hàng
                    </Button>
                  ) : undefined
                }
              />
            )}
            {data && data.items.length > 0 && (
              <TableBody>
                {data.items.map((t) => {
                  const days = daysUntil(t.nearest_period_end);
                  return (
                    <TableRow key={t.id} className="cursor-pointer" onClick={() => navigate(`/khach-hang/${t.id}`)}>
                      <TableCell>
                        <div className="font-medium">{t.name}</div>
                        <div className="text-xs text-muted-foreground">{t.code}</div>
                      </TableCell>
                      <TableCell><StatusBadge value={t.status} map={TENANT_STATUS} /></TableCell>
                      <TableCell>
                        <div className="max-w-[220px] truncate text-[13px]">{t.contact_email ?? "—"}</div>
                        {t.contact_phone && <div className="text-xs text-muted-foreground">{t.contact_phone}</div>}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{formatNumber(t.instance_count ?? 0)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatNumber(t.active_subscriptions ?? 0)}</TableCell>
                      <TableCell>
                        {t.nearest_period_end ? (
                          <div className="text-[13px]">
                            {formatDate(t.nearest_period_end)}
                            {days !== null && (
                              <span className={cn("ml-1.5 text-xs", days < 0 ? "text-danger" : days <= 7 ? "text-warning" : "text-muted-foreground")}>
                                {days < 0 ? `quá ${-days} ngày` : `còn ${days} ngày`}
                              </span>
                            )}
                          </div>
                        ) : (
                          "—"
                        )}
                      </TableCell>
                      <TableCell className="text-[13px] text-muted-foreground">{formatDate(t.created_at)}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            )}
          </Table>
        </div>
      </div>
      {data && <PagerBar page={data.page} limit={data.limit} total={data.total} onPage={(p) => setParam({ page: p <= 1 ? null : String(p) })} />}

      <CreateTenantDialog user={user} open={createOpen} onOpenChange={setCreateOpen} />
    </div>
  );
}

/** Tạo khách hàng (bán hàng có trợ giúp — KHÔNG self-signup). Slug tự gợi ý từ tên. */
function CreateTenantDialog({ user, open, onOpenChange }: { user: AdminUser; open: boolean; onOpenChange: (v: boolean) => void }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [codeTouched, setCodeTouched] = useState(false);
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [taxCode, setTaxCode] = useState("");
  const [notes, setNotes] = useState("");
  const [dataPermanent, setDataPermanent] = useState(false);

  useEffect(() => {
    if (open) {
      setName(""); setCode(""); setCodeTouched(false);
      setEmail(""); setPhone(""); setTaxCode(""); setNotes(""); setDataPermanent(false);
    }
  }, [open]);

  useEffect(() => {
    if (!codeTouched) setCode(slugify(name));
  }, [name, codeTouched]);

  const mut = useMutation({
    mutationFn: () =>
      api.post<{ item: Tenant }>("/admin/tenants", {
        code,
        name: name.trim(),
        contact_email: email.trim() || undefined,
        contact_phone: phone.trim() || undefined,
        tax_code: taxCode.trim() || undefined,
        notes: notes.trim() || undefined,
        ...(dataPermanent ? { data_permanent: 1 as const } : {}),
      }),
    onSuccess: (d) => {
      toast.success(`Đã tạo khách hàng ${d.item.name}.`);
      void queryClient.invalidateQueries({ queryKey: ["admin", "tenants"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "dashboard"] });
      onOpenChange(false);
      navigate(`/khach-hang/${d.item.id}`);
    },
    onError: (e) => toast.error(e.message),
  });

  const slugOk = SLUG_RE.test(code);
  const valid = name.trim().length > 0 && slugOk;

  return (
    <Dialog open={open} onOpenChange={(v) => !mut.isPending && onOpenChange(v)}>
      <DialogContent className="flex max-h-[85dvh] flex-col sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Tạo khách hàng mới</DialogTitle>
          <DialogDescription>Khách hàng mới ở trạng thái Dùng thử — bán thuê bao ở màn "Thuê bao &amp; bán mới".</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
          <div className="space-y-1.5">
            <Label htmlFor="tn-name">Tên khách hàng <span className="text-danger">*</span></Label>
            <Input id="tn-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Công ty TNHH Bảo Luân" autoFocus />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="tn-code">Mã (slug hạ tầng) <span className="text-danger">*</span></Label>
            <Input
              id="tn-code"
              value={code}
              onChange={(e) => { setCodeTouched(true); setCode(e.target.value.toLowerCase()); }}
              placeholder="bao-luan"
              className="font-mono text-[13px]"
            />
            <p className={cn("text-xs", code && !slugOk ? "text-danger" : "text-muted-foreground")}>
              Chữ thường/số/gạch ngang, bắt đầu bằng chữ, 2–31 ký tự. Không đổi được sau khi tạo.
            </p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="tn-email">Email liên hệ</Label>
              <Input id="tn-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="khach@congty.vn" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tn-phone">Số điện thoại</Label>
              <Input id="tn-phone" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="09xx xxx xxx" />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="tn-tax">Mã số thuế</Label>
            <Input id="tn-tax" value={taxCode} onChange={(e) => setTaxCode(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="tn-notes">Ghi chú</Label>
            <Textarea id="tn-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Nguồn khách, cam kết riêng…" />
          </div>
          {can(user.role) && (
            <label className="flex items-start justify-between gap-3 rounded-app border border-locked/30 bg-locked/5 p-3">
              <span>
                <span className="block text-[13px] font-medium">Dữ liệu vĩnh viễn (cư dân/công an)</span>
                <span className="block text-xs text-muted-foreground">Khóa terminate tự động; ngừng dịch vụ cần 2 super admin xác nhận.</span>
              </span>
              <Switch checked={dataPermanent} onCheckedChange={setDataPermanent} aria-label="Dữ liệu vĩnh viễn" />
            </label>
          )}
        </div>
        <DialogFooter className="shrink-0">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={mut.isPending}>Hủy</Button>
          <Button disabled={!valid || mut.isPending} onClick={() => mut.mutate()}>
            {mut.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden />}
            Tạo khách hàng
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
