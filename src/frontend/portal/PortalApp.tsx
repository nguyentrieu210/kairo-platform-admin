import { useEffect, useRef, type ReactNode } from "react";
import { Routes, Route, Navigate, useLocation, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { X } from "lucide-react";
import { api, ApiError, SESSION_EXPIRED_EVENT, type SessionKind } from "@/lib/apiClient";
import type { PortalTenant, PortalUser } from "@/lib/types";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/DataStates";
import PortalLogin from "./PortalLogin";
import OverviewScreen from "./screens/OverviewScreen";
import PortalInvoicesScreen from "./screens/PortalInvoicesScreen";
import PortalInvoiceDetailScreen from "./screens/PortalInvoiceDetailScreen";
import SupportScreen from "./screens/SupportScreen";
import SupportDetailScreen from "./screens/SupportDetailScreen";
import PlansScreen from "./screens/PlansScreen";
import CompanyScreen from "./screens/CompanyScreen";
import MembersScreen from "./screens/MembersScreen";

export const PORTAL_ME_KEY = ["portal", "me"] as const;

export type PortalMe = { user: PortalUser; tenant: PortalTenant };

/** Customer Portal (mobile-first): khách xem dịch vụ, thanh toán, hỗ trợ — scope cứng 1 tenant. */
export default function PortalApp() {
  const queryClient = useQueryClient();
  const meQuery = useQuery({
    queryKey: PORTAL_ME_KEY,
    queryFn: () => api.get<PortalMe>("/portal/auth/me"),
    retry: false,
    staleTime: 5 * 60_000,
  });
  const me = meQuery.data;
  const hadUser = useRef(false);
  useEffect(() => {
    if (me) hadUser.current = true;
  }, [me]);

  useEffect(() => {
    const onExpired = (e: Event) => {
      const kind = (e as CustomEvent<{ kind: SessionKind }>).detail?.kind;
      if (kind !== "portal") return;
      // Chỉ xử lý khi ĐÃ có phiên. Khách vãng lai me 401 mà cũng reset thì
      // resetQueries refetch me → 401 → event → reset… lặp vô hạn, kẹt skeleton.
      if (!hadUser.current) return;
      hadUser.current = false;
      toast.error("Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.");
      queryClient.removeQueries({ queryKey: ["portal"] });
      void queryClient.resetQueries({ queryKey: PORTAL_ME_KEY });
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
  }, [queryClient]);

  if (meQuery.isLoading) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-background">
        <div className="w-64 space-y-3">
          <Skeleton className="mx-auto h-10 w-10 rounded-app" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-3/4" />
        </div>
      </div>
    );
  }

  if (!me) {
    const err = meQuery.error as ApiError | null;
    if (err && err.code !== "UNAUTHENTICATED" && err.status !== 401) {
      return (
        <div className="flex min-h-dvh items-center justify-center bg-background p-6">
          <EmptyState kind="error" title="Không kết nối được máy chủ" description={err.message} onRetry={() => void meQuery.refetch()} className="w-full max-w-md" />
        </div>
      );
    }
    return <PortalLogin onLoggedIn={() => void queryClient.invalidateQueries({ queryKey: PORTAL_ME_KEY })} />;
  }

  return (
    <div className="min-h-dvh bg-background text-foreground">
      {/* Desk LUÔN là nền — trang con mở OVERLAY panel nổi lên trên, KHÔNG nhảy trang. */}
      <OverviewScreen me={me} />
      <PortalPanelRoutes me={me} />
    </div>
  );
}

/** Tiêu đề panel theo route — SaaS account center, đóng = về desk. */
function panelTitle(pathname: string): string {
  if (pathname.startsWith("/portal/invoices/")) return "Chi tiết hóa đơn";
  if (pathname.startsWith("/portal/invoices")) return "Hóa đơn & thanh toán";
  if (pathname.startsWith("/portal/plans")) return "Gói dịch vụ";
  if (pathname.startsWith("/portal/members")) return "Nhân viên & quyền dùng app";
  if (pathname.startsWith("/portal/support/")) return "Trao đổi hỗ trợ";
  if (pathname.startsWith("/portal/support")) return "Hỗ trợ";
  if (pathname.startsWith("/portal/company")) return "Công ty & bảo mật";
  return "";
}

function PortalPanelRoutes({ me }: { me: PortalMe }) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const open = pathname.replace(/\/+$/, "") !== "/portal";

  // Esc đóng panel về desk.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") navigate("/portal"); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, navigate]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center p-3 sm:p-6" role="dialog" aria-modal="true">
      {/* Backdrop mờ — bấm ra ngoài là về desk */}
      <button
        type="button"
        aria-label="Đóng"
        className="absolute inset-0 cursor-default bg-slate-950/55 backdrop-blur-sm"
        onClick={() => navigate("/portal")}
      />
      <div className="relative flex h-[min(860px,94dvh)] w-[min(1060px,96vw)] flex-col overflow-hidden rounded-2xl border border-white/10 bg-background shadow-2xl shadow-slate-950/50">
        <div className="flex items-center gap-3 border-b px-6 py-4">
          <h1 className="text-[17px] font-semibold tracking-tight">{panelTitle(pathname)}</h1>
          <button
            type="button"
            aria-label="Đóng"
            onClick={() => navigate("/portal")}
            className="ml-auto grid size-8 place-items-center rounded-full text-muted-foreground transition hover:bg-muted hover:text-foreground"
          >
            <X className="h-[18px] w-[18px]" aria-hidden />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-6 py-5 sm:px-8">
          <PanelBody me={me} />
        </div>
      </div>
    </div>
  );
}

function PanelBody({ me }: { me: PortalMe }): ReactNode {
  return (
    <Routes>
      {/* Owner-only (member vào thẳng URL → BE cũng 403 từ requireOwner). */}
      {me.user.is_owner === 1 && (
        <>
          <Route path="/invoices" element={<PortalInvoicesScreen />} />
          <Route path="/invoices/:id" element={<PortalInvoiceDetailScreen />} />
          <Route path="/plans" element={<PlansScreen />} />
          <Route path="/members" element={<MembersScreen />} />
        </>
      )}
      <Route path="/support" element={<SupportScreen />} />
      <Route path="/support/:id" element={<SupportDetailScreen />} />
      <Route path="/company" element={<CompanyScreen me={me} />} />
      <Route path="*" element={<Navigate to="/portal" replace />} />
    </Routes>
  );
}
