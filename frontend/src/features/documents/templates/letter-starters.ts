/* eslint-disable local/feature-policy -- document design colours are user-facing brand data, not application theme colours (design-standard §7) */
import type { CapabilitySpec } from "../../../app/capabilities";
import type { LetterTypeId } from "./letter-types";
import type {
  DocumentKind,
  GridColumn,
  LayoutGridRow,
  TemplateBlock,
  TemplateLayoutSchema,
} from "./types/template-schema";

/**
 * One built-in starter per letter type. Each is an ordinary canvas (`TemplateLayoutSchema` v2): company header, a title
 * block holding the subject, the recipient and salutation, a rich-text BODY block with the letter wording and
 * `{{variables}}` (`letter-variables.ts`), a signature block and a footer line. The wording is the wording of the letters
 * page (`features/letters/model.ts`) with the concrete values replaced by variables; `letter-starters.test.ts` proves it
 * paragraph by paragraph and lists every intentional difference.
 *
 * Data only, importing types only (like `template-designs.ts`, which registers these so a starter id resolves everywhere).
 * Letters are English only: the label language is fixed to `en`.
 */

export interface LetterStarter {
  /** `starter-letter-<type>`. */
  id: string;
  type: LetterTypeId;
  name: string;
  description: string;
  icon: string;
  /** The template category a template made from it is filed under: the letter type id. */
  category: LetterTypeId;
  /** The canvas kind its schema carries. */
  schemaKind: DocumentKind;
  /** Capability requirement to offer this letter starter in pickers and galleries. */
  requiredCapabilities?: CapabilitySpec;
  /** A fresh copy of the canvas. */
  build: () => TemplateLayoutSchema;
  /** A fresh copy of the canvas (the same as `build()`). */
  readonly schema: TemplateLayoutSchema;
}

const col = (id: string, block: TemplateBlock): GridColumn => ({ id, widthPct: 100, block });
const full = (id: string, block: TemplateBlock): LayoutGridRow => ({
  id: `row_${id}`,
  visible: true,
  columns: [col(`col_${id}`, block)],
});

const paragraphs = (...lines: string[]): string => lines.map((line) => `<p>${line}</p>`).join("");
const bold = (line: string): string => `<strong>${line}</strong>`;

/** The title of each letter type as the letters page prints it (`subjects` in `features/letters/model.ts`). */
const TITLES: Record<LetterTypeId, string> = {
  experience: "Experience Letter",
  relieving: "Relieving Letter",
  recommendation: "Letter of Recommendation",
  warning: "Formal Warning",
  termination: "Termination of Employment",
  appreciation: "Letter of Appreciation",
  promotion: "Promotion & Role Change",
  salary_revision: "Salary Revision",
  undertaking: "Undertaking Letter",
  offer: "Offer of Employment",
  other: "Letter",
};

