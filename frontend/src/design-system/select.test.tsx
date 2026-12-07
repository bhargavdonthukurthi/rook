import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useForm } from "react-hook-form";
import { RHFSelect, Select } from "./select";
import { chooseOption, optionLabels, searchAndChoose, shownOption } from "../test/select";

const people = Array.from({ length: 1000 }, (_, index) => `Person ${String(index + 1).padStart(4, "0")}`);

function Controlled({ onChange = () => undefined }: { onChange?: (value: string) => void }) {
  const [value, setValue] = useState("");
  return (
    <>
      <label>
        Person
        <Select
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            onChange(event.target.value);
          }}
        >
          <option value="">Everyone</option>
          {people.map((name, index) => (
            <option key={name} value={String(index + 1)}>
              {name}
            </option>
          ))}
        </Select>
      </label>
      <output aria-label="value">{value}</output>
    </>
  );
}

describe("Select (searchable dropdown)", () => {
  it("shows the chosen option's label and reports its value like a native select", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Controlled onChange={onChange} />);
    const control = screen.getByLabelText("Person");
    expect(shownOption(control)).toBe("Everyone");
    await chooseOption(user, control, "Person 0007");
    expect(onChange).toHaveBeenCalledWith("7");
    expect(screen.getByLabelText("value")).toHaveTextContent("7");
    expect(shownOption(control)).toBe("Person 0007");
  });

  it("narrows a thousand names as you type instead of making you scroll", async () => {
    const user = userEvent.setup();
    render(<Controlled />);
    const control = screen.getByLabelText("Person");
    await searchAndChoose(user, control, "0731", "Person 0731");
    expect(screen.getByLabelText("value")).toHaveTextContent("731");
  });

  it("renders at most 200 matches and says to keep typing", async () => {
    const user = userEvent.setup();
    render(<Controlled />);
    const labels = await optionLabels(user, screen.getByLabelText("Person"));
    expect(labels).toHaveLength(200);
    await user.click(screen.getByLabelText("Person"));
    expect(screen.getByText(/Keep typing to narrow the list/)).toBeVisible();
  });

  it("matches anywhere in the label, ignoring case, and says when nothing matches", async () => {
    const user = userEvent.setup();
    render(
      <Select value="" onChange={() => undefined} aria-label="Colour">
        <option value="">Any</option>
        <option value="r">Dark Red</option>
        <option value="b">Light Blue</option>
      </Select>,
    );
    const control = screen.getByLabelText("Colour");
    await user.click(control);
    await user.type(control, "bLu");
    expect(await screen.findAllByRole("option")).toHaveLength(1);
    await user.clear(control);
    await user.type(control, "zzz");
    // Shown in the list and announced to screen readers.
    expect((await screen.findAllByText("No matches")).length).toBeGreaterThan(0);
  });

  it("supports the keyboard: arrows move, Enter picks, Escape closes without changing", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Controlled onChange={onChange} />);
    const control = screen.getByLabelText("Person");
    await user.click(control);
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    expect(onChange).toHaveBeenCalledTimes(1);
    await user.click(control);
    await user.keyboard("{Escape}");
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("flattens optgroups and lets the group title be searched", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <Select value="" onChange={(event) => onChange(event.target.value)} aria-label="Section">
        <optgroup label="Account">
          <option value="profile">Profile</option>
        </optgroup>
        <optgroup label="Workspace">
          <option value="modules">Modules</option>
        </optgroup>
      </Select>,
    );
    const control = screen.getByLabelText("Section");
    await user.click(control);
    await user.type(control, "workspace");
    await user.click(await screen.findByRole("option"));
    expect(onChange).toHaveBeenCalledWith("modules");
  });

  it("works uncontrolled with a default value and when disabled", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <Select defaultValue="b" aria-label="Pick">
        <option value="a">Alpha</option>
        <option value="b">Beta</option>
      </Select>,
    );
    const control = screen.getByLabelText("Pick");
    expect(shownOption(control)).toBe("Beta");
    await chooseOption(user, control, "Alpha");
    expect(shownOption(control)).toBe("Alpha");
    rerender(
      <Select defaultValue="a" disabled aria-label="Pick">
        <option value="a">Alpha</option>
      </Select>,
    );
    expect(screen.getByLabelText("Pick")).toBeDisabled();
  });

  it("binds to react-hook-form through RHFSelect", async () => {
    const user = userEvent.setup();
    function Form() {
      const form = useForm({ defaultValues: { size: "m" } });
      return (
        <>
          <RHFSelect
            control={form.control}
            name="size"
            label="Size"
            options={[
              { value: "s", label: "Small" },
              { value: "m", label: "Medium" },
              { value: "l", label: "Large" },
            ]}
          />
          <output aria-label="size">{form.watch("size")}</output>
        </>
      );
    }
    render(<Form />);
    const control = screen.getByLabelText("Size");
    expect(shownOption(control)).toBe("Medium");
    await searchAndChoose(user, control, "lar", "Large");
    expect(screen.getByLabelText("size")).toHaveTextContent("l");
  });

  it("does not select text on focus or click, and still replaces label on typing", async () => {
    const user = userEvent.setup();
    render(<Controlled />);
    const control = screen.getByLabelText("Person") as HTMLInputElement;

    await user.click(control);
    expect(control).toHaveAttribute("aria-expanded", "true");
    expect(control.selectionStart).toBe(control.selectionEnd);
    expect(control.closest(".combobox")).not.toHaveAttribute("data-combobox-editing");

    // Clicking again keeps the list open without selecting text or resetting the option list.
    await user.click(control);
    expect(control).toHaveAttribute("aria-expanded", "true");
    expect(control.selectionStart).toBe(control.selectionEnd);

    // First typed letter starts a fresh query cleanly.
    await user.keyboard("0731");
    expect(control.closest(".combobox")).toHaveAttribute("data-combobox-editing", "true");
    expect(control).toHaveValue("0731");
  });
});
