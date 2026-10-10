import { test, expect } from "@playwright/test";
test("module toggle and direct URLs block shadow-success workflows; shared dates retain calendar and UTC instant semantics", async ({
  page,
}) => {
  let modules = ["clients", "projects", "invoices", "dashboard", "team"];
  let featureReads = 0;
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") console.log(message.text());
  });
  page.on("requestfailed", (request) =>
    console.log(
      `${request.method()} ${request.url()} ${request.failure()?.errorText}`,
    ),
  );
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (request) => {
    if (
      /\/organizations\/21\/(clients|projects)(?:\?|\/|$)/.test(request.url())
    )
      featureReads++;
  });
  await page.route("**/api/v1/organizations/21/modules", async (route) => {
    console.log(`${route.request().method()} modules received`);
    if (route.request().method() === "PUT")
      modules = route.request().postDataJSON().enabled_modules;
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(modules),
    });
    console.log(`${route.request().method()} modules fulfilled`);
  });
  await page.route("**/api/v1/organizations/21/api-keys", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify([
        {
          id: 2,
          name: "Dates",
          key_prefix: "rook_",
          scopes: ["clients:read"],
          expires_at: "2026-10-10 00:30:00",
          last_used_at: null,
        },
      ]),
    });
  });
  await page.goto("/login");
  await page.getByLabel("Email or username").fill("owner");
  await page.getByLabel(/^Password/).fill("password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: "Open Alpha Workspace" }).click();
  await page.goto("/org/21/clients/4");
  await expect(page.locator('time[datetime="2026-10-10"]').first()).toHaveText(
    "Oct 10, 2026",
  );
  await page.goto("/org/21/projects/5");
  await expect(page.locator('time[datetime="2026-10-10"]').first()).toHaveText(
    "Oct 10, 2026",
  );
  await expect(
    page.getByText("Target: Not set", { exact: false }),
  ).toBeVisible();
  await page.goto("/org/21/settings/api");
  await expect(
    page.locator('time[datetime="2026-10-10T00:30:00Z"]'),
  ).toContainText("Oct 9, 2026");
  await expect(page.getByText("Never used", { exact: true })).toBeVisible();
  for (const module of ["clients", "projects"]) {
    await page.goto("/org/21/settings/modules");
    await page
      .getByRole("checkbox", {
        name: module === "clients" ? "Clients" : "Projects",
        exact: true,
      })
      .click();
    await expect(
      page.getByText("Modules updated.", { exact: true }),
    ).toBeVisible();
    const reads = featureReads;
    for (const path of [
      `/org/21/${module}`,
      `/org/21/${module}/${module === "clients" ? 4 : 5}`,
    ]) {
      await page.goto(path);
      await expect(
        page.getByRole("heading", { name: "Page unavailable" }),
      ).toBeVisible();
      expect(featureReads).toBe(reads);
      await expect(
        page.getByRole("button", {
          name: /Add client|Create project|Edit client|Edit project/,
        }),
      ).toHaveCount(0);
    }
    await page.goto("/org/21/settings/modules");
    await page
      .getByRole("checkbox", {
        name: module === "clients" ? "Clients" : "Projects",
        exact: true,
      })
      .click();
    await expect(
      page.getByText("Modules updated.", { exact: true }),
    ).toBeVisible();
    await page.goto(`/org/21/${module}`);
    await expect(
      page.getByRole("link", {
        name: module === "clients" ? "Short Client" : "Site",
        exact: true,
      }),
    ).toBeVisible();
  }
  expect(errors).toEqual([]);
});
