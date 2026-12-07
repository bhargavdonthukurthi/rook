import { expect, test, type Page } from "@playwright/test";

const SAMPLE_INVOICES = [
  {
    id: 13,
    org_id: 21,
    kind: "invoice",
    reference: "INV-0013",
    recipient: "LA TILIA AT VILLA NOVA",
    client_id: 4,
    client_email: "billing@latilia.example",
    client_address: "Plot 12, Villa Nova\nDubai, UAE",
    status: "approved",
    issue_date: "2026-12-01",
    due_date: "2026-12-31",
    notes: "",
    currency: "AED",
    items_json: "[]",
    subtotal_minor: 13692000,
    tax_rate_percent: 0,
    tax_minor: 0,
    discount_minor: 0,
    retention_percent: 0,
    retention_minor: 0,
    total_minor: 13692000,
    balance_due_minor: 103948738737795,
    paid_minor: 0,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "v1",
  },
  {
    id: 14,
    org_id: 21,
    kind: "invoice",
    reference: "INV-0014",
    recipient: "AL DAR INFRASTRUCTURE AND MEP ENGINEERING CONTRACTING LLC",
    client_id: 4,
    client_email: "ap@aldar.example",
    client_address: "Tower B\nAbu Dhabi, UAE",
    status: "overdue",
    issue_date: "2026-11-15",
    due_date: "2026-11-30",
    notes: "",
    currency: "AED",
    items_json: "[]",
    subtotal_minor: 999999999999999,
    tax_rate_percent: 0,
    tax_minor: 0,
    discount_minor: 0,
    retention_percent: 0,
    retention_minor: 0,
    total_minor: 999999999999999,
    balance_due_minor: 999999999999999,
    paid_minor: 0,
    created_at: "2026-11-15T00:00:00Z",
    updated_at: "v1",
  },
];

async function openInvoicesTable(page: Page) {
  await page.route(
    (url) => url.pathname === "/api/v1/organizations/21/documents",
    async (route) => {
      if (route.request().method() === "GET") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(SAMPLE_INVOICES),
        });
        return;
      }
      await route.continue();
    },
  );

  await page.goto("/login");
  await page.getByLabel("Email or username").fill("owner");
  await page.getByLabel(/^Password/).fill("password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: "Open Alpha" }).click();
  await expect(
    page.getByRole("button", { name: "Search workspace" }),
  ).toBeVisible();
  const navBtn = page.getByRole("button", { name: "Open navigation" });
  if (await navBtn.isVisible().catch(() => false)) {
    await navBtn.click();
  }
  await page.getByRole("link", { name: "Invoices" }).click();
  await expect(page.getByText("INV-0013")).toBeVisible();
}

