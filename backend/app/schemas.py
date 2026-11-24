from __future__ import annotations

import json
import re
from typing import Annotated, Any, Literal

from pydantic import AliasChoices, BaseModel, ConfigDict, Field, StrictInt, field_validator, model_validator

from .payroll_scope import canonicalize_employee_ids


class APIModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


META_JSON_MAX_BYTES = 16 * 1024  # size cap only -- shape stays open-ended by design


class MetaJsonMixin(APIModel):
    meta_json: dict[str, Any] = Field(default_factory=dict)

    @field_validator("meta_json")
    @classmethod
    def _cap_meta_json_size(cls, value: dict[str, Any]) -> dict[str, Any]:
        size = len(json.dumps(value, separators=(",", ":")).encode("utf-8"))
        if size > META_JSON_MAX_BYTES:
            raise ValueError(f"meta_json must be at most {META_JSON_MAX_BYTES} bytes when serialized (got {size})")
        return value


class LoginRequest(APIModel):
    email: str = Field(min_length=1, max_length=200)
    password: str = Field(min_length=1, max_length=1024)


class RefreshRequest(APIModel):
    session_id: str
    refresh_token: str


class LogoutRequest(APIModel):
    session_id: str


class FirebaseExchangeRequest(APIModel):
    id_token: str


DocumentStatusValue = Literal[
    "draft", "open", "pending_approval", "approved", "overdue", "partially_paid", "paid", "paid_retention", "void", "rejected"]
BusinessType = Literal["subcontractor", "agency", "professional", "retail", "custom"]


class OrganizationPayload(MetaJsonMixin):
    name: str = Field(min_length=1, max_length=255)
    business_type: BusinessType = "custom"
    enabled_modules: list[str] | None = None
    # IANA zone name (e.g. "Asia/Kolkata"); the retail "today" is the organization's local day. Omitted: a new organization is UTC and
    # an update keeps the stored zone. Validated against the tz database by the route's domain function (422 with a plain message).
    timezone: str | None = Field(default=None, max_length=64)

    @field_validator("business_type", mode="before")
    @classmethod
    def _normalize_business_type(cls, value: Any) -> Any:
        if isinstance(value, str) and value.lower() in ("general", "none", ""):
            return "custom"
        return value

    tagline: str = ""
    industry: str = ""
    address: str = ""
    phone: str = ""
    email: str = ""
    website: str = ""
    tax_id: str = ""
    registration_number: str = ""
    founded_year: str = ""
    company_size: str = ""
    logo_url: str = ""
    stamp_url: str = ""
    signature_url: str = ""
    bank_details: str = ""
    currency: str = "₹"
    # Branding (added for multi-tenant PDF templates)
    letterhead_url: str = ""
    name_arabic: str = ""
    brand_color: str = "0F3284"
    default_pdf_template: Literal["letterhead", "modern", "classic_corporate", "construction_subcontractor", "creative_studio", "compact_clean"] = "letterhead"
    # General preferences
    quote_number_prefix: str = "Q-"
    invoice_number_prefix: str = "INV-"
    next_quote_number: int = Field(default=1, ge=1)
    next_invoice_number: int = Field(default=1, ge=1)
    default_payment_terms: str = ""
    default_due_days: int = Field(default=15, ge=0)
    fiscal_year_start_month: int = Field(default=1, ge=1, le=12)
    # Optional sales tax on customer-account sales (docs/retail-api-contract.md, "Sales tax"). A field that is not sent leaves the stored
    # value alone; ranges and the label length are checked in app/sale_tax.py, which answers with a plain-string 422.
    account_sales_tax_enabled: bool | None = None
    account_sales_prices_include_tax: bool | None = None
    account_sales_tax_rate: float | None = None      # percent; an explicit null clears it (the organization's default tax rate is used)
    account_sales_tax_label: str | None = None
    # Customer credit limit policy (off | warn | block) and bill number prefixes (docs/retail-api-contract.md, "Credit terms and limits",
    # "Bill numbers"). Not sent = unchanged; the values are checked in app/credit_terms.py, which answers with a plain-string 422.
    credit_limit_policy: str | None = None
    account_sale_prefix: str | None = None
    account_receipt_prefix: str | None = None
    account_return_prefix: str | None = None


class TaxRatePayload(APIModel):
    name: str = Field(min_length=1, max_length=100)
    percent: float = Field(ge=0, le=100)
    is_default: bool = False


