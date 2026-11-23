// Generated from frontend/openapi.snapshot.json by scripts/generate-api.mjs. Do not edit.
export type AccountAdjustmentPayload = {
  entry_date: string;
  direction: "DEBIT" | "CREDIT";
  amount_minor: number;
  note: string;
};
export type AccountOpeningPayload = {
  entry_date: string;
  amount_minor: number;
  due_date?: string | null;
  note?: string;
};
export type AccountPaymentPayload = {
  entry_date: string;
  amount_minor: number;
  method: "cash" | "upi" | "card" | "bank";
  note?: string;
  reference_no?: string | null;
};
export type AccountRefundPayload = {
  entry_date: string;
  amount_minor: number;
  method: "cash" | "upi" | "card" | "bank";
  note?: string;
  related_entry_id?: number | null;
};
export type AccountReturnPayload = {
  entry_date: string;
  lines?: AccountSaleLine[] | null;
  amount_minor?: number | null;
  tax_rate?: number | null;
  note?: string;
  refund_now?: boolean;
  refund_method?: "cash" | "upi" | "card" | "bank" | null;
};
export type AccountSaleLine = {
  description: string;
  quantity: number | string;
  unit_price_minor: number;
  item_id?: number | null;
  tax_rate?: number | null;
};
export type AccountSalePayload = {
  entry_date: string;
  lines?: AccountSaleLine[] | null;
  amount_minor?: number | null;
  tax_rate?: number | null;
  due_date?: string | null;
  note?: string;
  reference_no?: string | null;
  paid_now_minor?: number | null;
  method?: "cash" | "upi" | "card" | "bank" | null;
  override_credit_limit?: boolean;
};
export type AccountVoidPayload = { reason: string };
export type AdvanceDisbursePayload = {
  disbursed_date?: string | null;
  payment_reference?: string;
  notes?: string;
};
export type AdvancePayload = {
  meta_json?: Record<string, unknown>;
  advance_number?: string | null;
  advance_type?:
    "SALARY" | "SITE" | "SITE_DISBURSEMENT" | "EMERGENCY" | "TRAVEL" | "OTHER";
  amount_minor: number;
  disbursed_date?: string | null;
  status?: "REQUESTED" | "APPROVED" | "DISBURSED" | "REPAID" | "CANCELLED";
  recovery_method?: "NEXT_PAYROLL" | "INSTALLMENTS" | "DIRECT";
  notes?: string;
  employee_id?: number | null;
  currency?: string | null;
  request_date?: string | null;
  needed_by_date?: string | null;
  installments_count?: number | null;
  purpose?: string | null;
};
export type AdvanceRepayPayload = {
  amount_minor: number;
  repayment_date?: string | null;
  repaid_date?: string | null;
  payment_reference?: string;
  notes?: string;
};
export type ApiKeyPayload = {
  name: string;
  scopes: string[];
  expires_in_days?: number | null;
};
export type ApplyPresetPayload = {
  business_type:
    "subcontractor" | "agency" | "professional" | "retail" | "custom";
  enabled_modules?: string[] | null;
  dry_run?: boolean;
};
export type Body_update_letter = { metadata: string; file?: string | null };
export type Body_upload_attachment = { file: string };
export type Body_upload_branding_asset = { file: string };
export type Body_upload_document_pdf = { file: string };
export type Body_upload_letter = { metadata: string; file: string };
export type ChangeOrderPayload = {
  meta_json?: Record<string, unknown>;
  change_order_number: string;
  title: string;
  description?: string;
  amount_minor?: number;
  time_extension_days?: number;
  status?: "DRAFT" | "SUBMITTED" | "APPROVED" | "REJECTED" | "CANCELLED";
  requested_date?: string | null;
  effective_date?: string | null;
};
export type ChangeOrderStatusPayload = {
  status: "DRAFT" | "SUBMITTED" | "APPROVED" | "REJECTED" | "CANCELLED";
};
export type ClientPayload = {
  meta_json?: Record<string, unknown>;
  name: string;
  contact_name?: string;
  email?: string;
  phone?: string;
  address?: string;
  industry?: string;
  website?: string;
  notes?: string;
  status?: string;
  tax_id?: string;
};
export type ClientTemplateDefaultPayload = {
  kind: "quote" | "invoice" | "letter";
  template_id: string | null;
};
export type CompensationComponentPayload = {
  meta_json?: Record<string, unknown>;
  component_type?: "EARNING" | "DEDUCTION" | "REIMBURSEMENT" | "BENEFIT";
  name: string;
  amount?: number;
  amount_minor?: number | null;
  percentage?: number;
  frequency?: "RECURRING" | "ONE_TIME";
  is_taxable?: boolean;
};
export type CompensationPayload = {
  meta_json?: Record<string, unknown>;
  pay_type?:
    | "monthly_salary"
    | "monthly_with_lop"
    | "monthly_timesheet_hours"
    | "monthly_hourly_prorated"
    | "hourly"
    | "daily"
    | "shift"
    | "piece_rate"
    | "project_fixed"
    | "commission"
    | "hybrid"
    | "annual_salary"
    | "MONTHLY_SALARY"
    | "MONTHLY_WITH_LOP"
    | "HOURLY"
    | "DAILY"
    | "SHIFT"
    | "PIECE_RATE"
    | "PROJECT_FIXED"
    | "COMMISSION"
    | "HYBRID"
    | "ANNUAL_SALARY";
  rate?: number;
  rate_minor?: number | null;
  currency?: string;
  overtime_rate?: number;
  overtime_rate_minor?: number | null;
  overtime_multiplier?: number;
  standard_hours_per_day?: number;
  standard_hours_per_week?: number;
  pay_group_id?: number | null;
  status?: string;
  effective_from: string;
  effective_to?: string | null;
  notes?: string;
  components?: CompensationComponentPayload[];
};
export type ContractItemPayload = {
  item_number?: string;
  description: string;
  item_type?: "FIXED" | "TIME_MATERIAL" | "UNIT" | "MILESTONE" | "SOV";
  unit_of_measure?: string;
  quantity?: number;
  unit_rate_minor?: number;
  total_amount_minor?: number | null;
  progress_percent?: number;
  retention_applicable?: boolean;
  status?: "PENDING" | "IN_PROGRESS" | "COMPLETED" | "BILLED";
  sort_order?: number;
};
export type ContractPayload = {
  meta_json?: Record<string, unknown>;
  project_id: number;
  client_id?: number | null;
  contract_number: string;
  title: string;
  contract_type?: "CLIENT" | "SUBCONTRACTOR";
  billing_model?:
    | "FIXED_PRICE"
    | "TIME_AND_MATERIALS"
    | "UNIT_PRICE"
    | "MILESTONE"
    | "PROGRESS_SOV"
    | "HYBRID";
  original_value_minor?: number;
  currency?: string;
  retention_percent?: number;
  status?: "DRAFT" | "ACTIVE" | "COMPLETED" | "TERMINATED" | "SUSPENDED";
  start_date: string;
  end_date?: string | null;
  payment_terms?: string;
  billing_frequency?: string;
  notes?: string;
};
export type CountedPayload = {
  cash?: number | null;
  upi?: number | null;
  card?: number | null;
  bank?: number | null;
};
export type CreditTermsPayload = {
  credit_days?: number | null;
  credit_limit_minor?: number | null;
};
export type CustomTablePayload = {
  headers: string[];
  rows: string[][];
  amount_column_index?: number | null;
  quantity_column_index?: number | null;
  rate_column_index?: number | null;
  column_widths?: number[] | null;
  row_heights?: number[] | null;
  label?: string | null;
  show_subtotal?: boolean;
  show_total?: boolean;
  boxed_total?: boolean;
  font_size?: number | null;
  cell_padding?: number | null;
  orientation?: string | null;
  center_merged_cells?: boolean;
};
export type CustomerImportPayload = {
  rows: {
    name: string;
    phone?: string | null;
    email?: string | null;
    address?: string | null;
    opening_balance_minor?: number | null;
    opening_date?: string | null;
    due_date?: string | null;
    credit_days?: number | null;
    credit_limit_minor?: number | null;
  }[];
  dry_run?: boolean;
  duplicates?: "skip" | "update";
};
export type CustomerPriceListPayload = { price_list_id: number | null };
export type DayClosePayload = {
  date: string;
  counted: CountedPayload;
  note?: string;
};
export type DayReopenPayload = { reason: string };
export type DocumentPayload = {
  meta_json?: Record<string, unknown>;
  client_id?: number | null;
  project_id?: number | null;
  kind: "quote" | "invoice";
  reference?: string;
  recipient?: string;
  client_email?: string;
  client_address?: string;
  status?:
    | "draft"
    | "open"
    | "pending_approval"
    | "approved"
    | "overdue"
    | "partially_paid"
    | "paid"
    | "paid_retention"
    | "void"
    | "rejected";
  issue_date: string;
  due_date?: string | null;
  notes?: string;
  tax_percent?: number;
  items?: LineItemPayload[];
  custom_table?: CustomTablePayload | null;
  additional_tables?: CustomTablePayload[] | null;
  project?: string;
  payment_terms?: string;
  bank_details?: string;
  pdf_layout?: string;
  retention_percent?: number;
  retention_release_date?: string | null;
  retention_status?: string;
  discount_value?: number;
  discount_is_percent?: boolean;
  shipping_charges?: number;
  adjustment?: number;
  round_off?: number;
  expected_updated_at?: string | null;
  currency?: string | null;
};
export type DocumentTemplateCreatePayload = {
  id?: string | null;
  kind: "quote" | "invoice" | "letter";
  name: string;
  schema: Record<string, unknown>;
  pdf_layout?: string | null;
  category?: string | null;
  is_default?: boolean;
};
export type DocumentTemplateDefaultPayload = {
  template_id: string | null;
  category?: string | null;
};
export type DocumentTemplateRestorePayload = { version: number };
export type DocumentTemplateUpdatePayload = {
  version: number;
  name?: string | null;
  schema?: Record<string, unknown> | null;
  pdf_layout?: string | null;
  category?: string | null;
};
export type EmployeeDocumentPayload = {
  meta_json?: Record<string, unknown>;
  document_type: string;
  title: string;
  document_number?: string;
  issue_date?: string | null;
  expiry_date?: string | null;
  status?: string;
  file_url?: string;
  attachment_id?: number | null;
  notes?: string;
};
export type EmployeeLeavePayload = {
  meta_json?: Record<string, unknown>;
  leave_type?: "UNPAID" | "PAID" | "SICK" | "ANNUAL" | "CASUAL";
  start_date: string;
  end_date: string;
  days_count?: number;
  hours_count?: number;
  status?: "DRAFT" | "REQUESTED" | "APPROVED" | "REJECTED";
  reason?: string;
};
export type EmployeePayload = {
  meta_json?: Record<string, unknown>;
  name?: string;
  first_name?: string;
  last_name?: string;
  middle_name?: string;
  preferred_name?: string;
  email?: string;
  personal_email?: string;
  phone?: string;
  alternate_phone?: string;
  role?: string;
  department?: string;
  salary?: number;
  joining_date?: string;
  probation_end_date?: string | null;
  notice_start_date?: string | null;
  leaving_date?: string | null;
  status?: string;
  nationality?: string;
  national_id?: string;
  passport_number?: string;
  date_of_birth?: string | null;
  passport_expiry?: string | null;
  worker_type?: "employee" | "contractor" | "subcontractor";
  contractor_type?: string;
  employee_code?: string;
  employment_type?:
    "FULL_TIME" | "PART_TIME" | "CONTRACT" | "TEMPORARY" | "HOURLY";
  manager_id?: number | null;
  work_location?: string;
  address?: string;
  termination_reason?: string;
  compensation?: CompensationPayload | null;
};
export type EmployeeTerminatePayload = {
  meta_json?: Record<string, unknown>;
  leaving_date: string;
  termination_reason?: string;
  reassign_reports_to_manager_id?: number | null;
  notes?: string;
};
export type ExpensePayload = {
  meta_json?: Record<string, unknown>;
  type?: string;
  description?: string;
  amount?: number;
  date_logged: string;
};
export type FirebaseExchangeRequest = { id_token: string };
export type GenerateContractInvoicePayload = {
  contract_id: number;
  issue_date?: string | null;
  due_date?: string | null;
  timesheet_ids?: number[];
  milestone_ids?: number[];
  contract_item_ids?: number[];
  item_progress_percentages?: Record<string, number>;
  notes?: string;
  apply_retention?: boolean;
};
export type GoodsReceiptPayload = {
  client_id: number;
  description: string;
  quantity_milli: number;
  unit?: string;
  entry_date?: string | null;
  ticket_ref?: string;
  note?: string;
};
export type GoodsReleasePayload = {
  quantity_milli: number;
  entry_date?: string | null;
  note?: string;
};
export type GoodsUpdatePayload = {
  description?: string | null;
  unit?: string | null;
  ticket_ref?: string | null;
  note?: string | null;
};
export type HTTPValidationError = { detail?: ValidationError[] };
export type ItemImportPayload = {
  rows: ItemImportRow[];
  dry_run?: boolean;
  on_duplicate?: "update" | "skip";
};
export type ItemImportRow = {
  meta_json?: Record<string, unknown>;
  name: string;
  sku?: string | null;
  barcode?: string | null;
  unit?: string;
  category?: string;
  price_minor: number;
  cost_price_minor?: number | null;
  tax_rate?: number | null;
  track_stock?: boolean;
  reorder_level_milli?: number | null;
  opening_stock?: number | string | null;
};
export type ItemPayload = {
  meta_json?: Record<string, unknown>;
  name: string;
  sku?: string | null;
  barcode?: string | null;
  unit?: string;
  category?: string;
  price_minor: number;
  cost_price_minor?: number | null;
  tax_rate?: number | null;
  track_stock?: boolean;
  reorder_level_milli?: number | null;
};
export type LineItemPayload = {
  description?: string;
  quantity?: number;
  unit_price?: number;
  type?: "standard" | "flatFee" | "descriptionOnly";
  item_id?: number | null;
};
export type LoanDisbursePayload = {
  disbursed_date?: string | null;
  start_deduction_date?: string | null;
  payment_reference?: string;
  notes?: string;
};
export type LoanPayload = {
  meta_json?: Record<string, unknown>;
  loan_number?: string | null;
  principal_minor: number;
  principal_amount_minor?: number | null;
  interest_rate?: number;
  interest_rate_percent?: number | null;
  term_months?: number;
  monthly_installment_minor?: number | null;
  disbursed_date?: string | null;
  status?:
    | "REQUESTED"
    | "APPROVED"
    | "ACTIVE"
    | "PAID_OFF"
    | "DEFAULTED"
    | "CANCELLED";
  notes?: string;
  employee_id?: number | null;
  loan_type?: string | null;
  currency?: string | null;
  request_date?: string | null;
  start_deduction_date?: string | null;
  purpose?: string | null;
};
export type LoanRepayPayload = {
  amount_minor: number;
  repayment_date?: string | null;
  repaid_date?: string | null;
  payment_reference?: string;
  notes?: string;
};
export type LoginRequest = { email: string; password: string };
export type LogoutRequest = { session_id: string };
export type MemberPayload = {
  display_name: string;
  email: string;
  password?: string;
  role?: "owner" | "admin" | "member" | "cashier" | "viewer";
  create_hr_employee?: boolean;
  department?: string;
  employee_role?: string;
  salary?: number;
};
export type MilestonePayload = {
  meta_json?: Record<string, unknown>;
  title?: string;
  billing_percentage?: number;
  amount?: number;
  status?: string;
  invoice_id?: number | null;
};
export type ModuleUpdatePayload = { enabled_modules: string[] };
export type OrganizationPayload = {
  meta_json?: Record<string, unknown>;
  name: string;
  business_type?:
    "subcontractor" | "agency" | "professional" | "retail" | "custom";
  enabled_modules?: string[] | null;
  timezone?: string | null;
  tagline?: string;
  industry?: string;
  address?: string;
  phone?: string;
  email?: string;
  website?: string;
  tax_id?: string;
  registration_number?: string;
  founded_year?: string;
  company_size?: string;
  logo_url?: string;
  stamp_url?: string;
  signature_url?: string;
  bank_details?: string;
  currency?: string;
  letterhead_url?: string;
  name_arabic?: string;
  brand_color?: string;
  default_pdf_template?:
    | "letterhead"
    | "modern"
    | "classic_corporate"
    | "construction_subcontractor"
    | "creative_studio"
    | "compact_clean";
  quote_number_prefix?: string;
  invoice_number_prefix?: string;
  next_quote_number?: number;
  next_invoice_number?: number;
  default_payment_terms?: string;
  default_due_days?: number;
  fiscal_year_start_month?: number;
  account_sales_tax_enabled?: boolean | null;
  account_sales_prices_include_tax?: boolean | null;
  account_sales_tax_rate?: number | null;
  account_sales_tax_label?: string | null;
  credit_limit_policy?: string | null;
  account_sale_prefix?: string | null;
  account_receipt_prefix?: string | null;
  account_return_prefix?: string | null;
};
export type PayGroupPayload = {
  meta_json?: Record<string, unknown>;
  name: string;
  frequency?: "WEEKLY" | "BIWEEKLY" | "SEMI_MONTHLY" | "MONTHLY";
  standard_hours_per_day?: number;
  standard_hours_per_week?: number;
  description?: string;
};
export type PayRateRulePayload = {
  meta_json?: Record<string, unknown>;
  rule_type?: "WORKER_PROJECT" | "WORKER_SITE" | "TRADE_ROLE" | "ORG_DEFAULT";
  employee_id?: number | null;
  project_id?: number | null;
  location?: string;
  role?: string;
  rate?: number;
  rate_minor?: number | null;
  overtime_rate?: number;
  overtime_rate_minor?: number | null;
  currency?: string;
  effective_from: string;
  effective_to?: string | null;
  notes?: string;
};
export type PaymentApplicationLineItemPayload = {
  contract_item_id?: number | null;
  item_number?: string;
  description: string;
  quantity?: number | string;
  unit_of_measure?: string;
  unit_price_minor: number;
  total_amount_minor: number;
  previous_progress_percent?: number;
  current_progress_percent?: number;
  overall_progress_percent?: number;
  previous_amount_minor?: number;
  current_amount_minor?: number;
  cumulative_amount_minor?: number;
};
export type PaymentApplicationPayload = {
  meta_json?: Record<string, unknown>;
  project_id: number;
  contract_id?: number | null;
  application_number: number;
  reference: string;
  issue_date: string;
  subject?: string;
  attention?: string;
  client_name: string;
  client_address?: string;
  project_name: string;
  retention_percent?: number;
  tax_percent?: number;
  currency?: string;
  status?: "draft" | "submitted" | "certified" | "invoiced" | "void";
  lines?: PaymentApplicationLineItemPayload[];
  payment_terms?: string;
  bank_details?: string;
};
export type PaymentApplicationStatusPayload = { status: string };
export type PaymentPayload = {
  meta_json?: Record<string, unknown>;
  amount: number;
  payment_date: string;
  method?: string;
  notes?: string;
};
export type PayrollCapabilities = { employee_scope?: boolean };
export type PayrollPayPayload = {
  payment_reference?: string;
  paid_date?: string | null;
  notes?: string;
};
export type PayrollRunCalculatePayload = {
  override_entry_ids?: number[];
  override_reason?: string;
};
export type PayrollRunPayload = {
  meta_json?: Record<string, unknown>;
  run_number?: string | null;
  title: string;
  period_start: string;
  period_end: string;
  pay_date: string;
  currency?: string;
  notes?: string;
  employee_ids?: number[] | null;
};
export type PayslipLineItem = {
  category: "EARNING" | "DEDUCTION" | "REIMBURSEMENT";
  name: string;
  amount_minor: number;
  unit?: string;
  quantity?: number;
  base_rate_minor?: number;
  multiplier?: number;
  effective_rate_minor?: number;
  rate_source?: string;
  rule_used?: string;
  source_type?: string;
  source_ids?: number[];
  work_dates?: string[];
  reference_type?: string | null;
  reference_id?: number | null;
};
export type PayslipUpdatePayload = {
  meta_json?: Record<string, unknown>;
  notes?: string;
  adjustments?: PayslipLineItem[] | null;
};
export type PriceListItemsPayload = {
  rows: {
    item_id?: number | null;
    sku?: string | null;
    price_minor: number | null;
  }[];
  dry_run?: boolean;
};
export type PriceListPayload = {
  meta_json?: Record<string, unknown>;
  name: string;
  description?: string;
};
export type ProjectPayload = {
  meta_json?: Record<string, unknown>;
  client_id?: number | null;
  name: string;
  tagline?: string;
  contract_value?: number;
  status?: string;
  start_date: string;
  end_date?: string | null;
};
export type RefreshRequest = { session_id: string; refresh_token: string };
export type ReimbursementPayPayload = {
  payment_method?: "PAYROLL" | "DIRECT";
  paid_date?: string | null;
  payment_reference?: string;
  notes?: string;
};
export type ReimbursementPayload = {
  meta_json?: Record<string, unknown>;
  claim_number?: string | null;
  expense_date: string;
  category?:
    | "TRAVEL"
    | "FUEL"
    | "MEALS"
    | "MATERIALS"
    | "SUPPLIES"
    | "ACCOMMODATION"
    | "PHONE"
    | "OTHER"
    | "LODGING"
    | "TOOLS_MATERIALS"
    | "CLIENT_ENTERTAINMENT"
    | "MEDICAL";
  amount_minor: number;
  description?: string;
  receipt_url?: string;
  project_id?: number | null;
  contract_id?: number | null;
  is_billable?: boolean;
  employee_id?: number | null;
  title?: string | null;
  currency?: string | null;
  notes?: string;
};
export type ReimbursementRejectPayload = { reason: string };
export type ResetPasswordPayload = { password?: string };
export type StatusPayload = {
  status:
    | "draft"
    | "open"
    | "pending_approval"
    | "approved"
    | "overdue"
    | "partially_paid"
    | "paid"
    | "paid_retention"
    | "void"
    | "rejected";
};
export type StockMovementPayload = {
  item_id: number;
  quantity_milli: number;
  reason: "opening" | "purchase" | "adjustment" | "return";
  unit_cost_minor?: number | null;
  note?: string;
  movement_date?: string | null;
};
export type TaxRatePayload = {
  name: string;
  percent: number;
  is_default?: boolean;
};
export type TimesheetPayload = {
  meta_json?: Record<string, unknown>;
  id?: number | null;
  employee_id: number;
  project_id?: number | null;
  contract_id?: number | null;
  work_date: string;
  start_time?: string | null;
  end_time?: string | null;
  break_minutes?: number;
  total_hours?: number;
  regular_hours?: number | null;
  overtime_hours?: number | null;
  is_billable?: boolean;
  billing_category?: string;
  billing_rate_minor?: number | null;
  billing_overtime_rate_minor?: number | null;
  cost_rate_minor?: number | null;
  cost_overtime_rate_minor?: number | null;
  cost_pay_type?: string | null;
  notes?: string;
  location?: string;
  status?: string | null;
};
export type TimesheetStatusPayload = {
  timesheet_ids: number[];
  status:
    "DRAFT" | "SUBMITTED" | "APPROVED" | "RETURNED" | "REJECTED" | "LOCKED";
  rejection_reason?: string;
};
export type UpdateMemberRolePayload = {
  role: "owner" | "admin" | "member" | "cashier" | "viewer";
};
export type ValidationError = {
  loc: (string | number)[];
  msg: string;
  type: string;
  input?: unknown;
  ctx?: Record<string, unknown>;
};
