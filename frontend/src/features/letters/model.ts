import { z } from "zod";
import { idSchema } from "../../api/contracts";
import { metadataSchema, rowText } from "../../api/resource-schemas";
import { localCalendarDate, dateOnlySchema } from "../../domain/dates";
import { formatMoney, toMinor, exponentForCurrency } from "../../domain/money";
import { piiHidden, type Employee } from "../employees/public";
import { customTable } from "../../domain/custom-table";
import type { PdfDocumentSpec, PdfBlock } from "../../document-engine";
export const letterTypes = [
  "experience",
  "relieving",
  "recommendation",
  "warning",
  "termination",
  "appreciation",
  "promotion",
  "salaryRevision",
  "undertaking",
] as const;
export type LetterType = (typeof letterTypes)[number];
export const subjects: Record<LetterType, string> = {
  experience: "Experience Letter",
  relieving: "Relieving Letter",
  recommendation: "Letter of Recommendation",
  warning: "Formal Warning",
  termination: "Termination of Employment",
  appreciation: "Letter of Appreciation",
  promotion: "Promotion & Role Change",
  salaryRevision: "Salary Revision",
  undertaking: "Undertaking Letter",
};
export const letterLayouts = [
  "letterhead",
  "modern",
  "formal_seal",
  "compact",
  "compliance_tabular",
  "undertaking_inline",
] as const;
export type LetterLayout = (typeof letterLayouts)[number];
export const undertakingTemplates = ["inline_table", "standard"] as const;
export type UndertakingTemplate = (typeof undertakingTemplates)[number];

export const undertakingWorkerOverrideSchema = z.object({
  name: z.string().optional(),
  designation: z.string().optional(),
  nationality: z.string().optional(),
  national_id: z.string().optional(),
  eid_expiry: z.string().optional(),
  company_name: z.string().optional(),
});
export type UndertakingWorkerOverride = z.infer<
  typeof undertakingWorkerOverrideSchema
>;

export const letterSchema = z.object({
  id: idSchema,
  org_id: idSchema,
  employee_id: idSchema.nullish(),
  candidate_name: rowText,
  letter_type: z.string(),
  issue_date: rowText,
  subject: rowText,
  signatory_name: rowText,
  signatory_title: rowText,
  details: rowText,
  storage_key: z.string().nullish(),
  archived_at: z.string().nullish(),
  meta_json: metadataSchema,
  created_at: rowText,
});
export type LetterRecord = z.infer<typeof letterSchema>;
export const UNDERTAKING_OPTIONAL_FIELDS = [
  { key: "client_short_name", label: "Short name" },
  { key: "client_address", label: "Client address" },
  { key: "po_box", label: "P.O. Box" },
  { key: "attn", label: "Attention" },
  { key: "project", label: "Project name" },
  { key: "project_site", label: "Project site" },
  { key: "details", label: "Scope / additional notes" },
  { key: "hr_name", label: "HR / signatory name" },
] as const;
export type UndertakingOptionalFieldKey =
  (typeof UNDERTAKING_OPTIONAL_FIELDS)[number]["key"];

export const UNDERTAKING_COLUMN_KEYS = [
  "row_number",
  "name",
  "designation",
  "nationality",
  "document_id",
  "eid_expiry",
  "department",
  "joining_date",
  "company_code",
] as const;
export type UndertakingTableColumnKey =
  (typeof UNDERTAKING_COLUMN_KEYS)[number];

const undertakingColumnSchema = z.object({
  key: z.enum(UNDERTAKING_COLUMN_KEYS),
  label: z.string(),
  visible: z.boolean().default(true),
});
export type UndertakingColumnConfig = {
  key: UndertakingTableColumnKey;
  label: string;
  visible?: boolean;
};

