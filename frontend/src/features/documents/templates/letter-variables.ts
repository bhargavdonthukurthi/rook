import { exponentForCurrency, formatMoney, toMinor } from "../../../domain/money";
import type { DocumentKind } from "./types/template-schema";
import type { TemplateVariable } from "./variables";

/**
 * The `{{key}}` merge fields of a letter: the person it is for, the letter itself, the organization, pay and role (offers,
 * promotions, salary changes) and three free fields. They are offered, and known to the unknown-variable warning, only
 * for the letter canvas kinds (`variablesForSchemaKind`); quotes and invoices never see them.
 *
 * Values come from `resolveLetterVariables(values)`, which a letter print merges over the common document context.
 * Nothing is invented: a value that was not given is an empty string.
 */

import type { CapabilitySpec } from "../../../app/capabilities";

const EMPLOYEES_CAP: CapabilitySpec = { allOf: ["employees"] };
const PROJECTS_CAP: CapabilitySpec = { allOf: ["projects"] };

export const LETTER_VARIABLES: readonly TemplateVariable[] = [
  { key: "employee.name", label: "Employee name", group: "Person", requiredCapabilities: EMPLOYEES_CAP },
  { key: "employee.first_name", label: "Employee first name", group: "Person", requiredCapabilities: EMPLOYEES_CAP },
  { key: "employee.designation", label: "Designation", group: "Person", requiredCapabilities: EMPLOYEES_CAP },
  { key: "employee.department", label: "Department", group: "Person", requiredCapabilities: EMPLOYEES_CAP },
  { key: "employee.id", label: "Document ID (passport or national ID)", group: "Person", pii: true, requiredCapabilities: EMPLOYEES_CAP },
  { key: "employee.eid_expiry", label: "Document / Emirates ID expiry", group: "Person", pii: true, requiredCapabilities: EMPLOYEES_CAP },
  { key: "employee.joining_date", label: "Joining date", group: "Person", requiredCapabilities: EMPLOYEES_CAP },
  { key: "employee.exit_date", label: "Last working day", group: "Person", requiredCapabilities: EMPLOYEES_CAP },
  { key: "letter.date", label: "Letter date", group: "Letter" },
  { key: "letter.date_dot", label: "Letter date (DD.MM.YYYY)", group: "Letter" },
  { key: "letter.date_slash", label: "Letter date (DD/MM/YYYY)", group: "Letter" },
  { key: "letter.subject", label: "Letter subject", group: "Letter" },
  { key: "letter.signatory_name", label: "Signatory name", group: "Letter" },
  { key: "letter.signatory_title", label: "Signatory title", group: "Letter" },
  { key: "letter.reference", label: "Letter reference", group: "Letter" },
  { key: "letter.details", label: "Additional notes / scope", group: "Letter" },
  { key: "org.name", label: "Organization name", group: "Organization" },
  { key: "org.address", label: "Organization address", group: "Organization" },
  { key: "org.email", label: "Organization email", group: "Organization" },
  { key: "org.phone", label: "Organization phone", group: "Organization" },
  { key: "org.tax_id", label: "Organization tax number", group: "Organization" },
  { key: "offer.role", label: "Offered role", group: "Pay and role", requiredCapabilities: EMPLOYEES_CAP },
  { key: "offer.salary", label: "Offered annual salary", group: "Pay and role", requiredCapabilities: EMPLOYEES_CAP },
  { key: "offer.start_date", label: "Offer start date", group: "Pay and role", requiredCapabilities: EMPLOYEES_CAP },
  { key: "offer.currency", label: "Offer currency", group: "Pay and role", requiredCapabilities: EMPLOYEES_CAP },
  { key: "promotion.new_role", label: "New role (promotion)", group: "Pay and role", requiredCapabilities: EMPLOYEES_CAP },
  { key: "promotion.new_salary", label: "New salary (promotion)", group: "Pay and role", requiredCapabilities: EMPLOYEES_CAP },
  { key: "salary.new_amount", label: "New annual salary", group: "Pay and role", requiredCapabilities: EMPLOYEES_CAP },
  { key: "salary.effective_date", label: "Effective date of the change", group: "Pay and role", requiredCapabilities: EMPLOYEES_CAP },
  { key: "undertaking.client_name", label: "Undertaking contractor / client name", group: "Undertaking", requiredCapabilities: PROJECTS_CAP },
  { key: "undertaking.client_short_name", label: "Undertaking client short name", group: "Undertaking", requiredCapabilities: PROJECTS_CAP },
  { key: "undertaking.client_address", label: "Undertaking client address", group: "Undertaking", requiredCapabilities: PROJECTS_CAP },
  { key: "undertaking.attn", label: "Undertaking attention / contact", group: "Undertaking", requiredCapabilities: PROJECTS_CAP },
  { key: "undertaking.po_box", label: "Undertaking P.O. Box", group: "Undertaking", requiredCapabilities: PROJECTS_CAP },
  { key: "undertaking.project", label: "Undertaking project name", group: "Undertaking", requiredCapabilities: PROJECTS_CAP },
  { key: "undertaking.project_site", label: "Undertaking project site", group: "Undertaking", requiredCapabilities: PROJECTS_CAP },
  { key: "undertaking.details", label: "Undertaking scope / additional notes", group: "Undertaking", requiredCapabilities: PROJECTS_CAP },
  { key: "undertaking.hr_name", label: "Undertaking HR / signatory name", group: "Undertaking", requiredCapabilities: PROJECTS_CAP },
  { key: "undertaking.worker_count", label: "Undertaking worker count", group: "Undertaking", requiredCapabilities: PROJECTS_CAP },
  { key: "custom.1", label: "Custom field", group: "Custom fields" },
  { key: "custom.2", label: "Custom field (second)", group: "Custom fields" },
  { key: "custom.3", label: "Custom field (third)", group: "Custom fields" },
];

