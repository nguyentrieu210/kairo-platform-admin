import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  ArrowRight, Boxes, Building2, Calculator, Check, CupSoda, Dumbbell, Factory, Home, LifeBuoy,
  Loader2, Lock, LogOut, Package, QrCode, ReceiptText, Search, Sparkles, Stethoscope, Store,
  Users, Warehouse, type LucideIcon,
} from "lucide-react";
import { api, ApiError, setSessionToken } from "@/lib/apiClient";
import type { TenantStatus } from "@/lib/types";
import { daysUntil, formatDate, formatMoney } from "@/lib/format";
import { BILLING_PERIOD, INVOICE_STATUS, SUBSCRIPTION_STATUS } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { StatusBadge } from "@/components/StatusBadge";
import { CardListSkeleton, EmptyState } from "@/components/DataStates";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { PortalMe } from "../PortalApp";

export type PortalOverview = {
  tenant: { id: string; code: string; name: string; status: TenantStatus; contact_email: string | null; contact_phone: string | null; tax_code: string | null };
  instances: DeskApp[];
  subscriptions: {
    id: string; app_instance_id: string | null; status: string; billing_period: "month" | "year";
    current_period_start: string | null; current_period_end: string | null; cancel_at_period_end: number;
    trial_end: string | null; plan_id: string; plan_key: string; plan_name: string; price_month: number; app_key: string;
  }[];
  unpaid_invoices: { id: string; number: string; status: string; amount: number; currency: string; payment_ref_code: string; issued_at: string | null; due_at: string | null }[];
};

export type DeskApp = {
  id: string; app_key: string; app_name: string | null; base_url: string | null;
  deploy_status: string; health_status: string | null; version: string | null;
  access_level?: "admin" | "member";
};

export type PortalDesk = {
  tenant: { code: string; name: string; status: TenantStatus };
  items: DeskApp[];
};

/** Icon + màu + nhóm per app_key — đồng bộ APP_META landing; key lạ dùng mặc định (vô hạn ngành). */
const DESK_META: Record<string, { icon: LucideIcon; color: string; category: string }> = {
  "ketoan": { icon: Calculator, color: "bg-[#1B4DFF]", category: "Tài chính" },
  "kho": { icon: Warehouse, color: "bg-emerald-600", category: "Kinh doanh" },
  "kinhdoanh": { icon: Store, color: "bg-emerald-600", category: "Kinh doanh" },
  "san-xuat-nhua": { icon: Factory, color: "bg-slate-700", category: "Sản xuất" },
  "nhansu": { icon: Users, color: "bg-indigo-600", category: "Nhân sự" },
  "gym": { icon: Dumbbell, color: "bg-orange-500", category: "Dịch vụ" },
  "spago": { icon: Sparkles, color: "bg-pink-500", category: "Dịch vụ" },
  "3b": { icon: Home, color: "bg-teal-600", category: "Dịch vụ" },
  "ngocanh": { icon: QrCode, color: "bg-violet-600", category: "Dịch vụ" },
  "phongkham": { icon: Stethoscope, color: "bg-cyan-600", category: "Dịch vụ" },
  "tuily": { icon: CupSoda, color: "bg-amber-500", category: "Dịch vụ" },
};
const DESK_DEFAULT = { icon: Boxes, color: "bg-slate-600", category: "Khác" };
const metaOf = (key: string) => DESK_META[key] ?? DESK_DEFAULT;

type CatalogApp = { key: string; name: string; is_active: number };

/** Catalog bán công khai (app_catalog.is_public) — tile KHÓA kiểu AMIS cho app chưa thuê. */
function useCatalog(): CatalogApp[] {
  const [apps, setApps] = useState<CatalogApp[]>([]);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/public/apps");
        const json = (await res.json()) as { ok: boolean; data?: { items: CatalogApp[] } };
        if (!cancelled && json.ok && json.data?.items) setApps(json.data.items);
      } catch { /* không có catalog thì desk chỉ hiện app đang thuê */ }
    })();
    return () => { cancelled = true; };
  }, []);
  return apps;
}

