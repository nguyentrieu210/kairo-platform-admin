import { useEffect, useRef } from "react";
import { Routes, Route, Navigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, ApiError, SESSION_EXPIRED_EVENT, type SessionKind } from "@/lib/apiClient";
import type { PortalTenant, PortalUser } from "@/lib/types";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/DataStates";
import PortalLogin from "./PortalLogin";
import { PortalShell } from "./PortalShell";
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
    <PortalShell me={me}>
      <Routes>
        <Route path="/" element={<OverviewScreen me={me} />} />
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
    </PortalShell>
  );
}
