import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./e2e",
  testMatch: "billing.spec.ts",
  workers: 1,
  fullyParallel: false,
  retries: 0,
  use: {
    baseURL: "http://127.0.0.1:4176",
    launchOptions: { executablePath: process.env.SOLOHQ_CHROMIUM_PATH },
    locale: "en-US",
    timezoneId: "UTC",
    reducedMotion: "reduce",
  },
  projects: [
    {
      name: "billing-desktop",
      use: { viewport: { width: 1440, height: 1000 } },
    },
    {
      name: "billing-mobile-dark",
      use: { viewport: { width: 390, height: 900 }, colorScheme: "dark" },
    },
  ],
  webServer: [
    {
      command: "node e2e/billing-server.mjs",
      url: "http://127.0.0.1:4183/health",
      reuseExistingServer: false,
    },
    {
      command: "pnpm exec vite preview --host 127.0.0.1 --port 4176",
      url: "http://127.0.0.1:4176",
      reuseExistingServer: false,
    },
  ],
  reporter: [
    ["list"],
    ["html", { open: "never", outputFolder: "playwright-report/billing" }],
  ],
});
