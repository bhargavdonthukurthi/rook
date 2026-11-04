import { defineConfig } from "@playwright/test";

const node = process.env.SOLOHQ_NODE_PATH ?? process.execPath;
export default defineConfig({
  testDir: "./e2e",
  testMatch: "profile-modernization.spec.ts",
  workers: 1,
  retries: 0,
  use: {
    baseURL: "http://127.0.0.1:4188",
    launchOptions: {
      executablePath:
        process.env.SOLOHQ_CHROMIUM_PATH ?? "/usr/bin/google-chrome",
    },
    locale: "en-US",
    timezoneId: "UTC",
    reducedMotion: "reduce",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "profile-desktop",
      use: { viewport: { width: 1440, height: 1000 }, colorScheme: "light" },
    },
    {
      name: "profile-mobile-dark",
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
      command:
        process.env.SOLOHQ_PROFILE_DEV === "1"
          ? `VITE_API_BASE_URL=http://127.0.0.1:4182 ${node} node_modules/vite/bin/vite.js --host 127.0.0.1 --port 4188 --strictPort`
          : `${node} node_modules/vite/bin/vite.js preview --outDir /tmp/solohq-profile-build --host 127.0.0.1 --port 4188 --strictPort`,
      url: "http://127.0.0.1:4188",
      reuseExistingServer: false,
    },
  ],
  reporter: [
    ["list"],
    [
      "html",
      {
        open: "never",
        outputFolder: "playwright-report/profile-modernization",
      },
    ],
  ],
  outputDir: "test-results/profile-modernization",
});
