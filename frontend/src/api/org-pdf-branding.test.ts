// @vitest-environment node
import { describe, expect, test, vi } from "vitest";
import type { PdfDocumentSpec } from "../document-engine/types";
import {
  orgBrandHex,
  withDocumentStyle,
  withOrgBranding,
  withStyleText,
  type DocumentStyle,
} from "./org-pdf-branding";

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

describe("organization document style", () => {
  const style: DocumentStyle = {
    accentColor: null,
    headerStyle: {
      align: "center",
      nameSizePt: 18,
      detailSizePt: 9,
      color: "accent",
      logoPosition: "above",
      logoMaxWidthPt: 80,
      logoMaxHeightPt: 40,
      offsetTopPt: 0,
    },
    footerText: "Thank you",
    useLetterhead: true,
    preprinted: false,
    headerOnLetterhead: "hide",
    labelLanguage: "en",
  };
  const empty: DocumentStyle = {
    ...style,
    headerStyle: null,
    footerText: null,
    useLetterhead: false,
  };
  const files = {
    id: 21,
    logo_url: "https://files.example.test/logo.png",
    letterhead_url: "https://files.example.test/letterhead.png",
  };
  test("a style that asks for nothing returns the very same spec and reads no file", async () => {
    reads.length = 0;
    const original = spec();
    expect(await withDocumentStyle(original, files, context, () => true, undefined, empty)).toBe(original);
    expect(withStyleText(original, empty)).toBe(original);
    expect(reads).toEqual([]);
  });
  test("adds the header look, footer line and letterhead, and keeps the logo off the stationery", async () => {
    reads.length = 0;
    fail = false;
    const styled = await withOrgBranding(spec(), files, context, () => true, undefined, style);
    expect(styled.branding.header).toEqual(style.headerStyle);
    expect(styled.footerNote).toBe("Thank you");
    expect(styled.branding.letterhead?.format).toBe("png");
    expect(styled.branding.logo).toBeUndefined();
    expect(styled.page).toEqual({ margin: 30, top: 105, bottom: 60 });
    expect(reads).toEqual(["https://files.example.test/letterhead.png"]);
  });
  test("a spec that already has a letterhead keeps it and loads nothing", async () => {
    reads.length = 0;
    const letterhead = { format: "png" as const, bytes: new Uint8Array([1]) };
    const original = spec({ letterhead });
    const styled = await withDocumentStyle(original, files, context, () => true, undefined, style);
    expect(styled.branding.letterhead).toBe(letterhead);
    expect(reads).toEqual([]);
  });
});
