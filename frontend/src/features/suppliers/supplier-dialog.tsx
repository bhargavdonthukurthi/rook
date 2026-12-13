import { useForm, type Path } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { mapFormError } from "../../auth/form-errors";
import {
  FormDialog,
  FormErrorSummary,
  RHFAddressFields,
  RHFField,
  RHFTextarea,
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

const supplierFormSchema = z
  .object({
    name: z.string().trim().min(1, "Supplier name is required."),
    phone: z.string().trim(),
    email: z
      .string()
      .trim()
      .refine(
        (value) => !value || z.email().safeParse(value).success,
        "Enter a valid email address",
      ),
    tax_id: z.string().trim(),
    payment_terms_days: z
      .string()
      .trim()
      .refine(
        (v) =>
          v === "" ||
          (Number.isFinite(Number(v)) && Number.isInteger(Number(v)) && Number(v) >= 0),
        "Enter a whole number of days (0 or more)",
      ),
    notes: z.string(),
    ...requiredAddressFormSchemaFields,
  })
  .superRefine(validateStructuredAddress);

type SupplierForm = z.infer<typeof supplierFormSchema>;

const fieldLabels: Record<keyof SupplierForm, string> = {
  name: "Supplier name",
  phone: "Phone",
  email: "Email",
  tax_id: "Tax / GST ID",
  payment_terms_days: "Payment terms (days)",
  notes: "Notes & bank details",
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

function supplierDefaults(
  current: Supplier | undefined,
  defaultCountry: string,
): SupplierForm {
  const addr = readAddressComponents(current?.meta_json);
  return {
    name: current?.name ?? "",
    phone: current?.phone ?? "",
    email: current?.email ?? "",
    tax_id: current?.tax_id ?? "",
    payment_terms_days: String(current?.payment_terms_days ?? 30),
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
  const orgCountry =
    typeof organization.meta_json?.country === "string"
      ? organization.meta_json.country
      : "";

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
      description="Create or update a vendor profile for purchase bills and inventory restocking."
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
        const payload = {
          name: v.name.trim(),
          phone: v.phone.trim() || undefined,
          email: v.email.trim() || undefined,
          tax_id: v.tax_id.trim() || undefined,
          payment_terms_days: Number.isFinite(parsedTerms)
            ? Math.max(0, parsedTerms)
            : 30,
          address: merged.address || undefined,
          notes: v.notes.trim() || undefined,
          meta_json: merged.meta_json,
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

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <RHFField
          control={form.control}
          name="name"
          label="Supplier name"
          required
          inputProps={{
            placeholder: isUae
              ? "e.g. Al Futtaim Trading LLC"
              : jurisdiction === "india"
                ? "e.g. Bharat Electricals"
                : "Supplier name",
          }}
        />
        <RHFField
          control={form.control}
          name="phone"
          label="Phone"
          inputProps={{
            type: "tel",
            inputMode: "tel",
            placeholder: isUae
              ? "+971 50..."
              : jurisdiction === "india"
                ? "+91 98..."
                : "+...",
          }}
        />
        <RHFField
          control={form.control}
          name="email"
          label="Email"
          inputProps={{ type: "email", inputMode: "email" }}
        />
        <RHFField
          control={form.control}
          name="tax_id"
          label={taxLabel}
          inputProps={{
            placeholder: isUae
              ? "15-digit UAE TRN"
              : jurisdiction === "india"
                ? "15-character GSTIN"
                : "Tax registration ID",
          }}
        />
        <RHFField
          control={form.control}
          name="payment_terms_days"
          label="Payment terms (days)"
          inputProps={{ type: "number", min: 0 }}
        />
      </div>

      <RHFAddressFields
        control={form.control}
        values={values}
        setValue={form.setValue}
        defaultCountry={orgCountry}
      />

      <RHFTextarea
        control={form.control}
        name="notes"
        label="Notes & bank details"
        inputProps={{ rows: 3, placeholder: "Optional notes or bank details (e.g. Bank Name: ..., IBAN: ...)" }}
      />
    </FormDialog>
  );
}
