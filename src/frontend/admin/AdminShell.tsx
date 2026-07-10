import { useEffect, useState, type ReactNode } from "react";
import { NavLink, useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Activity, Banknote, BellRing, Building2, ChevronLeft, LayoutDashboard, LifeBuoy, Loader2,
  LogOut, Moon, Package, ReceiptText, Repeat, Rocket, ScrollText, Search, Sun, SunMoon, UserPlus,
} from "lucide-react";
import { api, setSessionToken } from "@/lib/apiClient";
import type { AdminUser } from "@/lib/types";
import { ROLE_LABEL } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { useTheme } from "next-themes";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { CommandPalette } from "./CommandPalette";

const SIDEBAR_KEY = "pa_sidebar_collapsed";

export const ADMIN_NAV = [
  { to: "/", label: "Tổng quan", icon: LayoutDashboard, end: true },
  { to: "/dang-ky-moi", label: "Đăng ký mới", icon: UserPlus },
  { to: "/khach-hang", label: "Khách hàng", icon: Building2 },
  { to: "/thue-bao", label: "Thuê bao & bán mới", icon: Repeat },
  { to: "/hoa-don", label: "Hóa đơn", icon: ReceiptText },
  { to: "/thanh-toan", label: "Thanh toán & đối soát", icon: Banknote },
  { to: "/nhac-no", label: "Nhắc nợ", icon: BellRing },
  { to: "/goi-gia", label: "Gói & giá", icon: Package },
  { to: "/jobs", label: "Provisioning", icon: Rocket },
  { to: "/van-hanh", label: "Vận hành", icon: Activity },
  { to: "/ho-tro", label: "Hỗ trợ", icon: LifeBuoy },
  { to: "/nhat-ky", label: "Nhật ký (Audit)", icon: ScrollText },
] as const;

/** Shell PlatformAdmin: sidebar trái thu gọn được + topbar (Ctrl+K, theme 3 chế độ, tài khoản). */
export function AdminShell({ user, children }: { user: AdminUser; children: ReactNode }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { theme, setTheme } = useTheme();
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try { return localStorage.getItem(SIDEBAR_KEY) === "1"; } catch { return false; }
  });
  const [cmdOpen, setCmdOpen] = useState(false);
  const [pwOpen, setPwOpen] = useState(false);

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  function toggleCollapsed() {
    setCollapsed((v) => {
      const next = !v;
      try { localStorage.setItem(SIDEBAR_KEY, next ? "1" : "0"); } catch { /* ignore */ }
      return next;
    });
  }

  const logout = useMutation({
    mutationFn: () => api.post("/admin/auth/logout"),
    onSettled: () => {
      setSessionToken("admin", null);
      queryClient.removeQueries({ queryKey: ["admin"] });
      void queryClient.resetQueries({ queryKey: ["admin", "me"] });
      navigate("/");
    },
  });

  const initials = user.name.split(/\s+/).filter(Boolean).slice(0, 2).map((s) => s[0]).join("").toUpperCase() || "AD";

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-background text-foreground">
      {/* Sidebar (desktop) */}
      <aside
        className={cn(
          "hidden shrink-0 flex-col border-r bg-card transition-[width] duration-200 lg:flex",
          collapsed ? "w-[60px]" : "w-[232px]",
        )}
      >
        <div className="flex h-[52px] shrink-0 items-center gap-2.5 px-3.5">
          <div className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-gradient-to-br from-locked to-primary text-xs font-bold text-primary-foreground">A</div>
          {!collapsed && <div className="truncate text-[13.5px] font-semibold tracking-tight">AppWeb Platform</div>}
        </div>
        <nav className="flex flex-1 flex-col gap-0.5 overflow-y-auto overflow-x-hidden px-2 pb-3 pt-1.5">
          {ADMIN_NAV.map((it) => {
            const Icon = it.icon;
            return (
              <NavLink
                key={it.to}
                to={it.to}
                end={"end" in it && it.end}
                title={it.label}
                className={({ isActive }) =>
                  cn(
                    "flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground",
                    isActive && "bg-accent font-semibold text-accent-foreground hover:bg-accent",
                  )
                }
              >
                <Icon className="h-[17px] w-[17px] shrink-0" aria-hidden />
                {!collapsed && <span className="truncate">{it.label}</span>}
              </NavLink>
            );
          })}
        </nav>
        <div className="shrink-0 border-t p-2">
          <button
            type="button"
            aria-label="Thu gọn menu"
            className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-[12.5px] text-muted-foreground hover:bg-muted hover:text-foreground"
            onClick={toggleCollapsed}
          >
            <ChevronLeft className={cn("h-4 w-4 shrink-0 transition-transform", collapsed && "rotate-180")} aria-hidden />
            {!collapsed && <span>Thu gọn</span>}
          </button>
        </div>
      </aside>

      {/* Cột phải */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="relative z-30 flex h-[52px] shrink-0 items-center gap-2 border-b bg-card px-3 sm:px-4">
          <span className="lg:hidden">
            <span className="grid h-7 w-7 place-items-center rounded-md bg-gradient-to-br from-locked to-primary text-xs font-bold text-primary-foreground">A</span>
          </span>
          <div className="min-w-0 truncate text-[13px] font-medium text-muted-foreground lg:hidden">AppWeb Platform</div>
          <div className="flex-1" />

          <button
            type="button"
            className="hidden h-8 w-[min(280px,26vw)] items-center gap-2 rounded-md border bg-background px-2.5 text-[12.5px] text-muted-foreground hover:border-input sm:flex"
            onClick={() => setCmdOpen(true)}
          >
            <Search className="h-3.5 w-3.5" aria-hidden />
            <span className="flex-1 text-left">Tìm nhanh…</span>
            <kbd className="rounded border bg-muted px-1.5 py-0.5 text-[10px] font-semibold">Ctrl K</kbd>
          </button>
          <Button variant="ghost" size="icon" className="sm:hidden" aria-label="Tìm nhanh" onClick={() => setCmdOpen(true)}>
            <Search className="h-4 w-4" aria-hidden />
          </Button>

          {/* Theme: Sáng / Tối / Theo hệ thống */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" aria-label="Giao diện sáng/tối">
                <Sun className="h-4 w-4 dark:hidden" aria-hidden />
                <Moon className="hidden h-4 w-4 dark:block" aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              <DropdownMenuLabel>Giao diện</DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuRadioGroup value={theme ?? "system"} onValueChange={setTheme}>
                <DropdownMenuRadioItem value="light"><Sun className="mr-2 h-3.5 w-3.5" aria-hidden />Sáng</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="dark"><Moon className="mr-2 h-3.5 w-3.5" aria-hidden />Tối</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="system"><SunMoon className="mr-2 h-3.5 w-3.5" aria-hidden />Theo hệ thống</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Tài khoản */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className="rounded-full p-0.5 hover:ring-2 hover:ring-primary/20" aria-label="Tài khoản">
                <span className="grid h-7 w-7 place-items-center rounded-full bg-primary/10 text-[11px] font-bold text-primary">{initials}</span>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-60">
              <DropdownMenuLabel>
                <div className="font-medium">{user.name}</div>
                <div className="text-xs font-normal text-muted-foreground">{user.email}</div>
                <div className="mt-1 text-[11px] font-normal text-muted-foreground">Vai trò: {ROLE_LABEL[user.role] ?? user.role}</div>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => setPwOpen(true)}>Đổi mật khẩu</DropdownMenuItem>
              <DropdownMenuItem className="text-danger focus:text-danger" onClick={() => logout.mutate()}>
                <LogOut className="mr-2 h-3.5 w-3.5" aria-hidden /> Đăng xuất
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </header>

        <main className="min-h-0 min-w-0 flex-1 overflow-auto px-3 py-4 sm:px-5 lg:px-6">{children}</main>
      </div>

      <CommandPalette open={cmdOpen} onOpenChange={setCmdOpen} />
      <ChangePasswordDialog open={pwOpen} onOpenChange={setPwOpen} />
    </div>
  );
}

