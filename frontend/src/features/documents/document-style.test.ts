// @vitest-environment node
/* eslint-disable local/feature-policy -- organization brand colours are user data, not theme colours; the tests read them back from the spec */
import { describe, expect, test, vi } from "vitest";
import type { AccountEntry } from "../../api/accounts";
import {
  withDocumentStyle,
  withOrgBranding,
  withStyleText,
  type DocumentStyle,
} from "../../api/org-pdf-branding";
import { clientSchema } from "../../api/resource-schemas";
import type { PdfDocumentSpec } from "../../document-engine/types";
import type { PaymentApplicationRecord } from "../../domain/payment-application";
import {
  cashSale,
  cashSalePayment,
  payment,
  statementEntries,
  statementResponse,
} from "../../test/account-fixtures";
import { buildStatement, statementPdfSpec } from "../clients/statement";
import {
  cashSaleReceiptPdfSpec,
  paymentReceiptPdfSpec,
} from "../customer-accounts/receipt-pdf";
import { accountStatementPdfSpec } from "../customer-accounts/statement-pdf";
import { letterDefaults, letterSpec } from "../letters/model";
import { paymentApplicationSpec } from "../payment-applications/payment-application-spec";
import { payslipSchema } from "../payroll/model";
import { payslipSpec } from "../payroll/payslip-page";
import {
  NO_DOCUMENT_STYLE,
  hasDocumentStyle,
  resolveBrandedDocumentStyle,
  resolveDocumentStyle,
} from "./document-style";
import { resolveHeaderStyle } from "./templates/header-model";
import { createTemplate, type TemplateItem } from "./templates/template-model";
import type {
  CompanyHeaderBlock,
  PageConfig,
  TemplateLayoutSchema,
} from "./templates/types/template-schema";

let readable = true;
const reads: string[] = [];
vi.mock("../../api/branding-assets", () => ({
  readBrandingAsset: async ({ url }: { url: string }) => {
    reads.push(url);
    if (!readable) throw new Error("unreadable");
    return new Blob([new Uint8Array([137, 80, 78, 71])], {
      type: url.endsWith(".pdf") ? "application/pdf" : "image/png",
    });
  },
}));

const context = { sessionKey: "s", generation: 1, userId: 7, orgId: 21 };
const org = {
  id: 21,
  name: "Alpha Traders",
  currency: "KWD",
  email: "shop@alpha.test",
  phone: "555",
  address: "Dock Road",
  tax_id: "TRN-9",
  default_pdf_template: "modern",
};
const orgFiles = {
  id: 21,
  logo_url: "https://files.test/logo.png",
  letterhead_url: "https://files.test/letterhead.png",
};

/** An invoice template, made the default of its kind, with the given page config and header settings. */
function invoiceTemplate(
  page: Partial<PageConfig> = {},
  header: CompanyHeaderBlock["settings"] | undefined = undefined,
  pdfLayout?: string,
  accent?: string,
) {
  const base = createTemplate("Invoice", "invoice", "", {
    id: "inv-1",
    now: "2026-10-01T00:00:00.000Z",
    ...(pdfLayout ? { pdfLayout } : {}),
  });
  const schema: TemplateLayoutSchema = structuredClone(base.layoutSchemaV2);
  schema.pageConfig = { ...schema.pageConfig, ...page };
  if (accent) schema.brandConfig = { ...schema.brandConfig, accentColor: accent };
  if (header)
    for (const row of schema.rows)
      for (const column of row.columns)
        if (column.block.type === "company_header")
          column.block.settings = { ...column.block.settings, ...header };
  const item: TemplateItem = { ...base, layoutSchemaV2: schema };
  return { v: 1 as const, defaultByKind: { invoice: item.id }, items: [item] };
}

