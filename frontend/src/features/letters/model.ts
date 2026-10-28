import { z } from "zod";
import { idSchema } from "../../api/contracts";
import { metadataSchema, rowText } from "../../api/resource-schemas";
import { localCalendarDate, dateOnlySchema } from "../../domain/dates";
import { formatMoney, toMinor, exponentForCurrency } from "../../domain/money";
import { piiHidden, type Employee } from "../employees/model";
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
] as const;
export type LetterLayout = (typeof letterLayouts)[number];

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
  meta_json: metadataSchema,
  created_at: rowText,
});
export type LetterRecord = z.infer<typeof letterSchema>;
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
    joining_date: z.string(),
    last_working_day: z.string(),
    new_role: z.string(),
    new_salary: z.string(),
    client_name: z.string(),
    project: z.string(),
    po_box: z.string(),
    attn: z.string(),
    worker_ids: z.array(idSchema),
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
    joining_date: joining.toISOString().slice(0, 10),
    last_working_day: today,
    new_role: "",
    new_salary: "",
    client_name: "",
    project: "",
    po_box: "",
    attn: "",
    worker_ids: [],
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
const text = (s: string, bold = false): PdfBlock => ({
  type: "text",
  text: s,
  bold,
  size: 11.5,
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
export function undertakingSpec(
  org: Org,
  v: LetterForm,
  workers: Employee[],
): PdfDocumentSpec {
  return baseLetterSpec(org, "UNDERTAKING LETTER", [
    text(`DATE: ${v.issue_date.split("-").reverse().join("/")}`),
    text("To,"),
    text(`M/S: ${v.client_name.toUpperCase()}`, true),
    ...(v.project ? [text(`PROJECT: ${v.project.toUpperCase()}`, true)] : []),
    ...(v.po_box ? [text(`PO.BOX.NO.${v.po_box}`, true)] : []),
    ...(v.attn ? [text(`ATT: ${v.attn.toUpperCase()}`, true)] : []),
    text("SUBJECT: UNDERTAKING LETTER", true),
    text("Dear sir,"),
    text(
      `We hereby confirm that below mentioned workers are under NNT services supervision with valid emirates ID / passport. We would like to mobilize them to work with your company as per the signed sub-contractor agreement for the above project. In case of any injury, safety violation, and untoward incidents due to work at site, we will take full responsibility for the necessary action and we confirm that ${v.client_name.trim().split(" ")[0] || "CARAWAN"} will not be responsible for all the liabilities and claims.`,
    ),
    {
      type: "table",
      currency: org.currency,
      table: customTable({
        headers: ["s.n", "name", "trade", "EID/passport no", "nationality"],
        rows: workers.map((e, i) => [
          String(i + 1),
          e.name.toLowerCase(),
          e.role.toLowerCase(),
          documentId(e),
          e.nationality.toLowerCase(),
        ]),
        showSubtotal: false,
        showTotal: false,
      }),
    },
  ]);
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
/** Source orphan helper retained for compatibility; deliberately no create-offer UI. */
export function offerSpec(
  org: Org,
  o: Offer,
  today: string = localCalendarDate(new Date()),
) {
  return baseLetterSpec(org, "Offer of Employment", [
    text(date(today)),
    text(o.candidate_name, true),
    ...(o.candidate_address ? [text(o.candidate_address)] : []),
    text("Subject: Offer of Employment", true),
    text(`Dear ${o.candidate_name.split(" ")[0] || "Candidate"},`),
    ...offerParagraphs(org.name, org.currency, o).map((s) => text(s)),
    text("Sincerely,"),
    text(o.hr_name || "", true),
    text("Human Resources"),
    text(org.name),
  ]);
}
export function letterMetadata(v: LetterForm) {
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
    meta_json: undertaking
      ? {
          client_name: v.client_name,
          project: v.project,
          po_box: v.po_box,
          attn: v.attn,
          worker_count: v.worker_ids.length,
          pdf_layout: v.pdf_layout,
        }
      : letterData(v),
  };
}
