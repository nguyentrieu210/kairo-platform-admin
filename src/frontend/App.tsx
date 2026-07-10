import { Navigate, Routes, Route } from "react-router-dom";
import AdminApp from "@/admin/AdminApp";
import PortalApp from "@/portal/PortalApp";
import LandingScreen from "@/landing/LandingScreen";

/** Domain marketing Kairo: vào bằng host này thì TOÀN BỘ site = landing bán hàng. */
const MARKETING_HOSTS = new Set(["kairo.vn", "www.kairo.vn"]);
/** Host cổng khách (hub): vào gốc "/" đưa thẳng về /portal — assets serve trước worker
 *  nên redirect phải nằm ở FE (worker không thấy request "/"). */
const PORTAL_HOSTS = new Set(["id.kairo.vn", "id.gpcds.site"]);

/**
 * 1 SPA — 3 mặt: PlatformAdmin (desktop-first, path /), Customer Portal (mobile-first,
 * /portal) và Landing bán hàng công khai (host kairo.vn, hoặc path /landing · /dang-ky).
 */
export default function App() {
  if (MARKETING_HOSTS.has(window.location.hostname)) return <LandingScreen />;
  const isPortalHost = PORTAL_HOSTS.has(window.location.hostname);
  return (
    <Routes>
      {isPortalHost && <Route path="/" element={<Navigate to="/portal" replace />} />}
      <Route path="/landing" element={<LandingScreen />} />
      <Route path="/dang-ky" element={<LandingScreen />} />
      <Route path="/portal/*" element={<PortalApp />} />
      <Route path="/*" element={<AdminApp />} />
    </Routes>
  );
}
