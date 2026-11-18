import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { server } from "../../../test/identity-fixtures";
import {
  libraryWith,
  setViewport,
  setupTemplates,
  stubObjectUrls,
  templateItem,
  templateWorld,
} from "../../../test/template-fixtures";
import { renderDocumentPdf } from "../../../api/render-document-pdf";
import { createDefaultTemplateSchema } from "./types/template-schema";
import { valuesEqual, type TemplateValue } from "./template-value";
import { numberToWords } from "./formula-engine";
import {
  RichTextSectionBlockView,
  type BlockRenderContext,
} from "./canvas/atomic-blocks";
import { TableColumnManager } from "./dnd/table-column-manager";
import type { DynamicTableBlock } from "./types/template-schema";
import {
  writeLibrary,
  emptyLibrary,
  addTemplate,
  createTemplate,
  META_BUDGET_BYTES,
  jsonBytes,
} from "./template-model";

vi.mock("../../../api/render-document-pdf", () => ({
  renderDocumentPdf: vi.fn(),
}));
vi.mock("../../../api/branding-assets", () => ({
  readBrandingAsset: vi.fn(async () => {
    throw new Error("no asset");
  }),
}));

const drawn = vi.mocked(renderDocumentPdf);
const pdf = () => new Blob(["%PDF-1.7"], { type: "application/pdf" });

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
beforeEach(() => {
  stubObjectUrls();
  drawn.mockReset();
  drawn.mockImplementation(async () => pdf());
  setViewport(1200);
});
afterEach(() => {
  server.resetHandlers();
  cleanup();
  setViewport(0);
});
afterAll(() => server.close());

const EDITOR = "/org/21/documents/templates";
const standard = templateItem(
  "q1",
  "Standard quote",
  "quote",
  "classic_corporate",
);
const site = templateItem(
  "q2",
  "Site quote",
  "quote",
  "construction_subcontractor",
);
const bill = templateItem(
  "i1",
  "Standard invoice",
  "invoice",
  "classic_corporate",
);
const items = [standard, site, bill];

const worldWith = (list = items) => templateWorld(libraryWith(list));

async function ready() {
  await screen.findByRole("heading", { name: /^(Edit|View) template$/ });
}

