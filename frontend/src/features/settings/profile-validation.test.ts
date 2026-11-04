import { describe, expect, it } from "vitest";
import { orgSchema } from "../../api/contracts";
import {
  profileDefaults,
  profileSchema,
  profilePatch,
  createProfileSchema,
} from "./schemas";
const org = (extra: Record<string, unknown> = {}) =>
  orgSchema.parse({
    id: 1,
    slug: "legal",
    plan_id: "trial",
    name: "Legal Company LLC",
    currency: "AED",
    business_type: "agency",
    meta_json: {},
    ...extra,
  });
const values = () => profileDefaults(org());
describe("profile submission validation", () => {
  it("loads invalid legacy values without validating render defaults", () => {
    expect(() =>
      profileDefaults(
        org({
          name: "",
          email: "old email",
          website: "legacy.site",
          founded_year: "future",
          phone: "old phone",
        }),
      ),
    ).not.toThrow();
    expect(profileDefaults(org({ email: "old email" })).email).toBe(
      "old email",
    );
    expect(profileSchema.safeParse(values()).success).toBe(true);
  });
  it.each(["email", "billing_email"] as const)(
    "validates optional %s when provided",
    (field) => {
      expect(
        profileSchema.safeParse({ ...values(), [field]: "" }).success,
      ).toBe(true);
      expect(
        profileSchema.safeParse({ ...values(), [field]: "bad" }).success,
      ).toBe(false);
      expect(
        profileSchema.safeParse({
          ...values(),
          [field]: " accounts@example.com ",
        }).success,
      ).toBe(true);
    },
  );
  it("requires a real HTTP(S) website but allows an empty website", () => {
    for (const website of ["https://example.com", "http://example.com", ""])
      expect(profileSchema.safeParse({ ...values(), website }).success).toBe(
        true,
      );
    for (const website of [
      "example.com",
      "javascript:alert(1)",
      "ftp://example.com",
      "https://",
      "https:example.com",
    ])
      expect(profileSchema.safeParse({ ...values(), website }).success).toBe(
        false,
      );
  });
  it("validates founded year against the current year", () => {
    for (const founded_year of [
      "1799",
      String(new Date().getFullYear() + 1),
      "2000.5",
      "year",
    ])
      expect(
        profileSchema.safeParse({ ...values(), founded_year }).success,
      ).toBe(false);
    expect(
      profileSchema.safeParse({ ...values(), founded_year: "1800" }).success,
    ).toBe(true);
    expect(
      profileSchema.safeParse({ ...values(), founded_year: "" }).success,
    ).toBe(true);
  });
  it("requires UAE TRN only when VAT registered or VAT enabled, never from AED currency", () => {
    expect(
      profileSchema.safeParse({
        ...values(),
        country: "AE",
        vat_registered: true,
        tax_id: "123",
      }).success,
    ).toBe(false);
    expect(
      profileSchema.safeParse({
        ...values(),
        country: "United Arab Emirates",
        vat_registered: true,
        tax_id: "123456789012345",
      }).success,
    ).toBe(true);
    expect(
      profileSchema.safeParse({
        ...values(),
        country: "IN",
        vat_registered: true,
        tax_id: "27ABCDE1234F1Z5",
      }).success,
    ).toBe(true);
    expect(
      profileSchema.safeParse({
        ...values(),
        country: "",
        vat_registered: false,
        tax_id: "",
      }).success,
    ).toBe(true);
    expect(
      createProfileSchema({ vatEnabled: true }).safeParse({
        ...values(),
        country: "UAE",
        vat_registered: false,
        tax_id: "",
      }).success,
    ).toBe(false);
  });
  it("normalizes a supported phone prefix into E.164 and validates total digits", () => {
    const loaded = profileDefaults(org({ phone: "+971 50 123 4567" }));
    expect(loaded.phone_country_code).toBe("+971");
    expect(loaded.phone).toBe("501234567");
    expect(profilePatch(loaded).phone).toBe("+971501234567");
    expect(
      profileSchema.safeParse({
        ...values(),
        phone_country_code: "+91",
        phone: "9876543210",
      }).success,
    ).toBe(true);
    for (const phone of ["abc1234567", "123", "1234567890123456"])
      expect(
        profileSchema.safeParse({
          ...values(),
          phone_country_code: "+91",
          phone,
        }).success,
      ).toBe(false);
    expect(
      profileSchema.safeParse({
        ...values(),
        phone: "",
        phone_country_code: "",
      }).success,
    ).toBe(true);
    expect(
      profileSchema.safeParse({
        ...values(),
        phone: "+81 9012345678",
        phone_country_code: "",
      }).success,
    ).toBe(true);
    expect(
      profilePatch({
        ...values(),
        phone: " +81 9012345678 ",
        phone_country_code: "",
      }).phone,
    ).toBe("+81 9012345678");
  });
  it("keeps unknown legacy phone defaults editable and ignores a legacy timezone that is not an IANA name", () => {
    const loaded = profileDefaults(
      org({ phone: "050-old", meta_json: { timezone: "Legacy/Region" } }),
    );
    expect(loaded.phone_country_code).toBe("");
    expect(loaded.phone).toBe("050-old");
    expect(loaded.timezone).toBe("UTC");
  });
  it("keeps legal identity distinct from workspace display name", () => {
    const loaded = profileDefaults(
      org({ meta_json: { display_name: "Workspace" } }),
    );
    expect(loaded.name).toBe("Legal Company LLC");
    expect(loaded.display_name).toBe("Workspace");
    const patch = profilePatch(loaded);
    expect(patch.name).toBe("Legal Company LLC");
    expect(patch.meta_json).toMatchObject({ display_name: "Workspace" });
    expect(patch).not.toHaveProperty("display_name");
  });
  it("keeps printable legacy address when structured fields are empty", () => {
    const loaded = profileDefaults(
      org({ address: "Existing printed address" }),
    );
    expect(
      profilePatch({
        ...loaded,
        address_line1: "",
        address_line2: "",
        city: "",
        emirate: "",
        postal_code: "",
        country: "AE",
      }).address,
    ).toBe("Existing printed address");
  });
  it("composes structured address without losing unknown nested metadata", () => {
    const metadata = {
      address_components: {
        geo_hint: "keep",
        address_line1: "Road",
        city: "Dubai",
      },
      hidden: { retain: 1 },
      country: "UAE",
    };
    const loaded = profileDefaults(
      org({ address: "Legacy", meta_json: metadata }),
    );
    expect(loaded.address_line1).toBe("Road");
    const patch = profilePatch(
      {
        ...loaded,
        address_line1: "Office 7",
        address_line2: "Road",
        city: "Dubai",
        emirate: "Dubai",
        postal_code: "12345",
        country: "AE",
      },
      metadata,
    );
    expect(patch.address).toContain("Office 7");
    expect(patch.address).toContain("Dubai");
    expect(patch.meta_json).toMatchObject({
      country: "AE",
      address_components: {
        geo_hint: "keep",
        address_line1: "Office 7",
        city: "Dubai",
        country: "AE",
      },
    });
    expect(patch).not.toHaveProperty("address_line1");
  });
});

