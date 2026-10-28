import { defineConfig } from "@playwright/test";
const node = process.execPath;
export default defineConfig({
  testDir: "./e2e",
  testMatch: "settings-redesign.spec.ts",
  workers: 1,
  retries: 0,
  use: {
    baseURL: "http://127.0.0.1:4188",
    launchOptions: { executablePath: "/usr/bin/google-chrome" },
    locale: "en-US",
    timezoneId: "UTC",
    reducedMotion: "reduce",
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "settings-desktop",
      use: { viewport: { width: 1440, height: 1000 }, colorScheme: "light" },
    },
    {
      name: "settings-desktop-dark",
      use: { viewport: { width: 1440, height: 1000 }, colorScheme: "dark" },
    },
    {
      name: "settings-compact",
      use: { viewport: { width: 720, height: 600 }, deviceScaleFactor: 2 },
    },
    {
      name: "settings-mobile-dark",
      use: {
        viewport: { width: 390, height: 900 },
        colorScheme: "dark",
        hasTouch: true,
      },
    },
  ],
  webServer: [
    {
      command: `${node} e2e/integration-server.mjs`,
      url: "http://127.0.0.1:4182/health",
      reuseExistingServer: false,
    },
    {
      command: `${node} node_modules/vite/bin/vite.js --host 127.0.0.1 --port 4188 --strictPort`,
      url: "http://127.0.0.1:4188",
      reuseExistingServer: false,
      env: { VITE_API_BASE_URL: "http://127.0.0.1:4182" },
    },
  ],
  reporter: [["list"]],
  outputDir: "test-results/settings-redesign",
});
