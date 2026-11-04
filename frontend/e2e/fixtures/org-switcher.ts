import type { Page } from "@playwright/test";

/**
 * Picks an organization in the shell's searchable switcher (a combobox, not a native select).
 * The option's accessible name is "<name> <role>", so it is matched by prefix.
 */
export async function chooseOrganization(page: Page, name: string) {
  await page
    .getByRole("combobox", { name: "Organization", exact: true })
    .click();
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  await page.getByRole("option", { name: new RegExp(`^${escaped}`) }).click();
}
