import { describe, expect, it } from "vitest";
import {
  DEFAULT_HEADER_STYLE,
  HEADER_FIELD_SOURCES,
  HEADER_SIZES,
  hasHeaderStyle,
  headerDetailLines,
  resolveHeader,
  resolveHeaderSlots,
  resolveHeaderStyle,
  seedHeaderSlots,
  type HeaderBrand,
  type HeaderSettings,
} from "./header-model";

const brand: HeaderBrand = {
  showLogo: true,
  showArabicName: true,
  showTagline: true,
  showContactDetails: true,
  showTrn: true,
  showCrn: true,
  trnLabel: "TRN:",
  crnLabel: "CR:",
};

const str = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

/** The detail lines exactly as `schemaToPdfBlocks` built them before the header model existed (characterised). */
function legacyBrandDetails(
  org: Record<string, unknown>,
  settings: HeaderSettings | undefined,
  b: HeaderBrand,
): string[] {
  const flags = settings ?? {};
  const showArabic = flags.showArabicName ?? b.showArabicName;
  const showContact = flags.showContactDetails ?? b.showContactDetails;
  const showTagline = flags.showTagline ?? b.showTagline;
  const showTrn = flags.showTrn ?? b.showTrn;
  const showCrn = flags.showCrn ?? b.showCrn;
  const tax = str(org.tax_id);
  const registration = str(org.registration_number);
  return [
    showArabic ? str(org.name_arabic) : "",
    showContact ? str(org.address) : "",
    showContact ? str(org.email) : "",
    showContact ? str(org.phone) : "",
    showTagline ? str(org.tagline) : "",
    showTrn && tax ? `${b.trnLabel.replace(/:?\s*$/, "")}: ${tax}` : "",
    showCrn && registration
      ? `${b.crnLabel.replace(/:?\s*$/, "")}: ${registration}`
      : "",
  ].filter(Boolean);
}

const full = {
  id: 1,
  name: "Alpha Contracting",
  name_arabic: "ألفا للمقاولات",
  tagline: "We build",
  address: "Business Bay, Dubai",
  email: "billing@alpha.test",
  phone: "+971 4 000 0000",
  tax_id: "100200300",
  registration_number: "CR-1",
  logo_url: "orgs/1/logo.png",
};
const orgShapes: Record<string, Record<string, unknown>> = {
  full,
  "no contact": { ...full, address: "", email: "", phone: "" },
  "padded values": { ...full, tagline: "  We build  ", tax_id: " 123 ", address: " A " },
  "blank tagline and tax": { ...full, tagline: "   ", tax_id: undefined },
  "numbers instead of text": { ...full, tax_id: 123, phone: 99 },
  "bare organization": { id: 2, name: "Bare Co" },
};
const settingShapes: Record<string, HeaderSettings | undefined> = {
  none: undefined,
  empty: {},
  "all off": {
    showLogo: false,
    showArabicName: false,
    showTagline: false,
    showContactDetails: false,
    showTrn: false,
    showCrn: false,
  },
  "contact only": { showArabicName: false, showTagline: false, showTrn: false, showCrn: false },
  "tax only": { showContactDetails: false, showTagline: false, showArabicName: false, showCrn: false },
};

describe("resolveHeader: the text of the header is what the PDF has always printed", () => {
  for (const [orgName, org] of Object.entries(orgShapes))
    for (const [settingName, settings] of Object.entries(settingShapes))
      it(`${orgName} / ${settingName}`, () => {
        const header = resolveHeader({ organization: org, settings, brand });
        expect(headerDetailLines(header)).toEqual(
          legacyBrandDetails(org, settings, brand),
        );
      });

  it("uses the brand switches and labels when the block has no settings, and the block wins when it has", () => {
    const off = { ...brand, showTagline: false, trnLabel: "Tax no.:" };
    expect(
      headerDetailLines(resolveHeader({ organization: full, brand: off })),
    ).toEqual(legacyBrandDetails(full, undefined, off));
    const forced = resolveHeader({
      organization: full,
      settings: { showTagline: true },
      brand: off,
    });
    expect(forced.tagline).toBe("We build");
    expect(forced.taxLine).toBe("Tax no.: 100200300");
  });

  it("takes each element from its organization field (name_arabic, not arabic_name)", () => {
    const header = resolveHeader({
      organization: { ...full, arabic_name: "wrong", billing_email: "wrong@x.test" },
      brand,
    });
    expect(header).toMatchObject({
      name: "Alpha Contracting",
      arabicName: "ألفا للمقاولات",
      tagline: "We build",
      contactLines: ["Business Bay, Dubai", "billing@alpha.test", "+971 4 000 0000"],
      taxLine: "TRN: 100200300",
      regLine: "CR: CR-1",
      logoUrl: "orgs/1/logo.png",
      showLogo: true,
    });
  });

  it("never invents a value: an organization without the field gets nothing", () => {
    const header = resolveHeader({ organization: { id: 2, name: "Bare Co" }, brand });
    expect(header).toMatchObject({
      name: "Bare Co",
      arabicName: "",
      tagline: "",
      contactLines: [],
      taxLine: "",
      regLine: "",
      logoUrl: null,
    });
    expect(headerDetailLines(header)).toEqual([]);
    const none = resolveHeader({ organization: null, brand });
    expect(none.name).toBe("");
    expect(none.logoUrl).toBeNull();
  });

  it("the logo switch removes the logo reference but not the company name", () => {
    const header = resolveHeader({
      organization: full,
      settings: { showLogo: false },
      brand,
    });
    expect(header.logoUrl).toBeNull();
    expect(header.showLogo).toBe(false);
    expect(header.name).toBe("Alpha Contracting");
  });
});

