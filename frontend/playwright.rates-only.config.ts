import { defineConfig } from "@playwright/test";
import settings from "./playwright.settings-redesign.config";
export default defineConfig({
  ...settings,
  testMatch: "rates-only.spec.ts",
  projects: [settings.projects![0]!],
  outputDir: "test-results/rates-only",
});