export function defaultUndertakingColumns(
  layout: "inline_table" | "standard" = "standard",
): UndertakingColumnConfig[] {
  if (layout === "inline_table") {
    return [
      { key: "row_number", label: "Sr. No.", visible: true },
      { key: "name", label: "Name", visible: true },
      { key: "nationality", label: "Nationality", visible: true },
      { key: "designation", label: "Designation", visible: true },
      { key: "document_id", label: "Passport No. / EID", visible: true },
      { key: "eid_expiry", label: "EID Expiry", visible: false },
      { key: "department", label: "Department", visible: false },
      { key: "joining_date", label: "Joining Date", visible: false },
      { key: "company_code", label: "Company Name", visible: true },
    ];
  }
  return [
    { key: "row_number", label: "S.No", visible: true },
    { key: "name", label: "Name", visible: true },
    { key: "designation", label: "Designation", visible: true },
    { key: "nationality", label: "Nationality", visible: true },
    { key: "document_id", label: "Emirates ID. No (EID)", visible: true },
    { key: "eid_expiry", label: "EID (Expiry Date)", visible: true },
    { key: "department", label: "Department", visible: false },
    { key: "joining_date", label: "Joining Date", visible: false },
    { key: "company_code", label: "Company Name", visible: true },
  ];
}

export const letterFormSchema = z
  .object({
    type: z.enum(letterTypes),
    employee_name: z.string(),
    employee_id: z.string(),
    position: z.string(),
    company_name: z.string(),
    hr_name: z.string(),
    details: z.string(),
    issue_date: dateOnlySchema,
    pdf_layout: z.enum(letterLayouts),
    undertaking_template: z.string().default("standard"),
    letter_template_id: z.string().default(""),
    joining_date: z.string(),
    last_working_day: z.string(),
    new_role: z.string(),
    new_salary: z.string(),
    client_name: z.string(),
    client_short_name: z.string().default(""),
    client_address: z.string().default(""),
    project: z.string(),
    project_site: z.string().default(""),
    po_box: z.string(),
    attn: z.string(),
    worker_ids: z.array(idSchema),
    worker_overrides: z
      .record(z.string(), undertakingWorkerOverrideSchema)
      .default({}),
    undertaking_visible_fields: z.record(z.string(), z.boolean()).optional(),
    undertaking_columns: z.array(undertakingColumnSchema).optional(),
  })
  .superRefine((v, c) => {
    if (["experience", "relieving", "termination"].includes(v.type)) {
      for (const name of ["joining_date", "last_working_day"] as const)
        if (!dateOnlySchema.safeParse(v[name]).success)
          c.addIssue({
            code: "custom",
            path: [name],
            message: "Enter a valid date.",
          });
    }
    if (v.type === "undertaking") {
      if (!v.client_name.trim())
        c.addIssue({
          code: "custom",
          path: ["client_name"],
          message: "Contractor / Client name is required.",
        });
      if (!v.worker_ids.length)
        c.addIssue({
          code: "custom",
          path: ["worker_ids"],
          message: "Select at least one worker.",
        });
    } else if (!v.employee_name.trim())
      c.addIssue({
        code: "custom",
        path: ["employee_name"],
        message: "Employee name is required.",
      });
    if (
      v.type === "salaryRevision" &&
      v.new_salary.trim() &&
      (!Number.isFinite(Number(v.new_salary)) || Number(v.new_salary) < 0)
    )
      c.addIssue({
        code: "custom",
        path: ["new_salary"],
        message: "Enter a valid salary.",
      });
  });
export type LetterForm = z.input<typeof letterFormSchema>;
export function letterDefaults(
  company: string,
  today: string = localCalendarDate(new Date()),
): LetterForm {
  const joining = new Date(`${today}T12:00:00Z`);
  joining.setUTCDate(joining.getUTCDate() - 365);
  return {
    type: "experience",
    employee_name: "",
    employee_id: "",
    position: "",
    company_name: company,
    hr_name: "",
    details: "",
    issue_date: today,
    pdf_layout: "letterhead",
    undertaking_template: "standard",
    letter_template_id: "",
    joining_date: joining.toISOString().slice(0, 10),
    last_working_day: today,
    new_role: "",
    new_salary: "",
    client_name: "",
    client_short_name: "",
    client_address: "",
    project: "",
    project_site: "",
    po_box: "",
    attn: "",
    worker_ids: [],
    worker_overrides: {},
  };
}
export function letterData(v: LetterForm): Record<string, string | number> {
  return {
    employee_name: v.employee_name,
    position: v.position,
    company_name: v.company_name,
    hr_name: v.hr_name,
    details: v.details,
    issue_date: v.issue_date,
    pdf_layout: v.pdf_layout,
    ...(["experience", "relieving", "termination"].includes(v.type)
      ? { joining_date: v.joining_date, last_working_day: v.last_working_day }
      : {}),
    ...(v.type === "promotion" ? { new_role: v.new_role } : {}),
    ...(v.type === "salaryRevision"
      ? { new_salary: Number(v.new_salary) || 0 }
      : {}),
  };
}
const date = (s: unknown) =>
  typeof s === "string" && s
    ? new Intl.DateTimeFormat("en-US", {
        year: "numeric",
        month: "short",
        day: "numeric",
        timeZone: "UTC",
      }).format(new Date(`${s.slice(0, 10)}T12:00:00Z`))
    : "";
