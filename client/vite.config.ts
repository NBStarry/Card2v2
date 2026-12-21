import { resolve } from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  root: resolve(__dirname),
  server: {
    host: true,
    port: 5173,
    proxy: {
      "/ws": {
        target: "ws://127.0.0.1:3000",
        ws: true,
      },
      "/health": {
        target: "http://127.0.0.1:3000",
      },
      "/api": {
        target: "http://127.0.0.1:3000",
      },
    },
  },
  build: {
    outDir: resolve(__dirname, "../dist/client"),
    emptyOutDir: true,
    sourcemap: false,
  },
});
