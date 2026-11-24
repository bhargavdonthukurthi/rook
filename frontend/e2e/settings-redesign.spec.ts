import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { chooseOption } from "./fixtures/select";

const sections = [
  ["profile", "Organization Profile"],
  ["branding", "Branding & Assets"],
  ["general", "General Preferences"],
  ["modules", "Modules & Features"],
  ["taxes", "Taxes & VAT"],
  ["security", "Security & Access"],
  ["notifications", "Notifications"],
  ["api", "Integrations & API"],
  ["data", "Data & Export"],
] as const;

test("all settings sections fit, scroll normally and retain their accessible controls", async ({
  page,
}, info) => {
  test.setTimeout(180000);
  const errors: string[] = [];
  const writes: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    if (
      ["POST", "PUT", "DELETE"].includes(r.method()) &&
      !r.url().includes("/auth/")
    )
      writes.push(r.url());
  });
  // Local read-only fixture additions; never included in production source.
  await page.route("**/organizations/21/api-keys**", (route) =>
    route.fulfill({ json: [] }),
  );
  await page.route("**/organizations/21/events**", (route) =>
    route.fulfill({ json: [] }),
  );
  await page.route("**/organizations/21/notification-drafts**", (route) =>
    route.fulfill({ json: [] }),
  );
  await page.goto("/org/21/settings/profile");
  await page.getByLabel("Email or username").fill("owner");
  await page.getByLabel(/^Password/).fill("password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  const mobile =
    info.project.name.includes("mobile") ||
    info.project.name.includes("compact");
  for (const [id, title] of sections) {
    if (mobile)
      await chooseOption(
        page.getByLabel("Settings section", { exact: true }),
        title,
      );
    else
      await page
        .getByRole("navigation", { name: "Settings sections", exact: true })
        .getByRole("link", { name: title, exact: true })
        .click();
    await expect(
      page.getByRole("heading", { name: title, level: 1, exact: true }),
    ).toBeVisible();
    await expect(page.locator(".settings-content")).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const geometry = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - innerWidth,
      headerPosition: getComputedStyle(document.querySelector(".app-header")!)
        .position,
      footers: [...document.querySelectorAll(".settings-form-actions")].map(
        (el) => getComputedStyle(el).position,
      ),
      nestedCards: document.querySelectorAll(".settings-content .rounded-2xl")
        .length,
    }));
    expect(geometry.overflow, `${id} overflow`).toBeLessThanOrEqual(1);
    // The global header is pinned (design standard §4.7 sticky header).
    expect(geometry.headerPosition).toBe("sticky");
    expect(geometry.footers.every((position) => position === "static")).toBe(
      true,
    );
    expect(geometry.nestedCards).toBe(0);
    if (id === "profile") {
      await page.evaluate(() => window.scrollTo(0, 450));
      // The pinned header stays at the top of the viewport while content scrolls.
      await expect
        .poll(async () => (await page.locator(".app-header").boundingBox())!.y)
        .toBeLessThanOrEqual(0.5);
      const save = page.getByRole("button", {
        name: "Save changes",
        exact: true,
      });
      await save.scrollIntoViewIfNeeded();
      await expect(save).toBeVisible();
      const formOrder = await page.evaluate(() => {
        const actions = document.querySelector(".settings-form-actions")!;
        const fieldset = document.querySelector(
          ".organization-profile > fieldset",
        )!;
        return (
          fieldset.getBoundingClientRect().bottom <=
          actions.getBoundingClientRect().top + 1
        );
      });
      expect(formOrder).toBe(true);
    }
    if (id === "modules") {
      await expect(
        page.getByRole("switch", { name: "Projects", exact: true }),
      ).toBeVisible();
      const audit = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze();
      expect(audit.violations).toEqual([]);
    }
    if (id === "notifications") {
      await expect(
        page.getByText("No pending notification drafts.", { exact: true }),
      ).toBeVisible();
      await expect(page.getByRole("table")).toHaveCount(0);
    }
    await page.evaluate(() => window.scrollTo(0, 0));
    if (
      ["profile", "modules"].includes(id) &&
      ["settings-desktop", "settings-mobile-dark"].includes(info.project.name)
    ) {
      await expect(page).toHaveScreenshot(`${id}.png`, {
        fullPage: true,
        animations: "disabled",
        caret: "hide",
      });
    }
    await page.screenshot({
      path: info.outputPath(`${id}.png`),
      fullPage: true,
    });
  }
  if (mobile && page.viewportSize()!.width < 840) {
    await page
      .getByRole("button", { name: "Open navigation", exact: true })
      .click();
    await page
      .getByRole("dialog", { name: "Workspace navigation", exact: true })
      .getByRole("link", { name: "Clients", exact: true })
      .click();
  } else {
    // The settings shell has no desktop workspace nav; navigate directly.
    await page.goto("/org/21/clients");
  }
  await expect(
    page.getByRole("heading", { name: "Clients", exact: true, level: 1 }),
  ).toBeVisible();
  await expect
    .poll(() =>
      page
        .locator(".app-header")
        .evaluate((el) => getComputedStyle(el).position),
    )
    .toBe("sticky");
  expect(errors).toEqual([]);
  expect(writes).toEqual([]);
});
