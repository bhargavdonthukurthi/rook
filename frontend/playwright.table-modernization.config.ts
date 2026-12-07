import { defineConfig } from "@playwright/test";

// Run against a separate build so the developer's Vite session is untouched.
const node = process.env.SOLOHQ_NODE_PATH ?? process.execPath;
export default defineConfig({
  testDir: "./e2e",
  testMatch: ["table-modernization.spec.ts", "table-wrapping.spec.ts"],
  workers: 1,
  retries: 0,
  use: {
    baseURL: "http://127.0.0.1:4176",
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
    { name: "table-desktop", use: { viewport: { width: 1440, height: 1000 } } },
    {
      name: "table-mobile-dark",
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
      command: `${node} node_modules/vite/bin/vite.js build --outDir /tmp/solohq-table-build && ${node} node_modules/vite/bin/vite.js preview --outDir /tmp/solohq-table-build --host 127.0.0.1 --port 4176 --strictPort`,
      env: { VITE_API_BASE_URL: "http://127.0.0.1:4183" },
      url: "http://127.0.0.1:4176",
      reuseExistingServer: false,
    },
  ],
  reporter: [
    ["list"],
    [
      "html",
      { open: "never", outputFolder: "playwright-report/table-modernization" },
    ],
  ],
  outputDir: "test-results/table-modernization",
});
