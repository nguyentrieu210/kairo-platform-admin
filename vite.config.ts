import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";
import { fileURLToPath, URL } from "node:url";

// KHÔNG selfDestroying cho app sẽ deploy (bug PWA install prompt). autoUpdate + injectRegister auto:
// SW mới chiếm quyền ngay khi F5, không cần PwaManager thủ công ở slice này.
export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: "autoUpdate",
      injectRegister: "auto",
      includeAssets: ["icon.svg", "favicon.svg"],
      manifest: {
        name: "Kairo Platform",
        short_name: "Kairo",
        description: "Hệ sinh thái phần mềm quản trị doanh nghiệp Việt: Kế toán TT99, Kho, Sản xuất, Bán hàng.",
        lang: "vi",
        dir: "ltr",
        start_url: "/",
        scope: "/",
        display: "standalone",
        orientation: "portrait",
        background_color: "#f5f7fb",
        theme_color: "#1B4DFF",
        icons: [
          { src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
          { src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "maskable" },
        ],
      },
      workbox: {
        skipWaiting: true,
        clientsClaim: true,
        cleanupOutdatedCaches: true,
        globPatterns: ["**/*.{js,css,html,svg,woff2}"],
        navigateFallback: "/index.html",
        navigateFallbackDenylist: [/^\/api\//],
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname.startsWith("/api/"),
            handler: "NetworkOnly",
          },
        ],
      },
      devOptions: { enabled: false },
    }),
  ],
  resolve: { alias: { "@": fileURLToPath(new URL("./src/frontend", import.meta.url)) } },
  build: { outDir: "dist/frontend" },
  // Dev: SPA (5173) proxy /api → Worker (wrangler dev 8792) để 1 origin khi phát triển.
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: { "/api": { target: "http://127.0.0.1:8792", changeOrigin: true } },
  },
});
