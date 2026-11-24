import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NumberField, NumberInput, rangeHint } from "./number-field";

function Box({
  start = 0.5,
  onValue = () => {},
}: {
  start?: number;
  onValue?: (value: number) => void;
}) {
  const [value, setValue] = useState(start);
  return (
    <NumberField
      label="Thickness"
      unit="pt"
      min={0.25}
      max={6}
      step={0.25}
      value={value}
      onChange={(next) => {
        setValue(next);
        onValue(next);
      }}
    />
  );
}

describe("NumberField", () => {
  it("says what it accepts", () => {
    render(<Box />);
    expect(screen.getByLabelText("Thickness (pt)")).toHaveAccessibleDescription(
      "Allowed: 0.25 to 6 pt.",
    );
    expect(rangeHint(2, 100)).toBe("Allowed: 2 to 100");
  });

  it("lets 0.75 be typed even though 0 is below the minimum on the way", async () => {
    const user = userEvent.setup();
    const seen = vi.fn();
    render(<Box onValue={seen} />);
    const box = screen.getByLabelText("Thickness (pt)");
    await user.clear(box);
    await user.type(box, "0.75");
    expect(box).toHaveValue("0.75");
    expect(seen).toHaveBeenLastCalledWith(0.75);
    // Nothing out of range (the lone 0, the empty box) was ever stored.
    expect(seen.mock.calls.flat().every((n) => n >= 0.25 && n <= 6)).toBe(true);
  });

  it("never stores 0 for an empty box: leaving it puts the old value back", async () => {
    const user = userEvent.setup();
    const seen = vi.fn();
    render(<Box start={2} onValue={seen} />);
    const box = screen.getByLabelText("Thickness (pt)");
    await user.clear(box);
    expect(seen).not.toHaveBeenCalled();
    await user.tab();
    expect(box).toHaveValue("2");
    expect(seen).not.toHaveBeenCalled();
  });

  it("snaps an out-of-range number into range on blur and on Enter, and Enter never submits a form", async () => {
    const user = userEvent.setup();
    const seen = vi.fn();
    const submit = vi.fn((event: { preventDefault: () => void }) =>
      event.preventDefault(),
    );
    render(
      <form onSubmit={submit}>
        <Box onValue={seen} />
      </form>,
    );
    const box = screen.getByLabelText("Thickness (pt)");
    await user.clear(box);
    await user.type(box, "40");
    // The 4 on the way was in range; the 40 is held back, not stored.
    expect(seen).toHaveBeenLastCalledWith(4);
    expect(box).toHaveValue("40");
    await user.tab();
    expect(seen).toHaveBeenLastCalledWith(6);
    expect(box).toHaveValue("6");

    await user.clear(box);
    await user.type(box, "0.1{Enter}");
    expect(seen).toHaveBeenLastCalledWith(0.25);
    expect(box).toHaveValue("0.25");
    expect(submit).not.toHaveBeenCalled();
  });

  it("steps with the arrow keys within the range", async () => {
    const user = userEvent.setup();
    const seen = vi.fn();
    render(<Box start={5.9} onValue={seen} />);
    const box = screen.getByLabelText("Thickness (pt)");
    await user.click(box);
    await user.keyboard("{ArrowUp}{ArrowUp}");
    expect(seen).toHaveBeenLastCalledWith(6);
    await user.keyboard("{ArrowDown}");
    expect(seen).toHaveBeenLastCalledWith(5.75);
  });
});

describe("NumberInput", () => {
  it("is named by its label, keeps what is typed and never stores an empty box", async () => {
    const user = userEvent.setup();
    const seen = vi.fn();
    render(
      <NumberInput
        label="Column 2 width"
        unit="%"
        min={2}
        max={100}
        value={60}
        onChange={seen}
      />,
    );
    const box = screen.getByRole("textbox", { name: "Column 2 width (%)" });
    await user.clear(box);
    expect(seen).not.toHaveBeenCalled();
    await user.type(box, "45");
    expect(seen).toHaveBeenLastCalledWith(45);
    expect(box).toHaveAttribute("title", "Allowed: 2 to 100 %");
  });
});