export function letterParagraphs(
  type: LetterType,
  orgName: string,
  currency: string,
  d: Record<string, unknown>,
): string[] {
  const name = String(d.employee_name ?? "the employee"),
    position = String(d.position ?? ""),
    company = orgName || String(d.company_name ?? "the Company"),
    joining = date(d.joining_date),
    last = date(d.last_working_day),
    details = String(d.details ?? "").trim();
  switch (type) {
    case "undertaking":
      return ["Undertaking letter for site worker mobilization."];
    case "experience":
      return [
        `This is to certify that ${name} was employed with ${company} as ${position}${joining ? ` from ${joining}` : ""}${last ? ` to ${last}` : ""}.`,
        `During their tenure, we found ${name} to be sincere, hardworking, and professional in their approach. They contributed meaningfully to the team and consistently met the expectations of their role.`,
        ...(details ? [details] : []),
        `We wish ${name} success in all future endeavors.`,
      ];
    case "relieving":
      return [
        `This letter confirms that ${name}, who was serving as ${position} at ${company}, has been relieved from their duties${last ? ` effective ${last}` : ""}.`,
        "All formalities associated with the separation, including handover of assets and knowledge transfer, have been completed.",
        ...(details ? [details] : []),
        `We thank ${name} for their contributions and wish them the very best for the future.`,
      ];
    case "recommendation":
      return [
        `I am pleased to recommend ${name}, who has worked with us at ${company} as ${position}.`,
        details ||
          `During their time with us, ${name} demonstrated strong professional skills, a collaborative attitude, and consistent delivery on responsibilities. They would be a valuable addition to any team.`,
        `I recommend ${name} without reservation. Please feel free to contact me should you require any further information.`,
      ];
    case "warning":
      return [
        `This letter serves as a formal warning regarding your recent conduct / performance at ${company}.`,
        details
          ? `Specifically: ${details}`
          : "The matter has been discussed with you and documented for record.",
        "You are expected to correct the concerns noted above with immediate effect. Failure to do so may result in further disciplinary action, up to and including termination of employment.",
        "We trust that you will treat this matter with the seriousness it deserves.",
      ];
    case "termination":
      return [
        `This letter is to inform you that your employment with ${company} as ${position} is being terminated${last ? `, effective ${last}` : ""}.`,
        details
          ? `Reason: ${details}`
          : "The decision has been made after careful consideration and discussion.",
        "You are requested to complete all handover formalities and return company property by the effective date. Final settlement will be processed per company policy.",
        "We thank you for your service and wish you the best in your future endeavors.",
      ];
    case "appreciation":
      return [
        `On behalf of ${company}, I would like to extend our sincere appreciation for your outstanding contribution as ${position}.`,
        details ||
          "Your dedication, initiative, and consistent quality of work have not gone unnoticed — you set a high bar for the team.",
        `Thank you for your hard work and commitment. We look forward to your continued success at ${company}.`,
      ];
    case "promotion":
      return [
        `We are delighted to inform you of your promotion from ${position} to ${d.new_role ?? position} at ${company}${last ? `, effective ${last}` : ""}.`,
        "This promotion is a recognition of your performance, leadership, and the impact you have had on the organization. We are confident you will continue to excel in your new role.",
        ...(details ? [details] : []),
        "All other terms of your employment remain unchanged unless communicated separately. Congratulations once again!",
      ];
    case "salaryRevision":
      return [
        `We are pleased to inform you that your annual compensation has been revised in recognition of your performance and contribution to ${company}.`,
        `Your new annual salary is ${formatMoney(toMinor(Number(d.new_salary) || 0, exponentForCurrency(currency)), currency)}${last ? `, effective ${last}` : ""}.`,
        ...(details ? [details] : []),
        "All other terms of your employment remain unchanged. Thank you for your continued dedication.",
      ];
  }
}
export function documentId(e: Employee) {
  return piiHidden(e) ? "" : e.passport_number || e.national_id;
}
type Org = {
  id: number;
  name: string;
  currency: string;
  [key: string]: unknown;
};
export function baseLetterSpec(
  org: Org,
  title: string,
  blocks: PdfBlock[],
): PdfDocumentSpec {
  return {
    orgId: org.id,
    title,
    reference: "",
    branding: {
      orgId: org.id,
      name: org.name,
      color:
        typeof org.brand_color === "string"
          ? `#${org.brand_color.replace(/^#/, "")}`
          : undefined,
      details: [
        org.name_arabic,
        org.tagline,
        org.address,
        org.phone,
        org.email,
        org.website,
      ].filter((s): s is string => typeof s === "string" && !!s),
    },
    page: { margin: 50, top: 115, bottom: 50 },
    blocks,
  };
}
const text = (
  s: string,
  bold = false,
  align: "left" | "right" | "center" = "left",
  size = 11,
): Extract<PdfBlock, { type: "text" }> => ({
  type: "text",
  text: s,
  bold,
  align,
  size,
});
export function letterSpec(org: Org, v: LetterForm): PdfDocumentSpec {
  if (v.pdf_layout === "compact") {
    const spec = baseLetterSpec(org, `MEMORANDUM: ${subjects[v.type]}`, [
      text(`TO: ${v.employee_name}`, true),
      text(`FROM: ${v.hr_name || "Human Resources"} (${org.name})`),
      text(`DATE: ${date(v.issue_date)}`),
      text(`SUBJECT: ${subjects[v.type]}`, true),
      text(
        "--------------------------------------------------------------------------------",
      ),
      ...letterParagraphs(v.type, org.name, org.currency, letterData(v)).map(
        (s) => text(s),
      ),
      text("Authorized Department Sign-off:"),
      text(v.hr_name, true),
      text(org.name),
    ]);
    spec.page = { margin: 36, top: 80, bottom: 40 };
    return spec;
  }

  if (v.pdf_layout === "formal_seal") {
    const ref = `REF/${org.name.slice(0, 3).toUpperCase()}/${v.type.toUpperCase()}/${v.issue_date.slice(0, 7)}/${v.employee_id || "DIR"}`;
    const spec = baseLetterSpec(org, subjects[v.type], [
      text(`DOCUMENT REFERENCE: ${ref}`, true),
      text(`ISSUANCE DATE: ${date(v.issue_date)}`),
      text("TO WHOMSOEVER IT MAY CONCERN", true),
      text(`SUBJECT: OFFICIAL ${subjects[v.type].toUpperCase()}`, true),
      ...letterParagraphs(v.type, org.name, org.currency, letterData(v)).map(
        (s) => text(s),
      ),
      text(`For and on behalf of ${org.name}:`),
      text(v.hr_name, true),
      text("Authorized Signatory & Official Seal"),
      text("[ OFFICIAL CORPORATE SEAL ]", true),
    ]);
    spec.page = { margin: 45, top: 110, bottom: 50 };
    return spec;
  }

  if (v.pdf_layout === "compliance_tabular") {
    const spec = baseLetterSpec(
      org,
      `${subjects[v.type]} - Compliance Schedule`,
      [
        text(`Date: ${date(v.issue_date)}`),
        text(`Subject: Statutory Verification & ${subjects[v.type]}`, true),
        text(`Candidate / Employee: ${v.employee_name}`, true),
        {
          type: "table",
          currency: org.currency,
          table: customTable({
            headers: ["Verification Record", "Authorized Value"],
            rows: [
              ["Employee Full Name", v.employee_name],
              ["Designation / Position", v.position || "—"],
              ["Issuing Organization", org.name],
              ["Reference Issue Date", date(v.issue_date)],
              ["Record Status", "VERIFIED & AUDITED"],
            ],
            showSubtotal: false,
            showTotal: false,
          }),
        },
        ...letterParagraphs(v.type, org.name, org.currency, letterData(v)).map(
          (s) => text(s),
        ),
        text("Attested by:"),
        text(v.hr_name, true),
        text("Human Resources Department"),
      ],
    );
    spec.page = { margin: 40, top: 100, bottom: 45 };
    return spec;
  }

  return baseLetterSpec(org, subjects[v.type], [
    text(date(v.issue_date)),
    text(v.employee_name, true),
    text(`Subject: ${subjects[v.type]}`, true),
    text(`Dear ${v.employee_name.trim().split(" ")[0] || "Sir/Madam"},`),
    ...letterParagraphs(v.type, org.name, org.currency, letterData(v)).map(
      (s) => text(s),
    ),
    text("Sincerely,"),
    text(v.hr_name, true),
    text("Human Resources"),
    text(org.name),
  ]);
}
export function defaultCompanyCode(name: string): string {
  const upper = name.toUpperCase();
  if (upper.includes("NIKITH") || upper.includes("NNT")) return "NNT";
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return words
      .map((w) => w[0])
      .join("")
      .toUpperCase()
      .slice(0, 5);
  }
  return name.slice(0, 4).toUpperCase();
}

