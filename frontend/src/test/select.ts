import { screen, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";

/**
 * Every dropdown in the app is a searchable combobox: the control is a text input that opens a listbox. These helpers
 * replace `user.selectOptions(select, ...)` and the native-select assertions.
 */
const labelOf = (option: HTMLElement) =>
  option.querySelector(".combobox-option-label")?.textContent ?? option.textContent ?? "";

const matchesLabel = (option: HTMLElement, wanted: string | RegExp) =>
  typeof wanted === "string" ? labelOf(option) === wanted : wanted.test(labelOf(option));

/** Open the dropdown and pick the option whose label equals (or matches) `option`. */
export async function chooseOption(
  user: UserEvent,
  control: HTMLElement,
  option: string | RegExp,
): Promise<void> {
  await user.click(control);
  const listbox = await screen.findByRole("listbox");
  const found = within(listbox)
    .getAllByRole("option")
    .find((candidate) => matchesLabel(candidate, option));
  if (!found) {
    const labels = within(listbox)
      .getAllByRole("option")
      .map(labelOf)
      .join(", ");
    throw new Error(`No option ${String(option)} in [${labels}]`);
  }
  await user.click(found);
}

/** Type to search, then pick the option (this is what a person does with a long list). */
export async function searchAndChoose(
  user: UserEvent,
  control: HTMLElement,
  query: string,
  option: string | RegExp,
): Promise<void> {
  await user.click(control);
  await user.clear(control);
  await user.type(control, query);
  const listbox = await screen.findByRole("listbox");
  const found = within(listbox)
    .getAllByRole("option")
    .find((candidate) => matchesLabel(candidate, option));
  if (!found) throw new Error(`No option ${String(option)} after searching "${query}"`);
  await user.click(found);
}

/** The labels currently offered, with the dropdown opened (and closed again with Escape). */
export async function optionLabels(user: UserEvent, control: HTMLElement): Promise<string[]> {
  await user.click(control);
  const listbox = await screen.findByRole("listbox");
  const labels = within(listbox).getAllByRole("option").map(labelOf);
  await user.keyboard("{Escape}");
  return labels;
}

/** The label shown in the closed dropdown (a native select would expose the value; this is what the person sees). */
export function shownOption(control: HTMLElement): string {
  return (control as HTMLInputElement).value;
}
