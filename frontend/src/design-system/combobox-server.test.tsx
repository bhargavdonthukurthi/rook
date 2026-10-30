import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Combobox, type ComboboxOption } from "./combobox";

const options: ComboboxOption[] = [
  { value: "1", label: "Alpha", description: "north" },
  { value: "2", label: "Bravo", description: "south" },
  { value: "3", label: "Charlie" },
];

function Harness(props: Partial<React.ComponentProps<typeof Combobox>>) {
  const [value, setValue] = useState<string | null>(null);
  return (
    <Combobox
      aria-label="Pick"
      options={options}
      value={value}
      onValueChange={setValue}
      {...props}
    />
  );
}

describe("Combobox for options a server searches", () => {
  it("reports what is typed, and an empty text when the list closes", async () => {
    const onQueryChange = vi.fn();
    render(<Harness onQueryChange={onQueryChange} />);
    const input = screen.getByRole("combobox", { name: "Pick" });
    await userEvent.click(input);
    await userEvent.type(input, "br");
    expect(onQueryChange.mock.calls.map((call) => call[0])).toEqual([
      "b",
      "br",
    ]);
    await userEvent.keyboard("{Escape}");
    expect(onQueryChange).toHaveBeenLastCalledWith("");
  });

  it("lists the options as given when they are already filtered (filterOptions false)", async () => {
    render(<Harness filterOptions={false} />);
    const input = screen.getByRole("combobox", { name: "Pick" });
    await userEvent.type(input, "zzz");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Alphanorth",
      "Bravosouth",
      "Charlie",
    ]);
  });

  it("still filters by label and description by default", async () => {
    render(<Harness />);
    const input = screen.getByRole("combobox", { name: "Pick" });
    await userEvent.type(input, "sou");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Bravosouth",
    ]);
  });

  it("shows a footer line, a searching line, and an action under the empty text", async () => {
    const onAdd = vi.fn();
    const { rerender } = render(
      <Harness footerText="Showing the first 3 of 99." />,
    );
    const input = screen.getByRole("combobox", { name: "Pick" });
    await userEvent.click(input);
    expect(screen.getByText("Showing the first 3 of 99.")).toBeVisible();
    await userEvent.keyboard("{Escape}");

    rerender(<Harness loading options={[]} />);
    await userEvent.click(input);
    expect(screen.getAllByText("Searching…").length).toBeGreaterThan(0);
    await userEvent.keyboard("{Escape}");

    rerender(
      <Harness
        options={[]}
        emptyText="No customers yet"
        emptyAction={<button onClick={onAdd}>Add one</button>}
      />,
    );
    await userEvent.click(input);
    expect(screen.getAllByText("No customers yet").length).toBeGreaterThan(0);
    // Clicking it does not first close the list (and so unmount the button) through the input losing focus.
    await userEvent.click(screen.getByRole("button", { name: "Add one" }));
    expect(onAdd).toHaveBeenCalledOnce();
  });

  it("does no matching work while closed, and lowercases each option once per opening", async () => {
    const many = Array.from({ length: 300 }, (_, i) => ({
      value: String(i),
      label: `Item ${i}`,
    }));
    const map = vi.spyOn(many, "map");
    const { rerender } = render(<Harness options={many} />);
    rerender(<Harness options={many} />);
    expect(map).not.toHaveBeenCalled();
    const input = screen.getByRole("combobox", { name: "Pick" });
    await userEvent.click(input);
    const opened = map.mock.calls.length;
    await userEvent.type(input, "Item 29");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Item 29",
      "Item 290",
      "Item 291",
      "Item 292",
      "Item 293",
      "Item 294",
      "Item 295",
      "Item 296",
      "Item 297",
      "Item 298",
      "Item 299",
    ]);
    // Typing filtered the already lowercased copy: the options were not mapped again.
    expect(map.mock.calls.length).toBe(opened);
  });
});