/** Đổi mật khẩu admin — backend thu hồi MỌI phiên sau khi đổi → đưa về login. */
function ChangePasswordDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const queryClient = useQueryClient();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");

  useEffect(() => {
    if (open) { setCurrent(""); setNext(""); setConfirm(""); }
  }, [open]);

  const mut = useMutation({
    mutationFn: () => api.post("/admin/auth/change-password", { current_password: current, new_password: next }),
    onSuccess: () => {
      onOpenChange(false);
      toast.success("Đã đổi mật khẩu — vui lòng đăng nhập lại bằng mật khẩu mới.");
      setSessionToken("admin", null);
      queryClient.removeQueries({ queryKey: ["admin"] });
      void queryClient.resetQueries({ queryKey: ["admin", "me"] });
    },
    onError: (e) => toast.error(e.message),
  });

  const valid = current.length > 0 && next.length >= 10 && next === confirm;

  return (
    <Dialog open={open} onOpenChange={(v) => !mut.isPending && onOpenChange(v)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Đổi mật khẩu</DialogTitle>
          <DialogDescription>Mật khẩu mới tối thiểu 10 ký tự. Sau khi đổi, mọi phiên đăng nhập sẽ bị thu hồi.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="pw-current">Mật khẩu hiện tại <span className="text-danger">*</span></Label>
            <Input id="pw-current" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="pw-new">Mật khẩu mới <span className="text-danger">*</span></Label>
            <Input id="pw-new" type="password" autoComplete="new-password" placeholder="Tối thiểu 10 ký tự" value={next} onChange={(e) => setNext(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="pw-confirm">Nhập lại mật khẩu mới <span className="text-danger">*</span></Label>
            <Input id="pw-confirm" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            {confirm.length > 0 && next !== confirm && <p className="text-xs text-danger">Mật khẩu nhập lại chưa khớp.</p>}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={mut.isPending}>Hủy</Button>
          <Button disabled={!valid || mut.isPending} onClick={() => mut.mutate()}>
            {mut.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden />}
            Đổi mật khẩu
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
