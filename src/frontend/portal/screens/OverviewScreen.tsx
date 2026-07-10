import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  ArrowRight, Boxes, Calculator, Check, CupSoda, Dumbbell, Factory, Home, Loader2, Lock,
  QrCode, Sparkles, Stethoscope, Users, Warehouse, type LucideIcon,
} from "lucide-react";
import { api, ApiError } from "@/lib/apiClient";
import type { TenantStatus } from "@/lib/types";
import { daysUntil, formatDate, formatMoney } from "@/lib/format";
import { BILLING_PERIOD, INVOICE_STATUS, SUBSCRIPTION_STATUS } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { StatusBadge } from "@/components/StatusBadge";
import { CardListSkeleton, EmptyState } from "@/components/DataStates";
import { Button } from "@/components/ui/button";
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

/** Icon + màu per app_key — đồng bộ APP_META của landing; key lạ dùng mặc định (vô hạn ngành). */
const DESK_META: Record<string, { icon: LucideIcon; color: string }> = {
  "ketoan": { icon: Calculator, color: "bg-[#1B4DFF]" },
  "kho": { icon: Warehouse, color: "bg-emerald-600" },
  "san-xuat-nhua": { icon: Factory, color: "bg-slate-700" },
  "gym": { icon: Dumbbell, color: "bg-orange-500" },
  "spago": { icon: Sparkles, color: "bg-pink-500" },
  "3b": { icon: Home, color: "bg-teal-600" },
  "ngocanh": { icon: QrCode, color: "bg-violet-600" },
  "phongkham": { icon: Stethoscope, color: "bg-cyan-600" },
  "tuily": { icon: CupSoda, color: "bg-amber-500" },
};
const DESK_DEFAULT = { icon: Boxes, color: "bg-slate-600" };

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
 * Kairo Desk (BRD_HUB_SSO §7 — phong cách màn hình home AMIS/điện thoại):
 * ảnh nền toàn màn + lưới icon app lớn; app đang thuê bấm là SSO vào thẳng,
 * app chưa thuê hiện KHÓA (owner → gợi ý liên hệ; member → báo hỏi chủ tài khoản).
 * Owner thấy thêm hóa đơn cần trả + gói/hạn trong panel kính mờ bên dưới.
 */
export default function OverviewScreen({ me }: { me: PortalMe }) {
  return me.user.is_owner ? <OwnerOverview me={me} /> : <MemberDesk me={me} />;
}

/** Bấm tile → POST /sso/launch → mở app bằng ticket (vào thẳng, không login lại). */
function useOpenApp() {
  const launch = useMutation({
    mutationFn: (app_instance_id: string) =>
      api.post<{ launch_url: string }>("/portal/sso/launch", { app_instance_id }),
  });
  const openApp = (id: string) => {
    // Đi CÙNG TAB (yêu cầu user): desk → app là một dòng chảy, back là về desk.
    launch.mutate(id, {
      onSuccess: (d) => window.location.assign(d.launch_url),
      onError: (e) => toast.error(e instanceof ApiError ? e.message : "Không mở được ứng dụng, thử lại sau."),
    });
  };
  return { openApp, launching: launch.isPending, launchingId: launch.variables };
}

/** Nền ảnh toàn màn + overlay đọc được chữ (chỉ render ở màn desk). */
function DeskBackdrop() {
  return (
    <div aria-hidden className="fixed inset-0 -z-10 bg-slate-800">
      <img src="/desk-bg.jpg" alt="" className="h-full w-full object-cover" />
      <div className="absolute inset-0 bg-gradient-to-b from-slate-900/45 via-slate-900/15 to-slate-900/55" />
    </div>
  );
}

function DeskTile({
  name, appKey, badge, onClick, busy, subtitle,
}: {
  name: string; appKey: string; badge: "ok" | "lock" | "soon" | null;
  onClick: () => void; busy?: boolean; subtitle?: string;
}) {
  const meta = DESK_META[appKey] ?? DESK_DEFAULT;
  const Icon = meta.icon;
  return (
    <button type="button" onClick={onClick} className="group flex w-[88px] flex-col items-center gap-2" title={subtitle ?? name}>
      <span className={cn(
        "relative grid size-16 place-items-center rounded-[20px] text-white shadow-lg shadow-slate-900/25 transition duration-150 group-hover:scale-105 group-active:scale-95 sm:size-[72px]",
        meta.color,
      )}>
        {/* Gradient bóng kiểu icon iOS */}
        <span aria-hidden className="pointer-events-none absolute inset-0 rounded-[20px] bg-gradient-to-br from-white/25 via-white/5 to-transparent" />
        {busy ? <Loader2 className="h-7 w-7 animate-spin" aria-hidden /> : <Icon className="h-7 w-7 sm:h-8 sm:w-8" aria-hidden />}
        {badge === "ok" && (
          <span className="absolute -bottom-1 -right-1 grid size-5 place-items-center rounded-full border-2 border-white bg-emerald-500">
            <Check className="h-3 w-3 text-white" strokeWidth={3.5} aria-hidden />
          </span>
        )}
        {(badge === "lock" || badge === "soon") && (
          <span className="absolute -bottom-1 -right-1 grid size-5 place-items-center rounded-full border-2 border-white bg-slate-500">
            <Lock className="h-2.5 w-2.5 text-white" aria-hidden />
          </span>
        )}
      </span>
      <span className="line-clamp-2 text-center text-[12.5px] font-medium leading-tight text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.6)]">
        {name}
      </span>
    </button>
  );
}

