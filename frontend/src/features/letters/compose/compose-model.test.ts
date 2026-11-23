import { expect, test } from "vitest";
import type { Organization } from "../../../api/contracts";
import { documentPdfSpec } from "../../documents/pdf";
import { resolveLetterVariables } from "../../documents/templates/letter-variables";
import { emptyLibrary } from "../../documents/templates/template-model";
import {
  BODY_LIMIT_BYTES,
  buildPayload,
  effectiveSchema,
  emptyForm,
  fieldGroups,
  letterDraft,
  resolveTemplate,
  templateChoices,
  templateKeyFromToken,
  toLetterValues,
  unfilledFields,
} from "./compose-model";

const org = {
  id: 21,
  name: "Alpha Trading",
  currency: "AED",
  address: "1 Main St",
  meta_json: {},
} as unknown as Organization;

const offer = () => resolveTemplate("s:starter-letter-offer", emptyLibrary())!;

test("an unknown key stays as written and a known empty one is listed as not filled in", () => {
  const template = offer();
  const form = { ...emptyForm(template.key, template, org), recipientName: "Ada Lovelace" };
  const schema = effectiveSchema(template, {
    ...form,
    bodyHtml: "<p>{{offer.role}} {{nonsense.key}} {{employee.name}}</p>",
  });
  const missing = unfilledFields(schema, toLetterValues(form, org));
  expect(missing.map((f) => f.key)).toContain("offer.role");
  expect(missing.map((f) => f.key)).not.toContain("nonsense.key");
  expect(missing.map((f) => f.key)).not.toContain("employee.name");
  expect(missing.find((f) => f.key === "offer.role")?.label).toBe("Offered role");
});

test("the extra context fills the letter in the real spec builder; without it nothing changes", () => {
  const template = offer();
  const form = {
    ...emptyForm(template.key, template, org),
    recipientName: "Ada Lovelace",
    offerRole: "Engineer",
    signatoryName: "Grace Hopper",
  };
  const schema = effectiveSchema(template, form);
  const draft = letterDraft(org, form, template, schema);
  const values = toLetterValues(form, org);
  const withContext = JSON.stringify(
    documentPdfSpec(org, draft, undefined, resolveLetterVariables(values)).blocks,
  );
  expect(withContext).toContain("Engineer");
  expect(withContext).toContain("Grace Hopper");
  expect(withContext).not.toContain("{{");
  const without = JSON.stringify(documentPdfSpec(org, draft).blocks);
  expect(without).toContain("{{offer.role}}");
  expect(JSON.stringify(documentPdfSpec(org, draft, undefined, undefined).blocks)).toBe(without);
});

test("the saved payload never carries the document id and refuses what the server would", () => {
  const template = offer();
  const form = {
    ...emptyForm(template.key, template, org),
    recipientKind: "employee" as const,
    employeeId: "7",
    recipientName: "Ada Lovelace",
    documentId: "P123456",
  };
  const built = buildPayload(form, template, org);
  expect(built.ok && JSON.stringify(built.payload.meta_json)).not.toContain("P123456");
  expect(built.ok && built.payload).toMatchObject({
    employee_id: 7,
    letter_type: "offer",
    template_id: "starter-letter-offer",
  });
  expect(buildPayload({ ...form, recipientName: " " }, template, org).ok).toBe(false);
  const tooLong = buildPayload(
    { ...form, bodyHtml: `<p>${"x".repeat(BODY_LIMIT_BYTES)}</p>` },
    template,
    org,
  );
  expect(tooLong).toMatchObject({ ok: false });
});

test("a bare letter type resolves to the starter, the Template select lists own templates then the starters", () => {
  expect(templateKeyFromToken("promotion", emptyLibrary())).toBe("s:starter-letter-promotion");
  expect(templateKeyFromToken("nope", emptyLibrary())).toBeNull();
  const groups = templateChoices(emptyLibrary());
  expect(groups.map((g) => g.label)).toEqual(["Built-in starters"]);
  expect(groups[0]!.options.map((o) => o.label)).toContain("Blank letter");
});

test("extra fields appear for their own letter type only", () => {
  const groupsOf = (type: string) =>
    fieldGroups(type, resolveTemplate(`s:starter-letter-${type}`, emptyLibrary())!.schema);
  expect(groupsOf("offer")).toMatchObject({ offer: true, promotion: false, custom: false });
  expect(groupsOf("promotion")).toMatchObject({ promotion: true, effectiveDate: true, offer: false });
  expect(groupsOf("salary_revision")).toMatchObject({ salaryAmount: true, effectiveDate: true });
  expect(groupsOf("undertaking")).toMatchObject({ custom: true, offer: false });
  expect(groupsOf("experience")).toMatchObject({ exitDate: true, custom: false });
});

test.each(["s:starter-letter-other", "s:starter-letter-offer", "s:starter-letter-experience"])(
  "a letter on %s prints none of the invoice defaults of the organization",
  (key) => {
    const rich = {
      ...org,
      default_payment_terms: "Net 30 NETTERMS",
      default_due_days: 30,
      bank_details: "IBAN AE00 BANKDETAILS",
      meta_json: { default_retention_percent: 5 },
    } as unknown as Organization;
    const template = resolveTemplate(key, emptyLibrary())!;
    const form = {
      ...emptyForm(template.key, template, rich),
      recipientName: "Ada Lovelace",
      subject: "A subject",
    };
    const draft = letterDraft(rich, form, template, effectiveSchema(template, form));
    expect(draft.paymentTerms).toBe("");
    expect(draft.bankDetails).toBe("");
    expect(draft.notes).toBe("");
    expect(draft.dueDate).toBeNull();
    expect(draft.retentionReleaseDate).toBeNull();
    const text = JSON.stringify(
      documentPdfSpec(rich, draft, undefined, resolveLetterVariables(toLetterValues(form, rich))),
    );
    expect(text).not.toContain("NETTERMS");
    expect(text).not.toContain("BANKDETAILS");
    expect(text).not.toMatch(/Payment Terms/i);
    expect(text).not.toMatch(/Commercial/i);
    expect(text).not.toMatch(/Bank Details/i);
    expect(text).not.toMatch(/Due date|Valid until/i);
  },
);
