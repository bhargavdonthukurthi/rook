import { useState } from "react";
import { expect, test, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useForm } from "react-hook-form";
import { Combobox, RHFCombobox, type ComboboxOption } from "./combobox";
import { FileUpload, validateFiles, type FileRejection } from "./file-upload";
import {
  MoneyInput,
  formatMinorText,
  parseMoneyText,
  RHFMoneyInput,
} from "./money-input";

const clients: ComboboxOption[] = [
  { value: "a", label: "Acme Ltd", description: "Dubai" },
  { value: "b", label: "Beta Corp" },
  { value: "c", label: "Closed Client", disabled: true },
  { value: "d", label: "Delta Works" },
];

function ComboboxHarness({
  onCreate,
  initial = null,
}: {
  onCreate?: (query: string) => void;
  initial?: string | null;
}) {
  const [value, setValue] = useState<string | null>(initial);
  return (
    <>
      <Combobox
        aria-label="Client"
        options={clients}
        value={value}
        onValueChange={setValue}
        onCreate={onCreate}
        clearable
      />
      <output>{value ?? "none"}</output>
    </>
  );
}

test("combobox exposes the ARIA combobox pattern and filters as the user types", async () => {
  const user = userEvent.setup();
  render(<ComboboxHarness />);
  const input = screen.getByRole("combobox", { name: "Client" });
  expect(input).toHaveAttribute("aria-expanded", "false");
  expect(input).not.toHaveAttribute("aria-controls");

  await user.click(input);
  expect(input).toHaveAttribute("aria-expanded", "true");
  const listbox = screen.getByRole("listbox");
  expect(input).toHaveAttribute("aria-controls", listbox.id);
  expect(screen.getAllByRole("option")).toHaveLength(4);

  await user.type(input, "del");
  const options = screen.getAllByRole("option");
  expect(options).toHaveLength(1);
  expect(options[0]).toHaveTextContent("Delta Works");
  expect(input).toHaveAttribute("aria-activedescendant", options[0]!.id);
  // Description text is searchable too.
  await user.clear(input);
  await user.type(input, "dubai");
  expect(screen.getByRole("option")).toHaveTextContent("Acme Ltd");
});

test("combobox keyboard: arrows skip disabled options, Home/End, Enter selects, Escape closes", async () => {
  const user = userEvent.setup();
  render(<ComboboxHarness />);
  const input = screen.getByRole("combobox", { name: "Client" });
  input.focus();
  await user.keyboard("{ArrowDown}");
  expect(input).toHaveAttribute("aria-expanded", "true");
  const active = () =>
    document.getElementById(input.getAttribute("aria-activedescendant") ?? "");
  expect(active()).toHaveTextContent("Acme Ltd");
  await user.keyboard("{ArrowDown}");
  expect(active()).toHaveTextContent("Beta Corp");
  await user.keyboard("{ArrowDown}");
  expect(active()).toHaveTextContent("Delta Works");
  await user.keyboard("{Home}");
  expect(active()).toHaveTextContent("Acme Ltd");
  await user.keyboard("{End}");
  expect(active()).toHaveTextContent("Delta Works");
  await user.keyboard("{ArrowUp}");
  expect(active()).toHaveTextContent("Beta Corp");
  await user.keyboard("{Enter}");
  expect(screen.getByText("b")).toBeVisible();
  expect(input).toHaveValue("Beta Corp");
  expect(input).toHaveAttribute("aria-expanded", "false");

  await user.keyboard("{ArrowDown}");
  expect(input).toHaveAttribute("aria-expanded", "true");
  // Reopening starts on the selected option.
  expect(active()).toHaveTextContent("Beta Corp");
  await user.keyboard("{Escape}");
  expect(input).toHaveAttribute("aria-expanded", "false");
  expect(input).toHaveValue("Beta Corp");
});

test("combobox Escape does not bubble to an enclosing dialog while the list is open", async () => {
  const user = userEvent.setup();
  const outer = vi.fn();
  render(
    <div role="presentation" onKeyDown={outer}>
      <ComboboxHarness />
    </div>,
  );
  const input = screen.getByRole("combobox");
  await user.click(input);
  await user.keyboard("{Escape}");
  expect(outer).not.toHaveBeenCalled();
});

