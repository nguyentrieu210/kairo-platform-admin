import { Routes, Route } from "react-router-dom";
import AdminApp from "@/admin/AdminApp";
import PortalApp from "@/portal/PortalApp";

/**
 * 1 SPA — 2 mặt: PlatformAdmin (desktop-first, path /) và Customer Portal
 * (mobile-first, path /portal). Phân nhánh lớn ngay tại gốc router.
 */
export default function App() {
  return (
    <Routes>
      <Route path="/portal/*" element={<PortalApp />} />
      <Route path="/*" element={<AdminApp />} />
    </Routes>
  );
}
