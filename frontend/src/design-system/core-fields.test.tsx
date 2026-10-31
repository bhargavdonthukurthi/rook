import { expect, test } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useForm } from "react-hook-form";
import * as controls from "./controls";
import { RHFSelect } from "./select";
import { chooseOption } from "../test/select";
test("shared RHF select and checkbox expose labels and controlled form values", async () => {
  expect(RHFSelect).toBeTypeOf("function");
  expect(controls).toHaveProperty("RHFCheckbox");
  function Form() {
    const form = useForm({ defaultValues: { choice: "a", flag: false } });
    return (
      <>
        <RHFSelect
          control={form.control}
          name="choice"
          label="Choice"
          options={[
            { value: "a", label: "A" },
            { value: "b", label: "B" },
          ]}
        />
        <controls.RHFCheckbox control={form.control} name="flag" label="Flag" />
        <output>
          {form.watch("choice")}:{String(form.watch("flag"))}
        </output>
      </>
    );
  }
  const user = userEvent.setup();
  render(<Form />);
  await chooseOption(user, screen.getByLabelText("Choice"), "B");
  await user.click(screen.getByLabelText("Flag"));
  expect(screen.getByText("b:true")).toBeVisible();
});

test("shared RHF textarea preserves multiline addresses and bank details", async () => {
  expect(controls).toHaveProperty("RHFTextarea");
  function Form() {
    const form = useForm({ defaultValues: { address: "" } });
    return (
      <>
        <controls.RHFTextarea
          control={form.control}
          name="address"
          label="Address"
        />
        <output>{JSON.stringify(form.watch("address"))}</output>
      </>
    );
  }
  const user = userEvent.setup();
  render(<Form />);
  await user.type(screen.getByLabelText("Address"), "First{enter}Second");
  expect(screen.getByText('"First\\nSecond"')).toBeVisible();
});
