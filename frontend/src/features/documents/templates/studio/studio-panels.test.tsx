/* eslint-disable local/feature-policy -- the tests type and compare user-chosen document colours (user data, not theme colours) */
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { chooseOption } from "../../../../test/select";
import type { Organization } from "../../../../api/contracts";
import { BLOCK_CATALOG } from "../layout-ops";
import {
  createDefaultTemplateSchema,
  type BrandConfig,
  type PageConfig,
  type TemplateLayoutSchema,
} from "../types/template-schema";
import { AddPanel } from "./add-panel";
import { ColumnSplitter } from "./column-splitter";
import {
  equalWidths,
  moveDivider,
  normaliseWidths,
  setColumnWidth,
} from "./column-widths";
import { DocumentPanel } from "./document-panel";
import { OutlinePanel, type OutlineActions } from "./outline-panel";
import { RowInspector, type EditSchema } from "./row-inspector";
import {
  addBlockAt,
  addPageAt,
  addTwoColumnRowAt,
  dropIndex,
  insertionIndex,
  liveSelection,
  pageCountOf,
  pageOfRow,
} from "./studio-actions";
import { StudioDndProvider, TWO_COLUMN_ITEM } from "./studio-dnd";

const organization = { name: "Alpha Trading" } as unknown as Organization;
const quote = () => createDefaultTemplateSchema("quote");
const ids = (schema: TemplateLayoutSchema) => schema.rows.map((row) => row.id);

describe("column width helpers", () => {
  it("equal widths add up to 100", () => {
    expect(equalWidths(2)).toEqual([50, 50]);
    expect(equalWidths(3).reduce((a, b) => a + b, 0)).toBe(100);
    expect(normaliseWidths([33.3, 33.3, 33.3])).toEqual([33.3, 33.3, 33.4]);
  });

  it("setting one column shares the rest in proportion and respects the minimum", () => {
    expect(setColumnWidth([50, 50], 0, 70)).toEqual([70, 30]);
    expect(setColumnWidth([50, 30, 20], 0, 60)).toEqual([60, 24, 16]);
    // Never squeezes a neighbour under 5.
    expect(setColumnWidth([50, 50], 0, 99)).toEqual([95, 5]);
    expect(setColumnWidth([50, 50], 0, 1)).toEqual([5, 95]);
    expect(setColumnWidth([100], 0, 40)).toEqual([100]);
  });

  it("moving a divider trades width between its two neighbours only", () => {
    expect(moveDivider([30, 30, 40], 0, 10)).toEqual([40, 20, 40]);
    expect(moveDivider([30, 30, 40], 1, -100)).toEqual([30, 5, 65]);
    expect(moveDivider([50, 50], 5, 10)).toEqual([50, 50]);
  });
});