describe("resolveDocumentStyle", () => {
  test("no template, no library or another kind's default is the empty style", () => {
    expect(resolveDocumentStyle(org)).toBe(NO_DOCUMENT_STYLE);
    expect(resolveDocumentStyle(org, { v: 1, defaultByKind: {}, items: [] })).toBe(
      NO_DOCUMENT_STYLE,
    );
    expect(resolveDocumentStyle(null, invoiceTemplate())).toBe(NO_DOCUMENT_STYLE);
    expect(hasDocumentStyle(NO_DOCUMENT_STYLE)).toBe(false);
  });
  test("an organization default layout of Letterhead is not a style by itself", () => {
    expect(
      resolveDocumentStyle({ ...org, default_pdf_template: "letterhead" }),
    ).toBe(NO_DOCUMENT_STYLE);
  });
  test("branded fallback enables letterhead when org default is letterhead with uploaded stationery", () => {
    expect(
      resolveBrandedDocumentStyle({
        ...org,
        default_pdf_template: "letterhead",
        letterhead_url: orgFiles.letterhead_url,
      }).useLetterhead,
    ).toBe(true);
    expect(
      resolveBrandedDocumentStyle({
        ...org,
        default_pdf_template: "letterhead",
      }).useLetterhead,
    ).toBe(false);
  });
  test("a template that is not the default of invoices says nothing", () => {
    const library = { ...invoiceTemplate({ footerText: "Thanks" }), defaultByKind: {} };
    expect(resolveDocumentStyle(org, library)).toBe(NO_DOCUMENT_STYLE);
  });
  test("reads the header look, footer line and letterhead settings of the default invoice template", () => {
    const style = resolveDocumentStyle(
      org,
      invoiceTemplate(
        {
          footerText: "{{company.name}} | {{company.phone}}\nRef {{doc.reference}}",
          isPreprintedLetterhead: true,
          headerOnLetterhead: "print",
          labelLanguage: "both",
        },
        { align: "center", nameSize: "large", logoPosition: "left", offsetTopMm: 10 },
        undefined,
        "#112233",
      ),
    );
    expect(style).toEqual({
      accentColor: "#112233",
      headerStyle: resolveHeaderStyle({
        align: "center",
        nameSize: "large",
        logoPosition: "left",
        offsetTopMm: 10,
      }),
      // The line that only holds a document value is dropped, never printed as a raw {{...}}.
      footerText: "Alpha Traders | 555",
      useLetterhead: true,
      preprinted: true,
      headerOnLetterhead: "print",
      labelLanguage: "both",
    } satisfies DocumentStyle);
    expect(hasDocumentStyle(style)).toBe(true);
  });
  test("a header that chooses no look gives no header style; hide is the letterhead default", () => {
    const style = resolveDocumentStyle(org, invoiceTemplate({ footerText: "Hi" }));
    expect(style.headerStyle).toBeNull();
    expect(style.footerText).toBe("Hi");
    expect(style.headerOnLetterhead).toBe("hide");
    expect(style.labelLanguage).toBe("en");
    expect(style.useLetterhead).toBe(false);
  });
  test("the template's own page layout, or the organization default, asks for the letterhead", () => {
    expect(
      resolveDocumentStyle(org, invoiceTemplate({}, undefined, "letterhead"))
        .useLetterhead,
    ).toBe(true);
    expect(
      resolveDocumentStyle(
        { ...org, default_pdf_template: "letterhead" },
        invoiceTemplate(),
      ).useLetterhead,
    ).toBe(true);
    expect(
      resolveDocumentStyle(
        { ...org, default_pdf_template: "letterhead" },
        invoiceTemplate({}, undefined, "modern"),
      ).useLetterhead,
    ).toBe(false);
  });
});

const letterheadStyle: DocumentStyle = {
  ...NO_DOCUMENT_STYLE,
  headerStyle: resolveHeaderStyle({ align: "right", logoSize: "large" }),
  footerText: "Alpha Traders | 555",
  useLetterhead: true,
  accentColor: "#112233",
};