/** The canvas kinds that print letters (the `letter` template kind); only they get the letter variables. */
const LETTER_SCHEMA_KINDS: readonly string[] = [
  "offer_letter",
  "noc_letter",
  "subcontract_agreement",
  "completion_certificate",
] satisfies DocumentKind[];

/** True for the letter template kind (`"letter"`) and for every letter canvas kind. */
export function isLetterSchemaKind(kind: string | null | undefined): boolean {
  return kind === "letter" || (!!kind && LETTER_SCHEMA_KINDS.includes(kind));
}

/** What a letter is made from. Dates are `YYYY-MM-DD` (other text is printed as given); pay is in major units. */
export interface LetterValues {
  employeeName?: string;
  designation?: string;
  department?: string;
  /** The person's passport or national ID; empty when it is hidden. */
  documentId?: string;
  eidExpiry?: string;
  joiningDate?: string;
  /** The last working day. */
  exitDate?: string;
  letterDate?: string;
  subject?: string;
  signatoryName?: string;
  signatoryTitle?: string;
  reference?: string;
  details?: string;
  orgName?: string;
  orgAddress?: string;
  orgEmail?: string;
  orgPhone?: string;
  orgTaxId?: string;
  /** The currency of every amount below (ISO code). */
  currency?: string;
  offerRole?: string;
  offerSalary?: number;
  offerStartDate?: string;
  promotionNewRole?: string;
  promotionNewSalary?: number;
  salaryNewAmount?: number;
  salaryEffectiveDate?: string;
  undertakingClientName?: string;
  undertakingClientShortName?: string;
  undertakingClientAddress?: string;
  undertakingAttn?: string;
  undertakingPoBox?: string;
  undertakingProject?: string;
  undertakingProjectSite?: string;
  undertakingWorkerCount?: number;
  /** The three free fields, in order. */
  custom?: readonly string[];
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}/;
const DATE_FORMAT = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

function dateDot(value: string | undefined): string {
  const raw = (value ?? "").trim();
  if (!raw) return "";
  if (ISO_DATE.test(raw)) {
    const [yyyy, mm, dd] = raw.slice(0, 10).split("-");
    return `${dd}.${mm}.${yyyy}`;
  }
  return raw;
}

function dateSlash(value: string | undefined): string {
  const raw = (value ?? "").trim();
  if (!raw) return "";
  if (ISO_DATE.test(raw)) {
    const [yyyy, mm, dd] = raw.slice(0, 10).split("-");
    return `${dd}/${mm}/${yyyy}`;
  }
  return raw;
}

/** "Jan 5, 2026" for an ISO date (the way the letters page writes dates); any other text as it is; nothing for nothing. */
function dateText(value: string | undefined): string {
  const text = (value ?? "").trim();
  if (!text) return "";
  return ISO_DATE.test(text)
    ? DATE_FORMAT.format(new Date(`${text.slice(0, 10)}T12:00:00Z`))
    : text;
}

function moneyText(amount: number | undefined, currency: string): string {
  if (amount === undefined || !Number.isFinite(amount)) return "";
  return formatMoney(toMinor(amount, exponentForCurrency(currency)), currency);
}

const text = (value: string | undefined): string => (value ?? "").trim();

/**
 * Every letter variable (`LETTER_VARIABLES`) mapped to its text, plus the `company.*` spellings of the organization's
 * details so a design written with either reads the same. A value that was not given is `""`, never a made-up one.
 * "Dear {{employee.first_name}}" falls back to "Sir/Madam" as the letters page does.
 */
