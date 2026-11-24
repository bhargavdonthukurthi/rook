import { test, expect, type Locator } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
async function bounds(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return box!;
}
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
  // "Invoiced KWD" is this month's invoiced KPI; the monthly goal card no longer exists.
  await expect(
    page.getByRole("region", { name: "Invoiced KWD", exact: true }),
  ).toContainText("123.456");
  await expect(page.getByText(/billing goal/i)).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "INV-6", exact: true }),
  ).toHaveAttribute("href", "/org/21/invoices/6");
  // The chart is a lazy chunk: wait for its data table so later geometry is measured after it settles.
  await expect(
    page.getByRole("table", { name: "Invoiced by month in KWD", exact: true }),
  ).toBeAttached();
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
  // Panels are sections named by their heading; the DataTable nested in a related list carries the
  // same label, so a region lookup by name would match twice.
  const panel = (name: string | RegExp) =>
    page
      .getByRole("heading", { name, exact: typeof name === "string" })
      .locator("xpath=ancestor::section[1]");
  const actionsBox = await bounds(
    page.getByRole("button", { name: "Quick actions" }),
  );
  const invoicedBox = await bounds(
    page.getByRole("region", { name: "Invoiced KWD", exact: true }),
  );
  const recentBox = await bounds(panel("Recent activity"));
  const chartBox = await bounds(panel("Invoiced by month"));
  const matrixBox = await bounds(panel(/^Project performance/));
  const periodBox = await bounds(panel("Invoiced this period"));
  const summaryBox = await bounds(panel("Workspace summary"));
  // The KPI row and both columns sit below the page-header actions.
  expect(invoicedBox.y).toBeGreaterThan(actionsBox.y + actionsBox.height);
  expect(recentBox.y).toBeGreaterThan(invoicedBox.y + invoicedBox.height);
  expect(periodBox.y).toBeGreaterThan(invoicedBox.y + invoicedBox.height);
  // Left column order: activity, chart, project performance. Right column: period, summary.
  expect(chartBox.y).toBeGreaterThan(recentBox.y + recentBox.height);
  expect(matrixBox.y).toBeGreaterThan(chartBox.y + chartBox.height);
  expect(summaryBox.y).toBeGreaterThan(periodBox.y + periodBox.height);
  if ((page.viewportSize()?.width ?? 1440) >= 840) {
    // Two columns: the period summary sits beside the activity list, top aligned.
    expect(periodBox.x).toBeGreaterThan(recentBox.x + recentBox.width);
    expect(Math.abs(recentBox.y - periodBox.y)).toBeLessThan(2);
    expect(matrixBox.width).toBeGreaterThan(periodBox.width);
  } else {
    // One column: the right column follows the whole left column.
    expect(periodBox.y).toBeGreaterThan(matrixBox.y + matrixBox.height);
    expect(matrixBox.x + matrixBox.width).toBeLessThanOrEqual(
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
  await expect(
    page.getByRole("textbox", { name: "Legal company name", exact: true }),
  ).toHaveValue("Alpha Workspace");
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
    page.getByRole("heading", { name: "Page not found" }),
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
      .getByRole("button", { name: "More document actions", exact: true })
      .click();
    await page.getByRole("menuitem", { name: /^Import Flutter draft/ }).click();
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
        .getByRole("button", { name: "More document actions", exact: true })
        .click();
      await page
        .getByRole("menuitem", { name: /^Import Flutter draft/ })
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
      .getByRole("button", { name: "More document actions", exact: true })
      .click();
    await page.getByRole("menuitem", { name: /^Import Flutter draft/ }).click();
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
  // A switched-off module is "Page unavailable"; an unknown address is a real 404.
  for (const [path, title] of [
    ["dashboard", "Page unavailable"],
    ["unknown-child", "Page not found"],
  ] as const) {
    await page.goto(`/org/22/${path}`);
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await page.getByRole("link", { name: "Return to workspace" }).click();
    await expect(
      page.getByRole("heading", { name: "Employees", exact: true }),
    ).toBeVisible();
  }
  expect(dashboardReads).toEqual([]);
});

