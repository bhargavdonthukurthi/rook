import { useState } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Editor } from "@tiptap/react";
import { stubProseMirrorDom } from "../test/prosemirror-dom";
import { chooseOption, searchAndChoose } from "../test/select";
import { RichTextEditor, unknownVariables, type RichTextEditorProps } from "./rich-text-editor";

beforeAll(stubProseMirrorDom);

const VARIABLES = [
  { key: "doc.reference", label: "Reference number", group: "Document" },
  { key: "client.name", label: "Client name", group: "Client" },
  { key: "totals.total", label: "Total", group: "Totals" },
];

function Harness({
  initial = "",
  spy,
  ...props
}: Partial<Omit<RichTextEditorProps, "value" | "onChange">> & {
  initial?: string;
  spy?: (html: string) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <RichTextEditor
        ariaLabel="Content"
        variables={VARIABLES}
        {...props}
        value={value}
        onChange={(html) => {
          spy?.(html);
          setValue(html);
        }}
      />
      <output aria-label="stored">{value}</output>
    </>
  );
}

// The first lazy import of the editor chunk is slow under a cold transform.
const surface = () => screen.findByRole("textbox", { name: "Content" }, { timeout: 15000 });
const notes = () => document.querySelector<HTMLElement>(".rte-notes") as HTMLElement;
const stored = () => screen.getByLabelText("stored").textContent;
/** Tiptap puts the editor on the editing element, which lets a test select text without a layout engine. */
const editorOf = (element: HTMLElement) => (element as HTMLElement & { editor: Editor }).editor;
const button = (name: string) => screen.getByRole("button", { name });

async function ready(initial = "", props: Partial<RichTextEditorProps> = {}) {
  const spy = vi.fn();
  const view = render(<Harness initial={initial} spy={spy} {...props} />);
  const element = await surface();
  return { ...view, spy, element, editor: editorOf(element) };
}
const selectAll = (editor: Editor) => act(() => void editor.commands.selectAll());

