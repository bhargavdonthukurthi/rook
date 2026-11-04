import { test, expect } from "@playwright/test";
import { chooseOption } from "./fixtures/select";
for (const kind of ["invoices", "quotes"]) {
  for (const mode of ["new", "edit"]) {
    test(`${kind} ${mode} editor has spaced commands and padded panels`, async ({
      page,
    }, info) => {
      await page.goto("/login");
      await page.getByLabel("Email or username").fill("owner");
      await page.getByLabel(/^Password/).fill("password");
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await page
        .getByRole("button", { name: "Open Alpha", exact: true })
        .click();
      await page.goto(
        mode === "new"
          ? `/org/21/${kind}/new?clientId=4`
          : `/org/21/${kind}/${kind === "invoices" ? 8 : 9}/edit`,
      );
      const command = page.locator(".document-editor-commandbar");
      await expect(command).toBeVisible();
      await expect(page.locator(".document-paper-sheet")).toHaveCount(0);
      await expect(
        page.locator(".document-editor-top > .document-editor-metadata"),
      ).toBeVisible();
      // One "Document design" row replaces the old preset select, PDF layout select and Customize button.
      await expect(
        page.getByRole("combobox", { name: "Document design", exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", {
          name: "Customise this document",
          exact: true,
        }),
      ).toHaveCount(1);
      await expect(
        page.getByRole("combobox", { name: "PDF layout", exact: true }),
      ).toHaveCount(0);
      // The page layout is chosen in the Page section of the customise dialog.
      await page
        .getByRole("button", { name: "Customise this document", exact: true })
        .click();
      const dialog = page.getByRole("dialog", {
        name: "Customise this document",
        exact: true,
      });
      await expect(dialog).toBeVisible();
      await dialog.getByRole("button", { name: "Page", exact: true }).click();
      await chooseOption(
        dialog.getByRole("combobox", { name: "Paper and margins", exact: true }),
        "Compact",
      );
      await dialog
        .getByRole("button", { name: "Apply to this document", exact: true })
        .click();
      await expect(dialog).toHaveCount(0);
      await expect(
        page.getByRole("combobox", { name: "Document design", exact: true }),
      ).toHaveValue("Custom for this document");

      if (mode === "new" || kind === "invoices") {
        // The saved-client picker is a combobox: it shows the selected client's name, not the id.
        await expect(
          page.getByRole("combobox", { name: "Saved client", exact: true }),
        ).toHaveValue("Legal Client");
        await expect(
          page.getByRole("button", { name: "Remove selected client" }),
        ).toBeVisible();
      }
      await page.evaluate(() => document.fonts.ready);
      if (kind === "invoices" && mode === "edit") {
        await expect(
          page.getByRole("cell", { name: /KWD\s*6\.246/ }),
        ).toBeVisible();
      }
      const layout = await page.evaluate(() => {
        const title = document.querySelector(".document-editor-command-title")!;
        const actions = document.querySelector(
          ".document-editor-command-actions",
        )!;
        const panel = document.querySelector(".document-editor-metadata")!;
        const titleStyle = getComputedStyle(title),
          actionStyle = getComputedStyle(actions),
          panelStyle = getComputedStyle(panel);
        const elements = [
          ...document.querySelectorAll(
            ".document-editor-commandbar button, .document-editor-commandbar input[role='combobox'], .document-editor-commandbar h1",
          ),
        ];
        return {
          gap: parseFloat(titleStyle.columnGap) || 0,
          actionsGap: parseFloat(actionStyle.columnGap) || 0,
          panelTop: parseFloat(panelStyle.paddingTop),
          panelLeft: parseFloat(panelStyle.paddingLeft),
          radius: parseFloat(panelStyle.borderTopLeftRadius),
          overflow: document.documentElement.scrollWidth - innerWidth,
          overflowNodes: [
            ...document.querySelectorAll(".document-editor-page *"),
          ]
            .filter((e) => e.getBoundingClientRect().right > innerWidth + 1)
            .map((e) => ({
              tag: e.tagName,
              cls: e.className,
              right: e.getBoundingClientRect().right,
            }))
            .slice(-12),
          outside: elements
            .filter((e) => e.getBoundingClientRect().right > innerWidth + 1)
            .map((e) => e.textContent),
        };
      });
      expect(layout.gap).toBeGreaterThanOrEqual(8);
      expect(layout.actionsGap).toBeGreaterThanOrEqual(8);
      expect(layout.panelTop).toBeGreaterThanOrEqual(16);
      expect(layout.panelLeft).toBeGreaterThanOrEqual(16);
      expect(layout.radius).toBeGreaterThanOrEqual(4);
      await page.screenshot({
        path: info.outputPath(`${kind}-${mode}-editor.png`),
        fullPage: true,
      });
      expect(
        layout.overflow,
        JSON.stringify(layout.overflowNodes),
      ).toBeLessThanOrEqual(1);
      expect(layout.outside).toEqual([]);
      await page.screenshot({
        path: info.outputPath(`${kind}-${mode}-editor.png`),
        fullPage: true,
      });
    });
  }
}