const customer = { name: "Short Client", phone: "+965 5555 1234" };
const pay = payment as unknown as AccountEntry;
const accountOrg = {
  id: 21,
  name: "Alpha Traders",
  currency: "KWD",
  email: "shop@alpha.test",
  phone: "555",
};
const clientModel = buildStatement("KWD", [], []);
const app = {
  id: 1,
  org_id: 21,
  reference: "NNT/1",
  issue_date: "2026-09-25",
  subject: "S",
  attention: "A",
  client_name: "C",
  client_address: "Addr",
  project_name: "P",
  retention_percent: 10,
  tax_percent: 5,
  currency: "AED",
  status: "submitted",
  contract_total_minor: 100,
  previous_work_minor: 0,
  current_work_minor: 50,
  cumulative_work_minor: 50,
  retention_amount_minor: 5,
  overall_current_minor: 45,
  tax_amount_minor: 2,
  total_amount_minor: 47,
  lines: [],
} as unknown as PaymentApplicationRecord;
const row = payslipSchema.parse({
  id: 9,
  org_id: 21,
  payroll_run_id: 1,
  employee_id: 7,
  employee_name: "Ada",
  employee_code: "E-7",
  employee_role: "Welder",
  department: "Site",
  payslip_number: "PS-9",
  period_start: "2026-10-01",
  period_end: "2026-10-31",
  pay_date: "2026-11-05",
  currency: "KWD",
  status: "PAID",
  regular_hours: 7,
  overtime_hours: 1,
  basic_salary_minor: 15000,
  gross_pay_minor: 15000,
  total_deductions_minor: 0,
  reimbursements_minor: 0,
  net_pay_minor: 15000,
  line_items: [],
});
const letterForm = {
  ...letterDefaults("Alpha Traders", "2026-11-01"),
  employee_name: "Ada",
  hr_name: "Hana",
};

/** Every PDF this change reaches, as built today. */
const documents: Record<string, () => PdfDocumentSpec> = {
  "account statement": () =>
    accountStatementPdfSpec(accountOrg, statementResponse, "2026-10-30"),
  "client statement": () =>
    statementPdfSpec(
      { id: 21, name: "Alpha" },
      clientSchema.parse({ id: 4, name: "Legal" }),
      clientModel,
      "2026-10-10",
    ),
  "A4 payment receipt": () =>
    paymentReceiptPdfSpec(accountOrg, customer, pay, statementEntries, "KWD", "a4"),
  "A4 cash sale receipt": () =>
    cashSaleReceiptPdfSpec(
      accountOrg,
      customer,
      cashSale as unknown as AccountEntry,
      cashSalePayment as unknown as AccountEntry,
      "KWD",
      "a4",
    ),
  "payment application": () => paymentApplicationSpec({ id: 21, name: "Alpha" }, app),
  "HR letter": () => letterSpec({ ...accountOrg }, letterForm),
  payslip: () => payslipSpec({ id: 21, name: "Alpha", currency: "KWD" }, row),
};
const small: Record<string, () => PdfDocumentSpec> = {
  "A5 payment receipt": () =>
    paymentReceiptPdfSpec(accountOrg, customer, pay, statementEntries, "KWD", "a5"),
  "thermal payment receipt": () =>
    paymentReceiptPdfSpec(
      accountOrg,
      customer,
      pay,
      statementEntries,
      "KWD",
      "thermal_80mm",
    ),
  "A5 cash sale receipt": () =>
    cashSaleReceiptPdfSpec(
      accountOrg,
      customer,
      cashSale as unknown as AccountEntry,
      cashSalePayment as unknown as AccountEntry,
      "KWD",
      "a5",
    ),
  "thermal cash sale receipt": () =>
    cashSaleReceiptPdfSpec(
      accountOrg,
      customer,
      cashSale as unknown as AccountEntry,
      cashSalePayment as unknown as AccountEntry,
      "KWD",
      "thermal_80mm",
    ),
};

