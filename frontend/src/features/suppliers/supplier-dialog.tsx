import { useState } from "react";
import { useForm, type Path } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { mapFormError } from "../../auth/form-errors";
import {
  FormDialog,
  FormErrorSummary,
  RHFAddressFields,
  RHFField,
  RHFSelect,
  RHFTextarea,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  useOptionalToast,
} from "../../design-system";
import {
  mergeAddressMeta,
  readAddressComponents,
  requiredAddressFormSchemaFields,
  validateStructuredAddress,
} from "../../domain/address";
import {
  supplierResources,
  suppliersApi,
  type Supplier,
} from "../../api/suppliers";
import { useResourceAction } from "../../api/resource-hooks";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { orgTaxJurisdiction, shortTaxIdLabel } from "../../domain/sales-tax";

const SUPPLIER_CATEGORIES = [
  "Materials & Stock",
  "Subcontractor",
  "Equipment & Rentals",
  "Logistics & Freight",
  "Utilities & Telecom",
  "Professional Services",
  "Other",
] as const;

const TAX_TREATMENTS = [
  { value: "registered", label: "Tax Registered (Standard)" },
  { value: "unregistered", label: "Unregistered / Non-taxable" },
  { value: "reverse_charge", label: "Reverse Charge Mechanism (RCM)" },
  { value: "exempt", label: "Zero-Rated / Exempt" },
] as const;

const PAYMENT_METHODS = [
  { value: "bank", label: "Bank transfer / IBAN" },
  { value: "cheque", label: "Cheque" },
  { value: "cash", label: "Cash" },
  { value: "upi", label: "UPI / Instant Transfer" },
  { value: "card", label: "Corporate Card" },
] as const;

type SupplierDialogTab = "profile" | "compliance" | "banking" | "address";

const supplierFormSchema = z
  .object({
    name: z.string().trim().min(1, "Supplier name is required."),
    vendor_code: z.string().trim(),
    category: z.string().trim(),
    status: z.string().trim(),
    primary_contact_name: z.string().trim(),
    primary_contact_role: z.string().trim(),
    phone: z.string().trim(),
    email: z
      .string()
      .trim()
      .refine(
        (value) => !value || z.email().safeParse(value).success,
        "Enter a valid email address",
      ),
    remittance_email: z
      .string()
      .trim()
      .refine(
        (value) => !value || z.email().safeParse(value).success,
        "Enter a valid remittance email",
      ),
    website: z.string().trim(),
    tax_id: z.string().trim(),
    tax_treatment: z.string().trim(),
    trade_license_no: z.string().trim(),
    trade_license_expiry: z.string().trim(),
    beneficiary_name: z.string().trim(),
    bank_name: z.string().trim(),
    account_number: z.string().trim(),
    iban: z.string().trim(),
    swift_bic: z.string().trim(),
    ifsc_code: z.string().trim(),
    upi_id: z.string().trim(),
    preferred_payment_method: z.string().trim(),
    payment_terms_days: z
      .string()
      .trim()
      .refine(
        (v) =>
          v === "" ||
          (Number.isFinite(Number(v)) &&
            Number.isInteger(Number(v)) &&
            Number(v) >= 0),
        "Enter a whole number of days (0 or more)",
      ),
    credit_limit_note: z.string().trim(),
    notes: z.string(),
    ...requiredAddressFormSchemaFields,
  })
  .superRefine(validateStructuredAddress);

type SupplierForm = z.infer<typeof supplierFormSchema>;

const fieldLabels: Record<keyof SupplierForm, string> = {
  name: "Supplier name",
  vendor_code: "Vendor code",
  category: "Category",
  status: "Status",
  primary_contact_name: "Primary contact",
  primary_contact_role: "Contact title",
  phone: "Phone",
  email: "Email",
  remittance_email: "Accounts / Remittance email",
  website: "Website",
  tax_id: "Tax / GST ID",
  tax_treatment: "Tax treatment",
  trade_license_no: "Trade license / CR number",
  trade_license_expiry: "License expiry date",
  beneficiary_name: "Beneficiary name",
  bank_name: "Bank name",
  account_number: "Account number",
  iban: "IBAN",
  swift_bic: "SWIFT / BIC",
  ifsc_code: "IFSC / Routing code",
  upi_id: "UPI ID",
  preferred_payment_method: "Preferred payment method",
  payment_terms_days: "Payment terms (days)",
  credit_limit_note: "Credit limit / notes",
  notes: "Internal notes",
  address: "Address",
  address_line1: "Address line 1",
  address_line2: "Address line 2",
  city: "City",
  state: "Emirate / State",
  state_code: "State code",
  postal_code: "Postal code",
  country: "Country",
};

