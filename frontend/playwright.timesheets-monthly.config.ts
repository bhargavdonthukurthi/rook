import { defineConfig } from "@playwright/test";
const node = process.env.SOLOHQ_NODE_PATH ?? process.execPath;
export default defineConfig({
  testDir: "./e2e",
  testMatch: "timesheets-monthly.spec.ts",
  workers: 1,
  retries: 0,
  use: {
    baseURL: "http://127.0.0.1:4190",
    launchOptions: {
      executablePath:
        process.env.SOLOHQ_CHROMIUM_PATH ?? "/usr/bin/google-chrome",
    },
    locale: "en-US",
    timezoneId: "UTC",
    reducedMotion: "reduce",
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "monthly-desktop",
      use: { viewport: { width: 1440, height: 1000 }, colorScheme: "light" },
    },
    {
      name: "monthly-mobile-dark",
      use: {
        viewport: { width: 390, height: 900 },
        colorScheme: "dark",
        hasTouch: true,
      },
    },
  ],
  webServer: [
    {
      command: `${node} e2e/timesheets-monthly-server.mjs`,
      url: "http://127.0.0.1:4191/health",
      reuseExistingServer: false,
    },
    {
      command: `VITE_API_BASE_URL=http://127.0.0.1:4191 ${node} node_modules/vite/bin/vite.js --host 127.0.0.1 --port 4190 --strictPort`,
      url: "http://127.0.0.1:4190",
      reuseExistingServer: false,
    },
  ],
  reporter: [
    ["list"],
    [
      "html",
      { open: "never", outputFolder: "playwright-report/timesheets-monthly" },
    ],
  ],
  outputDir: "test-results/timesheets-monthly",
});
