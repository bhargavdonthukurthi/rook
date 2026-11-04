import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useForm } from "react-hook-form";
import {
  COLOR_CONTRAST_GOOD_TEXT,
  COLOR_CONTRAST_LOW_TEXT,
  COLOR_FIELD_INVALID_TEXT,
  ColorField,
  DEFAULT_COLOR_SWATCHES,
  RHFColorField,
  type ColorFieldProps,
} from "./color-field";

/** A parent that owns the value, as every real caller does. `spy` sees every value the field reports. */
function Harness({
  initial = "#0F766E",
  spy,
  ...props
}: Partial<Omit<ColorFieldProps, "value" | "onChange">> & {
  initial?: string;
  spy?: (value: string) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <ColorField
        label="Accent colour"
        {...props}
        value={value}
        onChange={(next) => {
          spy?.(next);
          setValue(next);
        }}
      />
      <output aria-label="stored">{value}</output>
    </>
  );
}

const hexInput = () => screen.getByRole("textbox", { name: /hex code/i });
const picker = () => screen.getByLabelText(/colour picker/i);
const stored = () => screen.getByLabelText("stored");

describe("ColorField layout and naming", () => {
  it("is a labelled group with one named swatch button per colour and the two inputs", () => {
    render(<Harness />);
    const group = screen.getByRole("group", { name: "Accent colour" });
    const buttons = within(group).getAllByRole("button");
    expect(buttons).toHaveLength(DEFAULT_COLOR_SWATCHES.length);
    expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual(
      DEFAULT_COLOR_SWATCHES.map((hex) => hex.toUpperCase()),
    );
    expect(hexInput()).toHaveValue("#0F766E");
    expect(picker()).toHaveValue("#0f766e");
  });
  it("marks the current swatch pressed, with a check mark besides the colour", () => {
    render(<Harness initial="#1e3a8a" />);
    const pressed = screen
      .getAllByRole("button")
      .filter((button) => button.getAttribute("aria-pressed") === "true");
    expect(pressed.map((button) => button.getAttribute("aria-label"))).toEqual([
      "#1E3A8A",
    ]);
    expect(pressed[0]!.querySelector("svg")).not.toBeNull();
  });
  it("hands the colour to CSS as the --swatch custom property, never as a style colour", () => {
    render(<Harness />);
    const swatch = screen.getByRole("button", { name: "#BE123C" });
    expect(swatch.style.getPropertyValue("--swatch")).toBe("#BE123C");
    expect(swatch.style.backgroundColor).toBe("");
  });
  it("accepts a custom swatch list and drops entries that are not colours", () => {
    render(<Harness swatches={["#112233", "445566", "not-a-colour"]} />);
    expect(
      screen
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["#112233", "#445566"]);
  });
});

