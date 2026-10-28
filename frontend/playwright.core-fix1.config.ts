import base from "./playwright.core.config";
export default {
  ...base,
  testMatch: "core-fix1.spec.ts",
  use: { ...base.use, timezoneId: "America/Los_Angeles" },
  reporter: [
    ["list"],
    ["html", { open: "never", outputFolder: "playwright-report/core-fix1" }],
  ],
};
