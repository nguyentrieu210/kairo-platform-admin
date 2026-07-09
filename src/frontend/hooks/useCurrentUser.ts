import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/apiClient";
import { useAuthStore, type SessionUser, type ResourcePerm } from "@/stores/auth";

type MeResponse = { user: SessionUser; perms: ResourcePerm[] };

/**
 * Nạp /api/auth/me khi có token nhưng chưa có user (vd sau F5), đồng bộ vào store.
 * Gọi 1 lần ở App root. Trả { user, ready }.
 */
export function useCurrentUser() {
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);
  const ready = useAuthStore((s) => s.ready);
  const setAuth = useAuthStore((s) => s.setAuth);
  const setReady = useAuthStore((s) => s.setReady);
  const logout = useAuthStore((s) => s.logout);

  const query = useQuery({
    queryKey: ["auth", "me"],
    queryFn: () => api.get<MeResponse>("/auth/me"),
    enabled: !!token && !user,
    retry: false,
    staleTime: 5 * 60_000,
  });

  useEffect(() => {
    if (!token) {
      if (!ready) setReady(true); // không token → hiển thị màn đăng nhập ngay
      return;
    }
    if (query.data?.user) setAuth(query.data.user, query.data.perms ?? []);
    else if (query.isError) logout(); // token hỏng/hết hạn → về đăng nhập
  }, [token, ready, query.data, query.isError, setAuth, setReady, logout]);

  return { user, ready, loading: query.isLoading };
}