describe("column splitter", () => {
  it("is a keyboard-operable separator per pair of columns", async () => {
    const onChange = vi.fn();
    render(
      <ColumnSplitter
        widths={[55, 45]}
        labels={["Party card", "Key-value grid"]}
        onChange={onChange}
      />,
    );
    const handle = screen.getByRole("separator", {
      name: "Resize columns 1 and 2",
    });
    expect(handle).toHaveAttribute("aria-valuenow", "55");
    expect(handle).toHaveAttribute("aria-valuemin", "5");
    expect(handle).toHaveAttribute("aria-valuemax", "95");
    handle.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(onChange).toHaveBeenLastCalledWith([56, 44]);
    await userEvent.keyboard("{Shift>}{ArrowLeft}{/Shift}");
    expect(onChange).toHaveBeenLastCalledWith([50, 50]);
    await userEvent.keyboard("{End}");
    expect(onChange).toHaveBeenLastCalledWith([95, 5]);
  });

  it("does nothing when disabled", async () => {
    const onChange = vi.fn();
    render(
      <ColumnSplitter
        widths={[50, 50]}
        labels={["A", "B"]}
        disabled
        onChange={onChange}
      />,
    );
    fireEvent.keyDown(screen.getByRole("separator"), { key: "ArrowRight" });
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("studio actions", () => {
  it("adds a block at a position and says which row and block it is", () => {
    const schema = quote();
    const added = addBlockAt(schema, 1, "dynamic_table");
    expect(added.schema.rows).toHaveLength(schema.rows.length + 1);
    expect(added.schema.rows[1]!.id).toBe(added.rowId);
    expect(added.schema.rows[1]!.columns[0]!.block.type).toBe("dynamic_table");
    expect(added.schema.rows[1]!.columns[0]!.block.id).toBe(added.blockId);
    // The rows around it keep their order.
    expect(added.schema.rows[0]!.id).toBe(schema.rows[0]!.id);
    expect(added.schema.rows[2]!.id).toBe(schema.rows[1]!.id);
  });

  it("clamps a position past the ends", () => {
    const schema = quote();
    expect(
      addBlockAt(schema, 99, "spacer").schema.rows.at(-1)!.id,
    ).toBeTruthy();
    expect(
      addBlockAt(schema, -5, "spacer").schema.rows[0]!.columns[0]!.block.type,
    ).toBe("spacer");
  });

  it("a 2-column row starts as two equal text sections", () => {
    const added = addTwoColumnRowAt(quote(), 0);
    const row = added.schema.rows[0]!;
    expect(row.columns).toHaveLength(2);
    expect(row.columns.map((column) => column.widthPct)).toEqual([50, 50]);
  });

  it("adding a page appends a row that starts a new page", () => {
    const schema = quote();
    const before = pageCountOf(schema);
    const added = addPageAt(schema);
    expect(pageCountOf(added.schema)).toBe(before + 1);
    expect(added.schema.rows.at(-1)!.pageBreakBefore).toBe(true);
    expect(pageOfRow(added.schema, added.rowId)).toBe(before + 1);
    expect(pageOfRow(added.schema, schema.rows[0]!.id)).toBe(1);
  });

  it("picks the insertion position: the open handle, else after the selected row, else the end", () => {
    const schema = quote();
    const second = schema.rows[1]!.id;
    expect(insertionIndex(schema, { rowId: second, blockId: null }, 0)).toBe(0);
    expect(insertionIndex(schema, { rowId: second, blockId: null }, null)).toBe(
      2,
    );
    expect(insertionIndex(schema, { rowId: null, blockId: null }, null)).toBe(
      schema.rows.length,
    );
    expect(insertionIndex(schema, { rowId: null, blockId: null }, 999)).toBe(
      schema.rows.length,
    );
  });

  it("a block dropped on the lower half of a row goes after it", () => {
    expect(dropIndex(2, 10, { top: 0, height: 100 })).toBe(2);
    expect(dropIndex(2, 80, { top: 0, height: 100 })).toBe(3);
    expect(dropIndex(2, null, null)).toBe(2);
  });

  it("forgets a selection whose row or block no longer exists", () => {
    const schema = quote();
    const row = schema.rows[2]!;
    const block = row.columns[0]!.block;
    expect(liveSelection(schema, { rowId: row.id, blockId: block.id })).toEqual(
      {
        rowId: row.id,
        blockId: block.id,
      },
    );
    expect(liveSelection(schema, { rowId: "gone", blockId: "gone" })).toEqual({
      rowId: null,
      blockId: null,
    });
    // A block that moved to another row selects its new row.
    const other = schema.rows[0]!;
    expect(
      liveSelection(schema, { rowId: other.id, blockId: block.id }).rowId,
    ).toBe(row.id);
  });
});

describe("Add tab", () => {
  const renderPanel = (props: Partial<Parameters<typeof AddPanel>[0]> = {}) => {
    const onAdd = vi.fn();
    const onPageBreak = vi.fn();
    const onCancelInsert = vi.fn();
    render(
      <StudioDndProvider
        schema={quote()}
        onMoveRow={() => {}}
        onPaletteDrop={() => {}}
      >
        <AddPanel
          readOnly={false}
          insertAt={null}
          rowCount={5}
          hasSelectedRow={false}
          onAdd={onAdd}
          onPageBreak={onPageBreak}
          onCancelInsert={onCancelInsert}
          {...props}
        />
      </StudioDndProvider>,
    );
    return { onAdd, onPageBreak, onCancelInsert };
  };

  it("offers every block type of the layout engine, plus a 2-column row", () => {
    renderPanel();
    for (const entry of BLOCK_CATALOG) {
      expect(
        screen.getByRole("button", { name: new RegExp(`^${entry.label}`) }),
      ).toBeVisible();
    }
    expect(screen.getByRole("button", { name: /^2-column row/ })).toBeVisible();
  });

  it("hides item table and totals blocks in AddPanel when schemaKind is a letter", () => {
    renderPanel({ schemaKind: "offer_letter" });
    expect(screen.getByRole("button", { name: /^Rich text section/ })).toBeVisible();
    expect(screen.queryByRole("button", { name: /^Item table/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Totals/ })).toBeNull();
  });

  it("its group headings are level 2 (no level is skipped under the page's h1), named for their group", () => {
    renderPanel();
    const headings = screen.getAllByRole("heading");
    expect(headings.length).toBeGreaterThan(1);
    for (const heading of headings) expect(heading.tagName).toBe("H2");
    expect(screen.getByRole("heading", { name: "Document", level: 2 })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Page structure", level: 2 })).toBeVisible();
    // Each group is still a region named after it.
    expect(screen.getByRole("region", { name: "Document" })).toBeVisible();
  });

  it("clicking a block adds it", async () => {
    const { onAdd } = renderPanel();
    await userEvent.click(screen.getByRole("button", { name: /^Item table/ }));
    expect(onAdd).toHaveBeenCalledWith({
      kind: "block",
      type: "dynamic_table",
    });
    await userEvent.click(
      screen.getByRole("button", { name: /^2-column row/ }),
    );
    expect(onAdd).toHaveBeenLastCalledWith(TWO_COLUMN_ITEM);
  });

  it("filters by what is typed", async () => {
    renderPanel();
    await userEvent.type(screen.getByLabelText("Search blocks"), "bank");
    expect(screen.getByRole("button", { name: /^Bank details/ })).toBeVisible();
    expect(screen.queryByRole("button", { name: /^Item table/ })).toBeNull();
  });

  it("says where the block goes when a + handle opened the tab, and can be cancelled", async () => {
    const { onCancelInsert } = renderPanel({ insertAt: 2 });
    expect(screen.getByText(/Adding before row 3/)).toBeVisible();
    await userEvent.click(
      screen.getByRole("button", { name: "Cancel adding at this position" }),
    );
    expect(onCancelInsert).toHaveBeenCalled();
  });

  it("the page break item needs a selected row", async () => {
    const first = renderPanel();
    expect(screen.getByRole("button", { name: /^Page break/ })).toBeDisabled();
    expect(first.onPageBreak).not.toHaveBeenCalled();
  });

  it("is disabled for a viewer", () => {
    renderPanel({ readOnly: true });
    expect(screen.getByRole("button", { name: /^Item table/ })).toBeDisabled();
  });
});

describe("Outline tab", () => {
  const actions = (): OutlineActions => ({
    onSelect: vi.fn(),
    onMoveRow: vi.fn(),
    onToggleVisible: vi.fn(),
    onDuplicate: vi.fn(),
    onDelete: vi.fn(),
    onTogglePageBreak: vi.fn(),
    onAddPage: vi.fn(),
    onInsertAt: vi.fn(),
  });

  it("lists every row in order with its blocks, and selects", async () => {
    const schema = quote();
    const handlers = actions();
    render(
      <OutlinePanel
        schema={schema}
        selection={{ rowId: null, blockId: null }}
        readOnly={false}
        actions={handlers}
      />,
    );
    const list = screen.getByRole("list", { name: "Page outline" });
    expect(within(list).getAllByText(/^[1-9]$/)).toHaveLength(
      schema.rows.length,
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Select Document title in row 2" }),
    );
    expect(handlers.onSelect).toHaveBeenCalledWith({
      rowId: schema.rows[1]!.id,
      blockId: schema.rows[1]!.columns[0]!.block.id,
    });
  });

  it("reorders, hides, duplicates, deletes and page-breaks by button (the keyboard way)", async () => {
    const schema = quote();
    const handlers = actions();
    render(
      <OutlinePanel
        schema={schema}
        selection={{ rowId: schema.rows[1]!.id, blockId: null }}
        readOnly={false}
        actions={handlers}
      />,
    );
    const second = schema.rows[1]!.id;
    await userEvent.click(
      screen.getByRole("button", { name: "Move row 2 down" }),
    );
    expect(handlers.onMoveRow).toHaveBeenLastCalledWith(1, 2);
    await userEvent.click(
      screen.getByRole("button", { name: "Move row 2 up" }),
    );
    expect(handlers.onMoveRow).toHaveBeenLastCalledWith(1, 0);
    await userEvent.click(screen.getByRole("button", { name: "Hide row 2" }));
    expect(handlers.onToggleVisible).toHaveBeenCalledWith(second);
    await userEvent.click(
      screen.getByRole("button", { name: "Duplicate row 2" }),
    );
    expect(handlers.onDuplicate).toHaveBeenCalledWith(second);
    await userEvent.click(
      screen.getByRole("button", { name: "Add page break before row 2" }),
    );
    expect(handlers.onTogglePageBreak).toHaveBeenCalledWith(second);
    await userEvent.click(
      screen.getByRole("button", { name: "Add block before row 2" }),
    );
    expect(handlers.onInsertAt).toHaveBeenCalledWith(1);
    await userEvent.click(screen.getByRole("button", { name: "Delete row 2" }));
    expect(handlers.onDelete).toHaveBeenCalledWith(second);
    await userEvent.click(screen.getByRole("button", { name: "Add page" }));
    expect(handlers.onAddPage).toHaveBeenCalled();
    // The first row cannot move up, the last cannot move down.
    expect(
      screen.getByRole("button", { name: "Move row 1 up" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", {
        name: `Move row ${schema.rows.length} down`,
      }),
    ).toBeDisabled();
  });

  it("marks hidden rows and page starts", () => {
    const schema = quote();
    schema.rows[1]!.visible = false;
    schema.rows[2]!.pageBreakBefore = true;
    render(
      <OutlinePanel
        schema={schema}
        selection={{ rowId: null, blockId: null }}
        readOnly={false}
        actions={actions()}
      />,
    );
    expect(screen.getByText("Hidden")).toBeVisible();
    expect(screen.getByText("Page 2")).toBeVisible();
    expect(screen.getByRole("button", { name: "Show row 2" })).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Remove page break before row 3" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("is read-only for a viewer", () => {
    render(
      <OutlinePanel
        schema={quote()}
        selection={{ rowId: null, blockId: null }}
        readOnly
        actions={actions()}
      />,
    );
    expect(screen.getByRole("button", { name: "Delete row 1" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Add page" })).toBeDisabled();
  });
});

describe("Document tab", () => {
  function Harness({
    onState,
  }: {
    onState: (schema: TemplateLayoutSchema) => void;
  }) {
    const [schema, setSchema] = useState(quote());
    const apply = (next: TemplateLayoutSchema) => {
      setSchema(next);
      onState(next);
    };
    return (
      <DocumentPanel
        schema={schema}
        readOnly={false}
        organization={organization}
        hasLogo
        onPageConfig={(patch: Partial<PageConfig>) =>
          apply({ ...schema, pageConfig: { ...schema.pageConfig, ...patch } })
        }
        onBrandConfig={(patch: Partial<BrandConfig>) =>
          apply({ ...schema, brandConfig: { ...schema.brandConfig, ...patch } })
        }
      />
    );
  }
  const setup = () => {
    let latest = quote();
    render(<Harness onState={(next) => (latest = next)} />);
    return { latest: () => latest };
  };

  it("its group headings are level 2, like the Add tab's", () => {
    setup();
    const headings = screen.getAllByRole("heading");
    expect(headings.length).toBeGreaterThan(0);
    for (const heading of headings) expect(heading.tagName).toBe("H2");
  });

  it("writes brand colours and header settings to brandConfig", async () => {
    const view = setup();
    const accent = screen.getByRole("textbox", {
      name: "Accent colour hex code",
    });
    await userEvent.clear(accent);
    await userEvent.type(accent, "#112233");
    expect(view.latest().brandConfig.accentColor).toBe("#112233");
    // The secondary tint never reached the PDF: it is no longer offered, and the stored value is left as it was.
    expect(
      screen.queryByRole("textbox", { name: "Secondary tint hex code" }),
    ).toBeNull();
    expect(view.latest().brandConfig.secondaryTintColor).toBe(
      quote().brandConfig.secondaryTintColor,
    );
    // The old "Header layout" choice only changed the editor, never the PDF: it is no longer offered, and the stored
    // value is left as it was.
    expect(screen.queryByRole("combobox", { name: "Header layout" })).toBeNull();
    expect(view.latest().brandConfig.headerLayout).toBe(
      quote().brandConfig.headerLayout,
    );
    await userEvent.click(
      screen.getByRole("checkbox", { name: "Show Arabic name" }),
    );
    expect(view.latest().brandConfig.showArabicName).toBe(false);
    await userEvent.click(
      screen.getByRole("checkbox", { name: "Show tagline" }),
    );
    expect(view.latest().brandConfig.showTagline).toBe(false);
    await userEvent.click(
      screen.getByRole("checkbox", { name: "Show address, email and phone" }),
    );
    expect(view.latest().brandConfig.showContactDetails).toBe(false);
    await userEvent.click(
      screen.getByRole("checkbox", { name: "Show tax registration number" }),
    );
    expect(view.latest().brandConfig.showTrn).toBe(false);
    // The label field exists only while its switch is on.
    expect(
      screen.queryByRole("textbox", { name: "Tax number label" }),
    ).toBeNull();
    await userEvent.click(screen.getByRole("checkbox", { name: "Show logo" }));
    expect(view.latest().brandConfig.showLogo).toBe(false);
  });

  it("writes the tax and registration labels", async () => {
    const view = setup();
    const label = screen.getByRole("textbox", { name: "Tax number label" });
    await userEvent.clear(label);
    await userEvent.type(label, "VAT No:");
    expect(view.latest().brandConfig.trnLabel).toBe("VAT No:");
    const crn = screen.getByRole("textbox", {
      name: "Registration number label",
    });
    await userEvent.clear(crn);
    await userEvent.type(crn, "CRN:");
    expect(view.latest().brandConfig.crnLabel).toBe("CRN:");
  });

  it("writes page size, orientation, margins and the letterhead switch to pageConfig", async () => {
    const view = setup();
    const user = userEvent.setup();
    await chooseOption(
      user,
      screen.getByRole("combobox", { name: "Page size" }),
      /Letter/,
    );
    expect(view.latest().pageConfig.size).toBe("LETTER");
    await chooseOption(
      user,
      screen.getByRole("combobox", { name: "Orientation" }),
      "Landscape",
    );
    expect(view.latest().pageConfig.orientation).toBe("landscape");
    const top = screen.getByRole("textbox", { name: "Top margin (mm)" });
    await user.clear(top);
    await user.type(top, "22");
    expect(view.latest().pageConfig.marginsMm.top).toBe(22);
    expect(view.latest().pageConfig.marginsMm.left).toBe(15);
    // Out of range is held back (the "8" typed on the way was fine), then snapped on leaving the box.
    await user.clear(top);
    await user.type(top, "80");
    expect(view.latest().pageConfig.marginsMm.top).toBe(8);
    await user.tab();
    expect(view.latest().pageConfig.marginsMm.top).toBe(50);
    await user.click(
      screen.getByRole("checkbox", { name: "Print on my letterhead" }),
    );
    expect(view.latest().pageConfig.isPreprintedLetterhead).toBe(true);
  });

  describe("letterhead group", () => {
    it("offers the company-details choice only while printing on a letterhead, and writes headerOnLetterhead", async () => {
      const view = setup();
      const user = userEvent.setup();
      const details = () =>
        screen.queryByRole("combobox", {
          name: "Company details on the letterhead page",
        });
      expect(details()).toBeNull();
      expect(screen.getByTestId("letterhead-effect")).toHaveTextContent(
        "No letterhead: your company details print at the top of the first page.",
      );
      await user.click(
        screen.getByRole("checkbox", { name: "Print on my letterhead" }),
      );
      // Nothing is stored for the choice yet: the original behaviour (leave the space empty) is what it shows.
      expect(view.latest().pageConfig.headerOnLetterhead).toBeUndefined();
      expect(details()).toHaveValue(
        "Leave empty (letterhead has them)",
      );
      expect(screen.getByTestId("letterhead-effect")).toHaveTextContent(
        "leaves the space for company details empty",
      );
      await chooseOption(user, details()!, "Print them");
      expect(view.latest().pageConfig.headerOnLetterhead).toBe("print");
      expect(screen.getByTestId("letterhead-effect")).toHaveTextContent(
        "prints your company details on top of it",
      );
      await chooseOption(
        user,
        details()!,
        "Leave empty (letterhead has them)",
      );
      expect(view.latest().pageConfig.headerOnLetterhead).toBe("hide");
    });

    it("says when no letterhead is uploaded and points to Branding & Assets", () => {
      setup();
      expect(screen.getByText(/No letterhead uploaded yet/)).toBeInTheDocument();
      // Outside a router the pointer is plain text (the panel can be shown on its own).
      expect(
        screen.getByText(/add it in Settings > Branding & Assets/),
      ).toBeInTheDocument();
    });
  });

  it("writes the base size; the font families the PDF ignores are not offered and stay stored", async () => {
    const view = setup();
    const user = userEvent.setup();
    expect(screen.queryByRole("combobox", { name: "English font" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Arabic font" })).toBeNull();
    expect(view.latest().pageConfig.fontFamilyEn).toBe(
      quote().pageConfig.fontFamilyEn,
    );
    expect(view.latest().pageConfig.fontFamilyAr).toBe(
      quote().pageConfig.fontFamilyAr,
    );
    await chooseOption(
      user,
      screen.getByRole("combobox", { name: "Base font size" }),
      "11 pt",
    );
    expect(view.latest().pageConfig.baseFontSizePt).toBe(11);
  });

  it("writes the printed-text settings: additional details switch, footer text and label language", async () => {
    const view = setup();
    const user = userEvent.setup();
    // Absent means on: the switch shows on and a design that never set it keeps printing the details.
    const details = screen.getByRole("checkbox", {
      name: "Print the document's additional details",
    });
    expect(details).toBeChecked();
    expect(view.latest().pageConfig.printCustomFields).toBeUndefined();
    await user.click(details);
    expect(view.latest().pageConfig.printCustomFields).toBe(false);

    const footer = screen.getByLabelText("Footer text on every page");
    fireEvent.change(footer, { target: { value: "Thank you - {{company.name}}" } });
    expect(view.latest().pageConfig.footerText).toBe(
      "Thank you - {{company.name}}",
    );
    fireEvent.change(footer, { target: { value: "x".repeat(250) } });
    expect(view.latest().pageConfig.footerText).toHaveLength(200);

    const language = screen.getByRole("combobox", {
      name: "Language of the fixed labels",
    });
    await chooseOption(user, language, "English and Arabic");
    expect(view.latest().pageConfig.labelLanguage).toBe("both");
    await chooseOption(user, language, "Arabic");
    expect(view.latest().pageConfig.labelLanguage).toBe("ar");
  });

  it("writes the watermark: switch, text and opacity", async () => {
    const view = setup();
    const user = userEvent.setup();
    expect(
      screen.queryByRole("textbox", { name: "Watermark text" }),
    ).toBeNull();
    await user.click(screen.getByRole("checkbox", { name: "Show watermark" }));
    expect(view.latest().pageConfig.watermark?.enabled).toBe(true);
    await user.type(
      screen.getByRole("textbox", { name: "Watermark text" }),
      "DRAFT",
    );
    expect(view.latest().pageConfig.watermark?.text).toBe("DRAFT");
    const opacity = screen.getByRole("textbox", {
      name: "Watermark opacity (%)",
    });
    await user.clear(opacity);
    await user.type(opacity, "20");
    expect(view.latest().pageConfig.watermark).toMatchObject({
      enabled: true,
      text: "DRAFT",
      opacityPct: 20,
    });
  });

  it("accepts an Arabic watermark and refuses a script the PDF cannot draw, with a message", async () => {
    const view = setup();
    const user = userEvent.setup();
    await user.click(screen.getByRole("checkbox", { name: "Show watermark" }));
    const field = screen.getByRole("textbox", { name: "Watermark text" });
    await user.type(field, "مسودة");
    expect(view.latest().pageConfig.watermark?.text).toBe("مسودة");
    expect(screen.queryByText(/English or Arabic letters/)).toBeNull();
    await user.clear(field);
    await user.type(field, "ЧЕРНОВИК");
    // Nothing from the refused text was stored, and the reason is shown.
    expect(view.latest().pageConfig.watermark?.text ?? "").toBe("");
    expect(screen.getByText(/English or Arabic letters/)).toBeInTheDocument();
    await user.type(field, "DRAFT 1");
    expect(view.latest().pageConfig.watermark?.text).toBe("DRAFT 1");
    expect(screen.queryByText(/English or Arabic letters/)).toBeNull();
  });

  it("disables every control for a viewer", () => {
    render(
      <DocumentPanel
        schema={quote()}
        readOnly
        organization={organization}
        hasLogo
        onPageConfig={() => {}}
        onBrandConfig={() => {}}
      />,
    );
    expect(
      screen.getByRole("textbox", { name: "Accent colour hex code" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("checkbox", { name: "Show watermark" }),
    ).toBeDisabled();
  });

  it("explains a disabled logo switch when the organization has no logo", () => {
    render(
      <DocumentPanel
        schema={quote()}
        readOnly={false}
        organization={organization}
        hasLogo={false}
        onPageConfig={() => {}}
        onBrandConfig={() => {}}
      />,
    );
    const box = screen.getByRole("checkbox", { name: "Show logo" });
    expect(box).toBeDisabled();
    expect(box).toHaveAccessibleDescription(
      "Upload a logo in Settings > Branding",
    );
  });
});

describe("Row inspector", () => {
  /** The inspector over a real schema: every edit goes through the editor's own `onEdit` contract. */
  function Harness({
    rowIndex,
    onState,
    readOnly = false,
  }: {
    rowIndex: number;
    onState: (schema: TemplateLayoutSchema) => void;
    readOnly?: boolean;
  }) {
    const [schema, setSchema] = useState(quote());
    const onEdit: EditSchema = (change) => {
      const next = change(schema);
      setSchema(next);
      onState(next);
    };
    const row = schema.rows[rowIndex] ?? schema.rows[0]!;
    return (
      <RowInspector
        schema={schema}
        row={row}
        rowNumber={schema.rows.indexOf(row) + 1}
        readOnly={readOnly}
        onEdit={onEdit}
        onSelectBlock={() => {}}
      />
    );
  }
  const PARTIES = 2; // the quote's "party card + key-value grid" row
  const setup = (rowIndex = PARTIES, readOnly = false) => {
    let latest = quote();
    render(
      <Harness
        rowIndex={rowIndex}
        onState={(next) => (latest = next)}
        readOnly={readOnly}
      />,
    );
    return { latest: () => latest, original: quote() };
  };

  it("shows each column's width and a splitter for a multi-column row", () => {
    setup();
    expect(
      screen.getByRole("separator", { name: "Resize columns 1 and 2" }),
    ).toHaveAttribute("aria-valuenow", "55");
    expect(
      screen.getByRole("textbox", { name: "Column 1 width (%)" }),
    ).toHaveValue("55");
    expect(
      screen.getByRole("textbox", { name: "Column 2 width (%)" }),
    ).toHaveValue("45");
    // Details side by side print side by side: no caveat.
    expect(screen.queryByText(/Columns print side by side/)).toBeNull();
  });

  it("warns only for a row that prints its columns one under the other", async () => {
    setup(0);
    await userEvent.click(screen.getByRole("button", { name: "Add column" }));
    // company header + text: the header is not a side-by-side block.
    expect(screen.getByText(/Columns print side by side/)).toBeVisible();
  });

  it("resizes with the numeric input, keeping the total at 100", async () => {
    const view = setup();
    const input = screen.getByRole("textbox", { name: "Column 1 width (%)" });
    await userEvent.clear(input);
    await userEvent.type(input, "70");
    const widths = view.latest().rows[PARTIES]!.columns.map((c) => c.widthPct);
    expect(widths).toEqual([70, 30]);
  });

  it("resizes with the splitter handle from the keyboard", async () => {
    const view = setup();
    screen.getByRole("separator", { name: "Resize columns 1 and 2" }).focus();
    await userEvent.keyboard("{ArrowRight}{ArrowRight}");
    expect(view.latest().rows[PARTIES]!.columns.map((c) => c.widthPct)).toEqual(
      [57, 43],
    );
  });

  it("adds and removes a column", async () => {
    const view = setup(0);
    // A single-column row has no splitter and cannot lose its last column.
    expect(screen.queryByRole("separator")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Remove column 1" }),
    ).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Add column" }));
    expect(view.latest().rows[0]!.columns).toHaveLength(2);
    const sum = view
      .latest()
      .rows[0]!.columns.reduce((a, c) => a + c.widthPct, 0);
    expect(Math.round(sum * 10) / 10).toBe(100);
    await userEvent.click(
      screen.getByRole("button", { name: "Remove column 2" }),
    );
    expect(view.latest().rows[0]!.columns).toHaveLength(1);
    expect(view.latest().rows[0]!.columns[0]!.widthPct).toBe(100);
  });

  it("stops at four columns", async () => {
    const view = setup(0);
    for (let i = 0; i < 3; i += 1)
      await userEvent.click(screen.getByRole("button", { name: "Add column" }));
    expect(view.latest().rows[0]!.columns).toHaveLength(4);
    expect(screen.getByRole("button", { name: "Add column" })).toBeDisabled();
    expect(screen.getByText("A row holds at most 4 columns.")).toBeVisible();
  });

  it("reorders the columns of the row", async () => {
    const view = setup();
    const before = view
      .latest()
      .rows[PARTIES]!.columns.map((c) => c.block.type);
    await userEvent.click(
      screen.getByRole("button", { name: "Move column 1 right" }),
    );
    expect(
      view.latest().rows[PARTIES]!.columns.map((c) => c.block.type),
    ).toEqual([...before].reverse());
    expect(
      screen.getByRole("button", { name: "Move column 1 left" }),
    ).toBeDisabled();
  });

  it("moves a column to a new row at the end", async () => {
    const view = setup();
    const user = userEvent.setup();
    const rows = view.original.rows.length;
    await chooseOption(
      user,
      screen.getByRole("combobox", { name: "Move column 2 to" }),
      "Its own row at the end of the page",
    );
    const next = view.latest();
    expect(next.rows).toHaveLength(rows + 1);
    expect(next.rows[PARTIES]!.columns).toHaveLength(1);
    expect(next.rows.at(-1)!.columns[0]!.block.type).toBe("key_value_grid");
  });

  it("moves a column beside another row", async () => {
    const view = setup(PARTIES);
    const user = userEvent.setup();
    await chooseOption(
      user,
      screen.getByRole("combobox", { name: "Move column 2 to" }),
      "Next to Document title, row 2",
    );
    const next = view.latest();
    expect(next.rows[1]!.columns).toHaveLength(2);
    expect(next.rows[PARTIES]!.columns).toHaveLength(1);
  });

  it("hides the row and starts a page at it", async () => {
    const view = setup();
    await userEvent.click(
      screen.getByRole("checkbox", { name: "Show this row in the document" }),
    );
    expect(view.latest().rows[PARTIES]!.visible).toBe(false);
    await userEvent.click(
      screen.getByRole("checkbox", { name: "Start a new page at this row" }),
    );
    expect(view.latest().rows[PARTIES]!.pageBreakBefore).toBe(true);
  });

  it("is read-only for a viewer", () => {
    setup(PARTIES, true);
    expect(screen.getByRole("button", { name: "Add column" })).toBeDisabled();
    expect(
      screen.getByRole("checkbox", { name: "Start a new page at this row" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("textbox", { name: "Column 1 width (%)" }),
    ).toBeDisabled();
  });

  it("keeps row ids stable while editing", async () => {
    const view = setup();
    await userEvent.click(
      screen.getByRole("button", { name: "Move column 1 right" }),
    );
    expect(ids(view.latest())).toEqual(ids(view.original));
  });

  it("adds, edits and removes custom form fields on DocumentPanel", async () => {
    const user = userEvent.setup();
    function CustomFieldsHarness() {
      const [schema, setSchema] = useState(quote);
      return (
        <div>
          <DocumentPanel
            schema={schema}
            readOnly={false}
            organization={organization}
            hasLogo={false}
            onPageConfig={() => {}}
            onBrandConfig={() => {}}
            onCustomFields={(customFields) =>
              setSchema((current) => ({ ...current, customFields }))
            }
          />
          <output data-testid="cf-json">
            {JSON.stringify(schema.customFields ?? [])}
          </output>
        </div>
      );
    }
    render(<CustomFieldsHarness />);
    await user.click(screen.getByRole("button", { name: "Add custom field" }));
    const labelInput = screen.getByLabelText("Field 1 label");
    fireEvent.change(labelInput, { target: { value: "Vehicle Plate" } });
    const parsed = JSON.parse(screen.getByTestId("cf-json").textContent ?? "[]");
    expect(parsed).toMatchObject([
      { key: "vehicle_plate", label: "Vehicle Plate", type: "text" },
    ]);
    await user.click(
      screen.getByRole("button", { name: "Remove custom field 1" }),
    );
    expect(
      JSON.parse(screen.getByTestId("cf-json").textContent ?? "[]"),
    ).toEqual([]);
  });
});
