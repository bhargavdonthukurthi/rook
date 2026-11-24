import { expect, test } from "vitest";
import { orgSchema } from "../../api/contracts";
import {
  organizationPayload,
  profileDefaults,
  profilePatch,
  preferencesSchema,
  apiKeyFormSchema,
} from "./schemas";
import { clientPayload, clientFormSchema } from "../clients/schemas";
import { projectPayload, milestonePayload } from "../projects/schemas";
const org = orgSchema.parse({
  id: 21,
  name: "Alpha",
  slug: "alpha",
  currency: "KWD",
  business_type: "agency",
  plan_id: "trial",
  logo_url: "stored-logo",
  signature_url: "stored-sign",
  next_quote_number: 18,
  meta_json: JSON.stringify({
    unknown: { keep: 1 },
    standard_hours_per_day: 7,
  }),
});
test("partial organization edits produce complete allowlisted payloads retaining branding, preferences and arbitrary metadata", () => {
  const body = organizationPayload(org, {
    name: "Renamed",
    meta_json: { standard_hours_per_week: 35 },
  });
  expect(body).toMatchObject({
    name: "Renamed",
    currency: "KWD",
    logo_url: "stored-logo",
    signature_url: "stored-sign",
    next_quote_number: 18,
    meta_json: {
      unknown: { keep: 1 },
      standard_hours_per_day: 7,
      standard_hours_per_week: 35,
    },
  });
  expect(body).not.toHaveProperty("id");
  expect(body).not.toHaveProperty("slug");
  expect(body).not.toHaveProperty("plan_id");
  expect(body).not.toHaveProperty("enabled_modules");
});
test("source form validation preserves client strings and rejects missing legal name; preferences obey API bounds", () => {
  expect(clientFormSchema.safeParse({ name: "  " }).success).toBe(false);
  expect(
    apiKeyFormSchema.safeParse({ name: "Bot", scopes: [], expires: "90" })
      .success,
  ).toBe(false);
  expect(preferencesSchema.safeParse({ next_quote_number: "0" }).success).toBe(
    false,
  );
  const body = clientPayload(
    {
      name: "Legal",
      display_name: "Short",
      salutation: "The Manager",
      contact_name: "",
      email: "not-standard",
      phone: "",
      address: "",
      industry: "",
      website: "",
      notes: "",
      tax_id: "",
      status: "Active",
    },
    { meta_json: { unknown: 1 } },
  );
  expect(body.meta_json).toEqual({
    unknown: 1,
    display_name: "Short",
    salutation: "The Manager",
  });
  expect(body.email).toBe("not-standard");
  expect(body).not.toHaveProperty("display_name");
});
test("project metadata survives edit and milestone retains linked invoice and authoritative amount on status update", () => {
  const body = projectPayload(
    {
      name: "Project",
      tagline: "Scope",
      client_id: "4",
      contract_value: "1.234",
      status: "Active",
      priority: "Urgent",
      po_number: "PO",
      start_date: "2026-10-10",
      end_date: "",
    },
    { meta_json: { unknown: 1, billing_type: "Hybrid" } },
  );
  expect(body).toMatchObject({
    client_id: 4,
    contract_value: 1.234,
    end_date: null,
    meta_json: {
      unknown: 1,
      billing_type: "Hybrid",
      priority: "Urgent",
      po_number: "PO",
    },
  });
  expect(
    milestonePayload(
      { title: "Stage", billing_percentage: "25", status: "Approved" },
      100,
      { amount: 24.99, invoice_id: 8, meta_json: { keep: 1 } },
    ),
  ).toMatchObject({ amount: 24.99, invoice_id: 8, meta_json: { keep: 1 } });
  expect(
    milestonePayload(
      { title: "Stage", billing_percentage: "25", status: "Pending" },
      100,
    ),
  ).toMatchObject({ amount: 25, invoice_id: null });
});

test("profile metadata does not replace legal identity, document assets, preferences or unknown address keys", () => {
  const existing = {
    ...org,
    address: "Legacy address",
    meta_json: { ...org.meta_json, address_components: { geocode: "keep" } },
  };
  const body = organizationPayload(
    existing,
    profilePatch(
      {
        ...profileDefaults(existing),
        name: "Legal Registered LLC",
        display_name: "Workspace label",
        address_line1: "Office 4",
        city: "Dubai",
        country: "UAE",
        phone_country_code: "+971",
        phone: "501234567",
        vat_registered: true,
        tax_id: "123456789012345",
      },
      existing.meta_json,
    ),
  );
  expect(body).toMatchObject({
    name: "Legal Registered LLC",
    phone: "+971501234567",
    tax_id: "123456789012345",
    currency: "KWD",
    logo_url: "stored-logo",
    signature_url: "stored-sign",
    next_quote_number: 18,
    meta_json: {
      unknown: { keep: 1 },
      standard_hours_per_day: 7,
      display_name: "Workspace label",
      vat_registered: true,
      country: "AE",
      address_components: {
        geocode: "keep",
        address_line1: "Office 4",
        city: "Dubai",
        country: "AE",
      },
    },
  });
  for (const key of [
    "id",
    "slug",
    "plan_id",
    "display_name",
    "address_line1",
    "phone_country_code",
    "vat_registered",
  ])
    expect(body).not.toHaveProperty(key);
});
