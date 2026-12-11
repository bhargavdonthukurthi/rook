import { test, expect } from "vitest";
import { readFile } from "node:fs/promises";
import {
  letterTypes,
  letterFormSchema,
  letterData,
  letterDefaults,
  letterParagraphs,
  documentId,
  offerParagraphs,
  undertakingSpec,
  defaultCompanyCode,
} from "./model";
import { employeeSchema } from "../employees/public";
import { renderPdfWithLayout } from "../../document-engine/renderer";
test("nine active templates only expose their source conditional fields", () => {
  expect(letterTypes).toHaveLength(9);
  for (const t of letterTypes) {
    const d = letterData({
      ...letterDefaults("Org", "2026-10-16"),
      type: t,
      employee_name: "Ada",
      joining_date: "2020-01-01",
      last_working_day: "2026-10-16",
      new_role: "Lead",
      new_salary: "123.456",
    });
    expect("joining_date" in d).toBe(
      ["experience", "relieving", "termination"].includes(t),
    );
    expect("new_role" in d).toBe(t === "promotion");
    expect("new_salary" in d).toBe(t === "salaryRevision");
  }
});
test("templates preserve disciplinary, settlement and unchanged terms clauses", () => {
  const d = {
    employee_name: "Ada",
    position: "Engineer",
    company_name: "Org",
    details: "Reason",
  };
  expect(letterParagraphs("warning", "Org", "KWD", d).join(" ")).toContain(
    "up to and including termination of employment",
  );
  expect(letterParagraphs("termination", "Org", "KWD", d).join(" ")).toContain(
    "Final settlement will be processed per company policy.",
  );
  expect(
    letterParagraphs("salaryRevision", "Org", "KWD", {
      ...d,
      new_salary: 123.456,
    }).join(" "),
  ).toContain("123.456");
  expect(
    offerParagraphs("Org", "USD", {
      candidate_name: "Ada",
      position: "Engineer",
      salary: 100,
      start_date: "2026-11-01",
    }).join(" "),
  ).toContain("background checks");
});
test("hidden document identities stay blank and passport precedes national ID", () => {
  const e = employeeSchema.parse({
    id: 1,
    org_id: 21,
    name: "Ada",
    passport_number: "P123",
    national_id: "N123",
    pii_masked: true,
  });
  expect(documentId(e)).toBe("");
  expect(documentId({ ...e, pii_masked: false })).toBe("P123");
  expect(documentId({ ...e, pii_masked: false, passport_number: "" })).toBe(
    "N123",
  );
  expect(documentId({ ...e, pii_masked: false, pii_unavailable: true })).toBe(
    "",
  );
});
test("undertaking keeps liability clause and prints blank identity without mask", () => {
  const e = employeeSchema.parse({
    id: 1,
    org_id: 21,
    name: "Ada",
    pii_masked: true,
    passport_number: "••123",
  });
  const spec = undertakingSpec(
    { id: 21, name: "Org", currency: "USD" },
    {
      ...letterDefaults("Org", "2026-10-16"),
      undertaking_template: "standard",
      client_name: "Contractor",
      worker_ids: [1],
    },
    [e],
  );
  const text = JSON.stringify(spec.blocks);
  expect(text).toContain("all the liabilities and claims");
  expect(text).not.toContain("••");
});

test("employment date validation applies only to the three source templates which display those fields", () => {
  for (const stale of ["", "not-a-date", "2026-02-30"]) {
    const values = {
      ...letterDefaults("Org", "2026-10-17"),
      employee_name: "Ada",
      client_name: "Contractor",
      worker_ids: [1],
      joining_date: stale,
      last_working_day: stale,
    };
    for (const type of [
      "promotion",
      "salaryRevision",
      "warning",
      "recommendation",
      "appreciation",
      "undertaking",
    ] as const)
      expect(letterFormSchema.safeParse({ ...values, type }).success).toBe(
        true,
      );
    for (const type of ["experience", "relieving", "termination"] as const)
      expect(letterFormSchema.safeParse({ ...values, type }).success).toBe(
        false,
      );
  }
});