it("requires the first address line before secondary structured address fields replace legacy text", () => {
  for (const field of [
    "address_line2",
    "city",
    "emirate",
    "postal_code",
  ] as const) {
    const result = profileSchema.safeParse({
      ...values(),
      address: "Existing complete address",
      address_line1: "",
      [field]: "New location",
    });
    expect(result.success).toBe(false);
    if (!result.success)
      expect(result.error.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: ["address_line1"] }),
        ]),
      );
  }
  expect(
    profileSchema.safeParse({
      ...values(),
      address_line1: "Office 1",
      city: "Dubai",
    }).success,
  ).toBe(true);
  const cleared = {
    ...values(),
    address: "Existing complete address",
    address_line1: "",
    address_line2: "",
    city: "",
    emirate: "",
    postal_code: "",
  };
  expect(profileSchema.safeParse(cleared).success).toBe(true);
  expect(profilePatch(cleared).address).toBe("Existing complete address");
});

it("requires tax jurisdiction only when VAT registration or tax rates are enabled", () => {
  for (const schema of [
    profileSchema,
    createProfileSchema({ vatEnabled: true }),
  ]) {
    const result = schema.safeParse({
      ...values(),
      country: "",
      vat_registered: true,
    });
    expect(result.success).toBe(false);
    if (!result.success)
      expect(result.error.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            path: ["country"],
            message: "Choose the country for tax registration",
          }),
        ]),
      );
  }
  expect(
    createProfileSchema({ vatEnabled: true }).safeParse({
      ...values(),
      country: "",
      vat_registered: false,
    }).success,
  ).toBe(false);
  expect(
    profileSchema.safeParse({ ...values(), country: "", vat_registered: false })
      .success,
  ).toBe(true);
  expect(
    profileSchema.safeParse({
      ...values(),
      country: "IN",
      vat_registered: true,
      tax_id: "27ABCDE1234F1Z5",
    }).success,
  ).toBe(true);
});
