import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./e2e",
  testMatch: "identity.spec.ts",
  workers: 2,
  fullyParallel: true,
  use: {
    baseURL: "http://127.0.0.1:4174",
    launchOptions: { executablePath: process.env.SOLOHQ_CHROMIUM_PATH },
    reducedMotion: "reduce",
    locale: "en-US",
    timezoneId: "UTC",
  },
  projects: [390, 1440].flatMap((width) =>
    (["light", "dark"] as const).map((colorScheme) => ({
      name: `identity-${width}-${colorScheme}`,
      use: { viewport: { width, height: 900 }, colorScheme },
    })),
  ),
  webServer: [
    {
      command: "node e2e/identity-server.mjs",
      url: "http://127.0.0.1:4181/health",
      reuseExistingServer: false,
    },
    {
      command:
        "pnpm exec vite preview --outDir dist-identity --host 127.0.0.1 --port 4174",
      url: "http://127.0.0.1:4174",
      reuseExistingServer: false,
    },
  ],
  reporter: [
    ["list"],
    ["html", { open: "never", outputFolder: "playwright-report/identity" }],
  ],
});
