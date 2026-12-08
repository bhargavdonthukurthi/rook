import type { Organization } from "../../api/contracts";
import type { DocumentDraft } from "../../domain/document";
import { calendarToday, newDocument } from "../documents/model";
import { documentPdfSpec } from "../documents/pdf";
import {
  LAYOUT_SNAPSHOT_KEY,
  minimalLayout,
} from "../documents/templates/document-design";
import { effectivePreviewLayout } from "../documents/templates/sample";
import { resolveLetterVariables } from "../documents/templates/letter-variables";
import type { RosterWorkerData } from "../documents/templates/sample-data";
import type { TemplateRuntimeData } from "../documents/templates/schema-to-pdf";
import type { TemplateItem } from "../documents/templates/template-model";
import { templateRequiresWorkerPii } from "../documents/templates/variables";
import type { PdfDocumentSpec } from "../../document-engine";
import type { Employee } from "../employees/model";
import {
  defaultCompanyCode,
  documentId,
  subjects,
  type LetterForm,
  type LetterType,
} from "./model";

export const TEMPLATE_PREFIX = "t:";

export function isSavedTemplateChoice(value: string | undefined): boolean {
  return typeof value === "string" && value.startsWith(TEMPLATE_PREFIX);
}

export function savedTemplateIdFromChoice(value: string | undefined): string | null {
  return isSavedTemplateChoice(value) ? value!.slice(TEMPLATE_PREFIX.length) : null;
}

export function schemaHasRosterTable(schema: TemplateItem["layoutSchemaV2"]): boolean {
  return schema.rows.some(
    (row) =>
      row.visible !== false &&
      row.columns.some((col) => col.block.type === "roster_table"),
  );
}

/** Map the letters-page `LetterType` (`salaryRevision`) to the template category id (`salary_revision`). */
export function letterCategoryForType(type: LetterType): string {
  return type === "salaryRevision" ? "salary_revision" : type;
}

const cleanText = (value: unknown): string =>
  typeof value === "string"
    ? value.replace(/[\u200B-\u200D\uFEFF]/g, "").replace(/\t+/g, " ").trim()
    : "";

function formatExpiry(raw: string): string {
  const clean = cleanText(raw);
  if (!clean) return "";
  return clean.includes("-") ? clean.split("-").reverse().join("/") : clean;
}

/**
 * Convert selected employees + per-letter overrides into transient `RosterWorkerData` rows.
 * Hidden PII (`pii_masked` or `pii_unavailable`) stays blank via `documentId(e)`.
 * Never persisted inside any template schema.
 */
export function workersToRosterData(
  orgName: string,
  workers: readonly Employee[],
  overrides: LetterForm["worker_overrides"] | undefined,
): RosterWorkerData[] {
  const defaultCode = defaultCompanyCode(orgName);
  return workers.map((e) => {
    const ov = overrides?.[String(e.id)] ?? {};
    const empWithExpiry = e as Employee & {
      passport_expiry?: string;
      visa_expiry?: string;
    };
    return {
      name: cleanText(ov.name) || cleanText(e.name),
      designation: cleanText(ov.designation) || cleanText(e.role) || "WORKER",
      department: cleanText(e.department),
      document_id: cleanText(ov.national_id) || cleanText(documentId(e)),
      eid_expiry: formatExpiry(
        ov.eid_expiry?.trim() ||
          empWithExpiry.passport_expiry ||
          empWithExpiry.visa_expiry ||
          "",
      ),
      joining_date: cleanText(e.joining_date),
      nationality: cleanText(ov.nationality) || cleanText(e.nationality) || "INDIAN",
      company_code: cleanText(ov.company_name) || defaultCode,
    };
  });
}

export function templateNeedsWorkerPii(item: TemplateItem | undefined): boolean {
  return item ? templateRequiresWorkerPii(item.layoutSchemaV2) : false;
}

