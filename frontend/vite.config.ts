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
  build: {
    rolldownOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return;
          if (
            id.includes("/react/") ||
            id.includes("/react-dom/") ||
            id.includes("/react-router")
          )
            return "vendor-react";
          if (id.includes("/@tanstack/")) return "vendor-query";
          if (id.includes("/@radix-ui/") || id.includes("/radix-ui/"))
            return "vendor-radix";
          if (id.includes("/@tiptap/") || id.includes("/prosemirror"))
            return "vendor-editor";
          if (id.includes("/pdf-lib/") || id.includes("/@pdf-lib/"))
            return "vendor-pdf";
          if (id.includes("/lucide-react/")) return "vendor-icons";
        },
      },
    },
  },
  test: {
    environment: "jsdom",
    // CI runners have 2 cores: 4 workers starve timing-sensitive tests (cross-tab session lock, dropdowns).
    maxWorkers: process.env.CI ? 2 : 4,
    testTimeout: 30000,
    setupFiles: "./src/test/setup.ts",
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
