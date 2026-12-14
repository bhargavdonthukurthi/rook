export type ImportFieldType = "string" | "number" | "integer" | "boolean";

export type ImportColumnSpec = {
  key: string;
  label: string;
  required?: boolean;
  aliases?: readonly string[];
  type?: ImportFieldType;
};

export type SpreadsheetImportConfig = {
  id: string;
  title: string;
  description: string;
  endpoint: string;
  templateFilename: string;
  templateSampleRows: readonly (readonly string[])[];
  columns: readonly ImportColumnSpec[];
  resourceKeys: readonly string[];
  nounPlural: string;
};

export const SUPPLIERS_IMPORT_CONFIG: SpreadsheetImportConfig = {
  id: "suppliers",
  title: "Import suppliers",
  description:
    "Upload a CSV or Excel workbook to create or update vendor profiles, tax compliance details, and payout bank accounts.",
  endpoint: "suppliers/import",
  templateFilename: "suppliers-import-template.csv",
  nounPlural: "suppliers",
  resourceKeys: ["suppliers", "reports"],
  columns: [
    { key: "name", label: "Supplier name", required: true, aliases: ["supplier", "vendor", "vendor name", "company"] },
    { key: "vendor_code", label: "Vendor code", aliases: ["code", "supplier code"] },
    { key: "category", label: "Category", aliases: ["type", "trade"] },
    { key: "primary_contact_name", label: "Primary contact", aliases: ["contact", "contact name"] },
    { key: "primary_contact_role", label: "Contact title", aliases: ["title", "role"] },
    { key: "phone", label: "Phone", aliases: ["mobile", "tel"] },
    { key: "email", label: "Email", aliases: ["e-mail"] },
    { key: "remittance_email", label: "Remittance email", aliases: ["accounts email", "billing email"] },
    { key: "tax_id", label: "Tax ID / TRN / GSTIN", aliases: ["trn", "gstin", "vat", "tax"] },
    { key: "tax_treatment", label: "Tax treatment" },
    { key: "trade_license_no", label: "Trade license #", aliases: ["license", "cr number"] },
    { key: "trade_license_expiry", label: "License expiry (YYYY-MM-DD)", aliases: ["expiry"] },
    { key: "payment_terms_days", label: "Payment terms (days)", type: "integer", aliases: ["terms", "days"] },
    { key: "preferred_payment_method", label: "Preferred method", aliases: ["payment method"] },
    { key: "beneficiary_name", label: "Beneficiary name", aliases: ["account holder"] },
    { key: "bank_name", label: "Bank name", aliases: ["bank"] },
    { key: "account_number", label: "Account number", aliases: ["account", "acct"] },
    { key: "iban", label: "IBAN" },
    { key: "swift_bic", label: "SWIFT / BIC", aliases: ["swift", "bic"] },
    { key: "ifsc_code", label: "IFSC / Routing code", aliases: ["ifsc", "routing"] },
    { key: "upi_id", label: "UPI ID", aliases: ["upi"] },
    { key: "address", label: "Address" },
    { key: "notes", label: "Notes" },
  ],
  templateSampleRows: [
    [
      "Emirates Rebar Steel LLC",
      "VND-101",
      "Materials & Stock",
      "Tariq Al-Mansoor",
      "Sales Director",
      "+971501234567",
      "orders@emiratesrebar.example",
      "ap@emiratesrebar.example",
      "100234567800003",
      "registered",
      "CN-448821",
      "2027-06-30",
      "30",
      "bank",
      "Emirates Rebar Steel LLC",
      "Emirates NBD",
      "1014455667788",
      "AE070260001014455667788",
      "EBILAEAD",
      "",
      "",
      "Jebel Ali Industrial Area, Dubai",
      "Preferred steel vendor",
    ],
  ],
};

export const CLIENTS_IMPORT_CONFIG: SpreadsheetImportConfig = {
  id: "clients",
  title: "Import clients",
  description:
    "Upload a CSV or Excel file to create or update client directory profiles, contacts, and tax identifiers.",
  endpoint: "clients/import",
  templateFilename: "clients-import-template.csv",
  nounPlural: "clients",
  resourceKeys: ["clients"],
  columns: [
    { key: "name", label: "Client name", required: true, aliases: ["client", "company", "customer"] },
    { key: "display_name", label: "Display name", aliases: ["short name", "trading name"] },
    { key: "contact_name", label: "Primary contact", aliases: ["contact", "attention"] },
    { key: "email", label: "Email" },
    { key: "phone", label: "Phone", aliases: ["mobile"] },
    { key: "tax_id", label: "Tax ID / TRN / GSTIN", aliases: ["trn", "gstin", "vat", "tax"] },
    { key: "industry", label: "Industry", aliases: ["sector"] },
    { key: "website", label: "Website", aliases: ["url"] },
    { key: "status", label: "Status" },
    { key: "address", label: "Address" },
    { key: "notes", label: "Notes" },
  ],
  templateSampleRows: [
    [
      "Al Noor Contracting Co.",
      "Al Noor",
      "Fatima Hassan",
      "finance@alnoor.example",
      "+971509876543",
      "100445566700003",
      "Construction",
      "https://alnoor.example",
      "Active",
      "Business Bay, Dubai",
      "Main civil contractor",
    ],
  ],
};

