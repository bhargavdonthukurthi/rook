import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Dialog } from "./dialogs";
import { Select } from "./select";

function InDialog({
  dirty,
  onOpenChange,
}: {
  dirty: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog
      open
      title="Pick someone"
      description="Choose a person"
      dirty={dirty}
      onOpenChange={onOpenChange}
    >
      <Select value="" aria-label="Person" onChange={() => undefined}>
        <option value="">Nobody</option>
        <option value="1">Asha</option>
        <option value="2">Bilal</option>
      </Select>
    </Dialog>
  );
}

describe("a dropdown inside a dialog", () => {
  it("closes only the list on the first Escape, then the dialog on the second", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(<InDialog dirty={false} onOpenChange={onOpenChange} />);
    await user.click(screen.getByLabelText("Person"));
    expect(await screen.findByRole("listbox")).toBeVisible();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeVisible();
    await user.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("never opens the discard prompt while only closing the list of a dirty dialog", async () => {
    const user = userEvent.setup();
    render(<InDialog dirty onOpenChange={() => undefined} />);
    await user.click(screen.getByLabelText("Person"));
    await screen.findByRole("listbox");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Pick someone" })).toBeVisible();
  });

  it("picks an option with the pointer without closing the dialog", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(<InDialog dirty={false} onOpenChange={onOpenChange} />);
    await user.click(screen.getByLabelText("Person"));
    await user.click(await screen.findByRole("option", { name: "Bilal" }));
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeVisible();
  });
});
