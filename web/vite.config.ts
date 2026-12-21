import { defineConfig } from "vite";

// `npm run dev` proxies the API to a locally running `uvicorn backend.app:app`.
export default defineConfig({
  // relative asset URLs: the app is also served below a path prefix (http://caudi/cad/)
  base: "./",
  server: {
    port: 5173,
    proxy: { "/api": "http://127.0.0.1:8000" },
  },
  build: { outDir: "dist", chunkSizeWarningLimit: 1200 },
  test: { environment: "node", include: ["src/**/*.test.ts"] },
});