describe("RichTextEditor loading", () => {
  it("shows a skeleton first, then the editor", async () => {
    render(<Harness initial="<p>Hello</p>" />);
    expect(screen.getByText("Loading text editor")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Content" })).toBeNull();
    expect(await surface()).toHaveTextContent("Hello");
    expect(screen.queryByText("Loading text editor")).toBeNull();
  });
});

describe("RichTextEditor toolbar and names", () => {
  it("has a labelled toolbar with named buttons and a named editing surface", async () => {
    await ready();
    const toolbar = screen.getByRole("toolbar", { name: "Text formatting" });
    for (const name of [
      "Bold",
      "Italic",
      "Underline",
      "Bullet list",
      "Numbered list",
      "Align left",
      "Align centre",
      "Align right",
      "Justify",
      "Undo",
      "Redo",
    ])
      expect(within(toolbar).getByRole("button", { name })).toBeInTheDocument();
    expect(within(toolbar).getByRole("group", { name: "Text alignment" })).toBeInTheDocument();
    expect(within(toolbar).getByRole("combobox", { name: "Text style" })).toBeInTheDocument();
    expect(within(toolbar).getByRole("combobox", { name: "Insert variable" })).toBeInTheDocument();
    const text = await surface();
    expect(text).toHaveAttribute("aria-multiline", "true");
    expect(text).toHaveAttribute("dir", "auto");
    expect(text).toHaveAttribute("contenteditable", "true");
  });

  it("is a roving tabindex group moved by the arrow keys", async () => {
    const user = userEvent.setup();
    await ready();
    const buttons = within(screen.getByRole("toolbar")).getAllByRole("button");
    expect(buttons.filter((b) => b.tabIndex === 0)).toHaveLength(1);
    expect(button("Bold").tabIndex).toBe(0);
    button("Bold").focus();
    await user.keyboard("{ArrowRight}");
    expect(button("Italic")).toHaveFocus();
    expect(button("Italic").tabIndex).toBe(0);
    expect(button("Bold").tabIndex).toBe(-1);
    await user.keyboard("{End}");
    expect(button("Redo")).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(button("Bold")).toHaveFocus();
    await user.keyboard("{ArrowLeft}");
    expect(button("Redo")).toHaveFocus();
    await user.keyboard("{Home}");
    expect(button("Bold")).toHaveFocus();
    expect(buttons.filter((b) => b.tabIndex === 0)).toHaveLength(1);
  });

  it("has no variable picker without a catalogue", async () => {
    render(<Harness variables={undefined} />);
    await surface();
    expect(screen.queryByRole("combobox", { name: "Insert variable" })).toBeNull();
  });
});

describe("RichTextEditor formatting", () => {
  it("toggles marks, reflects them in aria-pressed and writes strong, em and u", async () => {
    const user = userEvent.setup();
    const { editor } = await ready("<p>Hello</p>");
    selectAll(editor);
    expect(button("Bold")).toHaveAttribute("aria-pressed", "false");
    await user.click(button("Bold"));
    await user.click(button("Italic"));
    await user.click(button("Underline"));
    expect(button("Bold")).toHaveAttribute("aria-pressed", "true");
    expect(button("Italic")).toHaveAttribute("aria-pressed", "true");
    expect(button("Underline")).toHaveAttribute("aria-pressed", "true");
    const html = stored() ?? "";
    expect(html).toContain("<strong>");
    expect(html).toContain("<em>");
    expect(html).toContain("<u>");
    expect(html).toContain("Hello");
    await user.click(button("Bold"));
    expect(button("Bold")).toHaveAttribute("aria-pressed", "false");
    expect(stored()).not.toContain("<strong>");
  });

  it("reflects the marks under the cursor", async () => {
    const { editor } = await ready("<p>plain <strong>bold</strong></p>");
    act(() => void editor.commands.setTextSelection(3));
    expect(button("Bold")).toHaveAttribute("aria-pressed", "false");
    act(() => void editor.commands.setTextSelection(9));
    await waitFor(() => expect(button("Bold")).toHaveAttribute("aria-pressed", "true"));
  });

  it("reads b and i from older content and writes strong and em", async () => {
    const { editor } = await ready("<p><b>a</b> <i>b</i></p>");
    act(() => void editor.commands.insertContentAt(1, "x"));
    expect(stored()).toBe("<p><strong>xa</strong> <em>b</em></p>");
  });

  it("makes bullet and numbered lists and reflects them", async () => {
    const user = userEvent.setup();
    const { editor } = await ready("<p>One</p>");
    selectAll(editor);
    await user.click(button("Bullet list"));
    expect(button("Bullet list")).toHaveAttribute("aria-pressed", "true");
    expect(stored()).toBe("<ul><li><p>One</p></li></ul>");
    await user.click(button("Numbered list"));
    expect(button("Numbered list")).toHaveAttribute("aria-pressed", "true");
    expect(button("Bullet list")).toHaveAttribute("aria-pressed", "false");
    expect(stored()).toBe("<ol><li><p>One</p></li></ol>");
    await user.click(button("Numbered list"));
    expect(stored()).toBe("<p>One</p>");
  });

  it("keeps nested lists", async () => {
    const nested = "<ul><li><p>a</p><ul><li><p>b</p></li></ul></li></ul>";
    const { editor } = await ready(nested);
    act(() => void editor.commands.insertContentAt(3, "x"));
    expect(stored()).toBe("<ul><li><p>xa</p><ul><li><p>b</p></li></ul></li></ul>");
  });

  it("changes the text style through the dropdown and shows the current one", async () => {
    const user = userEvent.setup();
    const { editor } = await ready("<p>Title</p>");
    act(() => void editor.commands.setTextSelection(2));
    const style = screen.getByRole("combobox", { name: "Text style" });
    expect(style).toHaveValue("Paragraph");
    await chooseOption(user, style, "Heading 2");
    expect(stored()).toBe("<h2>Title</h2>");
    await waitFor(() => expect(style).toHaveValue("Heading 2"));
    await chooseOption(user, style, "Heading 1");
    expect(stored()).toBe("<h1>Title</h1>");
    await chooseOption(user, style, "Heading 3");
    expect(stored()).toBe("<h3>Title</h3>");
    await chooseOption(user, style, "Paragraph");
    expect(stored()).toBe("<p>Title</p>");
  });

  it("offers Heading 4 when the content already has one", async () => {
    await ready("<h4>Small</h4>");
    expect(screen.getByRole("combobox", { name: "Text style" })).toHaveValue("Heading 4");
  });

  it("writes alignment as a style attribute and reflects it", async () => {
    const user = userEvent.setup();
    const { editor } = await ready("<p>Para</p><h2>Head</h2>");
    act(() => void editor.commands.setTextSelection(2));
    expect(button("Align left")).toHaveAttribute("aria-pressed", "true");
    await user.click(button("Align centre"));
    expect(stored()).toBe('<p style="text-align:center">Para</p><h2>Head</h2>');
    expect(button("Align centre")).toHaveAttribute("aria-pressed", "true");
    expect(button("Align left")).toHaveAttribute("aria-pressed", "false");
    await user.click(button("Align right"));
    expect(stored()).toContain('<p style="text-align:right">Para</p>');
    await user.click(button("Justify"));
    expect(stored()).toContain('<p style="text-align:justify">Para</p>');
    selectAll(editor);
    await user.click(button("Align centre"));
    expect(stored()).toBe('<p style="text-align:center">Para</p><h2 style="text-align:center">Head</h2>');
  });

  it("aligns a list item and the paragraph inside it, not the outer item of a nested list", async () => {
    const user = userEvent.setup();
    const { editor } = await ready("<ul><li><p>a</p><ul><li><p>b</p></li></ul></li></ul>");
    // Inside "b".
    act(() => void editor.commands.setTextSelection(editor.state.doc.content.size - 4));
    await user.click(button("Align centre"));
    expect(stored()).toBe(
      '<ul><li><p>a</p><ul><li style="text-align:center"><p style="text-align:center">b</p></li></ul></li></ul>',
    );
  });

  it("undoes and redoes", async () => {
    const user = userEvent.setup();
    const { editor } = await ready("<p>Hello</p>");
    selectAll(editor);
    expect(button("Undo")).toHaveAttribute("aria-disabled", "true");
    await user.click(button("Bold"));
    expect(stored()).toContain("<strong>");
    expect(button("Undo")).not.toHaveAttribute("aria-disabled");
    await user.click(button("Undo"));
    expect(stored()).toBe("<p>Hello</p>");
    expect(button("Redo")).not.toHaveAttribute("aria-disabled");
    await user.click(button("Redo"));
    expect(stored()).toContain("<strong>");
  });

  it("keeps undo and redo focusable while they have nothing to do", async () => {
    await ready();
    expect(button("Undo")).not.toBeDisabled();
    button("Undo").focus();
    expect(button("Undo")).toHaveFocus();
  });
});

describe("RichTextEditor typing and value", () => {
  it("types text and reports it", async () => {
    // jsdom has no beforeinput handling and user-event loses its caret after ProseMirror redraws a text node, so a
    // longer string drops characters here (it does not in a browser); two keys are reliable.
    const user = userEvent.setup();
    const { spy, element } = await ready();
    await user.click(element);
    await user.keyboard("Hi");
    expect(stored()).toBe("<p>Hi</p>");
    expect(spy).toHaveBeenLastCalledWith("<p>Hi</p>");
  });

  it("reports an empty editor as an empty string", async () => {
    const { editor, spy } = await ready("<p>Gone</p>");
    selectAll(editor);
    act(() => void editor.commands.deleteSelection());
    expect(spy).toHaveBeenLastCalledWith("");
    expect(stored()).toBe("");
  });

  it("does not report on mount or when only the cursor moves", async () => {
    const { spy, editor } = await ready("<p>Hello</p>");
    act(() => void editor.commands.setTextSelection(3));
    expect(spy).not.toHaveBeenCalled();
  });

  it("replaces its content when the value changes from outside, without reporting it", async () => {
    const spy = vi.fn();
    const { rerender } = render(
      <RichTextEditor ariaLabel="Content" value="<p>One</p>" onChange={spy} />,
    );
    expect(await surface()).toHaveTextContent("One");
    rerender(<RichTextEditor ariaLabel="Content" value="<p>Two</p>" onChange={spy} />);
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Content" })).toHaveTextContent("Two"));
    expect(spy).not.toHaveBeenCalled();
  });

  it("shows a placeholder while empty", async () => {
    const { element } = await ready("", { placeholder: "Write the terms" });
    const paragraph = element.querySelector("p");
    expect(paragraph).toHaveAttribute("data-placeholder", "Write the terms");
    expect(paragraph).toHaveClass("rte-empty");
  });

  it("applies the minimum height", async () => {
    const { container } = await ready("", { minHeight: "12rem" });
    expect(container.querySelector<HTMLElement>(".rte")?.style.getPropertyValue("--rte-min-height")).toBe(
      "12rem",
    );
  });
});

describe("RichTextEditor variables", () => {
  it("inserts {{key}} as plain text at the cursor, grouped and searchable", async () => {
    const user = userEvent.setup();
    const { editor } = await ready("<p>Dear , hello</p>");
    act(() => void editor.commands.setTextSelection(6));
    await user.click(screen.getByRole("combobox", { name: "Insert variable" }));
    const listbox = await screen.findByRole("listbox");
    expect(within(listbox).getAllByRole("option").map((o) => o.textContent)).toEqual(
      expect.arrayContaining([expect.stringContaining("Client name"), expect.stringContaining("Reference number")]),
    );
    await user.click(within(listbox).getByRole("option", { name: /Client name/ }));
    expect(stored()).toBe("<p>Dear {{client.name}}, hello</p>");
    await searchAndChoose(user, screen.getByRole("combobox", { name: "Insert variable" }), "total", /Total/);
    expect(stored()).toContain("{{totals.total}}");
  });

  it("warns about variables that are not in the catalogue, and stays quiet for known ones", async () => {
    const user = userEvent.setup();
    const { editor } = await ready("<p>{{client.name}} and {{ doc.reference }}</p>");
    expect(screen.queryByText(/Unknown variable/)).toBeNull();
    act(() => void editor.commands.insertContentAt(1, "{{nope.key}} {{nope.key}} {{other}} "));
    await waitFor(() => expect(notes()).toHaveTextContent("Unknown variable: {{nope.key}} (will print as written)"));
    expect(notes()).toHaveTextContent("Unknown variable: {{other}} (will print as written)");
    expect(within(notes()).getAllByText(/Unknown variable/)).toHaveLength(2);
    expect(notes()).toHaveAttribute("aria-live", "polite");
    expect(screen.queryByRole("alert")).toBeNull();
    // The picker never produces an unknown variable.
    await chooseOption(user, screen.getByRole("combobox", { name: "Insert variable" }), "Reference number");
    expect(within(notes()).getAllByText(/Unknown variable/)).toHaveLength(2);
  });

  it("does not check variables when no catalogue is given", async () => {
    render(<Harness variables={undefined} initial="<p>{{nope}}</p>" />);
    await surface();
    expect(screen.queryByText(/Unknown variable/)).toBeNull();
  });

  it("lists unknown keys once, in order", () => {
    expect(unknownVariables("{{a}} {{client.name}} {{ b.c }} {{a}} {x}", VARIABLES)).toEqual(["a", "b.c"]);
    expect(unknownVariables("no merge fields", VARIABLES)).toEqual([]);
  });
});

describe("RichTextEditor size guard", () => {
  it("warns above 15000 characters and names the limit", async () => {
    await ready(`<p>${"a".repeat(15001)}</p>`);
    expect(notes()).toHaveTextContent(/This text is long: 15008 of 20000 characters/);
  });
  it("is quiet at or below the threshold", async () => {
    await ready(`<p>${"a".repeat(14000)}</p>`);
    expect(screen.queryByText(/This text is long/)).toBeNull();
  });
  it("honours custom thresholds", async () => {
    await ready("<p>abcdefghij</p>", { warnAtChars: 5, maxChars: 8 });
    expect(notes()).toHaveTextContent("of 8 characters");
  });
});

describe("RichTextEditor output is sanitised", () => {
  it("drops styles, classes, ids, links and images from content it is given, keeping alignment", async () => {
    const junk =
      '<p class="MsoNormal" id="x" style="color:red;font-size:30px;text-align:center" onclick="a()">A <a href="javascript:alert(1)">link</a>' +
      '<img src="x" onerror="a()"><span style="font-weight:700">span</span></p><script>alert(1)</script><blockquote>quote</blockquote>';
    const { editor } = await ready(junk);
    act(() => void editor.commands.insertContentAt(1, "x"));
    const out = stored() ?? "";
    expect(out).toBe('<p style="text-align:center">xA link<strong>span</strong></p><p>quote</p>');
    expect(out).not.toMatch(/class|id=|onclick|href|src|<script|<img|color|font-size/);
  });

  it("cleans pasted HTML down to text and the allowed structure", async () => {
    const { element } = await ready("<p></p>");
    const html =
      '<meta charset="utf-8"><h2 style="color:blue">Title</h2><p class="x" style="text-align:justify;margin:0">One <b style="font-weight:700">two</b> ' +
      '<img src="data:image/png;base64,AAAA"> <a href="https://evil.test">three</a></p><ul><li>a</li></ul><table><tr><td>cell</td></tr></table>' +
      '<style>p{color:red}</style><script>alert(1)</script>';
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", {
      value: {
        types: ["text/html", "text/plain"],
        getData: (type: string) => (type === "text/html" ? html : "Title One two three a cell"),
        files: [],
        items: [],
      },
    });
    element.focus();
    act(() => void element.dispatchEvent(paste));
    await waitFor(() => expect(stored()).not.toBe(""));
    const out = stored() ?? "";
    expect(out).toContain("<h2>Title</h2>");
    expect(out).toContain('style="text-align:justify"');
    expect(out).toContain("<strong>two</strong>");
    expect(out).toContain("three");
    expect(out).toContain("<ul><li><p>a</p></li></ul>");
    expect(out).toContain("cell");
    expect(out).not.toMatch(/<img|<a |href|class=|color|margin|<script|<style|<table|alert/);
  });

  it("pastes a table as one paragraph per row, cells separated by a space", async () => {
    const { element } = await ready("<p></p>");
    const html =
      "<table><tbody><tr><td>Name</td><td>Role</td></tr><tr><td>Ada</td><td>Engineer</td></tr></tbody></table>";
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", {
      value: {
        types: ["text/html", "text/plain"],
        getData: (type: string) => (type === "text/html" ? html : "Name Role Ada Engineer"),
        files: [],
        items: [],
      },
    });
    element.focus();
    act(() => void element.dispatchEvent(paste));
    await waitFor(() => expect(stored()).not.toBe(""));
    expect(stored()).toBe("<p>Name Role</p><p>Ada Engineer</p>");
  });

  it("emits only HTML the sanitiser leaves unchanged", async () => {
    const user = userEvent.setup();
    const { editor } = await ready("<p>Hello</p>");
    selectAll(editor);
    await user.click(button("Bold"));
    await user.click(button("Align right"));
    await user.click(button("Bullet list"));
    const html = stored() ?? "";
    const { sanitizeRichText } = await import("./rich-text-sanitize");
    expect(sanitizeRichText(html)).toBe(html);
  });
});

