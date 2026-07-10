import { useEffect, useRef } from "react";
import { Routes, Route, Navigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, ApiError, SESSION_EXPIRED_EVENT, type SessionKind } from "@/lib/apiClient";
import type { AdminUser } from "@/lib/types";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/DataStates";
import LoginScreen from "./LoginScreen";
import { AdminShell } from "./AdminShell";
import DashboardScreen from "./screens/DashboardScreen";
import TenantsScreen from "./screens/TenantsScreen";
import TenantDetailScreen from "./screens/TenantDetailScreen";
import InvoicesScreen from "./screens/InvoicesScreen";
import PaymentsScreen from "./screens/PaymentsScreen";
import SubscriptionsScreen from "./screens/SubscriptionsScreen";
import CatalogScreen from "./screens/CatalogScreen";
import JobsScreen from "./screens/JobsScreen";
import DunningScreen from "./screens/DunningScreen";
import TicketsScreen from "./screens/TicketsScreen";
import TicketDetailScreen from "./screens/TicketDetailScreen";
import AuditScreen from "./screens/AuditScreen";
import OpsScreen from "./screens/OpsScreen";
import SignupsScreen from "./screens/SignupsScreen";

export const ADMIN_ME_KEY = ["admin", "me"] as const;

/** PlatformAdmin: chưa đăng nhập (me 401) → Login; có phiên → shell sidebar + 12 màn. */
export default function AdminApp() {
  const queryClient = useQueryClient();
  const meQuery = useQuery({
    queryKey: ADMIN_ME_KEY,
    queryFn: () => api.get<{ user: AdminUser }>("/admin/auth/me"),
    retry: false,
    staleTime: 5 * 60_000,
  });
  const user = meQuery.data?.user;
  const hadUser = useRef(false);
  useEffect(() => {
    if (user) hadUser.current = true;
  }, [user]);

  // Phiên hết hạn giữa chừng: toast RÕ LÝ DO trước khi về màn login (RULES).
  useEffect(() => {
    const onExpired = (e: Event) => {
      const kind = (e as CustomEvent<{ kind: SessionKind }>).detail?.kind;
      if (kind !== "admin") return;
      // Chỉ xử lý khi ĐÃ có phiên. Khách vãng lai me 401 mà cũng reset thì
      // resetQueries refetch me → 401 → event → reset… lặp vô hạn, kẹt skeleton.
      if (!hadUser.current) return;
      hadUser.current = false;
      toast.error("Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.");
      queryClient.removeQueries({ queryKey: ["admin"] });
      void queryClient.resetQueries({ queryKey: ADMIN_ME_KEY });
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

  if (!user) {
    const err = meQuery.error as ApiError | null;
    // 401 = chưa đăng nhập (bình thường) → Login; lỗi khác (mạng/500) → báo + thử lại.
    if (err && err.code !== "UNAUTHENTICATED" && err.status !== 401) {
      return (
        <div className="flex min-h-dvh items-center justify-center bg-background p-6">
          <EmptyState kind="error" title="Không kết nối được máy chủ" description={err.message} onRetry={() => void meQuery.refetch()} className="w-full max-w-md" />
        </div>
      );
    }
    return <LoginScreen onLoggedIn={() => void queryClient.invalidateQueries({ queryKey: ADMIN_ME_KEY })} />;
  }

  return (
    <AdminShell user={user}>
      <Routes>
        <Route path="/" element={<DashboardScreen user={user} />} />
        <Route path="/dang-ky-moi" element={<SignupsScreen user={user} />} />
        <Route path="/khach-hang" element={<TenantsScreen user={user} />} />
        <Route path="/khach-hang/:id" element={<TenantDetailScreen user={user} />} />
        <Route path="/hoa-don" element={<InvoicesScreen user={user} />} />
        <Route path="/thanh-toan" element={<PaymentsScreen user={user} />} />
        <Route path="/thue-bao" element={<SubscriptionsScreen user={user} />} />
        <Route path="/goi-gia" element={<CatalogScreen user={user} />} />
        <Route path="/jobs" element={<JobsScreen user={user} />} />
        <Route path="/nhac-no" element={<DunningScreen user={user} />} />
        <Route path="/ho-tro" element={<TicketsScreen user={user} />} />
        <Route path="/ho-tro/:id" element={<TicketDetailScreen user={user} />} />
        <Route path="/nhat-ky" element={<AuditScreen />} />
        <Route path="/van-hanh" element={<OpsScreen user={user} />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AdminShell>
  );
}