/** The body wording of each letter type: one `<p>` per paragraph of the letters page's builder. */
const BODIES: Record<LetterTypeId, string> = {
  experience: paragraphs(
    "This is to certify that {{employee.name}} was employed with {{org.name}} as {{employee.designation}} from {{employee.joining_date}} to {{employee.exit_date}}.",
    "During their tenure, we found {{employee.name}} to be sincere, hardworking, and professional in their approach. They contributed meaningfully to the team and consistently met the expectations of their role.",
    "We wish {{employee.name}} success in all future endeavors.",
  ),
  relieving: paragraphs(
    "This letter confirms that {{employee.name}}, who was serving as {{employee.designation}} at {{org.name}}, has been relieved from their duties effective {{employee.exit_date}}.",
    "All formalities associated with the separation, including handover of assets and knowledge transfer, have been completed.",
    "We thank {{employee.name}} for their contributions and wish them the very best for the future.",
  ),
  recommendation: paragraphs(
    "I am pleased to recommend {{employee.name}}, who has worked with us at {{org.name}} as {{employee.designation}}.",
    "During their time with us, {{employee.name}} demonstrated strong professional skills, a collaborative attitude, and consistent delivery on responsibilities. They would be a valuable addition to any team.",
    "I recommend {{employee.name}} without reservation. Please feel free to contact me should you require any further information.",
  ),
  warning: paragraphs(
    "This letter serves as a formal warning regarding your recent conduct / performance at {{org.name}}.",
    "The matter has been discussed with you and documented for record.",
    "You are expected to correct the concerns noted above with immediate effect. Failure to do so may result in further disciplinary action, up to and including termination of employment.",
    "We trust that you will treat this matter with the seriousness it deserves.",
  ),
  termination: paragraphs(
    "This letter is to inform you that your employment with {{org.name}} as {{employee.designation}} is being terminated, effective {{employee.exit_date}}.",
    "The decision has been made after careful consideration and discussion.",
    "You are requested to complete all handover formalities and return company property by the effective date. Final settlement will be processed per company policy.",
    "We thank you for your service and wish you the best in your future endeavors.",
  ),
  appreciation: paragraphs(
    "On behalf of {{org.name}}, I would like to extend our sincere appreciation for your outstanding contribution as {{employee.designation}}.",
    "Your dedication, initiative, and consistent quality of work have not gone unnoticed — you set a high bar for the team.",
    "Thank you for your hard work and commitment. We look forward to your continued success at {{org.name}}.",
  ),
  promotion: paragraphs(
    "We are delighted to inform you of your promotion from {{employee.designation}} to {{promotion.new_role}} at {{org.name}}, effective {{salary.effective_date}}.",
    "This promotion is a recognition of your performance, leadership, and the impact you have had on the organization. We are confident you will continue to excel in your new role.",
    "All other terms of your employment remain unchanged unless communicated separately. Congratulations once again!",
  ),
  salary_revision: paragraphs(
    "We are pleased to inform you that your annual compensation has been revised in recognition of your performance and contribution to {{org.name}}.",
    "Your new annual salary is {{salary.new_amount}}, effective {{salary.effective_date}}.",
    "All other terms of your employment remain unchanged. Thank you for your continued dedication.",
  ),
  undertaking: paragraphs(
    "I would like the following workers of our organization (M/s {{org.name}}) to work with your company (M/s. {{custom.1}}) for the above-mentioned project.",
    bold("Our scope of works for this project entails the following:"),
    bold(
      "As we embark on this project, during carrying out the above-mentioned scope of work, we commit to the following responsibilities:",
    ),
    "Employee Well-being: We will assume full responsibility for our employees in terms of their supervision, health, safety, salary, welfare, employee insurance, and compliance with all the UAE legal requirements while they are on the project.",
    "Environmental Stewardship: Our organization is dedicated to environmental protection throughout our tenure on this project. We will adhere to environmentally responsible practices & seek to minimize any environmental impact & will comply with all applicable UAE legal requirements including EAAD & TADWEER (CWM) requirements for this project.",
    "Compliance with DM Code of Construction Safety Practice: Our employees will strictly adhere to all the legal requirements of DM as per the client requirements, and our Site engineers, Incharges, and HSEO personnel will verify and ensure compliance.",
    "In the unfortunate event of any injuries, incidents, accidents, property damage, or environmental impacts occurring during normal or extended work hours, including work during holidays due to our employees/activities, we will assume full responsibility. M/s. {{custom.1}} will be relieved of all the liabilities and claims in such situations, and we will also take responsibility for any property damage caused by our employees or those of our subcontractors. Additionally, we accept full responsibility for any penalties imposed by legal authorities, clients, consultants, or the main contractor due to the misconduct of our workers & subcontractors or any breach of legal requirements while working at the {{custom.3}} project site.",
  ),
  offer: paragraphs(
    "We are pleased to offer you the position of {{offer.role}} at {{org.name}}, effective {{offer.start_date}}.",
    "Your annual salary will be {{offer.salary}}, payable as per the company's standard payroll schedule. This offer is contingent on the successful completion of background checks and acceptance of the terms outlined in our employment agreement.",
    "We are excited about the value you will bring to our team and look forward to a long and successful association. Please sign and return a copy of this letter to confirm your acceptance.",
  ),
  other: "",
};

