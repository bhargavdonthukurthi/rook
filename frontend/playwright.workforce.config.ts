import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./e2e",
  testMatch: "workforce.spec.ts",
  workers: 1,
  fullyParallel: false,
  retries: 0,
  use: {
    baseURL: "http://127.0.0.1:4177",
    launchOptions: { executablePath: process.env.SOLOHQ_CHROMIUM_PATH },
    locale: "en-US",
    timezoneId: "UTC",
    reducedMotion: "reduce",
  },
  projects: [
    {
      name: "workforce-desktop",
      use: { viewport: { width: 1440, height: 1000 } },
    },
    {
      name: "workforce-mobile-dark",
      use: { viewport: { width: 390, height: 900 }, colorScheme: "dark" },
    },
  ],
  webServer: [
    {
      command: "node e2e/workforce-server.mjs",
      url: "http://127.0.0.1:4184/health",
      reuseExistingServer: false,
    },
    {
      command: "pnpm exec vite preview --host 127.0.0.1 --port 4177",
      url: "http://127.0.0.1:4177",
      reuseExistingServer: false,
    },
  ],
  reporter: [
    ["list"],
    ["html", { open: "never", outputFolder: "playwright-report/workforce" }],
  ],
  outputDir:
    "../.superpowers/sdd/2026-10-10-solohq-react-migration/artifacts/task7/browser-output",
});