WorkerType = Literal["employee", "contractor", "subcontractor"]
EmploymentType = Literal["FULL_TIME", "PART_TIME", "CONTRACT", "TEMPORARY", "HOURLY"]
PayType = Literal[
    "monthly_salary", "monthly_with_lop", "monthly_timesheet_hours", "monthly_hourly_prorated", "hourly", "daily", "shift",
    "piece_rate", "project_fixed", "commission", "hybrid", "annual_salary",
    "MONTHLY_SALARY", "MONTHLY_WITH_LOP", "HOURLY", "DAILY", "SHIFT",
    "PIECE_RATE", "PROJECT_FIXED", "COMMISSION", "HYBRID", "ANNUAL_SALARY",
]
ComponentType = Literal["EARNING", "DEDUCTION", "REIMBURSEMENT", "BENEFIT"]
ComponentFrequency = Literal["RECURRING", "ONE_TIME"]

PayGroupFrequency = Literal["WEEKLY", "BIWEEKLY", "SEMI_MONTHLY", "MONTHLY"]
PayRateRuleType = Literal["WORKER_PROJECT", "WORKER_SITE", "TRADE_ROLE", "ORG_DEFAULT"]
LeaveType = Literal["UNPAID", "PAID", "SICK", "ANNUAL", "CASUAL"]
LeaveStatus = Literal["DRAFT", "REQUESTED", "APPROVED", "REJECTED"]


class PayGroupPayload(MetaJsonMixin):
    name: str = Field(min_length=1, max_length=120)
    frequency: PayGroupFrequency = "MONTHLY"
    standard_hours_per_day: float = Field(default=8.0, ge=1.0, le=24.0)
    standard_hours_per_week: float = Field(default=40.0, ge=1.0, le=168.0)
    description: str = ""


class PayRateRulePayload(MetaJsonMixin):
    rule_type: PayRateRuleType = "WORKER_PROJECT"
    employee_id: int | None = None
    project_id: int | None = None
    location: str = ""
    role: str = ""
    rate: float = 0
    rate_minor: int | None = None
    overtime_rate: float = 0
    overtime_rate_minor: int | None = None
    currency: str = ""
    effective_from: str = Field(min_length=10, max_length=10)
    effective_to: str | None = None
    notes: str = ""


class EmployeeLeavePayload(MetaJsonMixin):
    leave_type: LeaveType = "UNPAID"
    start_date: str = Field(min_length=10, max_length=10)
    end_date: str = Field(min_length=10, max_length=10)
    days_count: float = Field(default=1.0, ge=0.1)
    hours_count: float = Field(default=8.0, ge=0.0)
    status: LeaveStatus = "APPROVED"
    reason: str = ""


class CompensationComponentPayload(MetaJsonMixin):
    component_type: ComponentType = "EARNING"
    name: str = Field(min_length=1)
    amount: float = 0
    amount_minor: int | None = None
    percentage: float = 0
    frequency: ComponentFrequency = "RECURRING"
    is_taxable: bool = True


class CompensationPayload(MetaJsonMixin):
    pay_type: PayType = "monthly_salary"
    rate: float = 0
    rate_minor: int | None = None
    currency: str = ""
    overtime_rate: float = 0
    overtime_rate_minor: int | None = None
    overtime_multiplier: float = 1.5
    standard_hours_per_day: float = 8.0
    standard_hours_per_week: float = 40.0
    pay_group_id: int | None = None
    status: str = "ACTIVE"
    effective_from: str
    effective_to: str | None = None
    notes: str = ""
    components: list[CompensationComponentPayload] = Field(default_factory=list)



class EmployeePayload(MetaJsonMixin):
    name: str = ""
    first_name: str = ""
    last_name: str = ""
    middle_name: str = ""
    preferred_name: str = ""
    email: str = ""
    personal_email: str = ""
    phone: str = ""
    alternate_phone: str = ""
    role: str = ""
    department: str = ""
    salary: float = 0
    joining_date: str = ""
    probation_end_date: str | None = None
    notice_start_date: str | None = None
    leaving_date: str | None = None
    status: str = "Active"
    nationality: str = ""
    national_id: str = ""
    passport_number: str = ""
    date_of_birth: str | None = None
    passport_expiry: str | None = None
    worker_type: WorkerType = "employee"
    contractor_type: str = ""
    employee_code: str = ""
    employment_type: EmploymentType = "FULL_TIME"
    manager_id: int | None = None
    work_location: str = ""
    address: str = ""
    termination_reason: str = ""
    compensation: CompensationPayload | None = None

    @field_validator("employment_type", mode="before")
    @classmethod
    def _normalize_employment_type(cls, value: Any) -> Any:
        if isinstance(value, str):
            norm = value.upper().replace("-", "_")
            if norm in ("FULL_TIME", "PART_TIME", "CONTRACT", "TEMPORARY", "HOURLY"):
                return norm
        return value

    @field_validator("worker_type", mode="before")
    @classmethod
    def _normalize_worker_type(cls, value: Any) -> Any:
        if isinstance(value, str):
            norm = value.lower()
            if norm in ("employee", "contractor", "subcontractor"):
                return norm
        return value

    @model_validator(mode="after")
    def compute_full_name(self) -> EmployeePayload:
        if not self.name.strip():
            full = f"{self.first_name} {self.last_name}".strip()
            if not full:
                raise ValueError("Employee name or first_name must be provided")
            self.name = full
        elif not self.first_name:
            parts = self.name.split()
            self.first_name = parts[0] if parts else ""
            self.last_name = " ".join(parts[1:]) if len(parts) > 1 else ""
        return self


