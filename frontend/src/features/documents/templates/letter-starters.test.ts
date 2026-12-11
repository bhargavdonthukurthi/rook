// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { renderPdfBytes } from "../../../document-engine/renderer";
import type { PdfBlock } from "../../../document-engine/types";
import { newDocument } from "../model";
import { getTemplateConfig } from "../template-customization";
import {
  letterDefaults,
  letterParagraphs,
  offerParagraphs,
  subjects,
  undertakingSpec,
  type LetterType,
} from "../../letters/public";
import { schemaBytes } from "./design-compact";
import { LAYOUT_SNAPSHOT_MAX_BYTES, layoutSnapshot, snapshotBytes } from "./document-design";
import { htmlToLines } from "./html-text";
import {
  ALL_LETTER_STARTERS,
  LETTER_STARTERS,
  letterStarterById,
  letterStarterFor,
} from "./letter-starters";
import { LETTER_TYPES, type LetterTypeId } from "./letter-types";
import {
  LETTER_VARIABLES,
  fillLetterHtml,
  letterSampleValues,
  renderLetterHtml,
  resolveLetterVariables,
  type LetterValues,
} from "./letter-variables";
import { schemaToPdfBlocks } from "./schema-to-pdf";
import {
  DESIGNS,
  LETTER_STARTER_DESIGNS,
  createTemplate,
  designById,
  designSchema,
  designsForKind,
} from "./template-model";
import {
  templateLayoutSchemaValidator,
  type TemplateBlock,
  type TemplateLayoutSchema,
} from "./types/template-schema";
import {
  TEMPLATE_VARIABLES,
  buildVariableContext,
  sampleVariableContext,
  knownVariablesForSchemaKind,
  variablesForSchemaKind,
} from "./variables";

const fonts = {
  regular: new Uint8Array(readFileSync("public/fonts/documents/Inter.ttf")),
  bold: new Uint8Array(readFileSync("public/fonts/documents/Inter-Bold-latin.woff")),
};

const org = {
  id: 21,
  name: "Alpha Supplies",
  currency: "KWD",
  address: "12 Main Road",
  email: "hr@alpha.test",
  phone: "+000 111 2222",
  tax_id: "100200300",
  meta_json: {},
};

const norm = (value: string) => value.replace(/\s+/g, " ").trim();

const values: LetterValues = {
  employeeName: "Ada Lovelace",
  designation: "Engineer",
  joiningDate: "2020-01-15",
  exitDate: "2026-10-16",
  letterDate: "2026-10-16",
  signatoryName: "Grace Hopper",
  signatoryTitle: "Human Resources",
  orgName: org.name,
  currency: "KWD",
  offerRole: "Engineer",
  offerSalary: 1000,
  offerStartDate: "2026-11-01",
  promotionNewRole: "Lead Engineer",
  salaryNewAmount: 1234.5,
  salaryEffectiveDate: "2026-10-16",
  custom: ["Beta Contracting", "Tower Project", "TOWER SITE"],
};

/** The letters page's input for the same person (`details` is what the HR user typed in the optional box). */
const builderInput = (details: string) => ({
  employee_name: "Ada Lovelace",
  position: "Engineer",
  company_name: org.name,
  details,
  joining_date: "2020-01-15",
  last_working_day: "2026-10-16",
  new_role: "Lead Engineer",
  new_salary: 1234.5,
});

/** The letter type id of a template category -> the letters page's type name. */
const BUILDER_TYPE: Partial<Record<LetterTypeId, LetterType>> = {
  experience: "experience",
  relieving: "relieving",
  recommendation: "recommendation",
  warning: "warning",
  termination: "termination",
  appreciation: "appreciation",
  promotion: "promotion",
  salary_revision: "salaryRevision",
};

function blocksOf(schema: TemplateLayoutSchema): TemplateBlock[] {
  return schema.rows.flatMap((row) => row.columns.map((column) => column.block));
}
function bodyHtmlOf(schema: TemplateLayoutSchema): string {
  const body = blocksOf(schema).find((block) => block.id === "rich_text_body");
  if (body?.type !== "rich_text_section") throw new Error("no body block");
  return body.contentHtml;
}
const starterLines = (type: LetterTypeId, v: LetterValues = values): string[] =>
  htmlToLines(renderLetterHtml(bodyHtmlOf(letterStarterFor(type)!.build()), v)).map((line) =>
    norm(line.text),
  );
