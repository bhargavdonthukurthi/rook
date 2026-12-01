import path from "node:path";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
  server: { port: 3000, strictPort: true },
  test: {
    environment: "jsdom",
    // CI runners have 2 cores: 4 workers starve timing-sensitive tests (cross-tab session lock, dropdowns).
    maxWorkers: process.env.CI ? 2 : 4,
    testTimeout: 30000,
    setupFiles: "./src/test/setup.ts",
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
