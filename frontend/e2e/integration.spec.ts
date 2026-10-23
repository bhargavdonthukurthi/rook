import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
test("configured dashboard, shared table/form/shell have deterministic visual baselines and accessible navigation", async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.clock.install({ time: new Date("2026-10-17T12:00:00Z") });
  await page.goto("/org/21/dashboard");
  await page.getByLabel("Email or username").fill("owner");
  await page.getByLabel(/^Password/).fill("password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Command Center" }),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Monthly billing goal" }),
  ).toContainText("123.456");
  await expect(
    page.getByRole("link", { name: "INV-6", exact: true }),
  ).toHaveAttribute("href", "/org/21/invoices/6");
  await page.evaluate(() => document.fonts.ready);
  expect(
    (
      await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze()
    ).violations,
  ).toEqual([]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  const layout = await page.evaluate(() => ({
    scrollHeight: document.documentElement.scrollHeight,
    bodyHeight: document.body.scrollHeight,
    viewport: innerHeight,
    rects: [
      ...document.querySelectorAll(
        ".detail-grid,.detail-grid > div,.page-content > .detail-panel",
      ),
    ].map((el) => ({
      className: el.className,
      text: el.textContent?.slice(0, 40),
      rect: el.getBoundingClientRect().toJSON(),
      display: getComputedStyle(el).display,
      overflow: getComputedStyle(el).overflow,
      align: getComputedStyle(el).alignItems,
    })),
  }));
  const goalBox = await page
    .getByRole("region", { name: "Monthly billing goal" })
    .boundingBox();
  const recentBox = await page
    .getByRole("region", { name: "Recent activity" })
    .boundingBox();
  const actionsBox = await page
    .getByRole("region", { name: "Quick actions" })
    .boundingBox();
  const matrixBox = await page
    .getByRole("heading", { name: "Project Performance Matrix" })
    .locator("..")
    .boundingBox();
  expect(goalBox).not.toBeNull();
  expect(recentBox).not.toBeNull();
  expect(actionsBox).not.toBeNull();
  expect(matrixBox).not.toBeNull();
  expect(recentBox!.y).toBeGreaterThan(actionsBox!.y + actionsBox!.height);
  expect(goalBox!.y).toBeGreaterThan(actionsBox!.y + actionsBox!.height);
  expect(matrixBox!.y).toBeGreaterThan(recentBox!.y + recentBox!.height);
  expect(matrixBox!.y).toBeGreaterThan(goalBox!.y + goalBox!.height);
  if ((page.viewportSize()?.width ?? 1440) >= 840) {
    expect(goalBox!.x).toBeGreaterThan(recentBox!.x + recentBox!.width);
    expect(Math.abs(recentBox!.y - goalBox!.y)).toBeLessThan(2);
    expect(matrixBox!.width).toBeGreaterThan(goalBox!.width);
  } else {
    expect(goalBox!.y).toBeGreaterThan(recentBox!.y + recentBox!.height);
    expect(matrixBox!.x + matrixBox!.width).toBeLessThanOrEqual(
      page.viewportSize()!.width,
    );
  }
  await info.attach("dashboard-layout.json", {
    body: JSON.stringify(layout, null, 2),
    contentType: "application/json",
  });
  if ((page.viewportSize()?.width ?? 1440) >= 840) {
    // Scrolling the content must not carry the workspace navigation off screen.
    const sidebar = page.locator(".app-shell > .sidebar");
    await page.mouse.move(page.viewportSize()!.width - 100, 400);
    await page.mouse.wheel(0, 600);
    await expect
      .poll(() => page.evaluate(() => window.scrollY))
      .toBeGreaterThan(0);
    const pinned = await sidebar.boundingBox();
    expect(pinned).not.toBeNull();
    expect(Math.abs(pinned!.y)).toBeLessThan(2);
    expect(pinned!.height).toBeLessThanOrEqual(page.viewportSize()!.height);
    await expect(
      page.getByRole("navigation", { name: "Workspace" }),
    ).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  }
  await expect(page).toHaveScreenshot("dashboard.png", { fullPage: true });
  await page.getByRole("link", { name: "Edit Org Details" }).click();
  await expect(page.getByLabel("Company name")).toHaveValue("Alpha Workspace");
  await page.evaluate(() => document.fonts.ready);
  expect(
    (
      await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze()
    ).violations,
  ).toEqual([]);
  await expect(page).toHaveScreenshot("organization-form.png", {
    fullPage: true,
  });
  if ((page.viewportSize()?.width ?? 1440) < 840) {
    await page.getByRole("button", { name: "Open navigation" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveScreenshot(
      "navigation-dialog.png",
    );
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("button", { name: "Open navigation" }),
    ).toBeFocused();
  }
  await page.goto("/org/21/unknown-child");
  await expect(
    page.getByRole("heading", { name: "Page unavailable" }),
  ).toBeVisible();
  await expect(page.getByText("pending React migration")).toHaveCount(0);
  await page.goto("/org/21/dashboard");
  await expect(
    page.getByRole("heading", { name: "Command Center" }),
  ).toBeVisible();
  await page.evaluate(() => {
    document.documentElement.style.zoom = "2";
  });
  const zoomOverflow = await page.evaluate(() => ({
    width: innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    offenders: [...document.querySelectorAll("main *")]
      .filter(
        (el) =>
          el.getBoundingClientRect().right > innerWidth + 1 &&
          !el.closest("table"),
      )
      .map((el) => ({
        tag: el.tagName,
        className: el.className,
        text: el.textContent?.slice(0, 60),
        right: el.getBoundingClientRect().right,
        width: el.getBoundingClientRect().width,
      }))
      .slice(0, 25),
  }));
  if (zoomOverflow.scrollWidth > zoomOverflow.width)
    console.log("Zoom overflow diagnostic", JSON.stringify(zoomOverflow));
  expect(zoomOverflow.scrollWidth <= zoomOverflow.width).toBe(true);
  expect(errors).toEqual([]);
});