const cleanUndertakingText = (value: string) =>
  value.replace(/[\u200B-\u200D\uFEFF]/g, "").replace(/\t+/g, " ").trim();

const cleanUpper = (value: string) => cleanUndertakingText(value).toUpperCase();

const COLUMN_WEIGHT_BY_KEY: Record<UndertakingTableColumnKey, number> = {
  row_number: 36,
  name: 118,
  designation: 76,
  nationality: 68,
  document_id: 108,
  eid_expiry: 72,
  department: 74,
  joining_date: 72,
  company_code: 66,
};

function buildCustomUndertakingTable(
  columns: readonly UndertakingColumnConfig[],
  workers: readonly Employee[],
  overrides: LetterForm["worker_overrides"],
  orgName: string,
  totalPtWidth: number,
  dotRowNumber: boolean,
) {
  const active = columns.filter((c) => c.visible !== false);
  const cols = active.length > 0 ? active : [columns[0]!];
  const totalWeight =
    cols.reduce((s, c) => s + (COLUMN_WEIGHT_BY_KEY[c.key] ?? 75), 0) || 1;
  const columnWidths = cols.map((c) =>
    Math.max(28, Math.round(((COLUMN_WEIGHT_BY_KEY[c.key] ?? 75) / totalWeight) * totalPtWidth)),
  );
  const defaultCode = defaultCompanyCode(orgName);

  const cellValue = (e: Employee, i: number, key: UndertakingTableColumnKey): string => {
    const override = overrides?.[String(e.id)] ?? {};
    const empExtra = e as Employee & {
      passport_expiry?: string;
      visa_expiry?: string;
    };
    switch (key) {
      case "row_number":
        return dotRowNumber ? `${i + 1}.` : String(i + 1);
      case "name":
        return cleanUpper(override.name?.trim() || e.name);
      case "designation":
        return cleanUpper(override.designation?.trim() || e.role || "WORKER");
      case "nationality":
        return cleanUpper(override.nationality?.trim() || e.nationality || "INDIAN");
      case "document_id":
        return cleanUpper(override.national_id?.trim() || documentId(e));
      case "eid_expiry": {
        const rawExpiry = cleanUndertakingText(
          override.eid_expiry?.trim() ||
            empExtra.passport_expiry ||
            empExtra.visa_expiry ||
            "",
        );
        const formatted = rawExpiry.includes("-")
          ? rawExpiry.split("-").reverse().join("/")
          : rawExpiry;
        return formatted.toUpperCase();
      }
      case "department":
        return cleanUpper(e.department ?? "");
      case "joining_date":
        return cleanUpper(e.joining_date ?? "");
      case "company_code":
        return cleanUpper(override.company_name?.trim() || defaultCode);
    }
  };

  return customTable({
    headers: cols.map((c) => c.label.trim() || c.key),
    columnWidths,
    rows: workers.map((e, i) => cols.map((c) => cellValue(e, i, c.key))),
    showSubtotal: false,
    showTotal: false,
  });
}

