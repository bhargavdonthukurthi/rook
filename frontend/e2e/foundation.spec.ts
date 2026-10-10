import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
test("setup entry is honest, accessible and fits narrow screens", async ({
  page,
}, testInfo) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "SoloHQ setup",
  );
  await expect(page.getByText("No business data connected")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute(
    "data-theme",
    testInfo.project.use.colorScheme as string,
  );
  const audit = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(audit.violations).toEqual([]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  if ((page.viewportSize()?.width ?? 1440) < 840) {
    await page.getByRole("button", { name: "Open navigation" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(page.getByRole("link", { name: "Setup" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).not.toBeVisible();
    await expect(
      page.getByRole("button", { name: "Open navigation" }),
    ).toBeFocused();
  }
  await page.screenshot({
    path: testInfo.outputPath("setup.png"),
    fullPage: true,
    animations: "disabled",
  });
});
test("representative shell and entity table provide accessible sort and filter", async ({
  page,
}, testInfo) => {
  const theme = testInfo.project.use.colorScheme;
  await page.goto(
    `http://127.0.0.1:6006/iframe.html?id=foundation-states--list&viewMode=story&globals=theme:${theme}`,
  );
  await page.getByRole("button", { name: "Sort by Name" }).click();
  await page.getByRole("searchbox").fill("Alpha");
  await expect(page.getByText("Alpha example")).toBeVisible();
  await expect(page.getByText("1–1 of 1")).toBeVisible();
  const audit = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(audit.violations).toEqual([]);
  await page.screenshot({
    path: testInfo.outputPath("list.png"),
    fullPage: true,
    animations: "disabled",
  });
});
