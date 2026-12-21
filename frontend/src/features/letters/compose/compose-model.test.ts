import { expect, test } from "vitest";
import type { Organization } from "../../../api/contracts";
import type { LetterRow } from "../../../api/letters";
import { documentPdfSpec } from "../../documents/public";
import { resolveLetterVariables } from "../../documents/public";
import { emptyLibrary } from "../../documents/public";
import {
  BODY_LIMIT_BYTES,
  buildPayload,
  effectiveSchema,
  emptyForm,
  fieldGroups,
  formFromSaved,
  letterDraft,
  resolveTemplate,
  savedTemplate,
  templateChoices,
  templateKeyFromToken,
  toLetterValues,
  unfilledFields,
  wordingEdited,
} from "./compose-model";

const org = {
  id: 21,
  name: "Alpha Trading",
  currency: "AED",
  address: "1 Main St",
  meta_json: {},
} as unknown as Organization;

const offer = () => resolveTemplate("s:starter-letter-offer", emptyLibrary())!;

test("a blank letter starts without an employee or a preset greeting", () => {
  const template = resolveTemplate("s:starter-letter-other", emptyLibrary())!;
  const form = emptyForm(template.key, template, org);
  expect(form.recipientKind).toBe("other");
  expect(form.salutationHtml).toBe("");
  expect(wordingEdited(form, template)).toBe(false);
  expect(buildPayload(form, template, org).ok).toBe(true);
});

test("a saved letter retains its template layout when the template changes or disappears", () => {
  const template = offer();
  const form = { ...emptyForm(template.key, template, org), recipientName: "Ada" };
  const result = buildPayload(form, template, org);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  const row = { ...result.payload, template_name: template.name, template_version: 1 } as LetterRow;
  const restored = savedTemplate(row, emptyLibrary(), new Map());
  expect(restored.template.schema).toEqual(template.schema);
  expect(restored.template.version).toBe(1);
  expect(restored.deleted).toBe(false);
});

test("additional rich-text sections are editable without changing the original template", () => {
  const template = offer();
  template.schema.rows.push({
    id: "extra-row", visible: true,
    columns: [{ id: "extra-col", widthPct: 100, block: { id: "terms", type: "rich_text_section", contentHtml: "<p>Original terms</p>" } }],
  });
  const form = { ...emptyForm(template.key, template, org), additionalWording: { terms: "<p>Updated terms</p>" } };
  expect(JSON.stringify(effectiveSchema(template, form))).toContain("Updated terms");
  expect(JSON.stringify(template.schema)).toContain("Original terms");
  const payload = buildPayload({ ...form, recipientName: "Ada" }, template, org);
  expect(payload.ok && JSON.stringify(payload.payload.meta_json)).toContain("Updated terms");
});

test("a saved added table keeps its structure and filled cells on reopening", () => {
  const template = offer();
  const table = {
    id: "materials", type: "custom_table" as const, fillMode: "per_document" as const,
    columns: [{ id: "item", label: "Item", widthPct: 100, align: "left" as const }],
    rows: [], density: "standard" as const, gridStyle: "bordered" as const, headerStyle: "subtle" as const,
  };
  const rows = [{ id: "one", cells: { item: "Helmet" } }];
  const form = { ...emptyForm(template.key, template, org), recipientName: "Ada", addedTables: [table], customTables: { materials: rows } };
  const result = buildPayload(form, template, org);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  const row = { ...result.payload, template_name: template.name } as LetterRow;
  const restored = formFromSaved(row, template, template.key, org);
  expect(restored.addedTables).toEqual([table]);
  expect(restored.customTables.materials).toEqual(rows);
  expect(JSON.stringify(effectiveSchema(template, restored))).toContain("materials");
});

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
  const general = buildPayload({ ...form, recipientKind: "other", employeeId: "", recipientName: "" }, template, org);
  expect(general.ok && general.payload).toMatchObject({ candidate_name: "" });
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