async function assertDesktopTableInvariants(page: Page) {
  const scrollContainer = page.locator(".table-scroll").first();
  await expect(scrollContainer).toBeVisible();

  const refHeader = page.getByRole("columnheader", { name: /Reference/i });
  const clientHeader = page.getByRole("columnheader", { name: /Client/i });
  const actionsHeader = page.getByRole("columnheader", { name: "Actions" });

  await expect(refHeader).toBeVisible();
  await expect(clientHeader).toBeVisible();
  await expect(actionsHeader).toBeVisible();

  const row = page.locator("tbody tr", { hasText: "INV-0013" });
  const cells = row.getByRole("cell");

  const refCell = cells.nth(0);
  const clientCell = cells.nth(1);
  const outstandingCell = cells.nth(7);
  const actionsCell = cells.nth(8);

  const [scrollBox, refBox, clientBox, outstandingBox, actionsBox] =
    await Promise.all([
      scrollContainer.boundingBox(),
      refCell.boundingBox(),
      clientCell.boundingBox(),
      outstandingCell.boundingBox(),
      actionsCell.boundingBox(),
    ]);

  expect(scrollBox).not.toBeNull();
  expect(refBox).not.toBeNull();
  expect(clientBox).not.toBeNull();
  expect(outstandingBox).not.toBeNull();
  expect(actionsBox).not.toBeNull();

  // Tier 1 leftmost Reference: >= 105px and never clipped on the left.
  expect(refBox!.width).toBeGreaterThanOrEqual(104.5);
  expect(refBox!.x).toBeGreaterThanOrEqual(scrollBox!.x - 1);
  const refStyles = await refCell.evaluate((el) => {
    const s = getComputedStyle(el);
    return { whiteSpace: s.whiteSpace };
  });
  expect(refStyles.whiteSpace).toBe("nowrap");

  // Tier 2 Client text: min-w >= 140px with zero ellipsis truncation, wrapping cleanly for long names.
  await expect(clientCell).toHaveText("LA TILIA AT VILLA NOVA");
  expect(clientBox!.width).toBeGreaterThanOrEqual(139.5);
  const clientStyles = await clientCell.evaluate((el) => {
    const s = getComputedStyle(el);
    return {
      textOverflow: s.textOverflow,
      overflowX: s.overflowX,
      whiteSpace: s.whiteSpace,
    };
  });
  expect(clientStyles.textOverflow).not.toBe("ellipsis");
  expect(clientStyles.overflowX).not.toBe("hidden");
  expect(clientStyles.whiteSpace).not.toBe("nowrap");

  const longClientCell = page
    .locator("tbody tr", { hasText: "INV-0014" })
    .getByRole("cell")
    .nth(1);
  const longClientBox = await longClientCell.boundingBox();
  expect(longClientBox).not.toBeNull();
  expect(longClientBox!.width).toBeGreaterThanOrEqual(139.5);
  expect(longClientBox!.height).toBeGreaterThan(36);

  // Tier 3 CurrencyAmount: full digits intact (no K/M/B or ellipsis) in max-w-[148px].
  await expect(outstandingCell.getByText("AED")).toBeVisible();
  const digitsSpan = outstandingCell.locator("span").nth(1);
  await expect(digitsSpan).toHaveText(/1,?039,?487,?387,?377\.95|10,39,48,73,87,377\.95/);
  const amountWrapperBox = await outstandingCell.locator("> div").boundingBox();
  expect(amountWrapperBox).not.toBeNull();
  expect(amountWrapperBox!.width).toBeLessThanOrEqual(149);

  // Sticky right Actions: >= 116px, sticky right: 0, View stays on one line without Vi/e/w wrapping.
  expect(actionsBox!.width).toBeGreaterThanOrEqual(115.5);
  const actionsStyles = await actionsCell.evaluate((el) => {
    const s = getComputedStyle(el);
    return { position: s.position, right: s.right };
  });
  expect(actionsStyles.position).toBe("sticky");
  expect(actionsStyles.right).toBe("0px");

  const viewLink = actionsCell.getByRole("link", { name: /View/i });
  await expect(viewLink).toBeVisible();
  const [viewBox, viewStyles] = await Promise.all([
    viewLink.boundingBox(),
    viewLink.evaluate((el) => {
      const s = getComputedStyle(el);
      return { whiteSpace: s.whiteSpace };
    }),
  ]);
  expect(viewStyles.whiteSpace).toBe("nowrap");
  expect(viewBox).not.toBeNull();
  expect(viewBox!.height).toBeLessThanOrEqual(48);
  expect(viewBox!.x + viewBox!.width).toBeLessThanOrEqual(
    actionsBox!.x + actionsBox!.width + 1,
  );
}

test.describe("3-tier DataTable column wrapping & multi-line CurrencyAmount", () => {
  test("1280px desktop preserves columns with sidebar expanded and collapsed", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openInvoicesTable(page);
    await assertDesktopTableInvariants(page);

    await page.getByRole("button", { name: "Collapse sidebar" }).first().click();
    await assertDesktopTableInvariants(page);

    await page.getByRole("button", { name: "Expand sidebar" }).first().click();
    await assertDesktopTableInvariants(page);
  });

  test("1440px desktop preserves columns with sidebar expanded and collapsed", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openInvoicesTable(page);
    await assertDesktopTableInvariants(page);

    await page.getByRole("button", { name: "Collapse sidebar" }).first().click();
    await assertDesktopTableInvariants(page);
  });

  test("375px mobile renders stacked card layout with full amounts and single-line actions", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await openInvoicesTable(page);

    const row = page.locator("tbody tr", { hasText: "INV-0013" });
    await expect(row.getByText("LA TILIA AT VILLA NOVA")).toBeVisible();
    await expect(row.getByText("AED").first()).toBeVisible();
    await expect(
      row.getByText(/1,?039,?487,?387,?377\.95|10,39,48,73,87,377\.95/),
    ).toBeVisible();

    const viewLink = row.getByRole("link", { name: /View/i });
    const viewBox = await viewLink.boundingBox();
    expect(viewBox).not.toBeNull();
    expect(viewBox!.height).toBeLessThanOrEqual(48);

    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth,
    );
    expect(overflow).toBe(true);
  });
});
