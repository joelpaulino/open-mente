import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In dev, the gateway runs separately on 18790 (`pnpm dev` at the repo root starts both).
export default defineConfig({
  plugins: [react()],
  // Two pages: the app, and the page a phone opens to answer a lesson's questions (served to the phone by the gateway).
  build: { rollupOptions: { input: { main: "index.html", phone: "phone.html" } } },
  server: {
    port: 5173,
    strictPort: true,
    proxy: { "/api": "http://127.0.0.1:18790" },
  },
});