export function undertakingSpec(
  org: Org,
  v: LetterForm,
  workers: Employee[],
): PdfDocumentSpec {
  const showField = (key: UndertakingOptionalFieldKey) =>
    v.undertaking_visible_fields?.[key] !== false;
  const issueDateFormatted = v.issue_date.includes("-")
    ? v.issue_date.split("-").reverse().join("/")
    : v.issue_date;
  const issueDateDot = issueDateFormatted.replaceAll("/", ".");
  const cleanClientName = cleanUndertakingText(v.client_name);
  const rawClientShort = showField("client_short_name")
    ? cleanUndertakingText(v.client_short_name ?? "")
    : "";
  const clientShort =
    rawClientShort || cleanClientName.split(/\s+/)[0] || cleanClientName;
  const companyName = cleanUndertakingText(v.company_name ?? "") || cleanUndertakingText(org.name);
  const cleanProject = showField("project") ? cleanUndertakingText(v.project ?? "") : "";
  const projectSite =
    (showField("project_site") ? cleanUndertakingText(v.project_site ?? "") : "") ||
    cleanProject ||
    "project";
  const cleanAttn = showField("attn") ? cleanUndertakingText(v.attn ?? "") : "";
  const cleanAddress = showField("client_address") ? cleanUndertakingText(v.client_address ?? "") : "";
  const cleanPoBox = showField("po_box") ? cleanUndertakingText(v.po_box ?? "") : "";
  const cleanHrName = showField("hr_name") ? cleanUndertakingText(v.hr_name ?? "") : "";
  const cleanDetails = showField("details") ? cleanUndertakingText(v.details ?? "") : "";

  const withPageOneTitle = (
    spec: PdfDocumentSpec,
    stripRight?: string,
  ): PdfDocumentSpec => {
    spec.title = "";
    spec.titleStrip = {
      title: "UNDERTAKING LETTER",
      align: "center",
      underline: false,
      ...(stripRight ? { right: stripRight } : {}),
    };
    return spec;
  };

  const useInlineTemplate =
    v.pdf_layout === "undertaking_inline" ||
    v.undertaking_template === "inline_table";

  const configuredCols = v.undertaking_columns?.length ? v.undertaking_columns : null;

  if (useInlineTemplate) {
    const attentionLine = cleanAttn
      ? `Attention: ${cleanClientName} (${cleanAttn}),`
      : `Attention: ${cleanClientName},`;

    const inlineBlocks: PdfBlock[] = [
      {
        type: "columns",
        cells: [
          {
            widthPct: 62,
            blocks: [
              text(attentionLine, true),
              ...(cleanAddress ? [text(cleanAddress)] : []),
              ...(cleanPoBox ? [text(`PO.BOX.NO. ${cleanPoBox}`)] : []),
            ],
          },
          {
            widthPct: 38,
            blocks: [text(`DATE: ${issueDateDot}`, true, "right")],
          },
        ],
      },
      { type: "spacer", height: 6 },
      ...(cleanProject ? [text(`Project : ${cleanProject}`, true)] : []),
      text(`Subject : Undertaking letter for ${clientShort || cleanClientName}.`, true),
      text("Dear Sir,"),
      text(
        `We, hereby confirm that our company (M/s ${companyName}) has mobilized the following employees with valid Visa, Labor Card, Emirates ID, and insurance card to work at the above-mentioned project as part of our team, complying with all applicable rules and regulations of UAE.`,
      ),
      ...(cleanDetails ? [text(cleanDetails)] : []),
      {
        type: "table",
        currency: org.currency,
        table: configuredCols
          ? buildCustomUndertakingTable(
              configuredCols,
              workers,
              v.worker_overrides,
              org.name,
              495,
              true,
            )
          : customTable({
              headers: [
                "Sr. No.",
                "Name",
                "Nationality",
                "Designation",
                "Passport No. / EID",
                "Company Name",
              ],
              columnWidths: [38, 122, 75, 85, 105, 70],
              rows: workers.map((e, i) => {
                const override = v.worker_overrides?.[String(e.id)] ?? {};
                const name = cleanUpper(override.name?.trim() || e.name);
                const designation = cleanUpper(
                  override.designation?.trim() || e.role || "WORKER",
                );
                const nationality = cleanUpper(
                  override.nationality?.trim() || e.nationality || "INDIAN",
                );
                const eidOrPassport = cleanUpper(
                  override.national_id?.trim() || documentId(e),
                );
                const company = cleanUpper(
                  override.company_name?.trim() || defaultCompanyCode(org.name),
                );
                return [
                  `${i + 1}.`,
                  name,
                  nationality,
                  designation,
                  eidOrPassport,
                  company,
                ];
              }),
              showSubtotal: false,
              showTotal: false,
            }),
      },
      { type: "spacer", height: 8 },
      text(
        "We will undertake all the responsibilities with regards to their legal requirements, Health, Safety, Environment and any damage caused in the above project by the individuals.",
      ),
      text(
        `In case of any injury, property damage, HSE Violation, any violations from authorities due to non-compliance of applicable laws and untoward incident caused due to them at ${projectSite} site, M/s. ${clientShort} will be relieved of all liabilities and all such penalties will be borne by M/s. ${companyName}.`,
      ),
      text(
        "We request you to kindly arrange for safety induction for the above employees.",
      ),
      { type: "spacer", height: 8 },
      text("Thank You", true),
      text(`For M/s ${companyName}`, true),
      ...(cleanHrName ? [text(cleanHrName, true)] : []),
      text("Authorised Signatory"),
    ];

    const spec = withPageOneTitle(baseLetterSpec(org, "", inlineBlocks));
    spec.tableStyle = {
      header: "plain",
      grid: "classic",
      density: "compact",
    };
    return spec;
  }

  const blocks: PdfBlock[] = [
    text(`Date:${issueDateFormatted}`, true, "right"),
    text("To", true),
    text(cleanClientName, true),
    ...(cleanAddress ? [text(cleanAddress)] : []),
    ...(cleanPoBox ? [text(`PO.BOX.NO. ${cleanPoBox}`)] : []),
    ...(cleanAttn ? [text(`Kind: Attn: ${cleanAttn}`, true)] : []),
    text("Subject: Undertaking for the Employees", true),
    ...(cleanProject ? [text(`Project: ${cleanProject}`, true)] : []),
    text(
      `I would like the following workers of our organization (M/s ${companyName}) to work with your company (M/s. ${clientShort}) for the above-mentioned project.`,
    ),
    ...(cleanDetails ? [text(cleanDetails)] : []),
    text("Our scope of works for this project entails the following:", true),
    text(
      "As we embark on this project, during carrying out the above-mentioned scope of work, we commit to the following responsibilities:",
      true,
    ),
    text(
      "Employee Well-being: We will assume full responsibility for our employees in terms of their supervision, health, safety, salary, welfare, employee insurance, and compliance with all the UAE legal requirements while they are on the project.",
    ),
    text(
      "Environmental Stewardship: Our organization is dedicated to environmental protection throughout our tenure on this project. We will adhere to environmentally responsible practices & seek to minimize any environmental impact & will comply with all applicable UAE legal requirements including EAAD & TADWEER (CWM) requirements for this project.",
    ),
    text(
      "Compliance with DM Code of Construction Safety Practice: Our employees will strictly adhere to all the legal requirements of DM as per the client requirements, and our Site engineers, Incharges, and HSEO personnel will verify and ensure compliance.",
    ),
    text(
      `In the unfortunate event of any injuries, incidents, accidents, property damage, or environmental impacts occurring during normal or extended work hours, including work during holidays due to our employees/activities, we will assume full responsibility. M/s. ${clientShort} will be relieved of all the liabilities and claims in such situations, and we will also take responsibility for any property damage caused by our employees or those of our subcontractors. Additionally, we accept full responsibility for any penalties imposed by legal authorities, clients, consultants, or the main contractor due to the misconduct of our workers & subcontractors or any breach of legal requirements while working at the ${projectSite} project site.`,
    ),
    { type: "page-break" },
    {
      type: "table",
      currency: org.currency,
      table: configuredCols
        ? buildCustomUndertakingTable(
            configuredCols,
            workers,
            v.worker_overrides,
            org.name,
            505,
            false,
          )
        : customTable({
            headers: [
              "S.No",
              "Name",
              "Designation",
              "Nationality",
              "Emirates ID. No (EID)",
              "EID (Expiry Date)",
              "Company Name",
            ],
            columnWidths: [35, 105, 65, 60, 110, 70, 60],
            rows: workers.map((e, i) => {
              const override = v.worker_overrides?.[String(e.id)] ?? {};
              const name = cleanUpper(override.name?.trim() || e.name);
              const designation = cleanUpper(
                override.designation?.trim() || e.role || "WORKER",
              );
              const nationality = cleanUpper(
                override.nationality?.trim() || e.nationality || "INDIAN",
              );
              const eid = cleanUpper(
                override.national_id?.trim() || documentId(e),
              );
              const rawExpiry = cleanUndertakingText(
                override.eid_expiry?.trim() ||
                  (e as { passport_expiry?: string; visa_expiry?: string })
                    .passport_expiry ||
                  (e as { passport_expiry?: string; visa_expiry?: string })
                    .visa_expiry ||
                  "",
              );
              const formattedExpiry = rawExpiry.includes("-")
                ? rawExpiry.split("-").reverse().join("/")
                : rawExpiry;
              const company = cleanUpper(
                override.company_name?.trim() || defaultCompanyCode(org.name),
              );
              return [
                String(i + 1),
                name,
                designation,
                nationality,
                eid,
                formattedExpiry.toUpperCase(),
                company,
              ];
            }),
            showSubtotal: false,
            showTotal: false,
          }),
    },
  ];

  const spec = baseLetterSpec(org, "", blocks);
  spec.titleStrip = {
    title: "UNDERTAKING LETTER",
    align: "center",
    underline: false,
  };
  return spec;
}
export type Offer = {
  candidate_name: string;
  candidate_address?: string;
  position: string;
  department?: string;
  reporting_to?: string;
  company_name?: string;
  hr_name?: string;
  salary: number;
  start_date: string;
};
export function offerParagraphs(org: string, currency: string, o: Offer) {
  return [
    `We are pleased to offer you the position of ${o.position}${o.department ? ` in our ${o.department} department` : ""} at ${org || o.company_name || ""}, effective ${date(o.start_date)}.`,
    ...(o.reporting_to
      ? [`You will report directly to ${o.reporting_to}.`]
      : []),
    `Your annual salary will be ${formatMoney(toMinor(o.salary, exponentForCurrency(currency)), currency)}, payable as per the company's standard payroll schedule. This offer is contingent on the successful completion of background checks and acceptance of the terms outlined in our employment agreement.`,
    "We are excited about the value you will bring to our team and look forward to a long and successful association. Please sign and return a copy of this letter to confirm your acceptance.",
  ];
}
export function letterMetadata(
  v: LetterForm,
  template?: { id: string; name: string; version?: number | null },
) {
  const undertaking = v.type === "undertaking";
  return {
    employee_id: undertaking ? undefined : Number(v.employee_id) || undefined,
    candidate_name: undertaking ? v.client_name : v.employee_name,
    letter_type: v.type,
    issue_date: v.issue_date,
    subject: subjects[v.type],
    signatory_name: v.hr_name,
    signatory_title: undertaking ? "Management" : "Human Resources",
    details: undertaking
      ? `Undertaking for ${v.worker_ids.length} workers - Project: ${v.project}`
      : v.details,
    ...(template
      ? {
          template_id: template.id,
          template_name: template.name,
          ...(template.version != null ? { template_version: template.version } : {}),
        }
      : {}),
    meta_json: undertaking
      ? {
          client_name: v.client_name,
          client_short_name: v.client_short_name,
          client_address: v.client_address,
          project: v.project,
          project_site: v.project_site,
          po_box: v.po_box,
          attn: v.attn,
          worker_count: v.worker_ids.length,
          worker_overrides: v.worker_overrides,
          pdf_layout: v.pdf_layout,
          undertaking_template: v.undertaking_template ?? "standard",
          ...(v.undertaking_visible_fields
            ? { undertaking_visible_fields: v.undertaking_visible_fields }
            : {}),
          ...(v.undertaking_columns?.length
            ? { undertaking_columns: v.undertaking_columns }
            : {}),
          ...(template ? { template_id: template.id, template_name: template.name } : {}),
        }
      : {
          ...letterData(v),
          ...(template ? { template_id: template.id, template_name: template.name } : {}),
        },
  };
}