/** Lưới desk dùng chung owner/member: app đang thuê + (tab "Tất cả") app catalog khóa. */
function DeskGrid({ owned, isOwner }: { owned: DeskApp[]; isOwner: boolean }) {
  const { openApp, launching, launchingId } = useOpenApp();
  const catalog = useCatalog();
  const [tab, setTab] = useState<"mine" | "all">("mine");
  const ownedKeys = new Set(owned.map((i) => i.app_key));
  const lockedApps = catalog.filter((c) => !ownedKeys.has(c.key));
  const showLocked = tab === "all";

  const lockedClick = (c: CatalogApp) => {
    if (c.is_active === 0) { toast.info(`${c.name} sắp ra mắt — Kairo sẽ thông báo khi sẵn sàng.`); return; }
    if (isOwner) toast.info(`Liên hệ Kairo (kairo.vn) để kích hoạt ${c.name} cho công ty bạn.`);
    else toast.info(`Liên hệ chủ tài khoản công ty để được cấp ${c.name}.`);
  };

  return (
    <div>
      {/* Chip lọc kiểu AMIS */}
      <div className="mb-6 flex justify-center gap-2">
        {([["mine", "Ứng dụng của tôi"], ["all", "Tất cả"]] as const).map(([k, label]) => (
          <button
            key={k}
            type="button"
            onClick={() => setTab(k)}
            className={cn(
              "rounded-full border px-4 py-1.5 text-[13px] font-medium backdrop-blur-md transition",
              tab === k
                ? "border-white bg-white text-slate-900 shadow"
                : "border-white/35 bg-white/15 text-white hover:bg-white/25",
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {owned.length === 0 && !showLocked ? (
        <p className="mx-auto max-w-xs text-center text-[13.5px] font-medium text-white/90 drop-shadow">
          {isOwner
            ? "Chưa có ứng dụng nào — bấm “Tất cả” để xem các phân hệ Kairo."
            : "Bạn chưa được cấp ứng dụng nào. Liên hệ chủ tài khoản công ty để được cấp quyền."}
        </p>
      ) : (
        <div className="flex flex-wrap justify-center gap-x-3 gap-y-6 sm:gap-x-5">
          {owned.map((ins) => {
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
          {showLocked && lockedApps.map((c) => (
            <DeskTile
              key={c.key}
              appKey={c.key}
              name={c.name}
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
  const query = useQuery({
    queryKey: ["portal", "desk"],
    queryFn: () => api.get<PortalDesk>("/portal/desk"),
    staleTime: 30_000,
  });
  if (query.isLoading) return <CardListSkeleton count={3} />;
  if (query.isError || !query.data) {
    return <EmptyState kind="error" description={(query.error as Error | null)?.message} onRetry={() => void query.refetch()} />;
  }
  const d = query.data;
  return (
    // relative z-0 tạo stacking context — backdrop -z-10 nằm TRÊN bg-background của shell.
    <div className="relative z-0 space-y-5 pt-2">
      <DeskBackdrop />
      <StatusBanner status={d.tenant.status} hasUnpaid={false} ownerOnlyBilling />
      <p className="text-center text-[13px] text-white/85 drop-shadow">
        Xin chào, <span className="font-semibold text-white">{me.user.name}</span> 👋
      </p>
      <DeskGrid owned={d.items} isOwner={false} />
      <p className="pt-4 text-center text-[11px] text-white/70 drop-shadow">
        {d.tenant.name} · mã <span className="font-mono">{d.tenant.code}</span>
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// OWNER — desk + hóa đơn cần trả + gói/hạn (panel kính mờ) + lối vào Nhân viên.
// ---------------------------------------------------------------------------
function OwnerOverview({ me }: { me: PortalMe }) {
  const navigate = useNavigate();
  const query = useQuery({
    queryKey: ["portal", "overview"],
    queryFn: () => api.get<PortalOverview>("/portal/overview"),
    staleTime: 30_000,
  });
  const d = query.data;

  if (query.isLoading) return <CardListSkeleton count={4} />;
  if (query.isError || !d) {
    return <EmptyState kind="error" description={(query.error as Error | null)?.message} onRetry={() => void query.refetch()} />;
  }

  const status = d.tenant.status;

  return (
    // relative z-0 tạo stacking context — backdrop -z-10 nằm TRÊN bg-background của shell.
    <div className="relative z-0 space-y-5 pt-2">
      <DeskBackdrop />
      <StatusBanner status={status} hasUnpaid={d.unpaid_invoices.length > 0} />

      <p className="text-center text-[13px] text-white/85 drop-shadow">
        Xin chào, <span className="font-semibold text-white">{me.user.name}</span> 👋
      </p>

      <DeskGrid owned={d.instances} isOwner />

      <div className="flex justify-center">
        <button
          type="button"
          onClick={() => navigate("/portal/members")}
          className="inline-flex items-center gap-1.5 rounded-full border border-white/35 bg-white/15 px-4 py-1.5 text-[13px] font-medium text-white backdrop-blur-md transition hover:bg-white/25"
        >
          <Users className="h-3.5 w-3.5" aria-hidden /> Quản lý nhân viên &amp; quyền dùng app
        </button>
      </div>

      {/* Panel kính mờ: việc tiền nong của owner */}
      {(d.unpaid_invoices.length > 0 || d.subscriptions.length > 0) && (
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
      )}

      <p className="pt-2 text-center text-[11px] text-white/70 drop-shadow">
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