const builderLines = (type: LetterType, details: string): string[] =>
  letterParagraphs(type, org.name, "KWD", builderInput(details)).map(norm);

describe("the letter starters", () => {
  it("are one per letter type, named, filed under their type and registered as built-in designs", () => {
    expect(LETTER_STARTERS.map((s) => s.type)).toEqual(LETTER_TYPES.map((t) => t.id));
    expect(LETTER_STARTERS.map((s) => s.name)).toEqual([
      "Experience certificate",
      "Relieving letter",
      "Recommendation letter",
      "Warning letter",
      "Termination letter",
      "Appreciation letter",
      "Promotion letter",
      "Salary revision letter",
      "Undertaking",
      "Offer letter",
      "Blank letter",
    ]);
    for (const starter of LETTER_STARTERS) {
      expect(starter.id).toBe(`starter-letter-${starter.type}`);
      expect(starter.category).toBe(starter.type);
      expect(letterStarterFor(starter.type)).toBe(starter);
      expect(letterStarterById(starter.id)).toBe(starter);
      expect(starter.schema).toEqual(starter.build());
      expect(starter.build()).not.toBe(starter.build());
      expect(designById(starter.id)?.category).toBe(starter.type);
      expect(designSchema(starter.id)).toEqual(starter.build());
    }
    expect(letterStarterFor("nope")).toBeUndefined();
    expect(LETTER_STARTER_DESIGNS).toHaveLength(ALL_LETTER_STARTERS.length);
    // The document design picker and the canvas design list are unchanged.
    expect(DESIGNS.some((d) => d.id.startsWith("starter-letter-"))).toBe(false);
    expect(designsForKind("letter").map((d) => d.id)).toEqual([
      "blank_letter",
      "subcontract_agreement",
      "completion_certificate",
      "offer_letter",
      "noc_letter",
    ]);
  });

  it("make a template filed under the letter type (a design with no category stays uncategorised)", () => {
    const item = createTemplate("From starter", "letter", "starter-letter-offer");
    expect(item.category).toBe("offer");
    expect(item.layoutSchemaV2.kind).toBe("offer_letter");
    expect(createTemplate("x", "letter", "starter-letter-offer", { category: null }).category).toBeUndefined();
    expect(createTemplate("x", "letter", "noc_letter").category).toBeUndefined();
    // A starter of another document kind falls back to the kind's default design.
    expect(createTemplate("x", "quote", "starter-letter-offer").category).toBeUndefined();
  });

  for (const starter of LETTER_STARTERS) {
    describe(starter.id, () => {
      const schema = starter.build();

      it("is a v2 canvas with a header, title, body and signature, English labels only", () => {
        expect(templateLayoutSchemaValidator.safeParse(schema).success).toBe(true);
        const types = blocksOf(schema).map((b) => b.type);
        expect(types).toContain("company_header");
        expect(types).toContain("document_title");
        expect(types).toContain("signature_matrix");
        expect(bodyHtmlOf(schema)).toBeDefined();
        expect(schema.pageConfig.labelLanguage).toBe("en");
        expect(schema.pageConfig.footerText).toBeTruthy();
        const ids = blocksOf(schema).map((b) => b.id);
        expect(new Set(ids).size).toBe(ids.length);
        const title = blocksOf(schema).find((b) => b.type === "document_title");
        if (title?.type !== "document_title") throw new Error("no title");
        const builderType = BUILDER_TYPE[starter.type] ?? (starter.type === "undertaking" ? "undertaking" : null);
        if (builderType) expect(title.title).toBe(subjects[builderType]);
      });

      it("passes the backend template checks and the snapshot caps", () => {
        // backend/app/template_validation.py + document_templates.py
        expect(schema.version).toBe(2);
        expect([
          "quote", "tax_invoice", "ipc_payment_app", "purchase_order", "delivery_note",
          "subcontract_agreement", "completion_certificate", "offer_letter", "noc_letter",
        ]).toContain(schema.kind);
        expect(Array.isArray(schema.rows)).toBe(true);
        for (const row of schema.rows) {
          expect(row.columns.length).toBeGreaterThanOrEqual(1);
          expect(row.columns.length).toBeLessThanOrEqual(6);
          for (const column of row.columns) {
            expect(column.widthPct).toBeGreaterThanOrEqual(5);
            expect(column.widthPct).toBeLessThanOrEqual(100);
          }
        }
        const strings: { key: string; value: string }[] = [];
        JSON.parse(JSON.stringify(schema), function (this: unknown, key: string, value: unknown) {
          if (typeof value === "string") strings.push({ key, value });
          return value;
        });
        for (const { key, value } of strings)
          expect(value.length, key).toBeLessThanOrEqual(key === "contentHtml" ? 20000 : 2000);
        expect(new TextEncoder().encode(JSON.stringify(schema)).length).toBeLessThanOrEqual(64 * 1024);
        // the copy a document keeps of its design: capped at 9 KB, kept under 6 KB here
        const snapshot = snapshotBytes(schema);
        expect(snapshot).toBe(schemaBytes(layoutSnapshot(schema)));
        expect(snapshot).toBeLessThanOrEqual(6 * 1024);
        expect(snapshot).toBeLessThanOrEqual(LAYOUT_SNAPSHOT_MAX_BYTES);
        expect(layoutSnapshot(schema)).not.toBeNull();
      });

      it("uses only variables the letter catalogue knows", () => {
        const known = new Set(knownVariablesForSchemaKind(schema.kind).map((v) => v.key));
        const used = [...JSON.stringify(schema).matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map((m) => m[1]!);
        expect(used.length).toBeGreaterThan(0);
        for (const key of used) expect(known.has(key), key).toBe(true);
        const resolved = resolveLetterVariables(values);
        for (const key of used) expect(resolved, key).toHaveProperty(key);
      });

      it("prints through the schema-to-pdf pipeline with every variable filled", async () => {
        const draft = newDocument(org, "quote", "2026-10-16");
        draft.reference = "LTR-1";
        const ctx = { ...buildVariableContext(org, draft), ...resolveLetterVariables(values) };
        const printed = schemaToPdfBlocks({
          schema,
          draft,
          org,
          tmpl: getTemplateConfig(draft.metaJson, org as never, "letter"),
          ctx,
        });
        const lines = printed.blocks.flatMap((b: PdfBlock): string[] =>
          b.type === "rich"
            ? [norm(b.runs.map((run) => run.text).join(""))]
            : b.type === "text"
              ? b.text.split("\n").map(norm)
              : [],
        );
        const joined = lines.join("\n");
        expect(printed.title).toBe(blocksOf(schema).flatMap((b) => (b.type === "document_title" ? [b.title] : []))[0]);
        expect(joined).not.toMatch(/\{\{/);
        expect(joined).toContain("Grace Hopper");
        expect(joined).toContain("Human Resources");
        expect(printed.footerText).toBe(org.name);
        if (starter.type !== "other") {
          // the body paragraphs come out of the pipeline as they come out of renderLetterHtml, in order
          const expected = starterLines(starter.type);
          expect(expected.length).toBeGreaterThan(0);
          const at = lines.indexOf(expected[0]!);
          expect(at).toBeGreaterThanOrEqual(0);
          expect(lines.slice(at, at + expected.length)).toEqual(expected);
        }
        if (starter.type === "undertaking") expect(joined).toContain("To\nBeta Contracting");
        else expect(joined).toContain("Dear Ada,");
        const bytes = await renderPdfBytes({
          orgId: org.id,
          title: printed.title,
          reference: printed.reference,
          branding: { orgId: org.id, name: org.name, details: printed.brandDetails },
          blocks: printed.blocks,
          fonts,
          page: { orientation: "portrait" },
        });
        expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
      }, 30_000);
    });
  }

  it("starter-letter-undertaking-hse renders HSE inline undertaking with worker roster and firstPageOnly centered strip", async () => {
    const hse = letterStarterById("starter-letter-undertaking-hse")!;
    expect(hse).toBeDefined();
    expect(hse.category).toBe("undertaking");
    const schema = hse.build();
    expect(templateLayoutSchemaValidator.safeParse(schema).success).toBe(true);
    expect(snapshotBytes(schema)).toBeLessThanOrEqual(LAYOUT_SNAPSHOT_MAX_BYTES);
    expect(layoutSnapshot(schema)).not.toBeNull();

    const draft = newDocument(org, "quote", "2026-12-07");
    draft.clientName = "AG Engineering & Power";
    draft.clientAddress = "Dubai South";
    draft.project = "Azizi DCP";
    draft.metaJson = {
      ...draft.metaJson,
      client_short_name: "AGEPC",
      client_po_box: "12345",
      client_attn: "Mr. Kumar",
      site_address: "AZIZI DCP DUBAI SOUTH",
    };
    const ctx = {
      ...buildVariableContext(org, draft),
      ...resolveLetterVariables({
        ...values,
        letterDate: "2026-12-07",
        details: "",
      }),
    };
    const printed = schemaToPdfBlocks({
      schema,
      draft,
      org,
      tmpl: getTemplateConfig(draft.metaJson, org as never, "letter"),
      ctx,
      runtimeData: {
        workers: [
          {
            name: "Udai Kiran",
            nationality: "Indian",
            designation: "Foreman",
            document_id: "784200095962096",
            company_code: "AS",
          },
        ],
      },
    });
    expect(printed.titleFirstPageOnly).toBe(true);
    expect(printed.titleStrip).toMatchObject({
      title: "UNDERTAKING LETTER",
      align: "center",
      underline: false,
    });
    expect(printed.tableStyle).toMatchObject({
      header: "plain",
      grid: "classic",
      density: "compact",
    });
    const tableBlock = printed.blocks.find((b) => b.type === "table");
    expect(tableBlock).toBeDefined();
    if (tableBlock?.type === "table") {
      expect(tableBlock.table.headers).toEqual([
        "Sr. No.",
        "Name",
        "Nationality",
        "Designation",
        "Passport No. / EID",
        "Company Name",
      ]);
      expect(tableBlock.table.rows[0]).toEqual([
        "1.",
        "UDAI KIRAN",
        "INDIAN",
        "FOREMAN",
        "784200095962096",
        "AS",
      ]);
    }
    const bytes = await renderPdfBytes({
      orgId: org.id,
      title: printed.title,
      reference: printed.reference,
      branding: { orgId: org.id, name: org.name, details: printed.brandDetails },
      blocks: printed.blocks,
      titleStrip: printed.titleStrip,
      titleFirstPageOnly: printed.titleFirstPageOnly,
      tableStyle: printed.tableStyle,
      fonts,
      page: { orientation: "portrait" },
    });
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
  }, 30_000);
});

describe("parity with the letters page wording", () => {
  // With no optional "details" typed and every date given, the starter reads exactly like the builder.
  for (const [id, builderType] of Object.entries(BUILDER_TYPE) as [LetterTypeId, LetterType][])
    it(`${id}: body paragraphs equal letterParagraphs("${builderType}")`, () => {
      expect(starterLines(id)).toEqual(builderLines(builderType, ""));
    });

  it("offer: body paragraphs equal offerParagraphs", () => {
    const offer = offerParagraphs(org.name, "KWD", {
      candidate_name: "Ada Lovelace",
      position: "Engineer",
      salary: 1000,
      start_date: "2026-11-01",
    }).map(norm);
    expect(starterLines("offer")).toEqual(offer);
  });

  it("undertaking: the six clauses and the two scope lines equal the clauses undertakingSpec prints", () => {
    const spec = undertakingSpec(
      { id: org.id, name: org.name, currency: "KWD" },
      {
        ...letterDefaults(org.name, "2026-10-16"),
        type: "undertaking",
        client_name: "Beta Contracting",
        client_short_name: "Beta Contracting",
        project: "Tower Project",
        project_site: "TOWER SITE",
        worker_ids: [1],
      },
      [],
    );
    const texts = spec.blocks.flatMap((b) => (b.type === "text" ? [norm(b.text)] : []));
    const from = texts.findIndex((t) => t.startsWith("I would like the following workers"));
    expect(from).toBeGreaterThan(0);
    expect(starterLines("undertaking")).toEqual(texts.slice(from));
    // the lines before the clauses are the recipient block of the starter
    const lead = htmlToLines(
      renderLetterHtml(
        (() => {
          const block = blocksOf(letterStarterFor("undertaking")!.build()).find((b) => b.id === "rich_text_salutation");
          return block?.type === "rich_text_section" ? block.contentHtml : "";
        })(),
        values,
      ),
    ).map((l) => norm(l.text));
    expect(lead).toEqual(["To", "Beta Contracting", "Subject: Undertaking for the Employees", "Project: Tower Project"]);
    expect(texts.slice(1, from)).toEqual(["To", "Beta Contracting", "Subject: Undertaking for the Employees", "Project: Tower Project"]);
  });

  /**
   * INTENTIONAL DELTAS (the starter is a fixed wording with `{{variables}}`, the builder has conditionals):
   *  1. The optional "details" paragraph of the letters page is not part of any starter. A user adds `{{custom.1}}` (or any
   *     text) as a paragraph. For experience, relieving, promotion and salary revision the builder appends it; for
   *     recommendation and appreciation it REPLACES the default second paragraph; for warning ("Specifically: ...") and
   *     termination ("Reason: ...") it replaces the default second sentence. The starter always keeps the default wording.
   *  2. Dates are not optional: where the builder leaves out " from <date>", " to <date>" or ", effective <date>" when the
   *     date is empty, the starter keeps the words and prints an empty value.
   *  3. Offer: the department clause and the "report directly to" paragraph are not in the starter.
   *  4. Salutation fallback is the builder's own ("Sir/Madam"); for offers the builder says "Candidate" when the name is
   *     empty, the starter says "Sir/Madam".
   *  5. Undertaking: custom field 1 is the client's name and is used both in "To" and for "M/s." (the builder's short
   *     name needs its own field); custom 2 is the project, custom 3 the project site; the address, PO box and attention
   *     lines and the workers table are not in the starter; a project line is always printed; the starter adds a signature.
   *  6. The date line, the "Subject:" line and the closing ("Sincerely," + organization name) are laid out by the title,
   *     recipient and signature blocks; the organization name line under the signature is not repeated (the header has it).
   */
  describe("intentional deltas", () => {
    const withDetails = "Because of the reason above";
    const REPLACED_AT_2: LetterType[] = ["recommendation", "appreciation", "warning", "termination"];
    for (const [id, builderType] of Object.entries(BUILDER_TYPE) as [LetterTypeId, LetterType][])
      it(`${id}: with details typed, the builder adds or replaces a paragraph the starter does not carry`, () => {
        const built = builderLines(builderType, withDetails);
        const expected = REPLACED_AT_2.includes(builderType)
          ? built.map((line, i) => (i === 1 ? starterLines(id)[1]! : line))
          : built.filter((line) => line !== withDetails);
        expect(built.join("|")).toContain(withDetails);
        expect(starterLines(id)).toEqual(expected);
      });

    it("empty dates leave the starter's words with nothing after them", () => {
      const sparse = { ...values, joiningDate: "", exitDate: "" };
      expect(starterLines("experience", sparse)[0]).toBe(
        "This is to certify that Ada Lovelace was employed with Alpha Supplies as Engineer from to .",
      );
      expect(builderLines("experience", "")[0]).toContain("as Engineer from");
      const noDates = letterParagraphs("experience", org.name, "KWD", {
        ...builderInput(""),
        joining_date: "",
        last_working_day: "",
      }).map(norm);
      expect(noDates[0]).toBe("This is to certify that Ada Lovelace was employed with Alpha Supplies as Engineer.");
    });

    it("offer: department and reporting line are not carried", () => {
      const built = offerParagraphs(org.name, "KWD", {
        candidate_name: "Ada Lovelace",
        position: "Engineer",
        department: "Sales",
        reporting_to: "Grace Hopper",
        salary: 1000,
        start_date: "2026-11-01",
      }).map(norm);
      expect(built).toHaveLength(starterLines("offer").length + 1);
      expect(built[0]).toContain("in our Sales department");
      expect(starterLines("offer", { ...values })[0]).not.toContain("Sales");
    });
  });
});

describe("letter variables", () => {
  it("lists the letter groups and keeps quotes and invoices unchanged", () => {
    const keys = LETTER_VARIABLES.map((v) => v.key);
    for (const wanted of [
      "employee.name", "employee.designation", "employee.department", "employee.id", "employee.joining_date",
      "employee.exit_date", "letter.date", "letter.subject", "letter.signatory_name", "letter.signatory_title",
      "letter.reference", "org.name", "org.address", "org.email", "org.phone", "org.tax_id", "offer.role",
      "offer.salary", "offer.start_date", "offer.currency", "promotion.new_role", "promotion.new_salary",
      "salary.new_amount", "salary.effective_date", "custom.1", "custom.2", "custom.3",
    ])
      expect(keys).toContain(wanted);
    expect(new Set(keys).size).toBe(keys.length);
    expect(variablesForSchemaKind("quote")).toBe(TEMPLATE_VARIABLES);
    expect(variablesForSchemaKind("tax_invoice")).toBe(TEMPLATE_VARIABLES);
    // the picker of a letter offers only the letter groups, with no label twice
    const offered = variablesForSchemaKind("offer_letter");
    expect(offered).toBe(LETTER_VARIABLES);
    expect([...new Set(offered.map((v) => v.group))]).toEqual(["Person", "Letter", "Organization", "Pay and role", "Undertaking", "Custom fields"]);
    expect(new Set(offered.map((v) => v.label)).size).toBe(offered.length);
    for (const hidden of ["totals.total", "doc.payment_terms", "doc.bank_details", "doc.due_date", "client.tax_id"])
      expect(offered.some((v) => v.key === hidden), hidden).toBe(false);
    // ...but a saved letter that used one of those keys stays valid for the unknown-variable warning
    const known = new Set(knownVariablesForSchemaKind("letter").map((v) => v.key));
    for (const v of [...TEMPLATE_VARIABLES, ...LETTER_VARIABLES]) expect(known.has(v.key), v.key).toBe(true);
    expect(knownVariablesForSchemaKind("quote")).toBe(TEMPLATE_VARIABLES);
    expect(TEMPLATE_VARIABLES.some((v) => v.key.startsWith("employee."))).toBe(false);
    expect(Object.keys(sampleVariableContext("quote")).some((k) => k.startsWith("employee."))).toBe(false);
    expect(Object.keys(sampleVariableContext("invoice")).some((k) => k.startsWith("org."))).toBe(false);
  });

  it("resolves every catalogue key, with nothing invented for what was not given", () => {
    const map = resolveLetterVariables({});
    for (const v of LETTER_VARIABLES) expect(map, v.key).toHaveProperty(v.key);
    expect(map["employee.name"]).toBe("");
    expect(map["offer.salary"]).toBe("");
    expect(map["employee.first_name"]).toBe("Sir/Madam");
    const filled = resolveLetterVariables(values);
    expect(filled["employee.joining_date"]).toBe("Jan 15, 2020");
    expect(filled["salary.new_amount"]).toContain("1,234.500");
    expect(filled["org.name"]).toBe(filled["company.name"]);
    expect(filled["custom.2"]).toBe("Tower Project");
    for (const key of Object.keys(letterSampleValues())) expect(key.startsWith("company.")).toBe(false);
    for (const v of LETTER_VARIABLES) expect(letterSampleValues()[v.key], v.key).toBeTruthy();
    expect(sampleVariableContext("letter")["employee.name"]).toBe("Sample Employee");
    expect(sampleVariableContext("noc_letter", org)["org.name"]).toBe("Alpha Supplies");
  });

  it("renderLetterHtml escapes values and leaves unknown keys as written", () => {
    const html = "<p>{{employee.name}} / {{ org.name }} / {{nope.key}} / {{custom.1}}</p>";
    expect(
      renderLetterHtml(html, { employeeName: "A <b>&\"'", orgName: "Org", custom: [""] }),
    ).toBe("<p>A &lt;b&gt;&amp;&quot;&#39; / Org / {{nope.key}} / </p>");
    expect(fillLetterHtml("{{a}}{{b}}", { a: "1" })).toBe("1{{b}}");
    expect(renderLetterHtml("<p>plain</p>", {})).toBe("<p>plain</p>");
  });
});
