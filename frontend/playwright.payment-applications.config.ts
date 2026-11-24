import { defineConfig } from "@playwright/test";
// Payment applications (subcontractor progress claims) against e2e/payment-applications-server.mjs,
// a local fixture API. VITE_API_BASE_URL is baked in at build time, so the suite gets its own outDir.
const API_PORT = Number(process.env.PA_SERVER_PORT ?? 4193);
const WEB_PORT = 4180;
export default defineConfig({
  testDir: "./e2e",
  testMatch: "payment-applications.spec.ts",
  workers: 1,
  fullyParallel: false,
  retries: 0,
  use: {
    baseURL: `http://127.0.0.1:${WEB_PORT}`,
    launchOptions: { executablePath: process.env.SOLOHQ_CHROMIUM_PATH },
    locale: "en-US",
    timezoneId: "UTC",
    reducedMotion: "reduce",
  },
  projects: [
    {
      name: "payment-applications-desktop",
      use: { viewport: { width: 1440, height: 1000 } },
    },
  ],
  webServer: [
    {
      command: "node e2e/payment-applications-server.mjs",
      env: { PA_SERVER_PORT: String(API_PORT) },
      url: `http://127.0.0.1:${API_PORT}/health`,
      reuseExistingServer: !process.env.CI,
    },
    {
      command: `pnpm exec vite build --outDir dist-payment-applications && pnpm exec vite preview --outDir dist-payment-applications --host 127.0.0.1 --port ${WEB_PORT}`,
      env: { VITE_API_BASE_URL: `http://127.0.0.1:${API_PORT}` },
      url: `http://127.0.0.1:${WEB_PORT}`,
      reuseExistingServer: !process.env.CI,
      timeout: 240_000,
    },
  ],
  reporter: [
    ["list"],
    ["html", { open: "never", outputFolder: "playwright-report/payment-applications" }],
  ],
});