/** The recipient and salutation block of each type; the undertaking is addressed to the client, not a person. */
const SALUTATIONS: Record<LetterTypeId, string> = {
  experience: paragraphs("Dear {{employee.first_name}},"),
  relieving: paragraphs("Dear {{employee.first_name}},"),
  recommendation: paragraphs("Dear {{employee.first_name}},"),
  warning: paragraphs("Dear {{employee.first_name}},"),
  termination: paragraphs("Dear {{employee.first_name}},"),
  appreciation: paragraphs("Dear {{employee.first_name}},"),
  promotion: paragraphs("Dear {{employee.first_name}},"),
  salary_revision: paragraphs("Dear {{employee.first_name}},"),
  undertaking: paragraphs(
    bold("To"),
    bold("{{custom.1}}"),
    bold("Subject: Undertaking for the Employees"),
    bold("Project: {{custom.2}}"),
  ),
  offer: paragraphs("Dear {{employee.first_name}},"),
  other: paragraphs("Dear {{employee.first_name}},"),
};

const NAMES: Record<LetterTypeId, string> = {
  experience: "Experience certificate",
  relieving: "Relieving letter",
  recommendation: "Recommendation letter",
  warning: "Warning letter",
  termination: "Termination letter",
  appreciation: "Appreciation letter",
  promotion: "Promotion letter",
  salary_revision: "Salary revision letter",
  undertaking: "Undertaking",
  offer: "Offer letter",
  other: "Blank letter",
};

const DESCRIPTIONS: Record<LetterTypeId, string> = {
  experience: "Certifies a person's role and dates of employment.",
  relieving: "Confirms a person has been relieved of their duties.",
  recommendation: "Recommends a former employee to a new employer.",
  warning: "Formal warning about conduct or performance.",
  termination: "Informs a person their employment is ending.",
  appreciation: "Thanks a person for outstanding work.",
  promotion: "Announces a promotion to a new role.",
  salary_revision: "Confirms a revised annual salary.",
  undertaking:
    "Undertaking to a client for site workers. Custom field 1 is the client, 2 the project and 3 the project site.",
  offer: "Offer of employment with role, start date and annual salary.",
  other: "Your header, a subject, an empty body and a signature.",
};

const ICONS: Record<LetterTypeId, string> = {
  experience: "Award",
  relieving: "FileCheck",
  recommendation: "ThumbsUp",
  warning: "TriangleAlert",
  termination: "FileX",
  appreciation: "Heart",
  promotion: "TrendingUp",
  salary_revision: "Banknote",
  undertaking: "ClipboardCheck",
  offer: "Mail",
  other: "File",
};

