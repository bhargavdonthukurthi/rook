import type { Locator } from "@playwright/test";

/**
 * Picks an option in a searchable dropdown (a combobox, not a native select): open it, then click the option by its
 * visible label. Grouped options carry their group title in the accessible name, so the label is matched as a
 * prefix.
 */
export async function chooseOption(control: Locator, label: string) {
  await control.click();
  // Type to filter first: long lists (e.g. countries) render only the first
  // maxResults options until the query narrows them. Keyboard input engages
  // the combobox filter reliably (a value fill does not) and avoids strict-mode
  // conflicts between the combobox input and its same-named listbox.
  await control.page().keyboard.type(label, { delay: 5 });
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  await control
    .page()
    .getByRole("option", { name: new RegExp(`^${escaped}`) })
    .first()
    .click();
}