const formFields = Object.keys(fieldLabels) as Path<SupplierForm>[];

function metaStr(
  meta: Record<string, unknown> | undefined,
  key: string,
  fallback = "",
): string {
  const val = meta?.[key];
  return typeof val === "string" ? val : fallback;
}

function bankMetaStr(
  meta: Record<string, unknown> | undefined,
  key: string,
): string {
  const bankObj =
    meta?.bank_details && typeof meta.bank_details === "object"
      ? (meta.bank_details as Record<string, unknown>)
      : undefined;
  const val = bankObj?.[key] ?? meta?.[key];
  return typeof val === "string" ? val : "";
}

function supplierDefaults(
  current: Supplier | undefined,
  defaultCountry: string,
): SupplierForm {
  const meta = current?.meta_json;
  const addr = readAddressComponents(meta);
  return {
    name: current?.name ?? "",
    vendor_code: metaStr(meta, "vendor_code"),
    category: metaStr(meta, "category"),
    status: current?.status || "Active",
    primary_contact_name: metaStr(meta, "primary_contact_name"),
    primary_contact_role: metaStr(meta, "primary_contact_role"),
    phone: current?.phone ?? "",
    email: current?.email ?? "",
    remittance_email: metaStr(meta, "remittance_email"),
    website: metaStr(meta, "website"),
    tax_id: current?.tax_id ?? "",
    tax_treatment: metaStr(meta, "tax_treatment", "registered"),
    trade_license_no: metaStr(meta, "trade_license_no"),
    trade_license_expiry: metaStr(meta, "trade_license_expiry"),
    beneficiary_name: bankMetaStr(meta, "beneficiary_name"),
    bank_name: bankMetaStr(meta, "bank_name"),
    account_number: bankMetaStr(meta, "account_number"),
    iban: bankMetaStr(meta, "iban"),
    swift_bic: bankMetaStr(meta, "swift_bic"),
    ifsc_code: bankMetaStr(meta, "ifsc_code"),
    upi_id: bankMetaStr(meta, "upi_id"),
    preferred_payment_method: metaStr(meta, "preferred_payment_method", "bank"),
    payment_terms_days: String(current?.payment_terms_days ?? 30),
    credit_limit_note: metaStr(meta, "credit_limit_note"),
    notes: current?.notes ?? "",
    address: current?.address ?? "",
    address_line1: addr.address_line1 ?? "",
    address_line2: addr.address_line2 ?? "",
    city: addr.city ?? "",
    state: addr.state ?? "",
    state_code: addr.state_code ?? "",
    postal_code: addr.postal_code ?? "",
    country: addr.country || defaultCountry,
  };
}