/**
 * Kairo Desk — màn hình home kiểu MISA AMIS: wallpaper tràn viền, top bar nổi trên nền
 * (logo + tìm kiếm + Chợ ứng dụng + avatar menu), chips nhóm app, lưới icon lớn;
 * app đang thuê bấm là SSO CÙNG TAB, app chưa thuê hiện khóa.
 */
export default function OverviewScreen({ me }: { me: PortalMe }) {
  return me.user.is_owner ? <OwnerOverview me={me} /> : <MemberDesk me={me} />;
}

/** Bấm tile → POST /sso/launch → đi CÙNG TAB vào app (back là về desk). */
function useOpenApp() {
  const launch = useMutation({
    mutationFn: (app_instance_id: string) =>
      api.post<{ launch_url: string }>("/portal/sso/launch", { app_instance_id }),
  });
  const openApp = (id: string) => {
    launch.mutate(id, {
      onSuccess: (d) => window.location.assign(d.launch_url),
      onError: (e) => toast.error(e instanceof ApiError ? e.message : "Không mở được ứng dụng, thử lại sau."),
    });
  };
  return { openApp, launching: launch.isPending, launchingId: launch.variables };
}

/** Nền ảnh toàn màn + overlay đọc được chữ. */
function DeskBackdrop() {
  return (
    <div aria-hidden className="fixed inset-0 -z-10 bg-slate-800">
      <img src="/desk-bg.jpg" alt="" className="h-full w-full object-cover" />
      <div className="absolute inset-0 bg-gradient-to-b from-slate-900/50 via-slate-900/15 to-slate-900/50" />
    </div>
  );
}

