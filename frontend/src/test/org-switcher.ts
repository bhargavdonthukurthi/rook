import { screen } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";

/** Picks an organization in the shell's searchable switcher (a combobox, not a native select). */
export async function chooseOrganization(user: UserEvent, name: string) {
  await user.click(screen.getByRole("combobox", { name: "Organization" }));
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  await user.click(
    await screen.findByRole("option", { name: new RegExp(`^${escaped}`) }),
  );
}
