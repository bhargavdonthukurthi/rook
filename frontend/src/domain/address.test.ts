import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  addressFormSchemaFields,
  formatPrintableAddress,
  formatSingleLineAddress,
  hasStructuredAddress,
  mergeAddressMeta,
  readAddressComponents,
  splitAddressLines,
  validateStructuredAddress,
} from "./address";

describe("domain/address", () => {
  it("formats structured address components as multi-line newline-separated text", () => {
    expect(
      formatPrintableAddress({
        address_line1: "Unit 12, Industrial Park",
        address_line2: "Phase 2",
        city: "Bengaluru",
        state: "Karnataka",
        postal_code: "560001",
        country: "IN",
      }),
    ).toBe(
      "Unit 12, Industrial Park\nPhase 2\nBengaluru, Karnataka 560001\nIN",
    );
  });

  it("deduplicates identical city and state/emirate and skips blank optional lines", () => {
    expect(
      formatPrintableAddress({
        address_line1: "Office 4",
        city: "Dubai",
        emirate: "Dubai",
        postal_code: "12345",
        country: "UAE",
      }),
    ).toBe("Office 4\nDubai 12345\nAE");
  });

  it("preserves legacy free-text multi-line addresses when structured fields are empty", () => {
    expect(
      formatPrintableAddress(
        { address_line1: "", city: "", country: "AE" },
        "PO Box 998\nDubai, UAE",
      ),
    ).toBe("PO Box 998\nDubai, UAE");
  });

  it("splits and flattens multi-line addresses cleanly", () => {
    const multiline = "Line 1\n\n  Line 2  \r\nCity, 560001";
    expect(splitAddressLines(multiline)).toEqual([
      "Line 1",
      "Line 2",
      "City, 560001",
    ]);
    expect(formatSingleLineAddress(multiline)).toBe("Line 1, Line 2, City, 560001");
  });

  it("reads legacy line1/line2/emirate keys and preserves unknown metadata keys on merge", () => {
    const existingMeta = {
      custom_flag: true,
      address_components: {
        geocode: "keep",
        line1: "Old Road",
        emirate: "Sharjah",
      },
    };
    const read = readAddressComponents(existingMeta);
    expect(read.address_line1).toBe("Old Road");
    expect(read.state).toBe("Sharjah");
    expect(hasStructuredAddress(read)).toBe(true);

    const merged = mergeAddressMeta(
      existingMeta,
      {
        address_line1: "Plot 44",
        city: "Bengaluru",
        state: "Karnataka",
        postal_code: "560001",
        country: "India",
      },
      "Fallback",
    );
    expect(merged.address).toBe("Plot 44\nBengaluru, Karnataka 560001\nIN");
    expect(merged.meta_json).toMatchObject({
      custom_flag: true,
      country: "IN",
      state_code: "29",
      address_components: {
        geocode: "keep",
        address_line1: "Plot 44",
        city: "Bengaluru",
        state: "Karnataka",
        state_code: "29",
        postal_code: "560001",
        country: "IN",
      },
    });
  });

  it("requires address_line1 when secondary structured fields are entered", () => {
    const schema = z
      .object(addressFormSchemaFields)
      .superRefine(validateStructuredAddress);
    const bad = schema.safeParse({
      address: "Legacy",
      address_line1: "",
      city: "Dubai",
    });
    expect(bad.success).toBe(false);
    if (!bad.success) {
      expect(bad.error.issues[0]?.path).toEqual(["address_line1"]);
    }
  });
});
