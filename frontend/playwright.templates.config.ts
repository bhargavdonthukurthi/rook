import { defineConfig } from "@playwright/test";
// The document template gallery and editor (e2e/templates-*.spec.ts) against e2e/retail-server.mjs, the local fixture API,
// which keeps the template library in memory (document-templates routes, the quotes module on). The app is built for that
// API (VITE_API_BASE_URL is baked in at build time), so it gets its own outDir. Ports differ from the retail config so both
// can run on one machine.
const API_PORT = Number(process.env.TEMPLATES_SERVER_PORT ?? 4193);
const WEB_PORT = 4180;
export default defineConfig({
  testDir: "./e2e",
  testMatch: ["templates-*.spec.ts", "letters-compose.spec.ts"],
  workers: 1,
  fullyParallel: false,
  // These specs were written without being able to run a browser; one retry keeps a first-run timing slip from hiding the rest.
  retries: 1,
  use: {
    baseURL: `http://127.0.0.1:${WEB_PORT}`,
    launchOptions: { executablePath: process.env.SOLOHQ_CHROMIUM_PATH },
    locale: "en-US",
    timezoneId: "UTC",
    reducedMotion: "reduce",
    acceptDownloads: true,
  },
  projects: [
    {
      name: "templates-desktop",
      testIgnore: "templates-mobile.spec.ts",
      use: { viewport: { width: 1440, height: 1000 } },
    },
    {
      name: "templates-mobile",
      testMatch: "templates-mobile.spec.ts",
      use: { viewport: { width: 375, height: 812 } },
    },
  ],
  webServer: [
    {
      command: "node e2e/retail-server.mjs",
      env: {
        RETAIL_SERVER_PORT: String(API_PORT),
        RETAIL_DOCUMENT_MODULES: "1",
        RETAIL_LETTER_MODULES: "1",
      },
      url: `http://127.0.0.1:${API_PORT}/health`,
      reuseExistingServer: !process.env.CI,
    },
    {
      command: `pnpm exec vite build --outDir dist-templates && pnpm exec vite preview --bypass-lock --outDir dist-templates --host 127.0.0.1 --port ${WEB_PORT}`,
      env: { VITE_API_BASE_URL: `http://127.0.0.1:${API_PORT}` },
      url: `http://127.0.0.1:${WEB_PORT}`,
      reuseExistingServer: !process.env.CI,
      timeout: 240_000,
    },
  ],
  reporter: [
    ["list"],
    ["html", { open: "never", outputFolder: "playwright-report/templates" }],
  ],
});
