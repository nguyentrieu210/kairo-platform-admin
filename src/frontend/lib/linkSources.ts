/** Nguồn dữ liệu cho SearchSelect (Link field) — gọi API thật, nhãn "Tên (mã)". */
import { api } from "./apiClient";
import type { Paged, Tenant } from "./types";
import type { SearchOption } from "@/components/SearchSelect";
import { statusMeta, TENANT_STATUS } from "./labels";

export async function searchTenants(q: string): Promise<SearchOption[]> {
  const res = await api.get<Paged<Tenant>>("/admin/tenants", { q: q || undefined, limit: 10 });
  return res.items.map((t) => ({
    value: t.id,
    label: `${t.name} (${t.code})`,
    hint: statusMeta(TENANT_STATUS, t.status).label,
  }));
}
