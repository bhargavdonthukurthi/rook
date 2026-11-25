/* eslint-disable local/feature-policy -- the tests type and compare user-chosen document colours (user data, not theme colours) */
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { chooseOption } from "../../../../test/select";
import type { Organization } from "../../../../api/contracts";
import {
  createDefaultTemplateSchema,
  type PageConfig,
  type TemplateLayoutSchema,
} from "../types/template-schema";
import { DocumentPanel } from "./document-panel";

// The page controls of the Document tab: paper size, linked margins, page numbers, page fill and page border. Each control
// writes only its own pageConfig keys; the names of the older controls stay.

const organization = { name: "Alpha Trading" } as unknown as Organization;
const quote = () => createDefaultTemplateSchema("quote");

function Harness({
  initial,
  onState,
}: {
  initial: TemplateLayoutSchema;
  onState: (schema: TemplateLayoutSchema) => void;
}) {
  const [schema, setSchema] = useState(initial);
  return (
    <DocumentPanel
      schema={schema}
      readOnly={false}
      organization={organization}
      hasLogo
      onPageConfig={(patch: Partial<PageConfig>) => {
        const next = { ...schema, pageConfig: { ...schema.pageConfig, ...patch } };
        setSchema(next);
        onState(next);
      }}
      onBrandConfig={() => {}}
    />
  );
}
const setup = (edit: (schema: TemplateLayoutSchema) => void = () => {}) => {
  const initial = quote();
  edit(initial);
  let latest = initial;
  render(<Harness initial={initial} onState={(next) => (latest = next)} />);
  return { latest: () => latest, user: userEvent.setup() };
};
const field = (name: string) => screen.getByRole("textbox", { name });

