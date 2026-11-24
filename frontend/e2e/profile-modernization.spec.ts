import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { chooseOption } from "./fixtures/select";

async function noOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - innerWidth,
    ),
  ).toBeLessThanOrEqual(1);
}

test("profile separates legal document identity from the workspace alias and validates UAE registration before an explicit save", async ({
  page,
}, info) => {
  test.setTimeout(90000);
  const errors: string[] = [];
  const writes: Record<string, unknown>[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (
      request.method() === "PUT" &&
      request.url().endsWith("/api/v1/organizations/21")
    )
      writes.push(request.postDataJSON() as Record<string, unknown>);
  });
  await page.goto("/org/21/settings/profile");
  await page.getByLabel("Email or username").fill("owner");
  await page.getByLabel(/^Password/).fill("password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  const legalName = page.getByRole("textbox", {
    name: "Legal company name",
    exact: true,
  });
  const save = page.getByRole("button", { name: "Save changes", exact: true });
  await expect(legalName).toBeVisible();
  await expect(save).toBeDisabled();
  if (info.project.name === "profile-mobile-dark") {
    const profileBox = await page
      .getByRole("region", { name: "Organization Profile", exact: true })
      .boundingBox();
    expect(profileBox).not.toBeNull();
    expect(profileBox!.width).toBeGreaterThanOrEqual(
      page.viewportSize()!.width - 48,
    );
  }
  if (info.project.name === "profile-desktop") {
    // The settings shell renders its own navigation: no workspace sidebar.
    await expect(page.locator(".sidebar")).toHaveCount(0);
    const savedSidebarPreference = () =>
      page.evaluate(() => localStorage.getItem("solohq_sidebar_collapsed"));
    expect(await savedSidebarPreference()).toBeNull();
    await page.goto("/org/21/clients");
    const mainSidebar = page.locator(".sidebar");
    await expect(mainSidebar).toHaveCount(1);
    await expect(mainSidebar).not.toHaveClass(/sidebar-collapsed/);
    expect(await savedSidebarPreference()).toBeNull();
    // Collapsing on a workspace page persists the preference.
    await mainSidebar
      .getByRole("button", { name: "Collapse sidebar", exact: true })
      .click();
    await expect(mainSidebar).toHaveClass(/sidebar-collapsed/);
    expect(await savedSidebarPreference()).toBe("true");
    // Settings navigation neither renders the sidebar nor touches the preference.
    await page.goto("/org/21/settings/profile");
    await expect(page.locator(".sidebar")).toHaveCount(0);
    await expect(legalName).toBeVisible();
    expect(await savedSidebarPreference()).toBe("true");
    await page.goto("/org/21/clients");
    await expect(mainSidebar).toHaveClass(/sidebar-collapsed/);
    await mainSidebar
      .getByRole("button", { name: "Expand sidebar", exact: true })
      .click();
    await expect(mainSidebar).not.toHaveClass(/sidebar-collapsed/);
    expect(await savedSidebarPreference()).toBe("false");
    // Return to the profile section for the assertions that follow.
    await page.goto("/org/21/settings/profile");
    await expect(legalName).toBeVisible();
  }
  await noOverflow(page);
  const initialAudit = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(initialAudit.violations).toEqual([]);
  if (info.project.name === "profile-mobile-dark") {
    // The section picker is a combobox: its input shows the selected label.
    await expect(
      page.getByLabel("Settings section", { exact: true }),
    ).toHaveValue("Organization Profile");
    expect(
      await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
    ).toBe(true);
  } else {
    const settingsNavigation = page.getByRole("navigation", {
      name: "Settings sections",
      exact: true,
    });
    await expect(
      settingsNavigation.getByRole("link", {
        name: "Organization Profile",
        exact: true,
      }),
    ).toHaveAttribute("aria-current", "page");
  }

  const suffix = info.project.name === "profile-desktop" ? "Desktop" : "Mobile";
  const legal = `Legal Trading ${suffix} LLC`;
  const alias = `Operations ${suffix}`;
  await legalName.fill(legal);
  await page.getByLabel("Workspace display name", { exact: true }).fill(alias);
  await page.getByLabel("Work email", { exact: true }).fill("invalid-email");
  await save.click();
  await expect(page.getByLabel("Work email", { exact: true })).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  expect(writes).toHaveLength(0);
  await page
    .getByLabel("Work email", { exact: true })
    .fill("office@example.test");
  await page
    .getByLabel("Billing email", { exact: true })
    .fill("billing@example.test");
  await chooseOption(
    page.getByRole("combobox", { name: "Country", exact: true }),
    "United Arab Emirates",
  );
  await chooseOption(
    page.getByLabel("Phone country code", { exact: true }),
    "+971",
  );
  await page.getByLabel("Phone number", { exact: true }).fill("501234567");
  await chooseOption(
    page.getByLabel("Emirate / State", { exact: true }),
    "Dubai",
  );
  await page.getByLabel("City", { exact: true }).fill("Dubai");
  await page
    .getByRole("textbox", { name: "Address line 1", exact: true })
    .fill("Office 202, Trade Tower");
  await page.getByLabel("Address line 2", { exact: true }).fill("Business Bay");
  await page.getByLabel("Postal code", { exact: true }).fill("00000");
  await page.getByLabel("VAT-registered business", { exact: true }).check();
  const trn = page.getByRole("textbox", {
    name: "Tax registration number (TRN)",
    exact: true,
  });
  await trn.fill("12345");
  await save.click();
  await expect(trn).toHaveAttribute("aria-invalid", "true");
  expect(writes).toHaveLength(0);
  await trn.fill("1001234567890034");
  await expect(trn).toHaveValue("1001234567890034");
  await save.click();
  await expect(trn).toHaveAttribute("aria-invalid", "true");
  expect(writes).toHaveLength(0);
  await trn.fill("100123456789003");
  const preview = page.getByRole("region", {
    name: "Document identity preview",
    exact: true,
  });
  await expect(preview).toContainText(legal);
  await expect(preview).toContainText("100123456789003");
  await expect(preview).not.toContainText(alias);
  await expect(
    page.getByRole("status").filter({ hasText: "Unsaved changes" }),
  ).toBeVisible();
  await noOverflow(page);

  const response = page.waitForResponse(
    (result) =>
      result.request().method() === "PUT" &&
      result.url().endsWith("/api/v1/organizations/21"),
  );
  await save.click();
  expect((await response).ok()).toBe(true);
  await expect(
    page.getByRole("status").filter({ hasText: /^Saved/ }),
  ).toBeVisible();
  await expect(save).toBeDisabled();
  expect(writes).toHaveLength(1);
  const body = writes[0]!;
  expect(body).toMatchObject({
    name: legal,
    email: "office@example.test",
    tax_id: "100123456789003",
    meta_json: {
      display_name: alias,
      billing_email: "billing@example.test",
      keep: 1,
    },
  });
  expect(String(body.phone).replace(/[^+\d]/g, "")).toBe("+971501234567");
  expect(body.address).toEqual(
    expect.stringContaining("Office 202, Trade Tower"),
  );
  expect(body.address).toEqual(expect.stringContaining("Dubai"));
  expect(JSON.stringify(body)).not.toMatch(
    /browser-access|browser-refresh|access_token|refresh_token/,
  );
  const organization = page.getByRole("combobox", {
    name: "Organization",
    exact: true,
  });
  // On narrow viewports the switcher lives inside the "Open navigation" drawer.
  if ((page.viewportSize()?.width ?? 1440) < 840)
    await page
      .getByRole("button", { name: "Open navigation", exact: true })
      .click();
  // The switcher is a searchable combobox: it shows the saved alias for the current organization
  // and lists the other organization once opened (options are "<name> <role>").
  await expect(organization).toHaveValue(alias);
  await organization.click();
  await expect(
    page.getByRole("option", { name: new RegExp(`^${alias}`) }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(
    page.getByRole("option", { name: /^Beta Workspace/ }),
  ).toHaveAttribute("aria-selected", "false");
  await page.keyboard.press("Escape");

  await page.reload();
  await expect(legalName).toHaveValue(legal);
  await expect(
    page.getByLabel("Workspace display name", { exact: true }),
  ).toHaveValue(alias);
  await expect(trn).toHaveValue("100123456789003");
  await expect(save).toBeDisabled();
  await expect(preview).toContainText(legal);
  await noOverflow(page);
  const businessSummary = page
    .locator("summary")
    .filter({ hasText: /^Business details & regional preferences$/ });
  await businessSummary.click();
  const legalStructure = page.getByLabel("Legal entity structure", {
    exact: true,
  });
  await expect(legalStructure).toBeVisible();
  await chooseOption(legalStructure, "Limited Liability Company (LLC)");
  const structureBox = await legalStructure.boundingBox();
  // Long labels clip inside the input (standard input behaviour); what matters
  // is that the combobox takes the same grid share as its sibling inputs.
  const industryBox = await page
    .getByLabel("Industry", { exact: true })
    .boundingBox();
  expect(structureBox).not.toBeNull();
  expect(industryBox).not.toBeNull();
  expect(structureBox!.width).toBeGreaterThanOrEqual(industryBox!.width - 4);
  await legalStructure.scrollIntoViewIfNeeded();
  const businessPath = info.outputPath("profile-business-details.png");
  await page.screenshot({ path: businessPath });
  await info.attach("profile-business-details", {
    path: businessPath,
    contentType: "image/png",
  });
  await businessSummary.click();
  const audit = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(audit.violations).toEqual([]);
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    window.scrollTo(0, 0);
  });
  for (const [name, fullPage] of [
    ["profile-viewport", false],
    ["profile-full", true],
  ] as const) {
    const path = info.outputPath(`${name}.png`);
    await page.screenshot({ path, fullPage });
    await info.attach(name, { path, contentType: "image/png" });
  }
  await info.attach("profile-request.json", {
    body: JSON.stringify(body, null, 2),
    contentType: "application/json",
  });
  const settingsAside = page.getByRole("complementary", {
    name: "Settings navigation",
    exact: true,
  });
  const sectionSelector = page.getByLabel("Settings section", { exact: true });
  if (info.project.name === "profile-desktop") {
    await settingsAside
      .getByRole("link", { name: "Branding & Assets", exact: true })
      .click();
  } else {
    await chooseOption(sectionSelector, "Branding & Assets");
  }
  const branding = page.getByRole("region", {
    name: "Branding & Assets",
    exact: true,
  });
  await expect(
    branding.getByLabel("Company name (Arabic)", { exact: true }),
  ).toBeVisible();
  await expect(page.locator(".settings-workspace")).toHaveCSS(
    "display",
    "flex",
  );
  await page.evaluate(() => window.scrollTo(0, 0));
  const contentBox = await branding.boundingBox();
  expect(contentBox).not.toBeNull();
  if (info.project.name === "profile-desktop") {
    await expect(sectionSelector).toBeHidden();
    await expect(settingsAside).toBeVisible();
    const navigationBox = await settingsAside.boundingBox();
    expect(navigationBox).not.toBeNull();
    expect(contentBox!.x).toBeGreaterThan(
      navigationBox!.x + navigationBox!.width,
    );
    expect(Math.abs(contentBox!.y - navigationBox!.y)).toBeLessThan(40);
  } else {
    await expect(sectionSelector).toBeVisible();
    await expect(settingsAside).toBeHidden();
    const selectorBox = await sectionSelector.boundingBox();
    expect(selectorBox).not.toBeNull();
    expect(contentBox!.y).toBeGreaterThan(selectorBox!.y + selectorBox!.height);
    expect(contentBox!.y).toBeLessThan(600);
  }
  await noOverflow(page);
  const brandingPath = info.outputPath("branding-layout.png");
  await page.screenshot({ path: brandingPath });
  await info.attach("branding-layout", {
    path: brandingPath,
    contentType: "image/png",
  });
  expect(errors).toEqual([]);
});