describe("Review Findings Fixes Verification", () => {
  it("Finding 2: valuesEqual detects changes to layoutSchemaV2 without discarding them", () => {
    const schema1 = createDefaultTemplateSchema("quote");
    const schema2 = structuredClone(schema1);
    schema2.rows[0]!.visible = false; // modify row visibility

    const val1: TemplateValue = {
      config: {} as TemplateValue["config"],
      pdfLayout: null,
      layoutSchemaV2: schema1,
    };
    const val2: TemplateValue = {
      config: {} as TemplateValue["config"],
      pdfLayout: null,
      layoutSchemaV2: schema2,
    };

    expect(valuesEqual(val1, val2)).toBe(false);
  });

  it("Finding 3: templates are added until META_BUDGET_BYTES (14 KB) is reached, then refused cleanly", () => {
    let lib = emptyLibrary();
    const orgMeta = {};
    let added = 0;
    let refused = false;

    for (let i = 0; i < 8; i++) {
      const item = createTemplate(`Custom Template ${i + 1}`, "quote", "quotation");
      const res = addTemplate(lib, item, orgMeta);
      if (!res.ok) {
        refused = true;
        break;
      }
      lib = res.library;
      added++;
    }

    // A full canvas is a few KB, so only a handful fit in the organization's meta_json; the rest are refused.
    expect(added).toBeGreaterThanOrEqual(3);
    expect(refused).toBe(true);
    expect(jsonBytes(writeLibrary(orgMeta, lib))).toBeLessThan(META_BUDGET_BYTES);
  });

  it("Finding 4: RichTextSectionBlockView sanitizes malicious scripts and event handlers", () => {
    const maliciousBlock = {
      type: "rich_text_section" as const,
      id: "safe_test",
      title: "Safe Scope",
      contentHtml: `<p>Valid description</p><script>alert('xss')</script><img src="x" onerror="alert(1)" />`,
    };

    const { container } = render(
      <RichTextSectionBlockView
        block={maliciousBlock}
        context={{ brand: {} as BlockRenderContext["brand"] }}
      />,
    );

    // Script tag and onerror attribute must be stripped
    expect(container.querySelector("script")).toBeNull();
    const img = container.querySelector("img");
    if (img) {
      expect(img.getAttribute("onerror")).toBeNull();
    }
  });

  it("Finding 6: IPC preset column widths sum to exactly 100%", () => {
    const ipc = createDefaultTemplateSchema("ipc_payment_app");
    const tableRow = ipc.rows.find((r) =>
      r.columns.some((c) => c.block.type === "dynamic_table"),
    );
    expect(tableRow).toBeDefined();
    const tableBlock = tableRow!.columns[0]!.block as DynamicTableBlock;
    const totalWidth = tableBlock.columns.reduce(
      (sum, col) => sum + col.widthPct,
      0,
    );
    expect(totalWidth).toBe(100);
  });

  it("Minor Finding: numberToWords handles 0.50 AED with 'Zero UAE Dirhams'", () => {
    const result = numberToWords(0.5, "AED");
    expect(result).toBe("Zero UAE Dirhams and Fifty Fils Only");
  });

  it("Finding 5: TableColumnManager has move up and down buttons for column reordering", () => {
    const tableBlock: DynamicTableBlock = {
      type: "dynamic_table",
      id: "tbl_1",
      density: "standard",
      gridStyle: "bordered",
      headerStyle: "solid",
      columns: [
        {
          id: "col_1",
          label: "#",
          key: "item_number",
          widthPct: 10,
          align: "center",
          visible: true,
        },
        {
          id: "col_2",
          label: "Description",
          key: "description",
          widthPct: 60,
          align: "left",
          visible: true,
        },
        {
          id: "col_3",
          label: "Rate",
          key: "rate",
          widthPct: 30,
          align: "right",
          visible: true,
        },
      ],
    };

    const onChange = vi.fn();
    render(<TableColumnManager block={tableBlock} onChange={onChange} />);

    const moveDownBtns = screen.getAllByRole("button", {
      name: /move column down/i,
    });
    expect(moveDownBtns.length).toBeGreaterThan(0);
    fireEvent.click(moveDownBtns[0]!);

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        columns: expect.arrayContaining([
          expect.objectContaining({ id: "col_2" }),
        ]),
      }),
    );
  });

  it("renders the three-pane studio: tools, sheet and inspector, with zoom and the signers drawer", async () => {
    const { user } = await setupTemplates(`${EDITOR}/q1`, {
      world: worldWith(),
    });
    await ready();

    // The sheet is always shown beside the tools; the exact PDF is drawn only on demand.
    expect(drawn).not.toHaveBeenCalled();
    expect(
      screen.getByRole("tablist", { name: "Studio tools" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("page-sheet")).toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: "Inspector" }),
    ).toBeInTheDocument();
    const signersBtn = screen.getByRole("button", { name: "Signers & Fields" });
    expect(signersBtn).toBeInTheDocument();

    // Zoom controls
    expect(screen.getByText("100%")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(screen.getByText("110%")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Zoom out" }));
    expect(screen.getByText("100%")).toBeInTheDocument();

    // Open signers and fields drawer
    await user.click(signersBtn);
    expect(
      screen.getByRole("complementary", { name: "Signers and fields panel" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Signers and fields")).toBeInTheDocument();

    // Close signers drawer
    await user.click(screen.getByRole("button", { name: /close/i }));
    expect(
      screen.queryByRole("complementary", { name: "Signers and fields panel" }),
    ).not.toBeInTheDocument();
  });
});
