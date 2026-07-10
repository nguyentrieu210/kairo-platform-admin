import { Routes, Route } from "react-router-dom";
import AdminApp from "@/admin/AdminApp";
import PortalApp from "@/portal/PortalApp";
import LandingScreen from "@/landing/LandingScreen";

/**
 * 1 SPA — 3 mặt: PlatformAdmin (desktop-first, path /), Customer Portal (mobile-first,
 * /portal) và Landing bán hàng công khai (/landing, alias /dang-ky — đăng ký thật).
 */
export default function App() {
  return (
    <Routes>
      <Route path="/landing" element={<LandingScreen />} />
      <Route path="/dang-ky" element={<LandingScreen />} />
      <Route path="/portal/*" element={<PortalApp />} />
      <Route path="/*" element={<AdminApp />} />
    </Routes>
  );
}