export function letterTemplateDraftAndContext(
  org: Organization,
  v: LetterForm,
  template: TemplateItem,
  workers: readonly Employee[],
): {
  draft: DocumentDraft;
  extraContext: Record<string, string>;
  runtimeData: TemplateRuntimeData;
} {
  const isUndertaking = v.type === "undertaking";
  const orgRecord = org as unknown as Record<string, unknown>;
  const companyName = cleanText(v.company_name) || cleanText(org.name);
  const clientName = cleanText(v.client_name);
  const clientShort =
    cleanText(v.client_short_name) ||
    clientName.split(/\s+/)[0] ||
    clientName;
  const projectName = cleanText(v.project);
  const projectSite = cleanText(v.project_site) || projectName;

  const base = newDocument(
    {
      ...orgRecord,
      id: org.id,
      currency: cleanText(org.currency) || "AED",
      meta_json: (orgRecord.meta_json as Record<string, unknown>) ?? {},
    },
    "quote",
    v.issue_date || calendarToday(),
  );

  const schema = template.layoutSchemaV2;
  const pdfLayout = effectivePreviewLayout(
    {
      ...orgRecord,
      id: org.id,
      currency: cleanText(org.currency) || "AED",
      meta_json: (orgRecord.meta_json as Record<string, unknown>) ?? {},
    },
    { pdfLayout: template.pdfLayout ?? null, layoutSchemaV2: schema },
    base.pdfLayout,
  );

  const minimal = minimalLayout(schema) ?? schema;

  const draft: DocumentDraft = {
    ...base,
    clientName: isUndertaking ? clientName : v.employee_name,
    clientAddress: isUndertaking ? cleanText(v.client_address) : "",
    project: projectName,
    subject: subjects[v.type],
    notes: "",
    paymentTerms: "",
    bankDetails: "",
    dueDate: null,
    retentionReleaseDate: null,
    taxPercent: 0,
    retentionPercent: 0,
    items: [],
    pdfLayout,
    metaJson: {
      ...base.metaJson,
      [LAYOUT_SNAPSHOT_KEY]: minimal,
      ...(clientShort ? { client_short_name: clientShort } : {}),
      ...(cleanText(v.po_box) ? { client_po_box: cleanText(v.po_box) } : {}),
      ...(cleanText(v.attn) ? { client_attn: cleanText(v.attn) } : {}),
      ...(projectSite ? { site_address: projectSite } : {}),
      custom_values: {
        "1": clientShort || clientName,
        "2": projectName,
        "3": projectSite,
      },
    },
  };

  const singleEmployee = !isUndertaking
    ? workers.find((e) => String(e.id) === String(v.employee_id))
    : undefined;

  const letterCtx = resolveLetterVariables({
    employeeName: v.employee_name,
    designation: v.position,
    department: singleEmployee?.department ?? "",
    documentId: singleEmployee ? documentId(singleEmployee) : "",
    joiningDate: v.joining_date,
    exitDate: v.last_working_day,
    letterDate: v.issue_date,
    subject: subjects[v.type],
    signatoryName: v.hr_name,
    signatoryTitle: isUndertaking ? "Authorised Signatory" : "Human Resources",
    details: v.details,
    orgName: companyName,
    orgAddress: cleanText(org.address),
    orgEmail: cleanText(org.email),
    orgPhone: cleanText(org.phone),
    orgTaxId: cleanText(org.tax_id),
    currency: cleanText(org.currency) || "AED",
    promotionNewRole: v.new_role,
    salaryNewAmount: v.new_salary ? Number(v.new_salary) || undefined : undefined,
    salaryEffectiveDate: v.last_working_day,
    custom: [clientShort || clientName, projectName, projectSite],
  });

  const extraContext: Record<string, string> = {
    ...letterCtx,
    "company.name": companyName,
    ...(isUndertaking
      ? {
          "client.name": clientName,
          "client.short_name": clientShort || clientName,
          "client.address": cleanText(v.client_address),
          "client.po_box": cleanText(v.po_box),
          "client.attn": cleanText(v.attn),
          "project.name": projectName,
          "project.site_address": projectSite,
        }
      : {}),
  };

  const runtimeData: TemplateRuntimeData = {
    workers: workersToRosterData(companyName, workers, v.worker_overrides),
  };

  return { draft, extraContext, runtimeData };
}

export function templateLetterSpec(
  org: Organization,
  v: LetterForm,
  template: TemplateItem,
  workers: readonly Employee[],
): PdfDocumentSpec {
  const { draft, extraContext, runtimeData } = letterTemplateDraftAndContext(
    org,
    v,
    template,
    workers,
  );
  return documentPdfSpec(org, draft, undefined, extraContext, runtimeData);
}