test("combobox shows empty text, ignores disabled options and offers a create row", async () => {
  const user = userEvent.setup();
  const onCreate = vi.fn();
  render(<ComboboxHarness onCreate={onCreate} />);
  const input = screen.getByRole("combobox", { name: "Client" });
  await user.click(input);
  await user.click(screen.getByRole("option", { name: "Closed Client" }));
  expect(screen.getByText("none")).toBeVisible();

  await user.type(input, "Zeta");
  expect(screen.getAllByRole("option")).toHaveLength(1);
  const create = screen.getByRole("option", { name: 'Create "Zeta"' });
  await user.click(create);
  expect(onCreate).toHaveBeenCalledWith("Zeta");
});

test("combobox with no matches and no create handler renders the empty state", async () => {
  const user = userEvent.setup();
  render(<ComboboxHarness />);
  await user.type(screen.getByRole("combobox"), "zzz");
  expect(screen.queryByRole("option")).toBeNull();
  expect(screen.getAllByText("No results").length).toBeGreaterThan(0);
  expect(screen.getByRole("combobox")).not.toHaveAttribute("aria-controls");
});

test("an open combobox with nothing to list never points at a popup that is not there (ARIA 1.2, axe aria-required-attr)", async () => {
  const user = userEvent.setup();
  render(<ComboboxHarness />);
  const input = screen.getByRole("combobox", { name: "Client" });
  await user.click(input);
  expect(input).toHaveAttribute("aria-expanded", "true");
  expect(input).toHaveAttribute("aria-activedescendant");
  await user.type(input, "zzz");
  // No listbox is rendered, so the input is not expanded, controls nothing and has no active option; the empty text is
  // still announced through the status region.
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(input).toHaveAttribute("aria-expanded", "false");
  expect(input).not.toHaveAttribute("aria-controls");
  expect(input).not.toHaveAttribute("aria-activedescendant");
  expect(
    input.parentElement?.querySelector("[role=status]"),
  ).toHaveTextContent("No results");
  // Typing again brings the list back with a valid popup relationship.
  await user.clear(input);
  await user.type(input, "acme");
  expect(input).toHaveAttribute("aria-expanded", "true");
  expect(input).toHaveAttribute("aria-controls", screen.getByRole("listbox").id);
  const active = input.getAttribute("aria-activedescendant");
  expect(document.getElementById(active ?? "")).toHaveTextContent("Acme Ltd");
});

test("an open combobox list drops a stale active option when the options change under it", async () => {
  const user = userEvent.setup();
  const { rerender } = render(
    <Combobox
      aria-label="Client"
      options={clients}
      value={null}
      onValueChange={() => undefined}
      filterOptions={false}
      onQueryChange={() => undefined}
    />,
  );
  const input = screen.getByRole("combobox", { name: "Client" });
  await user.click(input);
  expect(input).toHaveAttribute("aria-activedescendant");
  // A server search answers with no rows while the old active index is still set.
  rerender(
    <Combobox
      aria-label="Client"
      options={[]}
      value={null}
      onValueChange={() => undefined}
      filterOptions={false}
      onQueryChange={() => undefined}
    />,
  );
  expect(input).not.toHaveAttribute("aria-activedescendant");
  expect(input).toHaveAttribute("aria-expanded", "false");
});

test("the scrolling combobox listbox is keyboard focusable and a click in it keeps focus in the input", async () => {
  const user = userEvent.setup();
  render(<ComboboxHarness />);
  const input = screen.getByRole("combobox", { name: "Client" });
  await user.click(input);
  const listbox = screen.getByRole("listbox");
  // axe scrollable-region-focusable: the scroll container itself is in the tab sequence (tabindex -1 does not count).
  expect(listbox).toHaveAttribute("tabindex", "0");
  expect(listbox).toHaveAttribute("aria-label", "Client");
  expect(input).toHaveAttribute("aria-controls", listbox.id);
  expect(fireEvent.mouseDown(listbox)).toBe(false);
  expect(input).toHaveFocus();
  // Tab leaves the field and closes the list, so the extra stop never traps focus.
  await user.tab();
  expect(screen.queryByRole("listbox")).toBeNull();
});

test("combobox with inlinePopup flows inline without fixed placement coordinates", async () => {
  const user = userEvent.setup();
  render(
    <Combobox
      aria-label="Client"
      options={clients}
      value={null}
      onValueChange={() => undefined}
      inlinePopup={true}
    />,
  );
  const input = screen.getByRole("combobox", { name: "Client" });
  await user.click(input);
  const popup = document.querySelector(".combobox-popup");
  expect(popup).toHaveClass("combobox-popup-inline");
  expect(popup?.getAttribute("style")).toBeNull();
});