describe("resolveHeaderStyle", () => {
  it("absent settings resolve to the original engine header", () => {
    expect(resolveHeaderStyle(undefined)).toEqual(DEFAULT_HEADER_STYLE);
    expect(resolveHeaderStyle({})).toEqual(DEFAULT_HEADER_STYLE);
    expect(DEFAULT_HEADER_STYLE).toEqual({
      align: "left",
      nameSizePt: 14,
      detailSizePt: 9,
      color: "accent",
      logoPosition: "above",
      logoMaxWidthPt: 80,
      logoMaxHeightPt: 40,
      offsetTopPt: 0,
    });
  });

  it("maps the size dropdowns to points", () => {
    expect(HEADER_SIZES.name).toEqual({ small: 11, medium: 14, large: 18 });
    expect(HEADER_SIZES.detail).toEqual({ small: 8, medium: 9, large: 11 });
    expect(HEADER_SIZES.logo.small).toEqual({ width: 56, height: 28 });
    expect(HEADER_SIZES.logo.medium).toEqual({ width: 80, height: 40 });
    expect(HEADER_SIZES.logo.large).toEqual({ width: 120, height: 60 });
    expect(
      resolveHeaderStyle({ nameSize: "large", detailSize: "small", logoSize: "large" }),
    ).toMatchObject({
      nameSizePt: 18,
      detailSizePt: 8,
      logoMaxWidthPt: 120,
      logoMaxHeightPt: 60,
    });
    expect(resolveHeaderStyle({ nameSize: "small", logoSize: "small" })).toMatchObject({
      nameSizePt: 11,
      logoMaxWidthPt: 56,
      logoMaxHeightPt: 28,
    });
  });

  it("passes align, colour and logo position through and converts the offset to points", () => {
    const style = resolveHeaderStyle({
      align: "right",
      color: "muted",
      logoPosition: "left",
      offsetTopMm: 10,
    });
    expect(style).toMatchObject({ align: "right", color: "muted", logoPosition: "left" });
    expect(style.offsetTopPt).toBeCloseTo((10 * 72) / 25.4);
  });

  it("reports whether the settings choose any look at all", () => {
    expect(hasHeaderStyle(undefined)).toBe(false);
    expect(hasHeaderStyle({})).toBe(false);
    expect(hasHeaderStyle({ showLogo: false, showTrn: true })).toBe(false);
    expect(hasHeaderStyle({ align: "left" })).toBe(true);
    expect(hasHeaderStyle({ offsetTopMm: 0 })).toBe(true);
  });
});

describe("HEADER_FIELD_SOURCES", () => {
  it("names the organization field and a plain label for every element", () => {
    expect(HEADER_FIELD_SOURCES).toEqual({
      logo: { field: "logo_url", label: "Logo" },
      name: { field: "name", label: "Company name" },
      arabicName: { field: "name_arabic", label: "Arabic name" },
      tagline: { field: "tagline", label: "Tagline" },
      address: { field: "address", label: "Address" },
      email: { field: "email", label: "Email" },
      phone: { field: "phone", label: "Phone" },
      taxId: { field: "tax_id", label: "Tax registration number" },
      registrationNumber: {
        field: "registration_number",
        label: "Registration number",
      },
    });
  });
});

describe("resolveHeaderSlots & seedHeaderSlots", () => {
  const org = {
    name: "Acme Builders",
    name_arabic: "أكمي للبناء",
    tagline: "We build",
    email: "hi@acme.test",
    tax_id: "100200",
  };

  it("seeds start with logo, empty middle, and end with enabled fields", () => {
    const slots = seedHeaderSlots({ showCrn: false }, brand);
    expect(slots.start).toEqual([{ kind: "logo" }]);
    expect(slots.middle).toEqual([]);
    expect(slots.end.map((e) => e.kind)).toEqual([
      "name",
      "arabic_name",
      "tagline",
      "contact",
      "trn",
    ]);
  });

  it("collapses empty middle to [50, 0, 50] when start and end are populated", () => {
    const res = resolveHeaderSlots({
      organization: org,
      brand,
      settings: {
        layoutMode: "slots",
        slots: {
          start: [{ kind: "logo" }],
          middle: [],
          end: [{ kind: "name" }, { kind: "arabic_name" }],
        },
      },
    });
    expect(res.widthsPct).toEqual([50, 0, 50]);
    expect(res.end.find((i) => i.kind === "arabic_name")?.isArabic).toBe(true);
  });

  it("keeps [25, 50, 25] whenever middle is non-empty even if end is empty", () => {
    const res = resolveHeaderSlots({
      organization: org,
      brand,
      settings: {
        layoutMode: "slots",
        slots: {
          start: [{ kind: "logo" }],
          middle: [{ kind: "name" }],
          end: [],
        },
      },
    });
    expect(res.widthsPct).toEqual([25, 50, 25]);
  });

  it("gives 100% when only one slot is populated", () => {
    const res = resolveHeaderSlots({
      organization: org,
      brand,
      settings: {
        layoutMode: "slots",
        slots: { start: [], middle: [], end: [{ kind: "name" }] },
      },
    });
    expect(res.widthsPct).toEqual([0, 0, 100]);
  });

  it("splits multi-line organization addresses into separate header detail lines", () => {
    const header = resolveHeader({
      organization: {
        ...org,
        address: "Office 4\nBusiness Bay\nDubai\nAE",
      },
      brand,
      settings: undefined,
    });
    expect(headerDetailLines(header)).toEqual([
      "أكمي للبناء",
      "Office 4",
      "Business Bay",
      "Dubai",
      "AE",
      "hi@acme.test",
      "We build",
      "TRN: 100200",
    ]);
  });
});