for (const kind of ["invoice", "quote"] as const) {
  test(`actual Flutter ${kind} browser envelope imports only after attestation and preserves its original key`, async ({
    page,
  }) => {
    await page.goto(
      `/org/21/${kind === "invoice" ? "invoices" : "quotes"}/new`,
    );
    await page.getByLabel("Email or username").fill("owner");
    await page.getByLabel(/^Password/).fill("password");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByLabel("Notes", { exact: true })).toBeVisible();
    const key = `flutter.${kind}_draft:21:new`;
    const document = {
      id: null,
      org_id: 21,
      kind,
      issue_date: "2026-10-10T00:00:00.000",
      due_date: null,
      notes: "Private Flutter unsaved work",
      currency_code: "KWD",
      status: "draft",
      items: [],
      meta_json: { keep: 1 },
    };
    const raw = JSON.stringify(
      JSON.stringify({
        saved_at: "2026-10-11T10:00:00.000Z",
        base_updated_at: null,
        doc: document,
      }),
    );
    await page.evaluate(({ key, raw }) => localStorage.setItem(key, raw), {
      key,
      raw,
    });
    await page
      .getByRole("button", { name: "Import Flutter draft", exact: true })
      .click();
    await expect(page.getByRole("alertdialog")).not.toContainText(
      "Private Flutter unsaved work",
    );
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.getByLabel("Notes", { exact: true })).toHaveValue("");
    for (const patch of [
      { org_id: 22 },
      { id: 9 },
      { kind: kind === "invoice" ? "quote" : "invoice" },
      { issue_date: "bad" },
    ]) {
      const foreign = JSON.stringify(
        JSON.stringify({
          saved_at: "2026-10-11T10:00:00.000Z",
          base_updated_at: null,
          doc: { ...document, ...patch },
        }),
      );
      await page.evaluate(({ key, raw }) => localStorage.setItem(key, raw), {
        key,
        raw: foreign,
      });
      await page
        .getByRole("button", { name: "Import Flutter draft", exact: true })
        .click();
      await page
        .getByRole("button", {
          name: "This draft belongs to me — import",
          exact: true,
        })
        .click();
      await expect(
        page.getByText(/The Flutter draft could not be imported/),
      ).toBeVisible();
      await expect(page.getByLabel("Notes", { exact: true })).toHaveValue("");
    }
    await page.evaluate(({ key, raw }) => localStorage.setItem(key, raw), {
      key,
      raw,
    });
    await page
      .getByRole("button", { name: "Import Flutter draft", exact: true })
      .click();
    await page
      .getByRole("button", {
        name: "This draft belongs to me — import",
        exact: true,
      })
      .click();
    await page
      .getByRole("button", { name: "Restore local draft", exact: true })
      .click();
    await expect(page.getByLabel("Notes", { exact: true })).toHaveValue(
      "Private Flutter unsaved work",
    );
    expect(await page.evaluate((key) => localStorage.getItem(key), key)).toBe(
      raw,
    );
    expect(
      await page.evaluate(
        (kind) =>
          Object.keys(localStorage).some((key) =>
            key.startsWith(`solohq.draft.v1:7:21:${kind}:new`),
          ),
        kind,
      ),
    ).toBe(true);
  });
}

test("dashboard-disabled organization root and denied/unknown routes resolve to an authorized workspace", async ({
  page,
}) => {
  const dashboardReads: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/organizations/22/dashboard"))
      dashboardReads.push(request.url());
  });
  await page.goto("/org/22");
  await page.getByLabel("Email or username").fill("owner");
  await page.getByLabel(/^Password/).fill("password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Employees", exact: true }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/org\/22\/employees$/);
  for (const path of ["dashboard", "unknown-child"]) {
    await page.goto(`/org/22/${path}`);
    await expect(
      page.getByRole("heading", { name: "Page unavailable" }),
    ).toBeVisible();
    await page.getByRole("link", { name: "Return to workspace" }).click();
    await expect(
      page.getByRole("heading", { name: "Employees", exact: true }),
    ).toBeVisible();
  }
  expect(dashboardReads).toEqual([]);
});

