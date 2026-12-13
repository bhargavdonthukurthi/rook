import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "stylesheet-recovery.spec.ts",
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:4174",
    launchOptions: { executablePath: process.env.SOLOHQ_CHROMIUM_PATH },
  },
  projects: [375, 1280].map((width) => ({
    name: String(width),
    use: { viewport: { width, height: 900 } },
  })),
  webServer: {
    command: "pnpm preview --bypass-lock --host 127.0.0.1 --port 4174",
    url: "http://127.0.0.1:4174",
    reuseExistingServer: false,
  },
  reporter: "list",
});