class EmployeeTerminatePayload(MetaJsonMixin):
    leaving_date: str
    termination_reason: str = ""
    reassign_reports_to_manager_id: int | None = None
    notes: str = ""


class EmployeeDocumentPayload(MetaJsonMixin):
    document_type: str = Field(min_length=1)
    title: str = Field(min_length=1)
    document_number: str = ""
    issue_date: str | None = None
    expiry_date: str | None = None
    status: str = "VERIFIED"
    file_url: str = ""
    attachment_id: int | None = None
    notes: str = ""


class EmployeeAssignmentPayload(MetaJsonMixin):
    job_title: str = Field(min_length=1)
    department: str = ""
    manager_id: int | None = None
    location: str = ""
    employment_type: EmploymentType = "FULL_TIME"
    effective_from: str
    effective_to: str | None = None
    notes: str = ""

    @field_validator("employment_type", mode="before")
    @classmethod
    def _normalize_assignment_employment_type(cls, value: Any) -> Any:
        if isinstance(value, str):
            norm = value.upper().replace("-", "_")
            if norm in ("FULL_TIME", "PART_TIME", "CONTRACT", "TEMPORARY", "HOURLY"):
                return norm
        return value


TimesheetStatus = Literal["DRAFT", "SUBMITTED", "APPROVED", "RETURNED", "REJECTED", "LOCKED"]
TimesheetBillingCategory = Literal["standard", "overtime", "travel", "on_call", "milestone"]


class TimesheetPayload(MetaJsonMixin):
    id: int | None = None
    employee_id: int
    project_id: int | None = None
    contract_id: int | None = None
    work_date: str = Field(min_length=10, max_length=10)
    start_time: str | None = None
    end_time: str | None = None
    break_minutes: int = Field(default=0, ge=0)
    total_hours: float = Field(default=0.0, ge=0, le=24)
    regular_hours: float | None = Field(default=None, ge=0, le=24)
    overtime_hours: float | None = Field(default=None, ge=0, le=24)

    is_billable: bool = True
    billing_category: str = "standard"
    billing_rate_minor: int | None = Field(default=None, ge=0)
    billing_overtime_rate_minor: int | None = Field(default=None, ge=0)
    cost_rate_minor: int | None = Field(default=None, ge=0)
    cost_overtime_rate_minor: int | None = Field(default=None, ge=0)
    cost_pay_type: str | None = None
    notes: str = ""
    location: str = ""
    status: str | None = None

    @field_validator("work_date", mode="before")
    @classmethod
    def _normalize_work_date(cls, value: Any) -> Any:
        if isinstance(value, str):
            value = value.strip()
            if len(value) >= 10:
                return value[:10]
        return value


class TimesheetStatusPayload(APIModel):
    timesheet_ids: list[int] = Field(min_length=1)
    status: TimesheetStatus
    rejection_reason: str = ""


class ClientPayload(MetaJsonMixin):
    name: str = Field(min_length=1)
    contact_name: str = ""
    email: str = ""
    phone: str = ""
    address: str = ""
    industry: str = ""
    website: str = ""
    notes: str = ""
    status: str = "Active"
    # The customer's tax registration number (migration 42), at most 50 characters after trimming. A key that is not sent leaves the
    # stored value as it is on an update (an older client that sends the whole record back must not wipe it); "" clears it.
    tax_id: str = Field(default="", max_length=50)

    @field_validator("tax_id", mode="before")
    @classmethod
    def _trim_tax_id(cls, value: Any) -> Any:
        return value.strip() if isinstance(value, str) else value


class ProjectPayload(MetaJsonMixin):
    client_id: int | None = None
    name: str = Field(min_length=1)
    tagline: str = ""
    contract_value: float = 0
    status: str = "Active"
    start_date: str
    end_date: str | None = None


class MilestonePayload(MetaJsonMixin):
    title: str = ""
    billing_percentage: float = 0
    amount: float = 0
    status: str = "Pending"
    invoice_id: int | None = None


class ExpensePayload(MetaJsonMixin):
    type: str = "Labor"
    description: str = ""
    amount: float = 0
    date_logged: str


