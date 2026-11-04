// @vitest-environment node
import { describe, expect, test, vi } from "vitest";
import type { PdfDocumentSpec } from "../document-engine/types";
import { orgBrandHex, withOrgBranding } from "./org-pdf-branding";

let fail = false;
const reads: string[] = [];
vi.mock("./branding-assets", () => ({
  readBrandingAsset: async ({ url }: { url: string }) => {
    reads.push(url);
    if (fail) throw new Error("unreadable");
    return new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" });
  },
}));

const context = { sessionKey: "s", generation: 1, userId: 7, orgId: 21 };
const spec = (
  branding: Partial<PdfDocumentSpec["branding"]> = {},
): PdfDocumentSpec => ({
  orgId: 21,
  title: "STATEMENT OF ACCOUNT",
  reference: "",
  branding: { orgId: 21, name: "SHOP", details: ["a@b.test"], ...branding },
  blocks: [{ type: "text", text: "x" }],
});
const apply = (
  s: PdfDocumentSpec,
  org: Parameters<typeof withOrgBranding>[1],
) => withOrgBranding(s, org, context, () => true);

describe("orgBrandHex", () => {
  test("accepts the stored colour with or without a hash", () => {
    expect(orgBrandHex({ brand_color: "0F3284" })).toBe("#0F3284");
    expect(orgBrandHex({ brand_color: "#0F3284" })).toBe("#0F3284");
    expect(orgBrandHex({ brand_color: " " })).toBeUndefined();
    expect(orgBrandHex({})).toBeUndefined();
  });
});

describe("withOrgBranding (statements and receipts)", () => {
  test("an organization with no colour or logo gets back the very same spec", async () => {
    const original = spec();
    expect(await apply(original, { id: 21 })).toBe(original);
  });
  test("applies the brand colour and keeps everything else", async () => {
    const branded = await apply(spec(), { id: 21, brand_color: "0F3284" });
    expect(branded.branding).toEqual({
      orgId: 21,
      name: "SHOP",
      details: ["a@b.test"],
      color: "#0F3284",
    });
    expect(branded.blocks).toEqual(spec().blocks);
  });
  test("keeps a colour the builder already chose", async () => {
    const branded = await apply(spec({ color: "#111111" }), {
      id: 21,
      brand_color: "0F3284",
    });
    expect(branded.branding.color).toBe("#111111");
  });
  test("fetches and attaches the logo", async () => {
    reads.length = 0;
    fail = false;
    const branded = await apply(spec(), {
      id: 21,
      logo_url: "https://files.example.test/logo.png",
    });
    expect(reads).toEqual(["https://files.example.test/logo.png"]);
    expect(branded.branding.logo?.format).toBe("png");
  });
  test("skips a logo that cannot be read instead of failing the document", async () => {
    fail = true;
    const original = spec();
    expect(
      await apply(original, {
        id: 21,
        logo_url: "https://files.example.test/logo.png",
      }),
    ).toBe(original);
    fail = false;
  });
  test("never touches another organization's spec", async () => {
    reads.length = 0;
    const original = spec();
    expect(
      await apply(original, {
        id: 99,
        brand_color: "0F3284",
        logo_url: "https://files.example.test/logo.png",
      }),
    ).toBe(original);
    expect(reads).toEqual([]);
  });
});