/** Top bar kiểu AMIS: logo trái · tìm kiếm + Chợ ứng dụng + avatar phải — nổi trên wallpaper. */
function DeskTopBar({ me, search, onSearch }: { me: PortalMe; search: string; onSearch: (v: string) => void }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const logout = useMutation({
    mutationFn: () => api.post("/portal/auth/logout"),
    onSettled: () => {
      setSessionToken("portal", null);
      queryClient.removeQueries({ queryKey: ["portal"] });
      void queryClient.resetQueries({ queryKey: ["portal", "me"] });
      navigate("/portal");
    },
  });
  const initials = me.user.name.trim().split(/\s+/).map((w) => w[0]).slice(-2).join("").toUpperCase();
  const isOwner = me.user.is_owner === 1;

  return (
    <div className="flex items-center gap-3 px-4 pt-4 sm:px-7">
      <div className="flex items-center gap-2">
        <span className="grid size-9 place-items-center rounded-xl bg-gradient-to-br from-[#1B4DFF] to-sky-400 text-sm font-black text-white shadow-md">K</span>
        <span className="text-lg font-bold tracking-tight text-white drop-shadow">KAIRO</span>
      </div>

      <div className="ml-auto flex items-center gap-2.5">
        <label className="relative hidden items-center sm:flex">
          <Search className="pointer-events-none absolute left-3 h-4 w-4 text-white/70" aria-hidden />
          <input
            value={search}
            onChange={(e) => onSearch(e.target.value)}
            placeholder="Tìm kiếm"
            className="h-10 w-56 rounded-full border border-white/25 bg-white/15 pl-9 pr-4 text-[13.5px] text-white placeholder:text-white/70 backdrop-blur-md outline-none transition focus:w-72 focus:border-white/50 focus:bg-white/25 lg:w-72 lg:focus:w-80"
          />
        </label>
        <a
          href="https://kairo.vn"
          target="_blank"
          rel="noreferrer"
          className="hidden h-10 items-center gap-2 rounded-full bg-white px-4 text-[13.5px] font-semibold text-[#1B4DFF] shadow-md transition hover:bg-blue-50 sm:inline-flex"
        >
          <Store className="h-4 w-4" aria-hidden /> Chợ ứng dụng
        </a>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="Tài khoản"
              className="grid size-10 place-items-center rounded-full bg-rose-500 text-[13px] font-bold text-white shadow-md ring-2 ring-white/50 transition hover:ring-white"
            >
              {initials || "K"}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60">
            <DropdownMenuLabel>
              <div className="text-[13.5px] font-semibold">{me.user.name}</div>
              <div className="text-xs font-normal text-muted-foreground">{me.tenant.name} · <span className="font-mono">{me.tenant.code}</span></div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            {isOwner && (
              <>
                <DropdownMenuItem onClick={() => navigate("/portal/invoices")}><ReceiptText className="mr-2 h-4 w-4" aria-hidden /> Hóa đơn &amp; thanh toán</DropdownMenuItem>
                <DropdownMenuItem onClick={() => navigate("/portal/plans")}><Package className="mr-2 h-4 w-4" aria-hidden /> Gói &amp; nâng cấp</DropdownMenuItem>
                <DropdownMenuItem onClick={() => navigate("/portal/members")}><Users className="mr-2 h-4 w-4" aria-hidden /> Nhân viên &amp; quyền dùng app</DropdownMenuItem>
              </>
            )}
            <DropdownMenuItem onClick={() => navigate("/portal/support")}><LifeBuoy className="mr-2 h-4 w-4" aria-hidden /> Hỗ trợ</DropdownMenuItem>
            <DropdownMenuItem onClick={() => navigate("/portal/company")}><Building2 className="mr-2 h-4 w-4" aria-hidden /> Công ty &amp; mật khẩu</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => logout.mutate()} className="text-danger focus:text-danger">
              <LogOut className="mr-2 h-4 w-4" aria-hidden /> Đăng xuất
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

function DeskTile({
  name, appKey, badge, onClick, busy, subtitle,
}: {
  name: string; appKey: string; badge: "ok" | "lock" | "soon" | null;
  onClick: () => void; busy?: boolean; subtitle?: string;
}) {
  const meta = metaOf(appKey);
  const Icon = meta.icon;
  return (
    <button type="button" onClick={onClick} className="group flex w-[92px] flex-col items-center gap-2.5 sm:w-[108px]" title={subtitle ?? name}>
      <span className={cn(
        "relative grid size-[68px] place-items-center rounded-[22px] text-white shadow-lg shadow-slate-900/30 transition duration-150 group-hover:scale-105 group-active:scale-95 sm:size-[84px] sm:rounded-[26px]",
        meta.color,
      )}>
        <span aria-hidden className="pointer-events-none absolute inset-0 rounded-[22px] bg-gradient-to-br from-white/30 via-white/5 to-transparent sm:rounded-[26px]" />
        {busy ? <Loader2 className="h-8 w-8 animate-spin" aria-hidden /> : <Icon className="h-8 w-8 sm:h-10 sm:w-10" aria-hidden />}
        {badge === "ok" && (
          <span className="absolute -bottom-1 -right-1 grid size-[22px] place-items-center rounded-full border-2 border-white bg-emerald-500">
            <Check className="h-3 w-3 text-white" strokeWidth={3.5} aria-hidden />
          </span>
        )}
        {(badge === "lock" || badge === "soon") && (
          <span className="absolute -bottom-1 -right-1 grid size-[22px] place-items-center rounded-full border-2 border-white bg-slate-500/95">
            <Lock className="h-3 w-3 text-white" aria-hidden />
          </span>
        )}
      </span>
      <span className="line-clamp-2 text-center text-[13px] font-medium leading-tight text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.65)]">
        {name}
      </span>
    </button>
  );
}

/** Lưới desk + chips nhóm kiểu AMIS: Của tôi / Tất cả / theo nhóm; tìm kiếm lọc theo tên. */
function DeskGrid({ owned, isOwner, search }: { owned: DeskApp[]; isOwner: boolean; search: string }) {
  const { openApp, launching, launchingId } = useOpenApp();
  const catalog = useCatalog();
  const [tab, setTab] = useState<string>("mine");
  const ownedKeys = new Set(owned.map((i) => i.app_key));
  const locked = catalog.filter((c) => !ownedKeys.has(c.key));

  // Chips nhóm: chỉ hiện nhóm THẬT SỰ có app (của mình + catalog).
  const categories = [...new Set([
    ...owned.map((i) => metaOf(i.app_key).category),
    ...locked.map((c) => metaOf(c.key).category),
  ])];

  const q = search.trim().toLowerCase();
  const matches = (name: string, key: string, category: string) => {
    if (q && !name.toLowerCase().includes(q) && !key.includes(q)) return false;
    if (tab === "mine" || tab === "all") return true;
    return category === tab;
  };
  const showLocked = tab !== "mine";
  const ownedShown = owned.filter((i) => matches((i.app_name ?? i.app_key), i.app_key, metaOf(i.app_key).category));
  const lockedShown = showLocked ? locked.filter((c) => matches(c.name, c.key, metaOf(c.key).category)) : [];

  const lockedClick = (c: CatalogApp) => {
    if (c.is_active === 0) { toast.info(`${c.name} sắp ra mắt — Kairo sẽ thông báo khi sẵn sàng.`); return; }
    if (isOwner) toast.info(`Liên hệ Kairo (kairo.vn) để kích hoạt ${c.name} cho công ty bạn.`);
    else toast.info(`Liên hệ chủ tài khoản công ty để được cấp ${c.name}.`);
  };

  return (
    <div>
      {/* Chips lọc kiểu AMIS */}
      <div className="mb-8 flex justify-start gap-2 overflow-x-auto px-4 [-ms-overflow-style:none] [scrollbar-width:none] sm:justify-center sm:px-0 [&::-webkit-scrollbar]:hidden">
        {[["mine", "Ứng dụng của tôi"], ["all", "Tất cả"], ...categories.map((c) => [c, c] as const)].map(([k, label]) => (
          <button
            key={k}
            type="button"
            onClick={() => setTab(k)}
            className={cn(
              "shrink-0 rounded-full border px-4 py-1.5 text-[13px] font-medium backdrop-blur-md transition",
              tab === k
                ? "border-white bg-white text-slate-900 shadow"
                : "border-white/35 bg-white/15 text-white hover:bg-white/25",
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {ownedShown.length === 0 && lockedShown.length === 0 ? (
        <p className="mx-auto max-w-xs text-center text-[13.5px] font-medium text-white/90 drop-shadow">
          {q
            ? `Không có ứng dụng nào khớp “${search.trim()}”.`
            : isOwner
              ? "Chưa có ứng dụng nào — bấm “Tất cả” để xem các phân hệ Kairo."
              : "Bạn chưa được cấp ứng dụng nào. Liên hệ chủ tài khoản công ty để được cấp quyền."}
        </p>
      ) : (
        <div className="mx-auto flex max-w-4xl flex-wrap justify-center gap-x-3 gap-y-7 px-2 sm:gap-x-8">
          {ownedShown.map((ins) => {
            const ready = ins.deploy_status === "healthy" && !!ins.base_url;
            return (
              <DeskTile
                key={ins.id}
                appKey={ins.app_key}
                name={(ins.app_name ?? ins.app_key).split("(")[0].trim()}
                badge={ready ? "ok" : null}
                busy={launching && launchingId === ins.id}
                subtitle={ready ? "Mở ứng dụng" : "Đang khởi tạo…"}
                onClick={() => (ready ? openApp(ins.id) : toast.info("Ứng dụng đang được khởi tạo, thử lại sau ít phút."))}
              />
            );
          })}
          {lockedShown.map((c) => (
            <DeskTile
              key={c.key}
              appKey={c.key}
              name={c.name.split("(")[0].trim()}
              badge={c.is_active === 0 ? "soon" : "lock"}
              subtitle={c.is_active === 0 ? "Sắp ra mắt" : "Chưa kích hoạt"}
              onClick={() => lockedClick(c)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// MEMBER — desk thuần: chỉ app được cấp (BE /portal/desk đã lọc theo grants).
// ---------------------------------------------------------------------------
function MemberDesk({ me }: { me: PortalMe }) {
  const [search, setSearch] = useState("");
  const query = useQuery({
    queryKey: ["portal", "desk"],
    queryFn: () => api.get<PortalDesk>("/portal/desk"),
    staleTime: 30_000,
  });
  if (query.isLoading) return <div className="p-4"><CardListSkeleton count={3} /></div>;
  if (query.isError || !query.data) {
    return <div className="p-4"><EmptyState kind="error" description={(query.error as Error | null)?.message} onRetry={() => void query.refetch()} /></div>;
  }
  const d = query.data;
  return (
    // relative z-0 tạo stacking context — backdrop -z-10 nằm TRÊN bg-background của shell.
    <div className="relative z-0 flex min-h-dvh flex-col">
      <DeskBackdrop />
      <DeskTopBar me={me} search={search} onSearch={setSearch} />
      <div className="px-4 pt-6 sm:pt-10">
        <StatusBanner status={d.tenant.status} hasUnpaid={false} ownerOnlyBilling />
      </div>
      <div className="pt-2 sm:pt-4">
        <DeskGrid owned={d.items} isOwner={false} search={search} />
      </div>
      <p className="mt-auto py-5 text-center text-[11px] text-white/70 drop-shadow">
        {d.tenant.name} · mã <span className="font-mono">{d.tenant.code}</span>
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// OWNER — desk + hóa đơn cần trả + gói/hạn (panel kính mờ).
// ---------------------------------------------------------------------------
function OwnerOverview({ me }: { me: PortalMe }) {
  const [search, setSearch] = useState("");
  const query = useQuery({
    queryKey: ["portal", "overview"],
    queryFn: () => api.get<PortalOverview>("/portal/overview"),
    staleTime: 30_000,
  });
  const d = query.data;

  if (query.isLoading) return <div className="p-4"><CardListSkeleton count={4} /></div>;
  if (query.isError || !d) {
    return <div className="p-4"><EmptyState kind="error" description={(query.error as Error | null)?.message} onRetry={() => void query.refetch()} /></div>;
  }

  const status = d.tenant.status;

  return (
    // relative z-0 tạo stacking context — backdrop -z-10 nằm TRÊN bg-background của shell.
    <div className="relative z-0 flex min-h-dvh flex-col">
      <DeskBackdrop />
      <DeskTopBar me={me} search={search} onSearch={setSearch} />

      <div className="px-4 pt-5 sm:pt-8">
        <div className="mx-auto max-w-2xl">
          <StatusBanner status={status} hasUnpaid={d.unpaid_invoices.length > 0} />
        </div>
      </div>

      <div className="pt-3 sm:pt-5">
        <DeskGrid owned={d.instances} isOwner search={search} />
      </div>

      {/* Panel kính mờ: việc tiền nong của owner */}
      {(d.unpaid_invoices.length > 0 || d.subscriptions.length > 0) && (
        <div className="mx-auto mt-10 w-full max-w-2xl px-4">
          <div className="space-y-4 rounded-2xl bg-background/90 p-4 shadow-lg backdrop-blur-md">
            {d.unpaid_invoices.length > 0 && (
              <section>
                <h2 className="mb-2 text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">Cần thanh toán</h2>
                <div className="space-y-2">
                  {d.unpaid_invoices.map((inv) => {
                    const days = daysUntil(inv.due_at);
                    return (
                      <Link
                        key={inv.id}
                        to={`/portal/invoices/${inv.id}`}
                        className="flex items-center gap-3 rounded-app border border-warning/40 bg-card p-3.5 hover:shadow-soft"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[13px] font-medium">{inv.number}</span>
                            <StatusBadge value={inv.status} map={INVOICE_STATUS} className="text-[10.5px]" />
                          </div>
                          <div className="mt-0.5 text-xs text-muted-foreground">
                            Hạn {formatDate(inv.due_at)}
                            {days !== null && (
                              <span className={cn("ml-1", days < 0 ? "text-danger" : days <= 3 ? "text-warning" : "")}>
                                ({days < 0 ? `quá ${-days} ngày` : `còn ${days} ngày`})
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="text-right">
                          <div className="text-[15px] font-bold tabular-nums">{formatMoney(inv.amount)}</div>
                          <div className="inline-flex items-center gap-0.5 text-xs font-medium text-primary">
                            Thanh toán <ArrowRight className="h-3 w-3" aria-hidden />
                          </div>
                        </div>
                      </Link>
                    );
                  })}
                </div>
              </section>
            )}

            {d.subscriptions.length > 0 && (
              <section>
                <h2 className="mb-2 text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">Gói &amp; hạn dùng</h2>
                <div className="space-y-2">
                  {d.subscriptions.map((s) => {
                    const days = daysUntil(s.current_period_end);
                    return (
                      <div key={s.id} className="rounded-app border bg-card p-3.5">
                        <div className="flex items-center gap-2">
                          <span className="text-[13.5px] font-semibold">{s.plan_name}</span>
                          <span className="text-xs text-muted-foreground">({s.app_key})</span>
                          <StatusBadge value={s.status} map={SUBSCRIPTION_STATUS} className="ml-auto text-[10.5px]" />
                        </div>
                        <div className="mt-1 text-xs text-muted-foreground">
                          {formatMoney(s.price_month)}/tháng · {BILLING_PERIOD[s.billing_period] ?? s.billing_period}
                          {s.current_period_end && (
                            <>
                              {" · dùng tới "}
                              <span className={cn("font-medium", days !== null && days <= 7 ? "text-warning" : "text-foreground")}>
                                {formatDate(s.current_period_end)}
                              </span>
                              {days !== null && days >= 0 && ` (còn ${days} ngày)`}
                            </>
                          )}
                          {s.cancel_at_period_end === 1 && <span className="text-danger"> · sẽ dừng cuối kỳ</span>}
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div className="mt-2 text-right">
                  <Button variant="ghost" size="sm" asChild>
                    <Link to="/portal/plans">Xem gói &amp; nâng cấp <ArrowRight className="ml-1 h-3.5 w-3.5" aria-hidden /></Link>
                  </Button>
                </div>
              </section>
            )}
          </div>
        </div>
      )}

      <p className="mt-auto py-5 text-center text-[11px] text-white/70 drop-shadow">
        {d.tenant.name} · mã <span className="font-mono">{me.tenant.code}</span>
      </p>
    </div>
  );
}

/** Banner trạng thái dịch vụ — kính mờ để đọc được trên ảnh nền. */
function StatusBanner({ status, hasUnpaid, ownerOnlyBilling = false }: { status: TenantStatus; hasUnpaid: boolean; ownerOnlyBilling?: boolean }) {
  if (status === "active" || status === "trial") return null;
  const cfg: Record<string, { className: string; text: string }> = {
    past_due: { className: "border-warning/50 text-warning", text: "Có hóa đơn quá hạn — vui lòng thanh toán để dịch vụ không bị gián đoạn." },
    grace: { className: "border-warning/50 text-warning", text: "Dịch vụ đang trong thời gian ân hạn — thanh toán sớm để tránh bị giới hạn." },
    limited: { className: "border-orange-500/50 text-orange-600 dark:text-orange-400", text: "Dịch vụ đang ở chế độ CHỈ ĐỌC do quá hạn — thanh toán để mở lại đầy đủ." },
    suspended: { className: "border-danger/50 text-danger", text: "Dịch vụ đang tạm khóa. Thanh toán hóa đơn để tự động mở lại, hoặc liên hệ hỗ trợ." },
    manual_hold: { className: "border-locked/50 text-locked", text: "Tài khoản đang được rà soát — thanh toán tạm khóa, vui lòng liên hệ hỗ trợ." },
    cancelled: { className: "border-border text-muted-foreground", text: "Dịch vụ đã hủy. Liên hệ hỗ trợ nếu muốn kích hoạt lại." },
    terminated: { className: "border-border text-muted-foreground", text: "Dịch vụ đã chấm dứt." },
  };
  const c = cfg[status];
  if (!c) return null;
  return (
    <div className={cn("rounded-app border bg-background/90 px-3.5 py-2.5 text-[13px] font-medium shadow backdrop-blur-md", c.className)}>
      {c.text}
      {hasUnpaid && status !== "manual_hold" && (
        <Link to="/portal/invoices" className="ml-1 underline underline-offset-2">Xem hóa đơn →</Link>
      )}
      {ownerOnlyBilling && <span className="ml-1">Liên hệ chủ tài khoản công ty để xử lý.</span>}
    </div>
  );
}