describe("hex text input", () => {
  it("reports a valid six-digit colour as it is typed, normalised, and keeps the typed text until blur", async () => {
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    await userEvent.clear(hexInput());
    await userEvent.type(hexInput(), "#1a73e8");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenLastCalledWith("#1A73E8");
    expect(hexInput()).toHaveValue("#1a73e8");
    await userEvent.tab();
    expect(hexInput()).toHaveValue("#1A73E8");
    expect(stored()).toHaveTextContent("#1A73E8");
  });
  it("accepts RRGGBB without the hash", async () => {
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    await userEvent.clear(hexInput());
    await userEvent.type(hexInput(), "1a73e8");
    expect(spy).toHaveBeenLastCalledWith("#1A73E8");
    await userEvent.tab();
    expect(hexInput()).toHaveValue("#1A73E8");
  });
  it("expands #RGB on blur, not while the user may still be typing", async () => {
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    await userEvent.clear(hexInput());
    await userEvent.type(hexInput(), "#1a7");
    expect(spy).not.toHaveBeenCalled();
    expect(screen.queryByText(COLOR_FIELD_INVALID_TEXT)).toBeNull();
    await userEvent.tab();
    expect(spy).toHaveBeenCalledExactlyOnceWith("#11AA77");
    expect(hexInput()).toHaveValue("#11AA77");
  });
  it("settles a #RGB colour on Enter too", async () => {
    render(<Harness />);
    await userEvent.clear(hexInput());
    await userEvent.type(hexInput(), "f0a{Enter}");
    expect(stored()).toHaveTextContent("#FF00AA");
    expect(hexInput()).toHaveValue("#FF00AA");
  });
  it("shows the inline error for an invalid draft and never reports garbage", async () => {
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    await userEvent.clear(hexInput());
    await userEvent.type(hexInput(), "#12zz");
    expect(screen.getByText(COLOR_FIELD_INVALID_TEXT)).toBeInTheDocument();
    expect(hexInput()).toBeInvalid();
    expect(hexInput()).toHaveValue("#12zz");
    await userEvent.tab();
    expect(spy).not.toHaveBeenCalled();
    expect(stored()).toHaveTextContent("#0F766E");
    // The bad text stays on screen with its error until the user fixes it or presses Escape.
    expect(hexInput()).toHaveValue("#12zz");
    expect(screen.getByText(COLOR_FIELD_INVALID_TEXT)).toBeInTheDocument();
  });
  it("treats an emptied field as invalid and does not report an empty colour", async () => {
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    await userEvent.clear(hexInput());
    expect(screen.getByText(COLOR_FIELD_INVALID_TEXT)).toBeInTheDocument();
    expect(spy).not.toHaveBeenCalled();
  });
  it("clears the error once the draft becomes valid", async () => {
    render(<Harness />);
    await userEvent.clear(hexInput());
    await userEvent.type(hexInput(), "#12");
    expect(screen.getByText(COLOR_FIELD_INVALID_TEXT)).toBeInTheDocument();
    await userEvent.type(hexInput(), "3456");
    expect(screen.queryByText(COLOR_FIELD_INVALID_TEXT)).toBeNull();
    expect(hexInput()).not.toBeInvalid();
  });
  it("keeps the last valid value when a longer invalid text follows a complete one", async () => {
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    await userEvent.clear(hexInput());
    await userEvent.type(hexInput(), "#1A73E8");
    await userEvent.type(hexInput(), "9");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(stored()).toHaveTextContent("#1A73E8");
    expect(screen.getByText(COLOR_FIELD_INVALID_TEXT)).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(hexInput()).toHaveValue("#1A73E8");
  });
  it("Escape resets the draft to the last valid value", async () => {
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    await userEvent.clear(hexInput());
    await userEvent.type(hexInput(), "oops");
    expect(screen.getByText(COLOR_FIELD_INVALID_TEXT)).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(hexInput()).toHaveValue("#0F766E");
    expect(screen.queryByText(COLOR_FIELD_INVALID_TEXT)).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });
  it("Escape with nothing to reset reaches the surroundings (a dialog can close); resetting a draft keeps it", async () => {
    const onKeyDown = vi.fn();
    document.addEventListener("keydown", onKeyDown);
    try {
      render(<Harness />);
      hexInput().focus();
      await userEvent.keyboard("{Escape}");
      expect(onKeyDown).toHaveBeenCalledTimes(1);
      await userEvent.type(hexInput(), "zz");
      onKeyDown.mockClear();
      await userEvent.keyboard("{Escape}");
      expect(onKeyDown).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener("keydown", onKeyDown);
    }
  });
  it("Enter over an invalid draft does not submit the surrounding form", async () => {
    const onSubmit = vi.fn((event: { preventDefault: () => void }) =>
      event.preventDefault(),
    );
    render(
      <form onSubmit={onSubmit}>
        <Harness />
        <button type="submit">Save</button>
      </form>,
    );
    await userEvent.clear(hexInput());
    await userEvent.type(hexInput(), "#12{Enter}");
    expect(onSubmit).not.toHaveBeenCalled();
    await userEvent.type(hexInput(), "3456{Enter}");
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
  it("drops stale draft text when the value changes from outside", async () => {
    const { rerender } = render(
      <ColorField label="Accent" value="#0F766E" onChange={() => undefined} />,
    );
    await userEvent.clear(hexInput());
    await userEvent.type(hexInput(), "#12");
    rerender(
      <ColorField label="Accent" value="#334155" onChange={() => undefined} />,
    );
    expect(hexInput()).toHaveValue("#334155");
    expect(screen.queryByText(COLOR_FIELD_INVALID_TEXT)).toBeNull();
  });
});

describe("legacy values", () => {
  it("shows RRGGBB without a hash as #RRGGBB and reports nothing until the user edits", () => {
    const spy = vi.fn();
    render(<Harness initial="a1b2c3" spy={spy} />);
    expect(hexInput()).toHaveValue("#A1B2C3");
    expect(picker()).toHaveValue("#a1b2c3");
    expect(spy).not.toHaveBeenCalled();
    expect(stored()).toHaveTextContent("a1b2c3");
  });
  it("emits the normalised form when the user edits", async () => {
    const spy = vi.fn();
    render(<Harness initial="a1b2c3" spy={spy} />);
    await userEvent.click(screen.getByRole("button", { name: "#334155" }));
    expect(spy).toHaveBeenCalledExactlyOnceWith("#334155");
  });
  it("shows a colour name as written, with no contrast claim and no pressed swatch", () => {
    render(<Harness initial="teal" />);
    expect(hexInput()).toHaveValue("teal");
    expect(screen.queryByText(COLOR_CONTRAST_GOOD_TEXT)).toBeNull();
    expect(screen.queryByText(COLOR_CONTRAST_LOW_TEXT)).toBeNull();
    expect(
      screen
        .getAllByRole("button")
        .some((button) => button.getAttribute("aria-pressed") === "true"),
    ).toBe(false);
    expect(picker()).toHaveValue("#000000");
  });
});

describe("swatches and the native colour input", () => {
  it("a swatch click reports the normalised colour and updates the text", async () => {
    const spy = vi.fn();
    render(<Harness spy={spy} swatches={["#abcdef", "#123"]} />);
    await userEvent.click(screen.getByRole("button", { name: "#ABCDEF" }));
    expect(spy).toHaveBeenCalledExactlyOnceWith("#ABCDEF");
    expect(hexInput()).toHaveValue("#ABCDEF");
    expect(screen.getByRole("button", { name: "#ABCDEF" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await userEvent.click(screen.getByRole("button", { name: "#112233" }));
    expect(spy).toHaveBeenLastCalledWith("#112233");
  });
  it("clicking the swatch that is already current reports nothing but drops a draft", async () => {
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    await userEvent.clear(hexInput());
    await userEvent.type(hexInput(), "zz");
    await userEvent.click(screen.getByRole("button", { name: "#0F766E" }));
    expect(spy).not.toHaveBeenCalled();
    expect(hexInput()).toHaveValue("#0F766E");
  });
  it("a native colour change reports an uppercase #RRGGBB", () => {
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    fireEvent.change(picker(), { target: { value: "#12ab34" } });
    expect(spy).toHaveBeenCalledExactlyOnceWith("#12AB34");
    expect(hexInput()).toHaveValue("#12AB34");
  });
});

describe("contrast hint", () => {
  it("says good contrast for a dark colour and low contrast for a pale one, in text", async () => {
    render(<Harness initial="#0F3284" />);
    expect(screen.getByText(COLOR_CONTRAST_GOOD_TEXT)).toBeInTheDocument();
    await userEvent.clear(hexInput());
    await userEvent.type(hexInput(), "#FFEB3B");
    expect(screen.getByText(COLOR_CONTRAST_LOW_TEXT)).toBeInTheDocument();
    expect(screen.queryByText(COLOR_CONTRAST_GOOD_TEXT)).toBeNull();
  });
  it("is part of the text field's description", () => {
    render(<Harness initial="#0F3284" />);
    const hint = screen.getByText(COLOR_CONTRAST_GOOD_TEXT);
    expect(hexInput().getAttribute("aria-describedby")).toContain(
      hint.closest("p")!.id,
    );
  });
});

describe("hint, error and disabled", () => {
  it("wires the hint and the error to the group and the text field with aria-describedby", () => {
    render(
      <Harness hint="Used for titles." error="Pick a darker colour." id="c" />,
    );
    const group = screen.getByRole("group", { name: "Accent colour" });
    expect(group).toHaveAccessibleDescription(
      "Used for titles. Pick a darker colour.",
    );
    expect(hexInput()).toBeInvalid();
    const ids = hexInput().getAttribute("aria-describedby")!.split(" ");
    expect(ids).toEqual(
      expect.arrayContaining(["c-hint", "c-error", "c-contrast"]),
    );
    expect(document.getElementById("c-hint")).toHaveTextContent(
      "Used for titles.",
    );
    expect(document.getElementById("c-error")).toHaveTextContent(
      "Pick a darker colour.",
    );
  });
  it("has no description and is valid when there is no hint or error", () => {
    render(<Harness initial="teal" />);
    expect(hexInput()).not.toBeInvalid();
    expect(hexInput()).not.toHaveAttribute("aria-describedby");
    expect(
      screen.getByRole("group", { name: "Accent colour" }),
    ).not.toHaveAttribute("aria-describedby");
  });
  it("points the text field at the draft error while the draft is invalid", async () => {
    render(<Harness id="d" />);
    await userEvent.clear(hexInput());
    await userEvent.type(hexInput(), "#1");
    expect(hexInput().getAttribute("aria-describedby")).toContain(
      "d-draft-error",
    );
    expect(hexInput()).toHaveAccessibleDescription(COLOR_FIELD_INVALID_TEXT);
  });
  it("uses the id as the base for its parts and the name on the text field", () => {
    render(<Harness id="brand" name="brand_color" />);
    expect(document.getElementById("brand")).toBe(
      screen.getByRole("group", { name: "Accent colour" }),
    );
    expect(hexInput()).toHaveAttribute("name", "brand_color");
  });
  it("disables every control and ignores clicks and typing", async () => {
    const spy = vi.fn();
    render(<Harness disabled spy={spy} />);
    expect(screen.getByRole("group")).toBeDisabled();
    for (const button of screen.getAllByRole("button"))
      expect(button).toBeDisabled();
    expect(hexInput()).toBeDisabled();
    expect(picker()).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "#BE123C" }));
    await userEvent.type(hexInput(), "abc");
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("keyboard", () => {
  it("reaches every swatch, the picker and the text field with Tab, in that order", async () => {
    render(<Harness />);
    const order = [
      ...DEFAULT_COLOR_SWATCHES.map((hex) => hex.toUpperCase()),
      "Accent colour colour picker",
      "Accent colour hex code",
    ];
    for (const name of order) {
      await userEvent.tab();
      expect(document.activeElement).toHaveAccessibleName(name);
    }
  });
  it("Enter and Space select the focused swatch", async () => {
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    screen.getByRole("button", { name: "#BE123C" }).focus();
    await userEvent.keyboard("{Enter}");
    expect(spy).toHaveBeenLastCalledWith("#BE123C");
    screen.getByRole("button", { name: "#6B21A8" }).focus();
    await userEvent.keyboard(" ");
    expect(spy).toHaveBeenLastCalledWith("#6B21A8");
    expect(stored()).toHaveTextContent("#6B21A8");
  });
});

describe("RHFColorField", () => {
  function Form({ defaultValue = "a1b2c3" }: { defaultValue?: string }) {
    const form = useForm({ defaultValues: { color: defaultValue } });
    return (
      <>
        <RHFColorField
          control={form.control}
          name="color"
          label="Brand colour"
          hint="Printed on documents."
        />
        <output aria-label="form value">{form.watch("color")}</output>
        <output aria-label="dirty">
          {String(form.formState.dirtyFields.color ?? false)}
        </output>
      </>
    );
  }
  it("shows the form value normalised without writing it back until the user edits", async () => {
    render(<Form />);
    expect(hexInput()).toHaveValue("#A1B2C3");
    expect(screen.getByLabelText("form value")).toHaveTextContent("a1b2c3");
    expect(screen.getByLabelText("dirty")).toHaveTextContent("false");
    expect(
      screen.getByRole("group", { name: "Brand colour" }),
    ).toHaveAccessibleDescription("Printed on documents.");
    await userEvent.click(screen.getByRole("button", { name: "#047857" }));
    expect(screen.getByLabelText("form value")).toHaveTextContent("#047857");
    expect(screen.getByLabelText("dirty")).toHaveTextContent("true");
  });
  it("writes a typed valid colour and a native pick to the form", async () => {
    render(<Form defaultValue="#0F766E" />);
    await userEvent.clear(hexInput());
    await userEvent.type(hexInput(), "1a73e8");
    expect(screen.getByLabelText("form value")).toHaveTextContent("#1A73E8");
    fireEvent.change(picker(), { target: { value: "#00ff00" } });
    expect(screen.getByLabelText("form value")).toHaveTextContent("#00FF00");
  });
  it("shows the form error and disables with the form", () => {
    function Failing() {
      const form = useForm({
        defaultValues: { color: "#0F766E" },
        disabled: true,
      });
      form.setError("color", { message: "Colour is required" });
      return <RHFColorField control={form.control} name="color" label="Tint" />;
    }
    render(<Failing />);
    expect(screen.getByText("Colour is required")).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Tint" })).toBeDisabled();
  });
});