# Sane bounds for invoice/quote lines: finite numbers (NaN and Infinity are rejected), a quantity up to a thousand million, a unit
# price and a line amount up to 10^11 in major units (10^13 minor units at two decimals), so no sum can overflow a 64-bit integer.
MAX_LINE_QUANTITY = 1_000_000_000
MAX_LINE_AMOUNT = 100_000_000_000


class LineItemPayload(APIModel):
    description: str = ""
    quantity: float = Field(default=1, ge=0, le=MAX_LINE_QUANTITY, allow_inf_nan=False)
    unit_price: float = Field(default=0, ge=-MAX_LINE_AMOUNT, le=MAX_LINE_AMOUNT, allow_inf_nan=False)
    type: Literal["standard", "flatFee", "descriptionOnly"] = "standard"
    # Optional price-book item (retail inventory): an issued invoice deducts stock for tracked items. Stored as "itemId".
    item_id: int | None = Field(default=None, gt=0, validation_alias=AliasChoices("item_id", "itemId"))

    @model_validator(mode="after")
    def _amount_in_range(self) -> "LineItemPayload":
        if abs(self.quantity * self.unit_price) > MAX_LINE_AMOUNT:
            raise ValueError(f"the line amount (quantity x unit price) cannot exceed {MAX_LINE_AMOUNT}")
        return self


class CustomTablePayload(APIModel):
    headers: list[str] = Field(min_length=1)
    rows: list[list[str]]
    amount_column_index: int | None = None
    quantity_column_index: int | None = None
    rate_column_index: int | None = None
    column_widths: list[float] | None = None
    row_heights: list[float] | None = None
    label: str | None = None
    show_subtotal: bool = True
    show_total: bool = True
    boxed_total: bool = False
    font_size: float | None = None
    cell_padding: float | None = None
    orientation: str | None = None
    center_merged_cells: bool = True


class DocumentPayload(MetaJsonMixin):
    client_id: int | None = None
    project_id: int | None = None
    kind: Literal["quote", "invoice"]
    reference: str = ""
    recipient: str = ""
    client_email: str = ""
    client_address: str = ""
    status: DocumentStatusValue = "draft"
    issue_date: str
    due_date: str | None = None
    notes: str = ""
    tax_percent: float = Field(default=0, ge=0)
    items: list[LineItemPayload] = Field(default_factory=list)
    custom_table: CustomTablePayload | None = None
    additional_tables: list[CustomTablePayload] | None = None
    project: str = ""
    payment_terms: str = ""
    bank_details: str = ""
    pdf_layout: str = "letterhead"
    retention_percent: float = Field(default=0, ge=0, le=100)
    retention_release_date: str | None = None
    retention_status: str = "held"
    discount_value: float = 0
    discount_is_percent: bool = True
    shipping_charges: float = 0
    adjustment: float = 0
    round_off: float = 0
    # Optional optimistic-concurrency token: the `updated_at` (or `created_at`
    # if never updated) the client last saw. When sent on an update and it no
    # longer matches, the save is rejected with 409 instead of overwriting.
    expected_updated_at: str | None = None
    # ISO code or symbol; defaults to the organization's currency and is fixed once the invoice is issued.
    currency: str | None = Field(default=None, max_length=16)


class PaymentPayload(MetaJsonMixin):
    amount: float = Field(gt=0)
    payment_date: str
    method: str = "Bank Transfer"
    notes: str = ""


LETTER_BODY_MAX_BYTES = 64 * 1024  # the rich-text body of a composed letter; roughly 20 pages of ordinary text
LETTER_TYPE_PATTERN = re.compile(r"[A-Za-z_]{1,40}")  # a template category id (salary_revision), 'custom', or a legacy id (salaryRevision)