test("combobox clear button resets the selection and disabled/invalid states are exposed", async () => {
  const user = userEvent.setup();
  const { rerender } = render(<ComboboxHarness initial="a" />);
  expect(screen.getByRole("combobox")).toHaveValue("Acme Ltd");
  await user.click(screen.getByRole("button", { name: "Clear selection" }));
  expect(screen.getByText("none")).toBeVisible();
  rerender(
    <Combobox
      aria-label="Client"
      options={clients}
      value={null}
      onValueChange={() => undefined}
      disabled
      invalid
    />,
  );
  expect(screen.getByRole("combobox")).toBeDisabled();
  expect(screen.getByRole("combobox")).toHaveAttribute("aria-invalid", "true");
});

test("combobox prevents pointer text selection on mousedown while idle and activates editing mode on typing", async () => {
  const user = userEvent.setup();
  render(<ComboboxHarness initial="a" />);
  const input = screen.getByRole("combobox", { name: "Client" }) as HTMLInputElement;
  const wrapper = input.closest(".combobox");

  expect(wrapper).not.toHaveAttribute("data-combobox-editing");
  // Mousedown while idle calls preventDefault() so Firefox/desktop browsers do not highlight or drag-select the label.
  expect(fireEvent.mouseDown(input)).toBe(false);

  await user.click(input);
  expect(input).toHaveAttribute("aria-expanded", "true");
  expect(input.selectionStart).toBe(input.selectionEnd);
  expect(wrapper).not.toHaveAttribute("data-combobox-editing");

  await user.keyboard("bet");
  expect(wrapper).toHaveAttribute("data-combobox-editing", "true");
  expect(input).toHaveValue("bet");
  expect(input).toHaveAttribute("aria-expanded", "true");
});

test("RHFCombobox is labelled, writes the option value and shows form errors", async () => {
  const user = userEvent.setup();
  function Form() {
    const form = useForm({ defaultValues: { client: "" } });
    return (
      <>
        <RHFCombobox
          control={form.control}
          name="client"
          label="Client"
          options={clients}
          required
        />
        <button
          type="button"
          onClick={() => form.setError("client", { message: "Pick a client." })}
        >
          fail
        </button>
        <output>value:{form.watch("client")}</output>
      </>
    );
  }
  render(<Form />);
  const input = screen.getByRole("combobox", { name: /Client/ });
  await user.click(input);
  await user.click(screen.getByRole("option", { name: /Delta Works/ }));
  expect(screen.getByText("value:d")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "fail" }));
  expect(screen.getByText("Pick a client.")).toBeVisible();
  expect(input).toHaveAttribute("aria-invalid", "true");
});

function MoneyHarness({
  currency,
  initial = null,
}: {
  currency: string;
  initial?: number | null;
}) {
  const [minor, setMinor] = useState<number | null>(initial);
  return (
    <>
      <MoneyInput
        aria-label="Amount"
        currency={currency}
        value={minor}
        onChange={setMinor}
      />
      <output>minor:{minor === null ? "null" : minor}</output>
    </>
  );
}

test("money input is a decimal text field that edits minor units and groups on blur", async () => {
  const user = userEvent.setup();
  render(<MoneyHarness currency="USD" />);
  const input = screen.getByRole("textbox", { name: "Amount" });
  expect(input).toHaveAttribute("type", "text");
  expect(input).toHaveAttribute("inputmode", "decimal");
  expect(screen.getByText("USD")).toBeVisible();
  await user.click(input);
  await user.type(input, "1234.5");
  // Raw text is untouched while typing.
  expect(input).toHaveValue("1234.5");
  expect(screen.getByText("minor:123450")).toBeVisible();
  await user.tab();
  expect(input).toHaveValue("1,234.50");
  await user.click(input);
  expect(input).toHaveValue("1234.50");
});