export function SupplierDialog({
  current,
  close,
}: {
  current?: Supplier;
  close: () => void;
}) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const toast = useOptionalToast();
  const jurisdiction = orgTaxJurisdiction(organization);
  const taxLabel = shortTaxIdLabel(jurisdiction);
  const isUae = jurisdiction === "uae";
  const isIndia = jurisdiction === "india";
  const orgCountry =
    typeof organization.meta_json?.country === "string"
      ? organization.meta_json.country
      : "";

  const [tab, setTab] = useState<SupplierDialogTab>("profile");

  const form = useForm<SupplierForm>({
    resolver: zodResolver(supplierFormSchema),
    defaultValues: supplierDefaults(current, orgCountry),
  });
  const values = form.watch();

  const action = useResourceAction((err) =>
    mapFormError(err, form.setError, formFields),
  );

  return (
    <FormDialog
      open
      size="lg"
      title={current ? "Edit supplier" : "New supplier"}
      description="Maintain vendor contacts, tax compliance, structured payout banking, and terms."
      submitLabel={current ? "Save changes" : "Save supplier"}
      dirty={form.formState.isDirty}
      pending={action.pending}
      error={action.error}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
      onSubmit={form.handleSubmit(async (v) => {
        const parsedTerms = Number.parseInt(v.payment_terms_days || "30", 10);
        const merged = mergeAddressMeta(
          current?.meta_json,
          {
            address_line1: v.address_line1,
            address_line2: v.address_line2,
            city: v.city,
            state: v.state,
            state_code: v.state_code,
            postal_code: v.postal_code,
            country: v.country,
          },
          v.address,
        );

        const bankDetails: Record<string, unknown> = {
          beneficiary_name: v.beneficiary_name.trim() || null,
          bank_name: v.bank_name.trim() || null,
          account_number: v.account_number.trim() || null,
          iban: v.iban.trim() || null,
          swift_bic: v.swift_bic.trim() || null,
          ifsc_code: v.ifsc_code.trim() || null,
          upi_id: v.upi_id.trim() || null,
        };
        const hasAnyBank = Object.values(bankDetails).some((x) => x !== null);

        const nextMeta: Record<string, unknown> = {
          ...merged.meta_json,
          vendor_code: v.vendor_code.trim() || null,
          category: v.category.trim() || null,
          primary_contact_name: v.primary_contact_name.trim() || null,
          primary_contact_role: v.primary_contact_role.trim() || null,
          remittance_email: v.remittance_email.trim() || null,
          website: v.website.trim() || null,
          tax_treatment: v.tax_treatment.trim() || "registered",
          trade_license_no: v.trade_license_no.trim() || null,
          trade_license_expiry: v.trade_license_expiry.trim() || null,
          preferred_payment_method: v.preferred_payment_method.trim() || "bank",
          credit_limit_note: v.credit_limit_note.trim() || null,
          bank_details: hasAnyBank ? bankDetails : null,
        };

        const payload = {
          name: v.name.trim(),
          phone: v.phone.trim() || undefined,
          email: v.email.trim() || undefined,
          tax_id: v.tax_id.trim() || undefined,
          payment_terms_days: Number.isFinite(parsedTerms)
            ? Math.max(0, parsedTerms)
            : 30,
          status: v.status.trim() || "Active",
          address: merged.address || undefined,
          notes: v.notes.trim() || undefined,
          meta_json: nextMeta,
        };

        const ok = await action.run(
          async () => {
            if (current) {
              await suppliersApi.update(store.api, context, current.id, payload);
            } else {
              await suppliersApi.create(store.api, context, payload);
            }
          },
          supplierResources,
          "",
        );
        if (ok) {
          toast?.notify({
            tone: "success",
            title: current ? `Updated ${v.name.trim()}` : `Added ${v.name.trim()}`,
          });
          form.reset(v);
          close();
        }
      })}
    >
      <FormErrorSummary
        errors={form.formState.errors}
        getLabel={(path) => fieldLabels[path as keyof SupplierForm] ?? path}
      />

      <Tabs
        value={tab}
        onValueChange={(next) => setTab(next as SupplierDialogTab)}
      >
        <TabsList label="Supplier profile sections">
          <TabsTrigger value="profile">Profile &amp; Contacts</TabsTrigger>
          <TabsTrigger value="compliance">Tax &amp; Compliance</TabsTrigger>
          <TabsTrigger value="banking">Banking &amp; Payouts</TabsTrigger>
          <TabsTrigger value="address">Address &amp; Terms</TabsTrigger>
        </TabsList>

        <TabsContent value="profile" className="pt-4 grid gap-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <RHFField
              control={form.control}
              name="name"
              label="Supplier name"
              required
              inputProps={{
                placeholder: isUae
                  ? "e.g. Al Futtaim Trading LLC"
                  : isIndia
                    ? "e.g. Bharat Electricals"
                    : "Supplier legal name",
              }}
            />
            <RHFField
              control={form.control}
              name="vendor_code"
              label="Vendor code"
              inputProps={{ placeholder: "e.g. SUP-001" }}
            />
            <RHFSelect
              control={form.control}
              name="category"
              label="Category"
              options={[
                { value: "", label: "Select category" },
                ...SUPPLIER_CATEGORIES.map((c) => ({ value: c, label: c })),
              ]}
            />
            <RHFSelect
              control={form.control}
              name="status"
              label="Status"
              options={[
                { value: "Active", label: "Active" },
                { value: "On Hold", label: "On Hold" },
                { value: "Inactive", label: "Inactive" },
              ]}
            />
            <RHFField
              control={form.control}
              name="primary_contact_name"
              label="Primary contact name"
              inputProps={{ placeholder: "Account rep or manager" }}
            />
            <RHFField
              control={form.control}
              name="primary_contact_role"
              label="Contact title"
              inputProps={{ placeholder: "Sales Manager / Accounts" }}
            />
            <RHFField
              control={form.control}
              name="phone"
              label="Phone"
              inputProps={{
                type: "tel",
                inputMode: "tel",
                placeholder: isUae ? "+971 50..." : isIndia ? "+91 98..." : "+...",
              }}
            />
            <RHFField
              control={form.control}
              name="email"
              label="Primary email"
              inputProps={{ type: "email", inputMode: "email" }}
            />
            <RHFField
              control={form.control}
              name="remittance_email"
              label="Accounts / Remittance email"
              inputProps={{
                type: "email",
                inputMode: "email",
                placeholder: "billing@vendor.com",
              }}
            />
            <RHFField
              control={form.control}
              name="website"
              label="Website"
              inputProps={{ placeholder: "https://..." }}
            />
          </div>
        </TabsContent>

        <TabsContent value="compliance" className="pt-4 grid gap-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <RHFField
              control={form.control}
              name="tax_id"
              label={taxLabel}
              inputProps={{
                placeholder: isUae
                  ? "15-digit UAE TRN"
                  : isIndia
                    ? "15-character GSTIN"
                    : "Tax registration ID",
              }}
            />
            <RHFSelect
              control={form.control}
              name="tax_treatment"
              label="Tax treatment"
              options={TAX_TREATMENTS.map((t) => ({
                value: t.value,
                label: t.label,
              }))}
            />
            <RHFField
              control={form.control}
              name="trade_license_no"
              label={isUae ? "Trade license / DED number" : "Registration / License #"}
              inputProps={{ placeholder: "Commercial registration #" }}
            />
            <RHFField
              control={form.control}
              name="trade_license_expiry"
              label="License expiry date"
              inputProps={{ type: "date" }}
            />
          </div>
          <RHFTextarea
            control={form.control}
            name="notes"
            label="Internal vendor notes"
            inputProps={{
              rows: 3,
              placeholder: "Delivery instructions, warranty terms, or procurement notes",
            }}
          />
        </TabsContent>

        <TabsContent value="banking" className="pt-4 grid gap-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <RHFSelect
              control={form.control}
              name="preferred_payment_method"
              label="Preferred payout method"
              options={PAYMENT_METHODS.map((m) => ({
                value: m.value,
                label: m.label,
              }))}
            />
            <RHFField
              control={form.control}
              name="beneficiary_name"
              label="Beneficiary / Account holder name"
              inputProps={{ placeholder: "Exact bank account title" }}
            />
            <RHFField
              control={form.control}
              name="bank_name"
              label="Bank name"
              inputProps={{
                placeholder: isUae ? "e.g. Emirates NBD" : isIndia ? "e.g. HDFC Bank" : "Bank name",
              }}
            />
            <RHFField
              control={form.control}
              name="account_number"
              label="Account number"
              inputProps={{ placeholder: "Account #" }}
            />
            <RHFField
              control={form.control}
              name="iban"
              label="IBAN"
              inputProps={{ placeholder: isUae ? "AE..." : "International Bank Account Number" }}
            />
            <RHFField
              control={form.control}
              name="swift_bic"
              label="SWIFT / BIC"
              inputProps={{ placeholder: "e.g. EBILAEAD" }}
            />
            <RHFField
              control={form.control}
              name="ifsc_code"
              label="IFSC / Routing code"
              inputProps={{ placeholder: isIndia ? "e.g. HDFC0001234" : "Routing code" }}
            />
            <RHFField
              control={form.control}
              name="upi_id"
              label="UPI ID"
              inputProps={{ placeholder: "vendor@upi" }}
            />
          </div>
        </TabsContent>

        <TabsContent value="address" className="pt-4 grid gap-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <RHFField
              control={form.control}
              name="payment_terms_days"
              label="Payment terms (days)"
              inputProps={{ type: "number", min: 0 }}
            />
            <RHFField
              control={form.control}
              name="credit_limit_note"
              label="Credit limit / agreement note"
              inputProps={{ placeholder: "e.g. Up to 50,000 net 45" }}
            />
          </div>

          <RHFAddressFields
            control={form.control}
            values={values}
            setValue={form.setValue}
            defaultCountry={orgCountry}
          />
        </TabsContent>
      </Tabs>
    </FormDialog>
  );
}