for (const role of ["owner", "viewer"] as const) {
  test(`coarse-pointer dashboard ${role} quick-actions menu, header actions and links have 48px targets`, async ({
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
      // Recent activity is filtered to "This month" by issue date, so pin the clock next to the fixture.
      await page.clock.install({ time: new Date("2026-10-17T12:00:00Z") });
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
      // Quick actions are one header menu: its links exist only while it is open.
      const expectedActions =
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
            ]
          : ["View payments", "Manage clients", "Open projects"];
      await expect(page.getByRole("menuitem")).toHaveCount(0);
      await page.getByRole("button", { name: "Quick actions" }).click();
      for (const name of expectedActions)
        await expect(
          page.getByRole("menuitem", { name, exact: true }),
        ).toBeVisible();
      await expect(page.getByRole("menuitem")).toHaveCount(
        expectedActions.length,
      );
      if (role === "viewer")
        for (const name of [
          "New invoice",
          "New quote",
          "Generate letter",
          "Stamp & sign",
          "Add employee",
        ])
          await expect(
            page.getByRole("menuitem", { name, exact: true }),
          ).toHaveCount(0);
      const menuTargets = await page
        .getByRole("menuitem")
        .evaluateAll((items) =>
          items.map((item) => ({
            name: item.textContent?.trim(),
            height: item.getBoundingClientRect().height,
            width: item.getBoundingClientRect().width,
          })),
        );
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menuitem")).toHaveCount(0);
      // Read links that live on the page itself (the shortcuts moved into the menu above).
      const pageLinks: (string | RegExp)[] = [
        /^View all invoices\b/,
        "View all quotes",
        /^View all projects\b/,
        "Team & Accounts",
        // The matured-retention chip opens the invoice (the table link is exactly "INV-6").
        /^INV-6 ·.*Release/,
        "Review in Projects",
        ...(role === "owner" ? ["Edit Org Details"] : []),
      ];
      for (const name of pageLinks)
        await expect(
          dashboard.getByRole("link", {
            name,
            exact: typeof name === "string",
          }),
        ).toBeVisible();
      if (role === "viewer")
        await expect(
          dashboard.getByRole("link", {
            name: "Edit Org Details",
            exact: true,
          }),
        ).toHaveCount(0);
      const targets = await page.evaluate(() => ({
        coarse: matchMedia("(pointer: coarse)").matches,
        links: [...document.querySelectorAll("main a")].map((link) => ({
          name: link.textContent?.trim(),
          height: link.getBoundingClientRect().height,
          width: link.getBoundingClientRect().width,
          // Plain text links inside table cells and prose notes are inline text, not button-styled targets.
          inline: Boolean(link.closest("td, th, table, p, [data-inline-link]")),
        })),
        buttons: [
          ...document.querySelectorAll("main .page-actions button"),
        ].map((button) => ({
          name: button.textContent?.trim(),
          height: button.getBoundingClientRect().height,
          width: button.getBoundingClientRect().width,
        })),
      }));
      await info.attach(`coarse-${role}.json`, {
        body: JSON.stringify({ ...targets, menuTargets }, null, 2),
        contentType: "application/json",
      });
      console.log(JSON.stringify({ role, ...targets, menuTargets }));
      expect(targets.coarse).toBe(true);
      expect(menuTargets).toHaveLength(expectedActions.length);
      // Period buttons, Refresh and the Quick actions trigger.
      expect(targets.buttons.length).toBeGreaterThanOrEqual(6);
      for (const group of [menuTargets, targets.buttons])
        expect(
          group.filter((item) => item.height < 48 || item.width < 48),
        ).toEqual([]);
      expect(
        targets.links.filter(
          (link) => !link.inline && (link.height < 48 || link.width < 48),
        ),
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
  // The switcher is a searchable combobox that shows the current organization's name.
  // On narrow viewports it lives inside the "Open navigation" drawer.
  const narrow = (page.viewportSize()?.width ?? 1440) < 840;
  if (narrow)
    await page
      .getByRole("button", { name: "Open navigation", exact: true })
      .click();
  const organization = page.getByRole("combobox", {
    name: "Organization",
    exact: true,
  });
  await expect(organization).toHaveCount(1);
  await expect(organization).toHaveValue("Alpha Workspace");
  if (narrow) await page.keyboard.press("Escape");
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
  // The settings shell replaces the workspace header, so return to the
  // dashboard before using the workspace "Workspace settings" link.
  await page.goto("/org/21/dashboard");
  await expect(
    page.getByRole("heading", { name: "Command Center" }),
  ).toBeVisible();
  await settings.click();
  await expect(
    page.getByRole("textbox", { name: "Legal company name", exact: true }),
  ).toHaveValue("Alpha Workspace");
  const account = page.getByRole("button", {
    name: "Account menu",
    exact: true,
  });
  // The account menu is a real menu: Sign out is a menuitem and theme choices are radio items.
  await account.click();
  await expect(
    page.getByRole("menuitem", { name: "Sign out", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("menuitem", { name: "Sign out", exact: true }),
  ).not.toBeVisible();
  await expect(account).toBeFocused();
  await account.click();
  await page
    .getByRole("menuitemradio", { name: "Light theme", exact: true })
    .click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await account.click();
  await page.getByRole("menuitem", { name: "Sign out", exact: true }).click();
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