test("undertakingSpec generates 2-page structure with UAE responsibility clauses and 7-column table", () => {
  const worker1 = employeeSchema.parse({
    id: 101,
    org_id: 21,
    name: "Udai Kiran",
    role: "Electrician",
    nationality: "Indian",
    national_id: "784200095962096",
    passport_expiry: "2028-03-29",
    pii_masked: false,
  });
  const worker2 = employeeSchema.parse({
    id: 102,
    org_id: 21,
    name: "Vishal Kumar",
    role: "Helper",
    nationality: "Indian",
    national_id: "7841992907177455",
    passport_expiry: "2028-10-19",
    pii_masked: false,
  });

  const formValues = {
    ...letterDefaults("Nikith Nova Technical Services L.L.C", "2026-10-30"),
    type: "undertaking" as const,
    undertaking_template: "standard" as const,
    client_name: "AG Engineering & Power",
    client_short_name: "AGEPC",
    client_address: "Dubai South, UAE.",
    project:
      "Design, Construction and Commissioning works of District Cooling Plant for Azizi Venice in Dubai South.",
    project_site: "AZIZI DCP DUBAI SOUTH",
    attn: "Mr. H.B. Kumar (sr. Project Manager)",
    worker_ids: [101, 102],
    worker_overrides: {
      "101": {
        designation: "FORMEAN",
        company_name: "NNT",
      },
      "102": {
        designation: "ELE",
        company_name: "NNT",
      },
    },
  };

  const spec = undertakingSpec(
    {
      id: 21,
      name: "Nikith Nova Technical Services L.L.C",
      currency: "AED",
    },
    formValues,
    [worker1, worker2],
  );

  // Page 1 header uses centered titleStrip and leaves spec.title empty so Page 2 never repeats it
  expect(spec.title).toBe("");
  expect(spec.titleStrip).toEqual({
    title: "UNDERTAKING LETTER",
    align: "center",
    underline: false,
  });

  // Page 1 assertions: Date, Client info, Subject, Responsibilities
  const textBlocks = spec.blocks.filter((b) => b.type === "text");
  const fullText = textBlocks.map((b) => (b as { text: string }).text).join("\n");

  expect(fullText).toContain("Date:30/10/2026");
  expect(fullText).toContain("AG Engineering & Power");
  expect(fullText).toContain("Dubai South, UAE.");
  expect(fullText).toContain("Kind: Attn: Mr. H.B. Kumar (sr. Project Manager)");
  expect(fullText).toContain("Subject: Undertaking for the Employees");
  expect(fullText).toContain(
    "Design, Construction and Commissioning works of District Cooling Plant for Azizi Venice in Dubai South.",
  );
  expect(fullText).toContain("M/s. AGEPC");
  expect(fullText).toContain("Employee Well-being:");
  expect(fullText).toContain("Environmental Stewardship:");
  expect(fullText).toContain("Compliance with DM Code of Construction Safety Practice:");
  expect(fullText).toContain("AZIZI DCP DUBAI SOUTH project site");
  expect(fullText).toContain("all the liabilities and claims");

  // Page break verification
  const pageBreakIndex = spec.blocks.findIndex((b) => b.type === "page-break");
  expect(pageBreakIndex).toBeGreaterThan(0);

  // Page 2 assertions: 7-column table with worker overrides
  const tableBlock = spec.blocks.find((b) => b.type === "table");
  expect(tableBlock).toBeDefined();
  if (tableBlock && tableBlock.type === "table") {
    expect(tableBlock.table.headers).toEqual([
      "S.No",
      "Name",
      "Designation",
      "Nationality",
      "Emirates ID. No (EID)",
      "EID (Expiry Date)",
      "Company Name",
    ]);
    expect(tableBlock.table.rows).toHaveLength(2);
    // Worker 1: designation overridden to FORMEAN, company NNT, expiry formatted
    expect(tableBlock.table.rows[0]).toEqual([
      "1",
      "UDAI KIRAN",
      "FORMEAN",
      "INDIAN",
      "784200095962096",
      "29/03/2028",
      "NNT",
    ]);
    // Worker 2: designation overridden to ELE, company NNT, expiry formatted
    expect(tableBlock.table.rows[1]).toEqual([
      "2",
      "VISHAL KUMAR",
      "ELE",
      "INDIAN",
      "7841992907177455",
      "19/10/2028",
      "NNT",
    ]);
  }
});

test("defaultCompanyCode extracts standard abbreviation or acronym", () => {
  expect(defaultCompanyCode("Nikith Nova Technical Services L.L.C")).toBe("NNT");
  expect(defaultCompanyCode("NNT Technical")).toBe("NNT");
  expect(defaultCompanyCode("Al Futtaim Engineering")).toBe("AFE");
});