class LetterPayload(MetaJsonMixin):
    # Who the letter is for: an employee, or a customer, or just a typed name (`candidate_name`, which is also the display name
    # when an id is given and is filled in from the record when left empty).
    employee_id: int | None = None
    client_id: int | None = None
    candidate_name: str = ""
    letter_type: str = Field(min_length=1)
    issue_date: str
    subject: str = ""
    signatory_name: str = ""
    signatory_title: str = ""
    details: str = ""
    # The final rich-text body of a composed letter ('' = a letter generated from a form, which keeps its text in `details`), and a
    # snapshot of the template it was written on (the design itself is in the template's version history).
    body_html: str = ""
    template_id: str | None = Field(default=None, max_length=64)
    template_version: int | None = Field(default=None, ge=1)
    template_name: str | None = Field(default=None, max_length=60)

    @field_validator("letter_type")
    @classmethod
    def _letter_type_is_an_id(cls, value: str) -> str:
        if not LETTER_TYPE_PATTERN.fullmatch(value):
            raise ValueError("The letter type can only use letters and underscores, up to 40 characters")
        return value

    @field_validator("body_html")
    @classmethod
    def _cap_body_size(cls, value: str) -> str:
        size = len(value.encode("utf-8"))
        if size > LETTER_BODY_MAX_BYTES:
            raise ValueError(f"The letter is too long: at most {LETTER_BODY_MAX_BYTES // 1024} KB of text and formatting (this one is {size // 1024 + 1} KB)")
        return value

    @field_validator("template_id", "template_name", mode="before")
    @classmethod
    def _blank_template_text_is_none(cls, value: Any) -> Any:
        return value.strip() or None if isinstance(value, str) else value

    @model_validator(mode="after")
    def _one_recipient(self) -> "LetterPayload":
        if self.employee_id is not None and self.client_id is not None:
            raise ValueError("A letter is written to an employee or to a customer, not both")
        if self.body_html.strip() and self.employee_id is None and self.client_id is None and not self.candidate_name.strip():
            raise ValueError("Say who the letter is for: choose an employee or a customer, or type a name")
        if self.template_id is None and (self.template_version is not None or self.template_name is not None):
            raise ValueError("A template version or name needs the template it belongs to")
        return self


class MemberInvitePayload(APIModel):
    username: str = Field(min_length=1)
    email: str
    display_name: str
    password: str = Field(min_length=8)
    role: Literal["admin", "member", "cashier", "viewer"]


class MemberPayload(APIModel):
    display_name: str = Field(min_length=1, max_length=200)
    email: str = Field(min_length=3, max_length=254)
    password: str = ""
    role: Literal["owner", "admin", "member", "cashier", "viewer"] = "member"
    create_hr_employee: bool = True
    department: str = ""
    employee_role: str = ""
    salary: float = 0


class UpdateMemberRolePayload(APIModel):
    role: Literal["owner", "admin", "member", "cashier", "viewer"]


class ResetPasswordPayload(APIModel):
    password: str = Field(default="", max_length=1024)

    @field_validator("password")
    @classmethod
    def validate_password(cls, value: str) -> str:
        if value and len(value) < 8:
            raise ValueError("Password must be at least 8 characters")
        return value


class StatusPayload(APIModel):
    status: DocumentStatusValue


class ModuleUpdatePayload(APIModel):
    enabled_modules: list[str]


class ApiKeyPayload(APIModel):
    name: str = Field(min_length=1, max_length=100)
    scopes: list[str] = Field(min_length=1)
    expires_in_days: int | None = Field(default=None, ge=1, le=3650)


class ApplyPresetPayload(APIModel):
    business_type: BusinessType
    enabled_modules: list[str] | None = None
    dry_run: bool = False


ContractBillingModel = Literal[
    "FIXED_PRICE", "TIME_AND_MATERIALS", "UNIT_PRICE", "MILESTONE", "PROGRESS_SOV", "HYBRID"
]
ContractType = Literal["CLIENT", "SUBCONTRACTOR"]
ContractStatus = Literal["DRAFT", "ACTIVE", "COMPLETED", "TERMINATED", "SUSPENDED"]
ContractItemType = Literal["FIXED", "TIME_MATERIAL", "UNIT", "MILESTONE", "SOV"]
ContractItemStatus = Literal["PENDING", "IN_PROGRESS", "COMPLETED", "BILLED"]
ChangeOrderStatus = Literal["DRAFT", "SUBMITTED", "APPROVED", "REJECTED", "CANCELLED"]


class ContractPayload(MetaJsonMixin):
    project_id: int
    client_id: int | None = None
    contract_number: str = Field(min_length=1, max_length=100)
    title: str = Field(min_length=1, max_length=200)
    contract_type: ContractType = "CLIENT"
    billing_model: ContractBillingModel = "FIXED_PRICE"
    original_value_minor: int = Field(default=0, ge=0)
    currency: str = "₹"
    retention_percent: float = Field(default=0.0, ge=0.0, le=100.0)
    status: ContractStatus = "ACTIVE"
    start_date: str = Field(min_length=10, max_length=10)
    end_date: str | None = None
    payment_terms: str = ""
    billing_frequency: str = "MONTHLY"
    notes: str = ""


class ContractItemPayload(APIModel):
    item_number: str = ""
    description: str = Field(min_length=1, max_length=500)
    item_type: ContractItemType = "FIXED"
    unit_of_measure: str = "UNITS"
    quantity: float = Field(default=1.0, gt=0)
    unit_rate_minor: int = Field(default=0, ge=0)
    total_amount_minor: int | None = None
    progress_percent: float = Field(default=0.0, ge=0.0, le=100.0)
    retention_applicable: bool = True
    status: ContractItemStatus = "PENDING"
    sort_order: int = 0


