import type { Organization } from "../../api/contracts";
import type { DocumentDraft } from "../../domain/document";
import { calendarToday, newDocument } from "../documents/public";
import { documentPdfSpec } from "../documents/public";
import {
  LAYOUT_SNAPSHOT_KEY,
  minimalLayout,
} from "../documents/public";
import { effectivePreviewLayout } from "../documents/public";
import { resolveLetterVariables } from "../documents/public";
import type { RosterWorkerData } from "../documents/public";
import type { TemplateRuntimeData } from "../documents/public";
import type { TemplateItem } from "../documents/public";
import { templateRequiresWorkerPii } from "../documents/public";
import type { PdfDocumentSpec } from "../../document-engine";
import type { Employee } from "../employees/public";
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
  const showField = (key: string) =>
    !isUndertaking || v.undertaking_visible_fields?.[key] !== false;
  const orgRecord = org as unknown as Record<string, unknown>;
  const companyName = cleanText(v.company_name) || cleanText(org.name);
  const clientName = cleanText(v.client_name);
  const rawClientShort = showField("client_short_name") ? cleanText(v.client_short_name) : "";
  const clientShort =
    rawClientShort || clientName.split(/\s+/)[0] || clientName;
  const projectName = showField("project") ? cleanText(v.project) : "";
  const projectSite = (showField("project_site") ? cleanText(v.project_site) : "") || projectName;
  const clientAddress = showField("client_address") ? cleanText(v.client_address) : "";
  const clientPoBox = showField("po_box") ? cleanText(v.po_box) : "";
  const clientAttn = showField("attn") ? cleanText(v.attn) : "";
  const hrName = showField("hr_name") ? cleanText(v.hr_name) : "";
  const detailsText = showField("details") ? cleanText(v.details) : "";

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

  const rawMinimal = minimalLayout(schema) ?? schema;
  const minimal =
    isUndertaking && v.undertaking_columns?.length
      ? {
          ...rawMinimal,
          rows: rawMinimal.rows.map((r) => ({
            ...r,
            columns: r.columns.map((c) => {
              if (c.block.type !== "roster_table") return c;
              const existingByKey = new Map(
                c.block.columns.map((rc) => [rc.key, rc] as const),
              );
              return {
                ...c,
                block: {
                  ...c.block,
                  columns: v.undertaking_columns!.map((uc, idx) => {
                    const prev = existingByKey.get(uc.key);
                    return {
                      id: prev?.id ?? `uc_${uc.key}_${idx}`,
                      key: uc.key,
                      label: uc.label,
                      widthPct: prev?.widthPct ?? (uc.key === "row_number" ? 7 : 16),
                      align: prev?.align ?? (uc.key === "row_number" ? "center" : "left"),
                      visible: uc.visible,
                      uppercase: prev?.uppercase ?? true,
                      ...(uc.key === "row_number"
                        ? { numberFormat: prev?.numberFormat ?? "plain" }
                        : {}),
                    };
                  }),
                },
              };
            }),
          })),
        }
      : rawMinimal;

  const draft: DocumentDraft = {
    ...base,
    clientName: isUndertaking ? clientName : v.employee_name,
    clientAddress: isUndertaking ? clientAddress : "",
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
      ...(clientPoBox ? { client_po_box: clientPoBox } : {}),
      ...(clientAttn ? { client_attn: clientAttn } : {}),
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
    signatoryName: hrName,
    signatoryTitle: isUndertaking ? "Authorised Signatory" : "Human Resources",
    details: detailsText,
    orgName: companyName,
    orgAddress: cleanText(org.address),
    orgEmail: cleanText(org.email),
    orgPhone: cleanText(org.phone),
    orgTaxId: cleanText(org.tax_id),
    currency: cleanText(org.currency) || "AED",
    promotionNewRole: v.new_role,
    salaryNewAmount: v.new_salary ? Number(v.new_salary) || undefined : undefined,
    salaryEffectiveDate: v.last_working_day,
    ...(isUndertaking
      ? {
          undertakingClientName: clientName,
          undertakingClientShortName: clientShort,
          undertakingClientAddress: clientAddress,
          undertakingAttn: clientAttn,
          undertakingPoBox: clientPoBox,
          undertakingProject: projectName,
          undertakingProjectSite: projectSite,
          undertakingWorkerCount: workers.length,
        }
      : {}),
    custom: [clientShort || clientName, projectName, projectSite],
  });

  const extraContext: Record<string, string> = {
    ...letterCtx,
    "company.name": companyName,
    ...(isUndertaking
      ? {
          "client.name": clientName,
          "client.short_name": clientShort || clientName,
          "client.address": clientAddress,
          "client.po_box": clientPoBox,
          "client.attn": clientAttn,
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