test("undertaking_inline template places centered Page-1-only header and table between opening and closing paragraphs", async () => {
  const workers = Array.from({ length: 18 }, (_, i) =>
    employeeSchema.parse({
      id: 200 + i,
      org_id: 21,
      name: `Worker ${i + 1}`,
      role: "Technician",
      nationality: "Indian",
      national_id: `P1000${i}`,
      pii_masked: false,
    }),
  );

  const spec = undertakingSpec(
    { id: 21, name: "Nikith Nova Technical Services L.L.C", currency: "AED" },
    {
      ...letterDefaults("Nikith Nova Technical Services L.L.C", "2026-12-07"),
      type: "undertaking",
      pdf_layout: "letterhead",
      undertaking_template: "inline_table",
      client_name: "Carawan HSE",
      client_short_name: "Carawan",
      attn: "Manager",
      project: "Bayn Phase 01 - Package 01 Residential Buildings",
      project_site: "Bayn Phase 01",
      hr_name: "Site Manager",
      worker_ids: workers.map((w) => w.id),
    },
    workers,
  );

  expect(spec.title).toBe("");
  expect(spec.titleStrip).toEqual({
    title: "UNDERTAKING LETTER",
    align: "center",
    underline: false,
  });
  expect(spec.blocks.some((b) => b.type === "page-break")).toBe(false);

  const tableIndex = spec.blocks.findIndex((b) => b.type === "table");
  expect(tableIndex).toBeGreaterThan(0);
  const tableBlock = spec.blocks[tableIndex];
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
      "WORKER 1",
      "INDIAN",
      "TECHNICIAN",
      "P10000",
      "NNT",
    ]);
  }

  const beforeText = spec.blocks
    .slice(0, tableIndex)
    .flatMap((b) => (b.type === "text" ? [b.text] : []))
    .join("\n");
  const afterText = spec.blocks
    .slice(tableIndex + 1)
    .flatMap((b) => (b.type === "text" ? [b.text] : []))
    .join("\n");

  expect(beforeText).toContain("We, hereby confirm");
  expect(afterText).toContain("We will undertake all the responsibilities");
  expect(afterText).toContain("arrange for safety induction");
  expect(afterText).toContain("Thank You");

  const { layout } = await renderPdfWithLayout(spec);
  expect(layout.pages.length).toBeGreaterThanOrEqual(2);
  const titleRegions = layout.regions.filter((r) => r.kind === "title");
  expect(titleRegions).toHaveLength(1);
  expect(titleRegions[0]!.page).toBe(0);
  const titleCenter = titleRegions[0]!.x + titleRegions[0]!.w / 2;
  expect(Math.abs(titleCenter - 595 / 2)).toBeLessThan(80);
});

test("undertaking_inline renders with Inter fonts, classic header chrome, and Arabic org name", async () => {
  const regular = new Uint8Array(
    await readFile("public/fonts/documents/Inter.ttf"),
  );
  const bold = new Uint8Array(
    await readFile("public/fonts/documents/Inter-Bold-latin.woff"),
  );
  const workers = Array.from({ length: 12 }, (_, i) =>
    employeeSchema.parse({
      id: 300 + i,
      org_id: 1,
      name: `Mohammed Al-Rashid Worker ${i + 1}`,
      role: "Senior Electrician",
      nationality: "Indian",
      national_id: "7841992907177455",
      pii_masked: false,
    }),
  );

  const spec = undertakingSpec(
    {
      id: 1,
      name: "Nikith Nova Technical Services L.L.C",
      name_arabic: "نيكث نوفا للخدمات الفنية ذ.م.م",
      currency: "AED",
    },
    {
      ...letterDefaults("Nikith Nova Tech", "2026-12-07"),
      type: "undertaking",
      pdf_layout: "letterhead",
      undertaking_template: "inline_table",
      client_name: "Carawan HSE",
      client_short_name: "Carawan",
      attn: "Manager",
      project: "Bayn Phase 01 - Package 01 Residential Buildings",
      project_site: "Bayn Phase 01",
      worker_ids: workers.map((w) => w.id),
    },
    workers,
  );
  spec.fonts = { regular, bold };
  spec.shaper = {
    measure: (s, sz) => s.length * sz * 0.55,
    rasterize: async () => ({
      image: {
        bytes: Uint8Array.from(
          Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
            "base64",
          ),
        ),
        format: "png",
      },
      width: 40,
      height: 14,
      baselineFromTop: 11,
      offsetX: 0,
    }),
  };
  spec.branding.header = {
    align: "left",
    nameSizePt: 14,
    detailSizePt: 9,
    color: "accent",
    logoPosition: "left",
    logoMaxWidthPt: 80,
    logoMaxHeightPt: 40,
    offsetTopPt: 0,
    look: "classic",
  };

  const { bytes, layout } = await renderPdfWithLayout(spec);
  expect(bytes.byteLength).toBeGreaterThan(1000);
  expect(layout.regions.filter((r) => r.kind === "title")).toHaveLength(1);
});
