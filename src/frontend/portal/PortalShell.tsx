import type { ReactNode } from "react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Building2, LayoutDashboard, LifeBuoy, LogOut, Package, ReceiptText } from "lucide-react";
import { api, setSessionToken } from "@/lib/apiClient";
import { TENANT_STATUS } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import type { PortalMe } from "./PortalApp";

/** Owner đủ 5 mục; member chỉ Desk + Hỗ trợ + Công ty (hóa đơn/gói là việc của owner — BRD §6). */
const NAV_OWNER = [
  { to: "/portal", label: "Tổng quan", icon: LayoutDashboard, end: true },
  { to: "/portal/invoices", label: "Hóa đơn", icon: ReceiptText },
  { to: "/portal/support", label: "Hỗ trợ", icon: LifeBuoy },
  { to: "/portal/plans", label: "Gói", icon: Package },
  { to: "/portal/company", label: "Công ty", icon: Building2 },
] as const;
const NAV_MEMBER = [
  { to: "/portal", label: "Ứng dụng", icon: LayoutDashboard, end: true },
  { to: "/portal/support", label: "Hỗ trợ", icon: LifeBuoy },
  { to: "/portal/company", label: "Công ty", icon: Building2 },
] as const;

/**
 * Shell Portal mobile-first: header gọn + bottom-nav (safe-area).
 * Route desk "/portal" = IMMERSIVE kiểu MISA AMIS home: wallpaper tràn viền,
 * KHÔNG header trắng (desk tự vẽ top bar trên nền); bottom-nav chỉ giữ ở mobile.
 */
export function PortalShell({ me, children }: { me: PortalMe; children: ReactNode }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const immersive = useLocation().pathname.replace(/\/+$/, "") === "/portal";

  const logout = useMutation({
    mutationFn: () => api.post("/portal/auth/logout"),
    onSettled: () => {
      setSessionToken("portal", null);
      queryClient.removeQueries({ queryKey: ["portal"] });
      void queryClient.resetQueries({ queryKey: ["portal", "me"] });
      navigate("/portal");
    },
  });

  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground">
      {!immersive && (
        <header className="sticky top-0 z-30 border-b border-border/60 bg-card/80 backdrop-blur-md">
          <div className="mx-auto flex h-[52px] max-w-2xl items-center gap-2.5 px-4">
            <div className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-gradient-to-br from-[#1B4DFF] to-sky-500 text-[13px] font-black text-white shadow-sm">K</div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13.5px] font-semibold leading-tight">
                Kairo<span className="text-[#1B4DFF]"> ID</span>
              </div>
              <div className="truncate text-[11px] leading-tight text-muted-foreground">{me.tenant.name} · {me.user.name}</div>
            </div>
            <StatusBadge value={me.tenant.status} map={TENANT_STATUS} className="text-[10.5px]" />
            <Button variant="ghost" size="icon" aria-label="Đăng xuất" onClick={() => logout.mutate()}>
              <LogOut className="h-4 w-4" aria-hidden />
            </Button>
          </div>
        </header>
      )}

      <main className={cn("w-full flex-1", immersive ? "pb-16" : "mx-auto max-w-2xl px-4 pb-24 pt-4")}>
        {children}
      </main>

      {/* Dock nổi GỌN (yêu cầu user): pill trong mờ giữa đáy — icon-only, tab active mới bung nhãn. */}
      <nav
        className="pointer-events-none fixed inset-x-0 bottom-3 z-30 flex justify-center px-4"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
        aria-label="Điều hướng chính"
      >
        <div className="pointer-events-auto flex items-center gap-1 rounded-full border border-white/15 bg-slate-900/75 p-1.5 shadow-2xl shadow-slate-900/40 backdrop-blur-xl">
          {(me.user.is_owner ? NAV_OWNER : NAV_MEMBER).map((it) => {
            const Icon = it.icon;
            return (
              <NavLink
                key={it.to}
                to={it.to}
                end={"end" in it && it.end}
                title={it.label}
                className={({ isActive }) =>
                  cn(
                    "flex items-center gap-1.5 rounded-full px-3 py-2 text-[12.5px] font-medium transition",
                    isActive ? "bg-white text-slate-900 shadow" : "text-white/75 hover:bg-white/10 hover:text-white",
                  )
                }
              >
                {({ isActive }) => (
                  <>
                    <Icon className="h-[17px] w-[17px]" aria-hidden />
                    <span className={cn(!isActive && "hidden sm:inline")}>{it.label}</span>
                  </>
                )}
              </NavLink>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
