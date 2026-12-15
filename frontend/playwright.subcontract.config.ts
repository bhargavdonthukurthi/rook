import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "subcontract-flow.spec.ts",
  workers: 1,
  fullyParallel: false,
  retries: 0,
  use: {
    baseURL: "http://127.0.0.1:4179",
    locale: "en-US",
    timezoneId: "UTC",
    reducedMotion: "reduce",
  },
  projects: [
    {
      name: "subcontract-1280",
      use: { viewport: { width: 1280, height: 900 } },
    },
    {
      name: "subcontract-375",
      use: { viewport: { width: 375, height: 812 } },
    },
  ],
  webServer: [
    {
      command: "node e2e/subcontract-server.mjs",
      url: "http://127.0.0.1:4189/health",
      reuseExistingServer: false,
    },
    {
      command:
        "VITE_API_BASE_URL=http://127.0.0.1:4189 pnpm exec vite build --outDir dist-subcontract && pnpm exec vite preview --bypass-lock --outDir dist-subcontract --host 127.0.0.1 --port 4179",
      url: "http://127.0.0.1:4179",
      reuseExistingServer: false,
    },
  ],
  reporter: [
    ["list"],
    ["html", { open: "never", outputFolder: "playwright-report/subcontract" }],
  ],
});