describe("paper size", () => {
  it("offers A4, A5, A3, Letter and Legal under the older name", async () => {
    const { user } = setup();
    await user.click(screen.getByRole("combobox", { name: "Page size" }));
    const labels = screen.getAllByRole("option").map((option) => option.textContent ?? "");
    expect(labels.map((label) => label.split(" ")[0])).toEqual(["A4", "A5", "A3", "Letter", "Legal"]);
  });

  it("A5, A3 and Legal write paperSize; A4 and Letter keep writing size and clear paperSize", async () => {
    const view = setup();
    const size = () => screen.getByRole("combobox", { name: "Page size" });
    await chooseOption(view.user, size(), /A5/);
    expect(view.latest().pageConfig.paperSize).toBe("a5");
    expect(view.latest().pageConfig.size).toBe("A4");
    await chooseOption(view.user, size(), /Legal/);
    expect(view.latest().pageConfig.paperSize).toBe("legal");
    await chooseOption(view.user, size(), /Letter/);
    expect(view.latest().pageConfig.size).toBe("LETTER");
    expect(view.latest().pageConfig.paperSize).toBeUndefined();
    await chooseOption(view.user, size(), /A3/);
    expect(view.latest().pageConfig.paperSize).toBe("a3");
    await chooseOption(view.user, size(), /A4/);
    expect(view.latest().pageConfig.size).toBe("A4");
    expect(view.latest().pageConfig.paperSize).toBeUndefined();
  });

  it("shows the paper the design has: paperSize wins over size", () => {
    setup((schema) => {
      schema.pageConfig.size = "LETTER";
      schema.pageConfig.paperSize = "a5";
    });
    expect(screen.getByRole("combobox", { name: "Page size" })).toHaveValue("A5 (148 x 210 mm)");
  });

  it("keeps the Orientation and Page style controls", () => {
    setup();
    expect(screen.getByRole("combobox", { name: "Orientation" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Page style" })).toBeInTheDocument();
  });
});

describe("margins", () => {
  it("writes each side on its own while the sides are not linked", async () => {
    const view = setup();
    const right = field("Right margin (mm)");
    await view.user.clear(right);
    await view.user.type(right, "40");
    expect(view.latest().pageConfig.marginsMm).toEqual({ top: 15, right: 40, bottom: 15, left: 15 });
  });

  it("'Same margin on all sides' evens the sides out and then edits all four together", async () => {
    const view = setup((schema) => (schema.pageConfig.marginsMm = { top: 12, right: 30, bottom: 18, left: 6 }));
    await view.user.click(screen.getByRole("checkbox", { name: "Same margin on all sides" }));
    expect(view.latest().pageConfig.marginsMm).toEqual({ top: 12, right: 12, bottom: 12, left: 12 });
    const bottom = field("Bottom margin (mm)");
    await view.user.clear(bottom);
    await view.user.type(bottom, "20");
    expect(view.latest().pageConfig.marginsMm).toEqual({ top: 20, right: 20, bottom: 20, left: 20 });
    // Turning the link off leaves the values and frees the sides again.
    await view.user.click(screen.getByRole("checkbox", { name: "Same margin on all sides" }));
    const left = field("Left margin (mm)");
    await view.user.clear(left);
    await view.user.type(left, "8");
    expect(view.latest().pageConfig.marginsMm).toEqual({ top: 20, right: 20, bottom: 20, left: 8 });
  });

  it("linking sides that already agree writes nothing", async () => {
    const view = setup();
    const before = view.latest();
    await view.user.click(screen.getByRole("checkbox", { name: "Same margin on all sides" }));
    expect(view.latest()).toBe(before);
  });
});

describe("page numbers", () => {
  it("writes the position; the default removes the key", async () => {
    const view = setup();
    const position = () => screen.getByRole("combobox", { name: "Page numbers" });
    await chooseOption(view.user, position(), "Centre of the footer");
    expect(view.latest().pageConfig.pageNumbers).toBe("footer_center");
    await chooseOption(view.user, position(), "Right of the footer");
    expect(view.latest().pageConfig.pageNumbers).toBe("footer_right");
    await chooseOption(view.user, position(), "Left of the footer");
    expect(view.latest().pageConfig.pageNumbers).toBe("footer_left");
    await chooseOption(view.user, position(), "No page number");
    expect(view.latest().pageConfig.pageNumbers).toBe("none");
    await chooseOption(view.user, position(), "As the page style does");
    expect(view.latest().pageConfig.pageNumbers).toBeUndefined();
  });

  it("writes the format, and hides it when there is no page number", async () => {
    const view = setup();
    await chooseOption(view.user, screen.getByRole("combobox", { name: "Page number format" }), "Page 1");
    expect(view.latest().pageConfig.pageNumberFormat).toBe("page_only");
    await chooseOption(view.user, screen.getByRole("combobox", { name: "Page numbers" }), "No page number");
    expect(screen.queryByRole("combobox", { name: "Page number format" })).toBeNull();
  });

  it("writes none of the page number keys until asked", () => {
    const view = setup();
    expect(view.latest().pageConfig.pageNumbers).toBeUndefined();
    expect(view.latest().pageConfig.pageNumberFormat).toBeUndefined();
  });
});

describe("page fill and border", () => {
  it("the fill switch writes a colour, the colour field changes it and off removes it", async () => {
    const view = setup();
    expect(screen.queryByRole("textbox", { name: "Page background colour hex code" })).toBeNull();
    await view.user.click(screen.getByRole("checkbox", { name: "Fill the page with a colour" }));
    expect(view.latest().pageConfig.pageBackground).toMatch(/^#[0-9A-F]{6}$/);
    const hex = field("Page background colour hex code");
    await view.user.clear(hex);
    await view.user.type(hex, "#E0F2FE");
    expect(view.latest().pageConfig.pageBackground).toBe("#E0F2FE");
    await view.user.click(screen.getByRole("checkbox", { name: "Fill the page with a colour" }));
    expect(view.latest().pageConfig.pageBackground).toBeUndefined();
  });

  it("the border switch writes a frame whose width, colour and distance can be changed", async () => {
    const view = setup();
    expect(screen.queryByRole("textbox", { name: "Border width (pt)" })).toBeNull();
    await view.user.click(screen.getByRole("checkbox", { name: "Print a border on every page" }));
    expect(view.latest().pageConfig.pageBorder).toEqual({ widthPt: 1, color: "#9E9E9E", insetMm: 8 });
    const width = field("Border width (pt)");
    await view.user.clear(width);
    await view.user.type(width, "2");
    expect(view.latest().pageConfig.pageBorder?.widthPt).toBe(2);
    const inset = field("Border distance from the edge (mm)");
    await view.user.clear(inset);
    await view.user.type(inset, "12");
    expect(view.latest().pageConfig.pageBorder?.insetMm).toBe(12);
    const colour = field("Border colour hex code");
    await view.user.clear(colour);
    await view.user.type(colour, "#112233");
    expect(view.latest().pageConfig.pageBorder).toEqual({ widthPt: 2, color: "#112233", insetMm: 12 });
    await view.user.click(screen.getByRole("checkbox", { name: "Print a border on every page" }));
    expect(view.latest().pageConfig.pageBorder).toBeUndefined();
  });

  it("every new control has a plain accessible name", () => {
    setup();
    for (const name of ["Page numbers", "Page number format", "Page size", "Orientation"])
      expect(screen.getByRole("combobox", { name })).toBeInTheDocument();
    for (const name of ["Same margin on all sides", "Fill the page with a colour", "Print a border on every page"])
      expect(screen.getByRole("checkbox", { name })).toBeInTheDocument();
  });
});

describe("margins under the Classic page style", () => {
  const classic = (schema: TemplateLayoutSchema) => (schema.pageConfig.chrome = "classic");

  it("shows the classic page's own margins (10.6 / 42.3 / 21.2 / 10.6 mm) while the design chose none", () => {
    setup(classic);
    expect(field("Top margin (mm)")).toHaveValue("42.3");
    expect(field("Right margin (mm)")).toHaveValue("10.6");
    expect(field("Bottom margin (mm)")).toHaveValue("21.2");
    expect(field("Left margin (mm)")).toHaveValue("10.6");
  });

  it("shows 15 mm on each side of the Standard page, as before", () => {
    setup();
    for (const side of ["Top", "Right", "Bottom", "Left"]) expect(field(`${side} margin (mm)`)).toHaveValue("15");
  });

  it("typing one side stores that side only and leaves the other three on the classic margins", async () => {
    const view = setup(classic);
    const top = field("Top margin (mm)");
    await view.user.clear(top);
    await view.user.type(top, "50");
    // Nothing else is written: the other sides stay at the canvas default, which the classic page reads as its own.
    expect(view.latest().pageConfig.marginsMm).toEqual({ top: 50, right: 15, bottom: 15, left: 15 });
    expect(field("Top margin (mm)")).toHaveValue("50");
    expect(field("Right margin (mm)")).toHaveValue("10.6");
    expect(field("Bottom margin (mm)")).toHaveValue("21.2");
    expect(field("Left margin (mm)")).toHaveValue("10.6");
  });

  it("focusing and leaving a field writes nothing", async () => {
    const view = setup(classic);
    const before = view.latest();
    await view.user.click(field("Left margin (mm)"));
    await view.user.tab();
    expect(view.latest()).toBe(before);
  });

  it("a second side keeps the first: the chosen sides accumulate one at a time", async () => {
    const view = setup(classic);
    const bottom = field("Bottom margin (mm)");
    await view.user.clear(bottom);
    await view.user.type(bottom, "30");
    const left = field("Left margin (mm)");
    await view.user.clear(left);
    await view.user.type(left, "20");
    expect(view.latest().pageConfig.marginsMm).toEqual({ top: 15, right: 15, bottom: 30, left: 20 });
  });

  it("says the top and bottom margins are minimums under Classic, and not under Standard", () => {
    setup(classic);
    expect(screen.getByText(/The header keeps its own space/)).toBeInTheDocument();
    expect(screen.getByText(/The footer keeps its own space/)).toBeInTheDocument();
  });

  it("does not say it under Standard", () => {
    setup();
    expect(screen.queryByText(/keeps its own space/)).toBeNull();
  });
});
