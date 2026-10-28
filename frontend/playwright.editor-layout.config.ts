import { defineConfig } from "@playwright/test";
const node = process.execPath;
export default defineConfig({
  testDir: "./e2e",
  testMatch: "editor-layout.spec.ts",
  workers: 1,
  retries: 0,
  use: {
    baseURL: "http://127.0.0.1:4176",
    launchOptions: { executablePath: "/usr/bin/google-chrome" },
    locale: "en-US",
    timezoneId: "UTC",
    reducedMotion: "reduce",
  },
  projects: [
    { name: "desktop", use: { viewport: { width: 1440, height: 1000 } } },
    { name: "wide", use: { viewport: { width: 1920, height: 1080 } } },
    {
      name: "mobile",
      use: {
        viewport: { width: 390, height: 900 },
        colorScheme: "dark",
        hasTouch: true,
      },
    },
  ],
  webServer: [
    {
      command: `${node} e2e/documents-server.mjs`,
      url: "http://127.0.0.1:4183/health",
      reuseExistingServer: false,
    },
    {
      command: `${node} node_modules/vite/bin/vite.js --host 127.0.0.1 --port 4176 --strictPort`,
      url: "http://127.0.0.1:4176",
      reuseExistingServer: false,
      env: { VITE_API_BASE_URL: "http://127.0.0.1:4183/api/v1" },
    },
  ],
  reporter: [["list"]],
  outputDir: "test-results/editor-layout",
});
