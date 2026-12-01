// @vitest-environment node
import { describe, expect, it } from "vitest";
import { renderPdfBytes } from "../../../document-engine/renderer";
import { mockShaper } from "../../../document-engine/engine-fixtures.test-util";
import { pageOps, texts } from "../../../document-engine/content-ops.test-util";
import { newDocument } from "../model";
import { documentPdfSpec } from "../pdf";
import { LAYOUT_SNAPSHOT_KEY } from "./document-design";
import { createDefaultTemplateSchema, type TemplateLayoutSchema } from "./types/template-schema";

// D3: under the classic page style a margin the user set is honoured per side. A side still at the canvas default
// (15 mm) takes the classic page's own margin (30 pt sides, 120 pt top, 60 pt bottom), so typing one side never moves
// another. The top margin is a minimum: the header zone is never overlapped. The standard page is unchanged.

const org = {
  id: 21,
  name: "Alpha Contracting",
  currency: "AED",
  brand_color: "0F3284",
  email: "billing@alpha.test",
  meta_json: {},
};
const MM = 72 / 25.4;
const H = 841.89;

function design(
  chrome: "classic" | undefined,
  margins?: Partial<Record<"top" | "right" | "bottom" | "left", number>>,
): TemplateLayoutSchema {
  const schema = createDefaultTemplateSchema("quote");
  schema.rows = schema.rows.filter((row) =>
    row.columns.every((c) => ["company_header", "document_title", "dynamic_table"].includes(c.block.type)),
  );
  if (chrome) schema.pageConfig.chrome = chrome;
  if (margins) schema.pageConfig.marginsMm = { top: 15, right: 15, bottom: 15, left: 15, ...margins };
  return schema;
}
function specOf(schema: TemplateLayoutSchema, items = 1) {
  const d = newDocument(org, "quote", "2026-11-24");
  d.reference = "Q-1";
  d.clientName = "Client Co";
  d.items = Array.from({ length: items }, (_, i) => ({
    description: `Supply and install item ${i + 1}`,
    quantity: 1,
    unitPrice: 1000,
    type: "standard" as const,
  }));
  d.metaJson = { ...d.metaJson, [LAYOUT_SNAPSHOT_KEY]: schema };
  return documentPdfSpec(org, d);
}
const render = async (schema: TemplateLayoutSchema, items = 1) =>
  pageOps(await renderPdfBytes({ shaper: mockShaper, ...specOf(schema, items) }));

describe("classic page margins in the spec, per side", () => {
  it("a design that chose none prints the Flutter page: 30 side, 120 top, 60 bottom", () => {
    const page = specOf(design("classic")).page!;
    expect(page).toMatchObject({ margin: 30, top: 120, bottom: 60, chrome: "classic" });
    expect("marginRight" in page).toBe(false);
  });

  it("a chosen top margin moves the top only: the sides stay 30 pt and the bottom 60 pt", () => {
    const page = specOf(design("classic", { top: 50 })).page!;
    expect(page.top).toBeCloseTo(50 * MM, 8);
    expect(page.margin).toBe(30);
    expect("marginRight" in page).toBe(false);
    expect(page.bottom).toBe(60);
  });

  it("a chosen bottom margin moves the bottom only", () => {
    const page = specOf(design("classic", { bottom: 30 })).page!;
    expect(page.bottom).toBeCloseTo(30 * MM, 8);
    expect(page.top).toBe(120);
    expect(page.margin).toBe(30);
  });

  it("chosen left and right margins are honoured exactly and apart", () => {
    const page = specOf(design("classic", { left: 20, right: 12 })).page!;
    expect(page.margin).toBeCloseTo(20 * MM, 8);
    expect(page.marginRight).toBeCloseTo(12 * MM, 8);
    expect(page.top).toBe(120);
    expect(page.bottom).toBe(60);
  });

  it("the standard page keeps the stored margins as they were", () => {
    const standard = specOf(design(undefined, { top: 50 })).page!;
    expect(standard.top).toBeCloseTo(50 * MM, 8);
    expect(standard.margin).toBeCloseTo(15 * MM, 8);
    expect(standard.bottom).toBeCloseTo(15 * MM, 8);
    const none = specOf(design(undefined)).page!;
    expect(none.top).not.toBe(120);
  });
});

describe("classic page margins as printed", () => {
  const itemX = (ops: Awaited<ReturnType<typeof render>>[number]) =>
    texts(ops).find((t) => t.text.startsWith("Supply and install"))!.x;

  it("a chosen top margin keeps the 30 pt side inset and starts the body lower", async () => {
    const [plain] = await render(design("classic"));
    const [low] = await render(design("classic", { top: 45 }));
    expect(itemX(low!)).toBeCloseTo(itemX(plain!), 6);
    const body = (ops: typeof plain) =>
      Math.max(...texts(ops!).filter((t) => t.text.startsWith("Supply and install")).map((t) => t.y));
    // The body moves down by exactly the extra top margin (45 mm is 127.6 pt against the 120 pt default).
    expect(body(low)).toBeCloseTo(body(plain) - (45 * MM - 120), 4);
  });

  it("a top margin smaller than the header needs still starts the body below the header", async () => {
    const [plain] = await render(design("classic"));
    const [small] = await render(design("classic", { top: 5 }));
    const body = (ops: typeof plain) =>
      Math.max(...texts(ops!).filter((t) => t.text.startsWith("Supply and install")).map((t) => t.y));
    // The header zone is a minimum: the body is not pulled up into it, and never moves above where the header ends.
    expect(body(small)).toBeLessThanOrEqual(H - 5 * MM);
    expect(body(small)).toBeGreaterThan(body(plain) - 60);
  });

  it("a chosen bottom margin raises the foot area the body stops above", async () => {
    const small = await render(design("classic", { bottom: 5 }), 60);
    const large = await render(design("classic", { bottom: 40 }), 60);
    const low = (pages: typeof small) =>
      Math.min(
        ...pages.flatMap((ops) =>
          texts(ops).filter((t) => t.text.startsWith("Supply and install")).map((t) => t.y),
        ),
      );
    expect(low(large)).toBeGreaterThan(low(small));
    // With no contact line the foot zone is the bottom margin, honoured as a minimum of 60 pt (the classic floor is the margin).
    expect(low(large)).toBeGreaterThanOrEqual(40 * MM - 1);
  });
});
