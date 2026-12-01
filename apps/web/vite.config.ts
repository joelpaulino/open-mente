import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In dev, the gateway runs separately on 18790 (`pnpm dev` at the repo root starts both).
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: { "/api": "http://127.0.0.1:18790" },
  },
});
