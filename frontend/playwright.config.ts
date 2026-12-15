import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./e2e",
  testMatch: "foundation.spec.ts",
  fullyParallel: true,
  workers: 2,
  use: {
    baseURL: "http://127.0.0.1:4173",
    launchOptions: { executablePath: process.env.SOLOHQ_CHROMIUM_PATH },
    reducedMotion: "reduce",
    locale: "en-US",
    timezoneId: "UTC",
  },
  projects: [320, 390, 768, 1440].flatMap((width) =>
    (["light", "dark"] as const).map((colorScheme) => ({
      name: `${width}-${colorScheme}`,
      use: { viewport: { width, height: 900 }, colorScheme },
    })),
  ),
  webServer: [
    {
      command:
        "VITE_API_BASE_URL= pnpm exec vite build --outDir dist-foundation && pnpm exec vite preview --bypass-lock --outDir dist-foundation --host 127.0.0.1 --port 4173",
      url: "http://127.0.0.1:4173",
      reuseExistingServer: false,
    },
    {
      command:
        "sh -c '[ -d storybook-static ] || pnpm build-storybook' && pnpm exec vite preview --bypass-lock --outDir storybook-static --host 127.0.0.1 --port 6006",
      url: "http://127.0.0.1:6006",
      reuseExistingServer: !process.env.CI,
    },
  ],
  reporter: [["list"], ["html", { open: "never" }]],
});