function build(type: LetterTypeId): TemplateLayoutSchema {
  const kind: DocumentKind = type === "offer" ? "offer_letter" : "noc_letter";
  return {
    version: 2,
    kind,
    pageConfig: {
      size: "A4",
      orientation: "portrait",
      isPreprintedLetterhead: false,
      marginsMm: { top: 15, right: 15, bottom: 15, left: 15 },
      fontFamilyEn: "Inter",
      fontFamilyAr: "Cairo",
      baseFontSizePt: 11,
      footerText: "{{company.name}}",
      labelLanguage: "en",
    },
    brandConfig: {
      accentColor: "#334155",
      secondaryTintColor: "#F8FAFC",
      headerLayout: "minimal_left",
      showLogo: true,
      showArabicName: false,
      showTagline: false,
      showContactDetails: true,
      showTrn: true,
      trnLabel: "Tax no.:",
      showCrn: false,
      crnLabel: "Reg. no.:",
    },
    rows: [
      full("header", { type: "company_header", id: "company_header_1" }),
      full("title", {
        type: "document_title",
        id: "doc_title_1",
        title: TITLES[type],
        layoutStyle: "center_title_ref_left_date_right",
        underline: true,
        showReferenceBadge: true,
        referenceLabel: "Ref:",
        showDate: true,
        dateLabel: "Date:",
      }),
      ...(type === "undertaking"
        ? []
        : [full("recipient", { type: "text", id: "text_recipient", text: "{{employee.name}}", bold: true })]),
      full("salutation", {
        type: "rich_text_section",
        id: "rich_text_salutation",
        contentHtml: SALUTATIONS[type],
      }),
      full("body", { type: "rich_text_section", id: "rich_text_body", contentHtml: BODIES[type] }),
      ...(type === "undertaking"
        ? [
            {
              id: "row_workers",
              visible: true,
              pageBreakBefore: true,
              columns: [
                col("col_workers", {
                  type: "roster_table",
                  id: "roster_workers_1",
                  dataSource: "workers",
                  density: "compact",
                  gridStyle: "bordered",
                  headerStyle: "subtle",
                  columns: [
                    { id: "u1", key: "row_number", label: "S.No", widthPct: 7, align: "center", numberFormat: "plain", visible: true },
                    { id: "u2", key: "name", label: "Name", widthPct: 21, align: "left", uppercase: true, visible: true },
                    { id: "u3", key: "designation", label: "Designation", widthPct: 14, align: "left", uppercase: true, visible: true },
                    { id: "u4", key: "nationality", label: "Nationality", widthPct: 12, align: "left", uppercase: true, visible: true },
                    { id: "u5", key: "document_id", label: "Emirates ID. No (EID)", widthPct: 22, align: "left", uppercase: true, visible: true },
                    { id: "u6", key: "eid_expiry", label: "EID (Expiry Date)", widthPct: 13, align: "center", uppercase: true, visible: true },
                    { id: "u7", key: "company_code", label: "Company Name", widthPct: 11, align: "center", uppercase: true, visible: true },
                  ],
                }),
              ],
            } satisfies LayoutGridRow,
          ]
        : []),
      full("signature", {
        type: "signature_matrix",
        id: "signature_matrix_1",
        columns: [
          {
            label: type === "undertaking" ? "Authorised signatory" : "Sincerely,",
            name: "{{letter.signatory_name}}",
            designation: "{{letter.signatory_title}}",
          },
        ],
      }),
    ],
  };
}

const EMPLOYEE_CAPABILITY: CapabilitySpec = { allOf: ["employees"] };

export const LETTER_TYPE_CAPABILITIES: Partial<
  Record<LetterTypeId, CapabilitySpec>
> = {
  experience: EMPLOYEE_CAPABILITY,
  relieving: EMPLOYEE_CAPABILITY,
  recommendation: EMPLOYEE_CAPABILITY,
  warning: EMPLOYEE_CAPABILITY,
  termination: EMPLOYEE_CAPABILITY,
  appreciation: EMPLOYEE_CAPABILITY,
  promotion: EMPLOYEE_CAPABILITY,
  salary_revision: EMPLOYEE_CAPABILITY,
  offer: EMPLOYEE_CAPABILITY,
  undertaking: { allOf: ["projects"] },
};

function starter(type: LetterTypeId): LetterStarter {
  return {
    id: `starter-letter-${type}`,
    type,
    name: NAMES[type],
    description: DESCRIPTIONS[type],
    icon: ICONS[type],
    category: type,
    schemaKind: type === "offer" ? "offer_letter" : "noc_letter",
    requiredCapabilities: LETTER_TYPE_CAPABILITIES[type],
    build: () => build(type),
    get schema() {
      return build(type);
    },
  };
}

const ORDER: readonly LetterTypeId[] = [
  "experience",
  "relieving",
  "recommendation",
  "warning",
  "termination",
  "appreciation",
  "promotion",
  "salary_revision",
  "undertaking",
  "offer",
  "other",
];

/** One starter per letter type, in the order of `LETTER_TYPES`. */
export const LETTER_STARTERS: readonly LetterStarter[] = ORDER.map(starter);

