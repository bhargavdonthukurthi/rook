import { defineConfig } from "vite";
export default defineConfig({
  build: {
    outDir: "dist-engines",
    rolldownOptions: { input: "e2e/fixtures/engines.html" },
  },
  worker: { format: "es" },
});
