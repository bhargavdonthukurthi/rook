import { defineConfig } from "@playwright/test";
// The retail screens (price book, customer accounts, sales, inventory, goods held) against e2e/retail-server.mjs, a local
// fixture API. The app is built for that API (VITE_API_BASE_URL is baked in at build time), so it gets its own outDir.
const API_PORT = Number(process.env.RETAIL_SERVER_PORT ?? 4192);
const WEB_PORT = 4179;
export default defineConfig({
  testDir: "./e2e",
  testMatch: "retail-*.spec.ts",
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
      name: "retail-desktop",
      use: { viewport: { width: 1440, height: 1000 } },
    },
  ],
  webServer: [
    {
      command: "node e2e/retail-server.mjs",
      env: { RETAIL_SERVER_PORT: String(API_PORT) },
      url: `http://127.0.0.1:${API_PORT}/health`,
      reuseExistingServer: !process.env.CI,
    },
    {
      command: `pnpm exec vite build --outDir dist-retail && pnpm exec vite preview --bypass-lock --outDir dist-retail --host 127.0.0.1 --port ${WEB_PORT}`,
      env: { VITE_API_BASE_URL: `http://127.0.0.1:${API_PORT}` },
      url: `http://127.0.0.1:${WEB_PORT}`,
      reuseExistingServer: !process.env.CI,
      timeout: 240_000,
    },
  ],
  reporter: [
    ["list"],
    ["html", { open: "never", outputFolder: "playwright-report/retail" }],
  ],
});
