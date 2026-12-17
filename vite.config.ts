import { defineConfig } from "vite";

export default defineConfig({
  server: { host: true },
  build: { target: "es2022", assetsDir: "bundle", chunkSizeWarningLimit: 4000 },
});
