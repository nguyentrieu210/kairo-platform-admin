/// <reference types="vite/client" />

// Import CSS side-effect (Vite xử lý lúc build; TS chỉ cần biết module tồn tại).
declare module "*.css";
