import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./e2e",
  testMatch: "final-fix.spec.ts",
  workers: 1,
  retries: 0,
  use: {
    baseURL: "http://127.0.0.1:4174",
    viewport: { width: 1440, height: 900 },
    locale: "en-US",
    timezoneId: "UTC",
    launchOptions: { executablePath: process.env.SOLOHQ_CHROMIUM_PATH },
  },
  webServer: [
    {
      command: "node e2e/core-server.mjs",
      url: "http://127.0.0.1:4181/health",
      reuseExistingServer: false,
    },
    {
      command:
        "pnpm exec vite preview --host 127.0.0.1 --port 4174",
      url: "http://127.0.0.1:4174",
      reuseExistingServer: false,
    },
  ],
  reporter: "list",
});
