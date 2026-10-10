import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./e2e",
  testMatch: "engines.spec.ts",
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:4175",
    launchOptions: { executablePath: process.env.SOLOHQ_CHROMIUM_PATH },
  },
  webServer: {
    command:
      "pnpm exec vite preview --outDir dist-engines --host 127.0.0.1 --port 4175",
    url: "http://127.0.0.1:4175/e2e/fixtures/engines.html",
    reuseExistingServer: false,
  },
  reporter: "list",
});