export const EMPLOYEES_IMPORT_CONFIG: SpreadsheetImportConfig = {
  id: "employees",
  title: "Import workforce",
  description:
    "Upload a CSV or Excel roster to onboard employees or contractors with salaries and bank payout details.",
  endpoint: "employees/import",
  templateFilename: "employees-import-template.csv",
  nounPlural: "workers",
  resourceKeys: ["employees"],
  columns: [
    { key: "name", label: "Full name", required: true, aliases: ["employee", "employee name", "worker"] },
    { key: "employee_code", label: "Employee code", aliases: ["code", "id", "badge"] },
    { key: "worker_type", label: "Worker type (employee/contractor)", aliases: ["type"] },
    { key: "role", label: "Role / Designation", aliases: ["designation", "title", "job title"] },
    { key: "department", label: "Department", aliases: ["dept"] },
    { key: "email", label: "Work email", aliases: ["e-mail"] },
    { key: "phone", label: "Phone", aliases: ["mobile"] },
    { key: "joining_date", label: "Joining date (YYYY-MM-DD)", aliases: ["hire date", "start date"] },
    { key: "salary", label: "Monthly salary", type: "number", aliases: ["base salary", "pay"] },
    { key: "nationality", label: "Nationality" },
    { key: "national_id", label: "National ID / Emirates ID", aliases: ["emirates id", "aadhaar", "pan"] },
    { key: "passport_number", label: "Passport #", aliases: ["passport"] },
    { key: "bank_name", label: "Bank name", aliases: ["bank"] },
    { key: "account_number", label: "Account number", aliases: ["account"] },
    { key: "iban", label: "IBAN" },
    { key: "ifsc_code", label: "IFSC / Routing code", aliases: ["ifsc", "routing"] },
    { key: "upi_id", label: "UPI ID", aliases: ["upi"] },
  ],
  templateSampleRows: [
    [
      "Arjun Nair",
      "EMP-042",
      "employee",
      "Site Foreman",
      "Operations",
      "arjun@company.example",
      "+971521112233",
      "2026-01-15",
      "8500",
      "India",
      "784-1990-1234567-1",
      "Z4421987",
      "ADCB",
      "001122334455",
      "AE1200300001122334455",
      "",
      "",
    ],
  ],
};

export const TIMESHEETS_IMPORT_CONFIG: SpreadsheetImportConfig = {
  id: "timesheets",
  title: "Import timesheets",
  description:
    "Upload daily work logs matched by Employee Code (or Name) and optional Project. Overtime splits and rate rules apply automatically.",
  endpoint: "timesheets/import",
  templateFilename: "timesheets-import-template.csv",
  nounPlural: "timesheet entries",
  resourceKeys: ["timesheets", "reports"],
  columns: [
    { key: "employee_code", label: "Employee code", aliases: ["code", "emp code"] },
    { key: "employee_name", label: "Employee name", aliases: ["employee", "worker", "name"] },
    { key: "work_date", label: "Work date (YYYY-MM-DD)", required: true, aliases: ["date"] },
    { key: "project", label: "Project name", aliases: ["project name"] },
    { key: "total_hours", label: "Total hours", required: true, type: "number", aliases: ["hours"] },
    { key: "regular_hours", label: "Regular hours", type: "number" },
    { key: "overtime_hours", label: "Overtime hours", type: "number", aliases: ["ot"] },
    { key: "is_billable", label: "Billable (Yes/No)", type: "boolean", aliases: ["billable"] },
    { key: "location", label: "Site / Location", aliases: ["site"] },
    { key: "notes", label: "Notes", aliases: ["note", "remarks"] },
  ],
  templateSampleRows: [
    ["EMP-042", "Arjun Nair", "2026-12-01", "Marina Tower", "9.5", "", "", "Yes", "Dubai Marina", "Concrete pour"],
  ],
};