class ChangeOrderPayload(MetaJsonMixin):
    change_order_number: str = Field(min_length=1, max_length=100)
    title: str = Field(min_length=1, max_length=200)
    description: str = ""
    amount_minor: int = Field(default=0)
    time_extension_days: int = Field(default=0)
    status: ChangeOrderStatus = "DRAFT"
    requested_date: str | None = None
    effective_date: str | None = None


class ChangeOrderStatusPayload(APIModel):
    status: ChangeOrderStatus


class GenerateContractInvoicePayload(APIModel):
    contract_id: int
    issue_date: str | None = None
    due_date: str | None = None
    timesheet_ids: list[int] = Field(default_factory=list)
    milestone_ids: list[int] = Field(default_factory=list)
    contract_item_ids: list[int] = Field(default_factory=list)
    item_progress_percentages: dict[str, float] = Field(default_factory=dict)
    notes: str = ""
    apply_retention: bool = True


# --- Employee Financial Management (Phase 4) ---

AdvanceType = Literal["SALARY", "SITE", "SITE_DISBURSEMENT", "EMERGENCY", "TRAVEL", "OTHER"]
AdvanceStatus = Literal["REQUESTED", "APPROVED", "DISBURSED", "REPAID", "CANCELLED"]
AdvanceRecoveryMethod = Literal["NEXT_PAYROLL", "INSTALLMENTS", "DIRECT"]
LoanStatus = Literal["REQUESTED", "APPROVED", "ACTIVE", "PAID_OFF", "DEFAULTED", "CANCELLED"]
ReimbursementCategory = Literal[
    "TRAVEL", "FUEL", "MEALS", "MATERIALS", "SUPPLIES", "ACCOMMODATION", "PHONE", "OTHER",
    "LODGING", "TOOLS_MATERIALS", "CLIENT_ENTERTAINMENT", "MEDICAL"
]
ReimbursementStatus = Literal["DRAFT", "SUBMITTED", "APPROVED", "PAID", "REJECTED"]
ReimbursementPaymentMethod = Literal["PAYROLL", "DIRECT"]


class AdvancePayload(MetaJsonMixin):
    advance_number: str | None = None
    advance_type: AdvanceType = "SALARY"
    amount_minor: int = Field(gt=0)
    disbursed_date: str | None = None
    status: AdvanceStatus = "REQUESTED"
    recovery_method: AdvanceRecoveryMethod = "NEXT_PAYROLL"
    notes: str = ""
    employee_id: int | None = None
    currency: str | None = None
    request_date: str | None = None
    needed_by_date: str | None = None
    installments_count: int | None = None
    purpose: str | None = None


class AdvanceDisbursePayload(APIModel):
    disbursed_date: str | None = None
    payment_reference: str = ""
    notes: str = ""


class AdvanceRepayPayload(APIModel):
    amount_minor: int = Field(gt=0)
    repayment_date: str | None = None
    repaid_date: str | None = None
    payment_reference: str = ""
    notes: str = ""

    @model_validator(mode="before")
    @classmethod
    def normalize_dates(cls, data: Any) -> Any:
        if isinstance(data, dict):
            if not data.get("repayment_date") and data.get("repaid_date"):
                data["repayment_date"] = data["repaid_date"]
        return data


class LoanPayload(MetaJsonMixin):
    loan_number: str | None = None
    principal_minor: int = Field(gt=0)
    principal_amount_minor: int | None = None
    interest_rate: float = Field(default=0.0, ge=0.0)
    interest_rate_percent: float | None = None
    term_months: int = Field(default=12, ge=1, le=120)
    monthly_installment_minor: int | None = None
    disbursed_date: str | None = None
    status: LoanStatus = "REQUESTED"
    notes: str = ""
    employee_id: int | None = None
    loan_type: str | None = None
    currency: str | None = None
    request_date: str | None = None
    start_deduction_date: str | None = None
    purpose: str | None = None

    @model_validator(mode="before")
    @classmethod
    def normalize_loan_fields(cls, data: Any) -> Any:
        if isinstance(data, dict):
            if data.get("principal_minor") is None and data.get("principal_amount_minor") is not None:
                data["principal_minor"] = data["principal_amount_minor"]
            if "interest_rate" not in data and data.get("interest_rate_percent") is not None:
                data["interest_rate"] = data["interest_rate_percent"]
        return data


class LoanDisbursePayload(APIModel):
    disbursed_date: str | None = None
    start_deduction_date: str | None = None
    payment_reference: str = ""
    notes: str = ""