function buildHseUndertakingSchema(): TemplateLayoutSchema {
  return {
    version: 2,
    kind: "noc_letter",
    pageConfig: {
      size: "A4",
      orientation: "portrait",
      isPreprintedLetterhead: false,
      marginsMm: { top: 15, right: 15, bottom: 15, left: 15 },
      fontFamilyEn: "Inter",
      fontFamilyAr: "Cairo",
      baseFontSizePt: 10,
      footerText: "{{company.name}}",
      labelLanguage: "en",
    },
    brandConfig: {
      accentColor: "#334155",
      secondaryTintColor: "#F8FAFC",
      headerLayout: "minimal_left",
      showLogo: true,
      showArabicName: false,
      showTagline: false,
      showContactDetails: true,
      showTrn: true,
      trnLabel: "Tax no.:",
      showCrn: false,
      crnLabel: "Reg. no.:",
    },
    rows: [
      full("header", { type: "company_header", id: "company_header_1" }),
      full("title", {
        type: "document_title",
        id: "doc_title_1",
        title: "UNDERTAKING LETTER",
        layoutStyle: "center_title_only",
        underline: false,
        firstPageOnly: true,
        showReferenceBadge: false,
        showDate: false,
      }),
      {
        id: "row_recipient_date",
        visible: true,
        columns: [
          {
            id: "col_recipient",
            widthPct: 62,
            block: {
              type: "text",
              id: "text_attention",
              text: "Attention: {{client.name}} ({{client.attn}})\n{{client.address}}\nPO.BOX.NO. {{client.po_box}}",
              bold: true,
            },
          },
          {
            id: "col_date",
            widthPct: 38,
            block: {
              type: "text",
              id: "text_date_dot",
              text: "DATE: {{letter.date_dot}}",
              align: "right",
              bold: true,
            },
          },
        ],
      },
      full("intro", {
        type: "rich_text_section",
        id: "rich_text_intro",
        contentHtml: paragraphs(
          bold("Project : {{project.name}}"),
          bold("Subject : Undertaking letter for {{client.short_name}}."),
          "Dear Sir,",
          "We, hereby confirm that our company (M/s {{company.name}}) has mobilized the following employees with valid Visa, Labor Card, Emirates ID, and insurance card to work at the above-mentioned project as part of our team, complying with all applicable rules and regulations.",
          "{{letter.details}}",
        ),
      }),
      full("workers", {
        type: "roster_table",
        id: "roster_workers_hse",
        dataSource: "workers",
        density: "compact",
        gridStyle: "classic",
        headerStyle: "plain",
        columns: [
          { id: "h1", key: "row_number", label: "Sr. No.", widthPct: 8, align: "center", numberFormat: "dot", visible: true },
          { id: "h2", key: "name", label: "Name", widthPct: 24, align: "left", uppercase: true, visible: true },
          { id: "h3", key: "nationality", label: "Nationality", widthPct: 15, align: "left", uppercase: true, visible: true },
          { id: "h4", key: "designation", label: "Designation", widthPct: 17, align: "left", uppercase: true, visible: true },
          { id: "h5", key: "document_id", label: "Passport No. / EID", widthPct: 22, align: "left", uppercase: true, visible: true },
          { id: "h6", key: "company_code", label: "Company Name", widthPct: 14, align: "center", uppercase: true, visible: true },
        ],
      }),
      full("closing", {
        type: "rich_text_section",
        id: "rich_text_closing",
        contentHtml: paragraphs(
          "We will undertake all the responsibilities with regards to their legal requirements, Health, Safety, Environment and any damage caused in the above project by the individuals.",
          "In case of any injury, property damage, HSE Violation, any violations from authorities due to non-compliance of applicable laws and untoward incident caused due to them at {{project.site_address}} site, M/s. {{client.short_name}} will be relieved of all liabilities and all such penalties will be borne by M/s. {{company.name}}.",
          "We request you to kindly arrange for safety induction for the above employees.",
        ),
      }),
      full("signature", {
        type: "signature_matrix",
        id: "signature_matrix_1",
        columns: [
          {
            label: "For M/s {{company.name}}",
            name: "{{letter.signatory_name}}",
            designation: "Authorised Signatory",
          },
        ],
      }),
    ],
  };
}