describe("an organization with no document style gets exactly the spec it built", () => {
  for (const [name, build] of Object.entries(documents)) {
    test(`${name}: same object and same content`, async () => {
      const spec = build();
      const before = JSON.stringify(spec);
      // The empty style, an absent style and a null one all leave the spec alone, and read no file.
      reads.length = 0;
      expect(withStyleText(spec, NO_DOCUMENT_STYLE)).toBe(spec);
      expect(withStyleText(spec, undefined)).toBe(spec);
      expect(
        await withDocumentStyle(spec, orgFiles, context, () => true, undefined, NO_DOCUMENT_STYLE),
      ).toBe(spec);
      expect(
        await withDocumentStyle(spec, orgFiles, context, () => true, undefined, null),
      ).toBe(spec);
      expect(reads).toEqual([]);
      // withOrgBranding with no style is what it was: only the colour and logo the organization has.
      const plain = await withOrgBranding(spec, { id: 21 }, context, () => true);
      expect(plain).toBe(spec);
      const noStyle = await withOrgBranding(
        spec,
        { ...orgFiles, brand_color: "0F3284" },
        context,
        () => true,
      );
      const emptyStyle = await withOrgBranding(
        spec,
        { ...orgFiles, brand_color: "0F3284" },
        context,
        () => true,
        undefined,
        NO_DOCUMENT_STYLE,
      );
      expect(emptyStyle).toEqual(noStyle);
      expect(noStyle.branding.letterhead).toBeUndefined();
      expect(noStyle.branding.header).toBeUndefined();
      expect(noStyle.footerNote).toBeUndefined();
      expect(JSON.stringify(spec)).toBe(before);
    });
  }
});

