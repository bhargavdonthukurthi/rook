from __future__ import annotations

import json
from datetime import date
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator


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
    default_pdf_template: Literal["letterhead", "modern"] = "letterhead"
    # General preferences
    quote_number_prefix: str = "Q-"
    invoice_number_prefix: str = "INV-"
    next_quote_number: int = Field(default=1, ge=1)
    next_invoice_number: int = Field(default=1, ge=1)
    default_payment_terms: str = ""
    default_due_days: int = Field(default=15, ge=0)
    fiscal_year_start_month: int = Field(default=1, ge=1, le=12)


class TaxRatePayload(APIModel):
    name: str = Field(min_length=1, max_length=100)
    percent: float = Field(ge=0, le=100)
    is_default: bool = False


class EmployeePayload(MetaJsonMixin):
    name: str = Field(min_length=1)
    email: str = ""
    phone: str = ""
    role: str = ""
    department: str = ""
    salary: float = 0
    joining_date: str
    status: str = "Active"
    nationality: str = ""
    national_id: str = ""
    passport_number: str = ""
    date_of_birth: str | None = None
    passport_expiry: str | None = None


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


class LineItemPayload(APIModel):
    description: str = ""
    quantity: float = 1
    unit_price: float = 0
    type: Literal["standard", "flatFee", "descriptionOnly"] = "standard"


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


class LetterPayload(MetaJsonMixin):
    employee_id: int | None = None
    candidate_name: str = ""
    letter_type: str = Field(min_length=1)
    issue_date: str
    subject: str = ""
    signatory_name: str = ""
    signatory_title: str = ""
    details: str = ""


class MemberInvitePayload(APIModel):
    username: str = Field(min_length=1)
    email: str
    display_name: str
    password: str = Field(min_length=8)
    role: Literal["admin", "member", "viewer"]


class MemberPayload(APIModel):
    display_name: str = Field(min_length=1, max_length=200)
    email: str = Field(min_length=3, max_length=254)
    password: str = ""
    role: Literal["owner", "admin", "member", "viewer"] = "member"
    create_hr_employee: bool = True
    department: str = ""
    employee_role: str = ""
    salary: float = 0


class UpdateMemberRolePayload(APIModel):
    role: Literal["owner", "admin", "member", "viewer"]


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