class LoanRepayPayload(APIModel):
    amount_minor: int = Field(gt=0)
    repayment_date: str | None = None
    repaid_date: str | None = None
    payment_reference: str = ""
    notes: str = ""

    @model_validator(mode="before")
    @classmethod
    def normalize_dates(cls, data: Any) -> Any:
        if isinstance(data, dict):
            if not data.get("repayment_date") and data.get("repaid_date"):
                data["repayment_date"] = data["repaid_date"]
        return data


class ReimbursementPayload(MetaJsonMixin):
    claim_number: str | None = None
    expense_date: str = Field(min_length=10, max_length=10)
    category: ReimbursementCategory = "TRAVEL"
    amount_minor: int = Field(gt=0)
    description: str = Field(default="", max_length=500)
    receipt_url: str = ""
    project_id: int | None = None
    contract_id: int | None = None
    is_billable: bool = False
    employee_id: int | None = None
    title: str | None = None
    currency: str | None = None
    notes: str = ""

    @model_validator(mode="before")
    @classmethod
    def normalize_description(cls, data: Any) -> Any:
        if isinstance(data, dict):
            desc = (data.get("description") or "").strip()
            title = (data.get("title") or "").strip()
            cat = (data.get("category") or "Expense").strip()
            if not desc:
                data["description"] = title or cat
        return data


class ReimbursementRejectPayload(APIModel):
    reason: str = Field(min_length=1, max_length=500)


class ReimbursementPayPayload(APIModel):
    payment_method: ReimbursementPaymentMethod = "PAYROLL"
    paid_date: str | None = None
    payment_reference: str = ""
    notes: str = ""


# --- Payroll Engine (Phase 5) ---

PayrollRunStatus = Literal["DRAFT", "CALCULATED", "APPROVED", "PAID", "CANCELLED"]
PayslipStatus = Literal["DRAFT", "APPROVED", "PAID", "CANCELLED"]


class PayrollRunPayload(MetaJsonMixin):
    run_number: str | None = None
    title: str = Field(min_length=1, max_length=120)
    period_start: str = Field(min_length=10, max_length=10)
    period_end: str = Field(min_length=10, max_length=10)
    pay_date: str = Field(min_length=10, max_length=10)
    currency: str = "₹"
    notes: str = ""
    employee_ids: list[Annotated[StrictInt, Field(gt=0)]] | None = None

    @field_validator("employee_ids")
    @classmethod
    def _canonicalize_employee_ids(cls, value: list[int] | None) -> list[int] | None:
        return canonicalize_employee_ids(value)


class PayrollCapabilities(APIModel):
    employee_scope: Literal[True] = True


class PayrollRunCalculatePayload(APIModel):
    override_entry_ids: list[int] = Field(default_factory=list)
    override_reason: str = ""


class PayrollPayPayload(APIModel):
    payment_reference: str = Field(default="", max_length=120)
    paid_date: str | None = None
    notes: str = ""


class PayslipLineItem(APIModel):
    category: Literal["EARNING", "DEDUCTION", "REIMBURSEMENT"]
    name: str
    amount_minor: int
    unit: str = "AMOUNT"
    quantity: float = 1.0
    base_rate_minor: int = 0
    multiplier: float = 1.0
    effective_rate_minor: int = 0
    rate_source: str = ""
    rule_used: str = ""
    source_type: str = ""
    source_ids: list[int] = Field(default_factory=list)
    work_dates: list[str] = Field(default_factory=list)
    reference_type: str | None = None
    reference_id: int | None = None


class PayslipUpdatePayload(MetaJsonMixin):
    notes: str = ""
    adjustments: list[PayslipLineItem] | None = None



# ---- Phase 6: Project Costing & Financial Profitability Schemas ----

class CostBreakdown(APIModel):
    labor_minor: int = 0
    labor: float = 0.0
    timesheet_labor_minor: int = 0
    timesheet_labor: float = 0.0
    direct_labor_expense_minor: int = 0
    direct_labor_expense: float = 0.0
    materials_minor: int = 0
    materials: float = 0.0
    equipment_minor: int = 0
    equipment: float = 0.0
    subcontractor_minor: int = 0
    subcontractor: float = 0.0
    reimbursements_minor: int = 0
    reimbursements: float = 0.0
    travel_minor: int = 0
    travel: float = 0.0
    overhead_minor: int = 0
    overhead: float = 0.0
    other_minor: int = 0
    other: float = 0.0
    total_minor: int = 0
    total: float = 0.0


class LaborHoursSummary(APIModel):
    regular_hours: float = 0.0
    overtime_hours: float = 0.0
    total_hours: float = 0.0


