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
  let audit;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      audit = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze();
      break;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("Axe is already running") && attempt < 4) {
        await page.waitForTimeout(300);
        continue;
      }
      throw err;
    }
  }
  expect(audit?.violations).toEqual([]);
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
  const isMobile = (page.viewportSize()?.width ?? 1440) < 600;
  await page
    .getByRole("button", { name: "Sort by Name" })
    .click({ force: isMobile });
  await page.getByRole("searchbox").fill("Alpha");
  await expect(page.getByText("Alpha example")).toBeVisible();
  await expect(page.getByText("1–1 of 1")).toBeVisible();
  let audit;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      audit = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze();
      break;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("Axe is already running") && attempt < 4) {
        await page.waitForTimeout(300);
        continue;
      }
      throw err;
    }
  }
  expect(audit?.violations).toEqual([]);
  await page.screenshot({
    path: testInfo.outputPath("list.png"),
    fullPage: true,
    animations: "disabled",
  });
});
test("review regression: pending buttons retain their name, busy and disabled state", async ({
  page,
}, testInfo) => {
  await page.goto(
    `http://127.0.0.1:6006/iframe.html?id=foundation-states--buttons&viewMode=story&globals=theme:${testInfo.project.use.colorScheme}`,
  );
  const buttons = page.getByRole("button", { name: "Saving changes" });
  await expect(buttons).toHaveCount(4);
  for (const button of await buttons.all()) {
    await expect(button).toHaveAttribute("aria-busy", "true");
    await expect(button).toBeDisabled();
  }
});
test("review regression: ordinary links have readable actual theme pairs", async ({
  page,
}, testInfo) => {
  await page.goto(
    `http://127.0.0.1:6006/iframe.html?id=foundation-states--buttons&viewMode=story&globals=theme:${testInfo.project.use.colorScheme}`,
  );
  await page.getByRole("heading", { name: "Action states" }).waitFor();
  await page.evaluate(() => {
    const surface = document.querySelector(".story-surface");
    const link = document.createElement("a");
    link.href = "#guide";
    link.textContent = "Read guidance";
    surface?.append(link);
  });
  const pairs = await page
    .getByRole("link", { name: "Read guidance" })
    .evaluate((link) => {
      const color = getComputedStyle(link).color;
      return ["--background", "--surface", "--surface-subtle"].map((token) => {
        const probe = document.createElement("span");
        probe.style.backgroundColor = `var(${token})`;
        link.append(probe);
        const background = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return [color, background];
      });
    });
  for (const [foreground, background] of pairs) {
    const rgb = foreground!.match(/\d+/g)!.slice(0, 3).map(Number);
    const bg = background!.match(/\d+/g)!.slice(0, 3).map(Number);
    const luminance = (channels: number[]) =>
      channels
        .map((value) => {
          const channel = value / 255;
          return channel <= 0.04045
            ? channel / 12.92
            : ((channel + 0.055) / 1.055) ** 2.4;
        })
        .reduce(
          (sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index]!,
          0,
        );
    const first = luminance(rgb);
    const second = luminance(bg);
    expect(
      (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05),
    ).toBeGreaterThanOrEqual(4.5);
  }
});