for (const role of ["owner", "viewer"] as const) {
  test(`coarse-pointer dashboard ${role} actions and read links have48px targets`, async ({
    browser,
  }, info) => {
    const context = await browser.newContext({
      baseURL: "http://127.0.0.1:4178",
      viewport: info.project.use.viewport,
      colorScheme: info.project.use.colorScheme,
      isMobile: true,
      hasTouch: true,
      locale: "en-US",
      timezoneId: "UTC",
      reducedMotion: "reduce",
    });
    try {
      const page = await context.newPage();
      await page.goto("/org/21/dashboard");
      await page.getByLabel("Email or username").fill(role);
      await page.getByLabel(/^Password/).fill("password");
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await expect(
        page.getByRole("heading", { name: "Command Center" }),
      ).toBeVisible();
      await expect(
        page.getByRole("link", { name: "INV-6", exact: true }),
      ).toBeVisible();
      const dashboard = page.getByRole("main");
      const required =
        role === "owner"
          ? [
              "New invoice",
              "New quote",
              "Record payment",
              "Manage clients",
              "Open projects",
              "Add employee",
              "Generate letter",
              "Stamp & sign",
              "Edit Org Details",
            ]
          : ["View payments", "Manage clients", "Open projects"];
      for (const name of [
        ...required,
        "View all invoices",
        "View all quotes",
        "Team & Accounts",
        "View all projects",
      ])
        await expect(
          dashboard.getByRole("link", { name, exact: true }),
        ).toBeVisible();
      if (role === "viewer")
        for (const name of [
          "New invoice",
          "New quote",
          "Generate letter",
          "Stamp & sign",
          "Add employee",
        ])
          await expect(
            dashboard.getByRole("link", { name, exact: true }),
          ).toHaveCount(0);
      const targets = await page.evaluate(() => ({
        coarse: matchMedia("(pointer: coarse)").matches,
        links: [...document.querySelectorAll("main a")].map((link) => ({
          name: link.textContent?.trim(),
          height: link.getBoundingClientRect().height,
          width: link.getBoundingClientRect().width,
        })),
      }));
      await info.attach(`coarse-${role}.json`, {
        body: JSON.stringify(targets, null, 2),
        contentType: "application/json",
      });
      console.log(JSON.stringify({ role, ...targets }));
      expect(targets.coarse).toBe(true);
      expect(
        targets.links.filter((link) => link.height < 48 || link.width < 48),
      ).toEqual([]);
    } finally {
      await context.close();
    }
  });
}

test("workspace header keeps switching, settings, notifications and account controls functional", async ({
  page,
}) => {
  const notificationRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/notification-drafts"))
      notificationRequests.push(request.url());
  });
  await page.goto("/org/21/dashboard");
  await page.getByLabel("Email or username").fill("owner");
  await page.getByLabel(/^Password/).fill("password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Command Center" }),
  ).toBeVisible();
  await expect(page.getByLabel("Organization", { exact: true })).toHaveCount(1);
  await expect(page.getByLabel("Organization", { exact: true })).toHaveValue(
    "21",
  );
  const settings = page.getByRole("link", {
    name: "Workspace settings",
    exact: true,
  });
  await expect(settings).toHaveAttribute("href", "/org/21/settings/profile");
  await expect(
    page.getByRole("link", { name: "Notifications", exact: true }),
  ).toHaveAttribute("href", "/org/21/settings/notifications");
  expect(notificationRequests).toHaveLength(0);
  await page.getByRole("link", { name: "Notifications", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Notifications", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Review invoice follow-up", { exact: true }),
  ).toBeVisible();
  expect(
    notificationRequests.every((url) =>
      url.includes("/organizations/21/notification-drafts"),
    ),
  ).toBe(true);
  expect(notificationRequests.length).toBeGreaterThan(0);
  await settings.click();
  await expect(page.getByLabel("Company name")).toHaveValue("Alpha Workspace");
  const account = page.getByRole("button", {
    name: "Account menu",
    exact: true,
  });
  await account.click();
  await expect(
    page.getByRole("button", { name: "Sign out", exact: true }),
  ).toBeVisible();
  await page.getByLabel("Theme", { exact: true }).selectOption("light");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "Sign out", exact: true }),
  ).not.toBeVisible();
  await expect(account).toBeFocused();
  await account.click();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Sign in to SoloHQ" }),
  ).toBeVisible();
  await page.goto("/org/21/dashboard");
  await page.getByLabel("Email or username").fill("viewer");
  await page.getByLabel(/^Password/).fill("password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Command Center" }),
  ).toBeVisible();
  const afterOwner = notificationRequests.length;
  await expect(
    page.getByRole("link", { name: "Notifications", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Notifications", exact: true }),
  ).toBeDisabled();
  expect(notificationRequests).toHaveLength(afterOwner);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
