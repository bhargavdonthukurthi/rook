import type { Locator } from "@playwright/test";

/**
 * Picks an option in a searchable dropdown (a combobox, not a native select): open it, then click the option by its
 * visible label. Grouped options carry their group title in the accessible name, so the label is matched as a
 * prefix.
 */
export async function chooseOption(control: Locator, label: string) {
  await control.click();
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  await control
    .page()
    .getByRole("option", { name: new RegExp(`^${escaped}`) })
    .first()
    .click();
}
