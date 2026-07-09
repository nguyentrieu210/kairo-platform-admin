import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/apiClient";
import { useAuthStore } from "@/stores/auth";
import { useCompanyStore, type Company } from "@/stores/company";

/**
 * Nạp danh sách công ty user được gán (GET /api/companies) khi đã đăng nhập,
 * đồng bộ vào companyStore và tự chọn công ty hiện hành (nếu chưa chọn).
 * Đặt trong AppShell (chỉ chạy sau khi có user).
 */
export function useCompanies() {
  const token = useAuthStore((s) => s.token);
  const setCompanies = useCompanyStore((s) => s.setCompanies);

  const query = useQuery({
    queryKey: ["companies"],
    queryFn: () => api.get<{ items: Company[] }>("/companies"),
    enabled: !!token,
    staleTime: 5 * 60_000,
  });

  useEffect(() => {
    if (query.data?.items) setCompanies(query.data.items);
  }, [query.data, setCompanies]);

  return query;
}