describe("RichTextEditor read only", () => {
  it("shows the content without a toolbar and cannot be edited", async () => {
    const user = userEvent.setup();
    const { element, spy } = await ready("<p>Fixed</p>", { readOnly: true });
    expect(element).toHaveAttribute("contenteditable", "false");
    expect(element).toHaveAttribute("aria-readonly", "true");
    expect(screen.queryByRole("toolbar")).toBeNull();
    await user.click(element);
    await user.keyboard("zzz");
    expect(element).toHaveTextContent("Fixed");
    expect(spy).not.toHaveBeenCalled();
  });

  it("becomes editable again", async () => {
    const view = await ready("<p>Fixed</p>", { readOnly: true });
    view.rerender(<Harness initial="<p>Fixed</p>" readOnly={false} />);
    await waitFor(() => expect(screen.getByRole("toolbar")).toBeInTheDocument());
    expect(screen.getByRole("textbox", { name: "Content" })).toHaveAttribute("contenteditable", "true");
  });
});

describe("RichTextEditor events", () => {
  it("passes the id to the editing surface", async () => {
    const { element } = await ready("", { id: "terms" });
    expect(element).toHaveAttribute("id", "terms");
  });

  it("ignores a keystroke in the toolbar that is not navigation", async () => {
    const user = userEvent.setup();
    await ready();
    button("Bold").focus();
    await user.keyboard("{Tab}");
    expect(button("Bold")).not.toHaveFocus();
    fireEvent.keyDown(button("Bold"), { key: "a" });
  });
});