/** Additional purpose-built letter starters (share a letter type category with `LETTER_STARTERS`). */
function businessStarter(id: string, name: string, description: string, body: string, fields: NonNullable<TemplateLayoutSchema["customFields"]>): LetterStarter {
  const create = () => {
    const schema = build("other");
    schema.customFields = fields.map((field) => ({ ...field }));
    for (const row of schema.rows) for (const column of row.columns) {
      const block = column.block;
      if (block.type === "document_title") block.title = name;
      if (block.type === "text" && block.id === "text_recipient") block.text = "{{client.name}}";
      if (block.type === "rich_text_section" && block.id === "rich_text_salutation") block.contentHtml = "<p>Dear Sir/Madam,</p>";
      if (block.type === "rich_text_section" && block.id === "rich_text_body") block.contentHtml = body;
    }
    return schema;
  };
  return { id, type: "other", category: "other", name, description, icon: "FileText", schemaKind: "noc_letter", build: create, get schema() { return create(); } };
}

export const EXTRA_LETTER_STARTERS: readonly LetterStarter[] = [
  businessStarter("starter-letter-business", "Business letter", "A general letter to a customer or business contact.", paragraphs("{{custom.message}}"), [{ key: "message", label: "Message", type: "textarea" }]),
  businessStarter("starter-letter-authorization", "Authorization letter", "Authorize a person to act on your behalf.", paragraphs("We authorize {{custom.authorized_person}} to {{custom.authorized_action}} on behalf of {{org.name}}.", "This authorization is valid until {{custom.valid_until}}."), [{ key: "authorized_person", label: "Authorized person", type: "text", required: true }, { key: "authorized_action", label: "Authorized action", type: "textarea", required: true }, { key: "valid_until", label: "Valid until", type: "date", required: true }]),
  businessStarter("starter-letter-handover", "Handover document", "Record the handover of work, equipment or materials.", paragraphs("We confirm the handover of {{custom.handover_item}} to {{client.name}} on {{letter.date}}.", "{{custom.handover_details}}"), [{ key: "handover_item", label: "Item or work handed over", type: "text", required: true }, { key: "handover_details", label: "Handover details", type: "textarea" }]),
  businessStarter("starter-letter-completion", "Work completion certificate", "Confirm work completed for a customer.", paragraphs("This is to confirm that {{custom.work_description}} has been completed for {{client.name}}.", "Completion date: {{custom.completion_date}}."), [{ key: "work_description", label: "Work completed", type: "textarea", required: true }, { key: "completion_date", label: "Completion date", type: "date", required: true }]),
  {
    id: "starter-letter-undertaking-hse",
    type: "undertaking",
    name: "Site Undertaking (HSE Format)",
    description:
      "Single-flow HSE undertaking with inline worker table, dot-formatted date, and site liability clauses.",
    icon: "ClipboardCheck",
    category: "undertaking",
    schemaKind: "noc_letter",
    requiredCapabilities: LETTER_TYPE_CAPABILITIES.undertaking,
    build: buildHseUndertakingSchema,
    get schema() {
      return buildHseUndertakingSchema();
    },
  },
];

/** All built-in letter starters (`LETTER_STARTERS` plus `EXTRA_LETTER_STARTERS`). */
export const ALL_LETTER_STARTERS: readonly LetterStarter[] = [
  ...LETTER_STARTERS,
  ...EXTRA_LETTER_STARTERS,
];

/** The built-in starter of a letter type; `undefined` for a type this app does not know. */
export function letterStarterFor(type: string): LetterStarter | undefined {
  return ALL_LETTER_STARTERS.find((candidate) => candidate.type === type);
}

/** The starter with this id (`starter-letter-<type>`), if any. */
export function letterStarterById(id: string): LetterStarter | undefined {
  return ALL_LETTER_STARTERS.find((candidate) => candidate.id === id);
}