test("money input rejects extra fraction digits and non-numeric text per currency exponent", async () => {
  const user = userEvent.setup();
  const { unmount } = render(<MoneyHarness currency="USD" />);
  let input = screen.getByRole("textbox", { name: "Amount" });
  await user.type(input, "1.239abc");
  expect(input).toHaveValue("1.23");
  expect(screen.getByText("minor:123")).toBeVisible();
  unmount();

  // JPY has no fraction digits.
  const jpy = render(<MoneyHarness currency="JPY" />);
  input = screen.getByRole("textbox", { name: "Amount" });
  expect(input).toHaveAttribute("inputmode", "numeric");
  await user.type(input, "1500.5");
  expect(input).toHaveValue("15005");
  await user.tab();
  expect(input).toHaveValue("15,005");
  expect(screen.getByText("minor:15005")).toBeVisible();
  jpy.unmount();

  // KWD has three.
  render(<MoneyHarness currency="KWD" />);
  input = screen.getByRole("textbox", { name: "Amount" });
  await user.type(input, "2.3456");
  expect(input).toHaveValue("2.345");
  expect(screen.getByText("minor:2345")).toBeVisible();
});

test("money input is exact beyond float precision, bounded by safe integers, and clearable", async () => {
  expect(parseMoneyText("0.29", 2, false)).toEqual({
    ok: true,
    minor: 29,
    text: "0.29",
  });
  expect(parseMoneyText("1.005", 3, false)).toMatchObject({
    ok: true,
    minor: 1005,
  });
  expect(parseMoneyText("1,000.10", 2, false)).toMatchObject({
    ok: true,
    minor: 100010,
  });
  expect(parseMoneyText("90071992547409.92", 2, false)).toEqual({ ok: false });
  expect(parseMoneyText("-5", 2, false)).toEqual({ ok: false });
  expect(parseMoneyText("-5.5", 2, true)).toMatchObject({
    ok: true,
    minor: -550,
  });
  expect(parseMoneyText("", 2, false)).toMatchObject({ ok: true, minor: null });
  expect(parseMoneyText(".", 2, false)).toMatchObject({
    ok: true,
    minor: null,
  });
  expect(parseMoneyText("1.", 0, false)).toEqual({ ok: false });
  expect(formatMinorText(123456789, 2, true)).toBe("1,234,567.89");
  expect(formatMinorText(-5, 3, true)).toBe("-0.005");
  expect(formatMinorText(Number.MAX_SAFE_INTEGER + 2, 2, true)).toBe("");

  const user = userEvent.setup();
  render(<MoneyHarness currency="USD" initial={1050} />);
  const input = screen.getByRole("textbox", { name: "Amount" });
  expect(input).toHaveValue("10.50");
  await user.clear(input);
  expect(screen.getByText("minor:null")).toBeVisible();
});

test("money input exposes disabled/invalid and describes the currency", () => {
  render(
    <MoneyInput
      aria-label="Amount"
      currency="EUR"
      value={100}
      onChange={() => undefined}
      invalid
      disabled
    />,
  );
  const input = screen.getByRole("textbox", { name: "Amount" });
  expect(input).toBeDisabled();
  expect(input).toHaveAttribute("aria-invalid", "true");
  expect(input).toHaveAccessibleDescription("EUR");
  expect(input).toHaveValue("1.00");
});

test("RHFMoneyInput stores minor units in the form", async () => {
  const user = userEvent.setup();
  function Form() {
    const form = useForm<{ fee: number | null }>({
      defaultValues: { fee: null },
    });
    return (
      <>
        <RHFMoneyInput
          control={form.control}
          name="fee"
          label="Fee"
          currency="GBP"
        />
        <output>fee:{String(form.watch("fee"))}</output>
      </>
    );
  }
  render(<Form />);
  await user.type(screen.getByLabelText("Fee"), "12.34");
  expect(screen.getByText("fee:1234")).toBeVisible();
});

const file = (name: string, size: number, type: string) => {
  const result = new File(["x"], name, { type });
  Object.defineProperty(result, "size", { value: size });
  return result;
};

test("validateFiles checks extensions, mime wildcards and size with readable messages", () => {
  const pdf = file("a.pdf", 1024, "application/pdf");
  const png = file("b.PNG", 1024, "image/png");
  const exe = file("c.exe", 10, "application/octet-stream");
  const big = file("d.pdf", 6 * 1024 * 1024, "application/pdf");
  const result = validateFiles([pdf, png, exe, big], {
    accept: ".pdf,image/*",
    maxSizeBytes: 5 * 1024 * 1024,
  });
  expect(result.accepted).toEqual([pdf, png]);
  expect(result.rejected.map((item) => item.reason)).toEqual(["type", "size"]);
  expect(result.rejected[0]!.message).toContain("c.exe");
  expect(result.rejected[1]!.message).toContain(
    "6 MB is larger than the 5 MB limit",
  );
});