export function resolveLetterVariables(
  values: LetterValues,
): Record<string, string> {
  const currency = text(values.currency);
  const name = text(values.employeeName);
  const org = {
    name: text(values.orgName),
    address: text(values.orgAddress),
    email: text(values.orgEmail),
    phone: text(values.orgPhone),
    tax_id: text(values.orgTaxId),
  };
  const custom = values.custom ?? [];
  return {
    "employee.name": name,
    "employee.first_name": name.split(/\s+/)[0] || "Sir/Madam",
    "employee.designation": text(values.designation),
    "employee.department": text(values.department),
    "employee.id": text(values.documentId),
    "employee.eid_expiry": dateText(values.eidExpiry),
    "employee.joining_date": dateText(values.joiningDate),
    "employee.exit_date": dateText(values.exitDate),
    "letter.date": dateText(values.letterDate),
    "letter.date_dot": dateDot(values.letterDate),
    "letter.date_slash": dateSlash(values.letterDate),
    "letter.subject": text(values.subject),
    "letter.signatory_name": text(values.signatoryName),
    "letter.signatory_title": text(values.signatoryTitle),
    "letter.reference": text(values.reference),
    "letter.details": text(values.details),
    "org.name": org.name,
    "org.address": org.address,
    "org.email": org.email,
    "org.phone": org.phone,
    "org.tax_id": org.tax_id,
    "company.name": org.name,
    "company.address": org.address,
    "company.email": org.email,
    "company.phone": org.phone,
    "company.tax_id": org.tax_id,
    "offer.role": text(values.offerRole),
    "offer.salary": moneyText(values.offerSalary, currency),
    "offer.start_date": dateText(values.offerStartDate),
    "offer.currency": currency,
    "promotion.new_role": text(values.promotionNewRole),
    "promotion.new_salary": moneyText(values.promotionNewSalary, currency),
    "salary.new_amount": moneyText(values.salaryNewAmount, currency),
    "salary.effective_date": dateText(values.salaryEffectiveDate),
    "undertaking.client_name": text(values.undertakingClientName),
    "undertaking.client_short_name": text(values.undertakingClientShortName),
    "undertaking.client_address": text(values.undertakingClientAddress),
    "undertaking.attn": text(values.undertakingAttn),
    "undertaking.po_box": text(values.undertakingPoBox),
    "undertaking.project": text(values.undertakingProject),
    "undertaking.project_site": text(values.undertakingProjectSite),
    "undertaking.details": text(values.details),
    "undertaking.hr_name": text(values.signatoryName),
    "undertaking.worker_count":
      values.undertakingWorkerCount !== undefined
        ? String(values.undertakingWorkerCount)
        : "",
    "custom.1": text(custom[0]),
    "custom.2": text(custom[1]),
    "custom.3": text(custom[2]),
  };
}

const VARIABLE = /\{\{\s*([\w.]+)\s*\}\}/g;

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** The text made safe to sit inside HTML. */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ESCAPES[char]!);
}

/** `{{key}}` in HTML replaced by the escaped value of the map; a key the map does not hold stays as written. */
export function fillLetterHtml(
  html: string,
  map: Readonly<Record<string, string>>,
): string {
  return html.replace(VARIABLE, (whole, key: string) =>
    Object.prototype.hasOwnProperty.call(map, key) ? escapeHtml(map[key]!) : whole,
  );
}

/** A letter body (rich-text HTML with `{{variables}}`) filled with the letter's values. Pure. */
export function renderLetterHtml(
  bodyHtml: string,
  values: LetterValues,
): string {
  return fillLetterHtml(bodyHtml, resolveLetterVariables(values));
}

/** Sample values for the canvas: made-up people and amounts, with the organization's own details where it has them. */
export function letterSampleValues(
  company: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const sample = resolveLetterVariables({
    employeeName: "Sample Employee",
    designation: "Sample role",
    department: "Sample department",
    documentId: "000000000000000",
    eidExpiry: "2027-06-30",
    joiningDate: "2024-01-15",
    exitDate: "2026-11-30",
    letterDate: "2026-11-30",
    subject: "Sample subject",
    signatoryName: "Sample Signatory",
    signatoryTitle: "Human Resources",
    reference: "LTR-2026-001",
    details: "Sample additional details",
    orgName: company["company.name"] || "Sample Company LLC",
    orgAddress: company["company.address"] || "Sample company address",
    orgEmail: company["company.email"] || "info@example.com",
    orgPhone: company["company.phone"] || "+000 000 0000",
    orgTaxId: company["company.tax_id"] || "000000000000000",
    currency: "AED",
    offerRole: "Sample role",
    offerSalary: 120000,
    offerStartDate: "2026-12-01",
    promotionNewRole: "Sample senior role",
    promotionNewSalary: 150000,
    salaryNewAmount: 150000,
    salaryEffectiveDate: "2026-12-01",
    undertakingClientName: "Sample Contractor LLC",
    undertakingClientShortName: "SCL",
    undertakingClientAddress: "Plot 42, Industrial Area\nDubai, UAE",
    undertakingAttn: "Mr. Project Manager",
    undertakingPoBox: "12345",
    undertakingProject: "Sample Project",
    undertakingProjectSite: "Sample Work Site",
    undertakingWorkerCount: 3,
    custom: ["Sample detail", "Sample detail", "Sample detail"],
  });
  // The company.* spellings are already part of the common sample context.
  for (const key of Object.keys(sample))
    if (key.startsWith("company.")) delete sample[key];
  return sample;
}