class ProjectProfitabilityResponse(APIModel):
    project_id: int
    project_name: str = ""
    currency: str
    # Contract & Scope
    contract_value: float = 0.0
    contract_value_minor: int = 0
    revised_contract_value: float = 0.0
    revised_contract_value_minor: int = 0
    # Revenue & Cash Realization
    revenue: float = 0.0
    revenue_minor: int = 0
    cash_collected: float = 0.0
    cash_collected_minor: int = 0
    outstanding_receivable: float = 0.0
    outstanding_receivable_minor: int = 0
    retention_held: float = 0.0
    retention_held_minor: int = 0
    unbilled_work: float = 0.0
    unbilled_work_minor: int = 0
    # Costs
    cost: float = 0.0
    cost_minor: int = 0
    cost_breakdown: CostBreakdown
    labor_hours: LaborHoursSummary
    subcontractor_commitments: float = 0.0
    subcontractor_commitments_minor: int = 0
    # Profits & Margins
    profit: float = 0.0
    profit_minor: int = 0
    gross_margin_percent: float = 0.0
    projected_profit: float = 0.0
    projected_profit_minor: int = 0
    projected_margin_percent: float = 0.0
    cost_burn_rate_percent: float = 0.0
    invoiced_progress_percent: float = 0.0
    cash_realization_percent: float = 0.0
    # Alerts & Health
    is_over_budget: bool = False
    is_at_risk: bool = False
    # Counts
    invoices_count: int = 0
    expenses_count: int = 0
    timesheets_count: int = 0
    reimbursements_count: int = 0


class PortfolioProjectItem(APIModel):
    id: int
    name: str
    status: str
    currency: str
    contract_value: float = 0.0
    contract_value_minor: int = 0
    revised_contract_value: float = 0.0
    revised_contract_value_minor: int = 0
    revenue: float = 0.0
    revenue_minor: int = 0
    cost: float = 0.0
    cost_minor: int = 0
    profit: float = 0.0
    profit_minor: int = 0
    gross_margin_percent: float = 0.0
    cost_burn_rate_percent: float = 0.0
    invoiced_progress_percent: float = 0.0
    cash_collected: float = 0.0
    cash_collected_minor: int = 0
    is_over_budget: bool = False
    is_at_risk: bool = False


class PortfolioProfitabilitySummary(APIModel):
    currency: str
    total_projects: int = 0
    active_projects: int = 0
    at_risk_projects_count: int = 0
    over_budget_projects_count: int = 0
    portfolio_contract_value: float = 0.0
    portfolio_contract_value_minor: int = 0
    portfolio_revised_contract_value: float = 0.0
    portfolio_revised_contract_value_minor: int = 0
    portfolio_revenue: float = 0.0
    portfolio_revenue_minor: int = 0
    portfolio_cost: float = 0.0
    portfolio_cost_minor: int = 0
    portfolio_profit: float = 0.0
    portfolio_profit_minor: int = 0
    portfolio_margin_percent: float = 0.0
    portfolio_cash_collected: float = 0.0
    portfolio_cash_collected_minor: int = 0
    portfolio_burn_rate_percent: float = 0.0
    projects: list[PortfolioProjectItem] = Field(default_factory=list)


class PaymentApplicationLineItemPayload(APIModel):
    contract_item_id: int | None = None
    item_number: str = ""
    description: str = Field(min_length=1, max_length=500)
    quantity: float | str = 1.0
    unit_of_measure: str = "NOS"
    unit_price_minor: int = Field(ge=0)
    total_amount_minor: int = Field(ge=0)
    previous_progress_percent: float = Field(default=0.0, ge=0.0, le=100.0)
    current_progress_percent: float = Field(default=0.0, ge=0.0, le=100.0)
    overall_progress_percent: float = Field(default=0.0, ge=0.0, le=100.0)
    previous_amount_minor: int = Field(default=0, ge=0)
    current_amount_minor: int = Field(default=0, ge=0)
    cumulative_amount_minor: int = Field(default=0, ge=0)


class PaymentApplicationPayload(MetaJsonMixin):
    project_id: int
    contract_id: int | None = None
    application_number: int = Field(ge=1)
    reference: str = Field(min_length=1, max_length=100)
    issue_date: str
    subject: str = Field(default="")
    attention: str = Field(default="")
    client_name: str = Field(min_length=1, max_length=255)
    client_address: str = Field(default="")
    project_name: str = Field(min_length=1, max_length=255)
    retention_percent: float = Field(default=10.0, ge=0.0, le=100.0)
    tax_percent: float = Field(default=5.0, ge=0.0, le=100.0)
    currency: str = Field(default="AED")
    status: Literal["draft", "submitted", "certified", "invoiced", "void"] = "submitted"
    lines: list[PaymentApplicationLineItemPayload] = Field(default_factory=list)
    payment_terms: str = Field(default="")
    bank_details: str = Field(default="")


class PaymentApplicationStatusPayload(APIModel):
    status: str