describe("an organization with a document style", () => {
  for (const [name, build] of Object.entries(documents)) {
    test(`${name}: gains the header look, footer line and letterhead`, async () => {
      const spec = build();
      const styled = await withDocumentStyle(
        spec,
        orgFiles,
        context,
        () => true,
        undefined,
        letterheadStyle,
      );
      expect(styled.branding.header).toEqual(letterheadStyle.headerStyle);
      expect(styled.footerNote).toBe("Alpha Traders | 555");
      expect(styled.branding.letterhead?.format).toBe("png");
      expect(styled.page?.top).toBeGreaterThanOrEqual(105);
      expect(styled.page?.bottom).toBeGreaterThanOrEqual(60);
      // The blocks and everything else the builder chose are untouched.
      expect(styled.blocks).toBe(spec.blocks);
      expect(styled.title).toBe(spec.title);
      expect(styled.branding.name).toBe(spec.branding.name);
      expect(styled.branding.details).toBe(spec.branding.details);
    });
  }
  test("what the builder already chose is kept", async () => {
    const spec = documents["payment application"]!();
    const own: PdfDocumentSpec = {
      ...spec,
      footerNote: "Own footer",
      branding: { ...spec.branding, header: resolveHeaderStyle({ align: "left" }) },
    };
    const styled = await withDocumentStyle(
      own,
      orgFiles,
      context,
      () => true,
      undefined,
      letterheadStyle,
    );
    expect(styled.footerNote).toBe("Own footer");
    expect(styled.branding.header).toBe(own.branding.header);
  });
  test("a larger page margin than the letterhead needs is kept", async () => {
    const spec = documents["HR letter"]!();
    const styled = await withDocumentStyle(
      spec,
      orgFiles,
      context,
      () => true,
      undefined,
      letterheadStyle,
    );
    expect(styled.page).toEqual({ margin: 50, top: 115, bottom: 60 });
  });
  test("a letterhead PDF file is used as page one of itself", async () => {
    const styled = await withDocumentStyle(
      documents["account statement"]!(),
      { ...orgFiles, letterhead_url: "https://files.test/letterhead.pdf" },
      context,
      () => true,
      undefined,
      letterheadStyle,
    );
    expect(styled.branding.letterhead).toMatchObject({ format: "pdf", pageIndex: 0 });
  });
  test("header over the letterhead: print keeps the logo and draws the header on the page, hide drops both", async () => {
    const spec = documents["account statement"]!();
    const printed = await withOrgBranding(
      spec,
      orgFiles,
      context,
      () => true,
      undefined,
      { ...letterheadStyle, headerOnLetterhead: "print" },
    );
    expect(printed.page?.headerOverBackground).toBe(true);
    expect(printed.branding.letterhead).toBeDefined();
    expect(printed.branding.logo).toBeDefined();
    const hidden = await withOrgBranding(
      spec,
      orgFiles,
      context,
      () => true,
      undefined,
      letterheadStyle,
    );
    expect(hidden.page?.headerOverBackground).toBeUndefined();
    expect(hidden.branding.letterhead).toBeDefined();
    expect(hidden.branding.logo).toBeUndefined();
  });
  test("pre-printed stationery keeps the header area clear even when no letterhead file exists", async () => {
    const spec = documents["account statement"]!();
    const styled = await withOrgBranding(
      spec,
      { id: 21, logo_url: orgFiles.logo_url },
      context,
      () => true,
      undefined,
      { ...letterheadStyle, preprinted: true },
    );
    expect(styled.page?.preprinted).toBe(true);
    expect(styled.branding.letterhead).toBeUndefined();
    expect(styled.branding.logo).toBeUndefined();
  });
  test("an unreadable letterhead prints the usual header instead of failing", async () => {
    readable = false;
    const spec = documents["account statement"]!();
    const styled = await withOrgBranding(
      spec,
      { id: 21, letterhead_url: orgFiles.letterhead_url },
      context,
      () => true,
      undefined,
      letterheadStyle,
    );
    readable = true;
    expect(styled.branding.letterhead).toBeUndefined();
    expect(styled.page).toEqual(spec.page);
    expect(styled.branding.header).toEqual(letterheadStyle.headerStyle);
  });
  test("the template accent colour fills in only for an organization with no brand colour", async () => {
    const spec = documents["account statement"]!();
    const without = await withOrgBranding(spec, { id: 21 }, context, () => true, undefined, {
      ...NO_DOCUMENT_STYLE,
      accentColor: "#112233",
    });
    expect(without.branding.color).toBe("#112233");
    const own = await withOrgBranding(
      spec,
      { id: 21, brand_color: "0F3284" },
      context,
      () => true,
      undefined,
      { ...NO_DOCUMENT_STYLE, accentColor: "#112233" },
    );
    expect(own.branding.color).toBe("#0F3284");
  });
  test("another organization's spec is never touched", async () => {
    const spec = documents["account statement"]!();
    reads.length = 0;
    expect(
      await withDocumentStyle(
        spec,
        { ...orgFiles, id: 99 },
        context,
        () => true,
        undefined,
        letterheadStyle,
      ),
    ).toBe(spec);
    expect(reads).toEqual([]);
  });
});

describe("thermal and A5 receipts keep their own page", () => {
  for (const [name, build] of Object.entries(small)) {
    test(`${name}: no header, footer or letterhead, same object`, async () => {
      const spec = build();
      reads.length = 0;
      expect(withStyleText(spec, letterheadStyle)).toBe(spec);
      expect(
        await withDocumentStyle(
          spec,
          orgFiles,
          context,
          () => true,
          undefined,
          { ...letterheadStyle, preprinted: true, headerOnLetterhead: "print" },
        ),
      ).toBe(spec);
      const branded = await withOrgBranding(
        spec,
        { id: 21 },
        context,
        () => true,
        undefined,
        letterheadStyle,
      );
      expect(branded).toBe(spec);
      expect(reads).toEqual([]);
    });
  }
});

describe("withStyleText (HR letters)", () => {
  test("fills only the header look and footer line, never a letterhead", () => {
    const spec = documents["HR letter"]!();
    const styled = withStyleText(spec, letterheadStyle);
    expect(styled.branding.header).toEqual(letterheadStyle.headerStyle);
    expect(styled.footerNote).toBe("Alpha Traders | 555");
    expect(styled.branding.letterhead).toBeUndefined();
    expect(styled.page).toBe(spec.page);
  });
});