function UploadHarness({
  multiple = false,
  onReject,
}: {
  multiple?: boolean;
  onReject?: (items: FileRejection[]) => void;
}) {
  const [files, setFiles] = useState<File[]>([]);
  return (
    <FileUpload
      label="Receipt"
      value={files}
      onChange={setFiles}
      accept=".pdf,image/*"
      maxSizeBytes={5 * 1024 * 1024}
      multiple={multiple}
      onReject={onReject}
      progress={42}
    />
  );
}

test("file upload has a real labelled focusable input, lists selections and removes them", async () => {
  const user = userEvent.setup();
  render(<UploadHarness multiple />);
  const input = screen.getByLabelText(/Choose files/) as HTMLInputElement;
  expect(input).toHaveAttribute("type", "file");
  expect(input).toHaveAttribute("multiple");
  expect(input).toHaveAttribute("accept", ".pdf,image/*");
  expect(input).toHaveAccessibleDescription(
    /Accepted: \.pdf, image\/\*\. Maximum 5 MB per file\./,
  );
  await user.upload(input, [
    file("a.pdf", 2048, "application/pdf"),
    file("b.png", 5 * 1024 * 1024, "image/png"),
  ]);
  expect(screen.getByText("a.pdf")).toBeVisible();
  expect(screen.getByText("2 KB")).toBeVisible();
  // 5 MB must not read as 5120 KB.
  expect(
    screen.getByText("5 MB", { selector: ".file-upload-size" }),
  ).toBeVisible();
  expect(screen.getByRole("progressbar", { name: /Receipt/ })).toHaveAttribute(
    "aria-valuenow",
    "42",
  );
  await user.click(screen.getByRole("button", { name: "Remove a.pdf" }));
  expect(screen.queryByText("a.pdf")).toBeNull();
  expect(screen.getByText("b.png")).toBeVisible();
  expect(input).toHaveFocus();
});

test("file upload reports type and size errors as text and keeps valid files", async () => {
  const user = userEvent.setup({ applyAccept: false });
  const onReject = vi.fn();
  render(<UploadHarness multiple onReject={onReject} />);
  const input = screen.getByLabelText(/Choose files/);
  await user.upload(input, [
    file("ok.pdf", 100, "application/pdf"),
    file("bad.exe", 100, "application/octet-stream"),
    file("huge.pdf", 9 * 1024 * 1024, "application/pdf"),
  ]);
  expect(screen.getByText("ok.pdf")).toBeVisible();
  const alert = screen.getByRole("alert");
  expect(alert).toHaveTextContent("bad.exe: this file type is not allowed");
  expect(alert).toHaveTextContent(
    "huge.pdf: 9 MB is larger than the 5 MB limit",
  );
  expect(onReject).toHaveBeenCalledOnce();
  expect(input).toHaveAttribute("aria-invalid", "true");
});

test("single-file upload replaces the selection and accepts dropped files", () => {
  render(<UploadHarness />);
  const zone = document.querySelector(".file-upload-zone")!;
  fireEvent.dragEnter(zone, { dataTransfer: { files: [] } });
  expect(zone).toHaveAttribute("data-dragging");
  expect(screen.getByText("Drop to add")).toBeVisible();
  fireEvent.drop(zone, {
    dataTransfer: {
      files: [
        file("one.pdf", 10, "application/pdf"),
        file("two.pdf", 10, "application/pdf"),
      ],
    },
  });
  expect(zone).not.toHaveAttribute("data-dragging");
  expect(screen.getByText("one.pdf")).toBeVisible();
  expect(
    screen.queryByText("two.pdf", { selector: ".file-upload-name" }),
  ).toBeNull();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "only one file can be selected",
  );
});

test("disabled file upload ignores drops and disables the input", () => {
  const onChange = vi.fn();
  render(
    <FileUpload label="Receipt" value={[]} onChange={onChange} disabled />,
  );
  expect(screen.getByLabelText(/Choose file/)).toBeDisabled();
  const zone = document.querySelector(".file-upload-zone")!;
  fireEvent.drop(zone, {
    dataTransfer: { files: [file("a.pdf", 1, "application/pdf")] },
  });
  expect(onChange).not.toHaveBeenCalled();
});
