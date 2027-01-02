import { z } from "zod";
import { dateOnlySchema } from "../../domain/dates";
import { exponentForCurrency, normalizeCurrency } from "../../domain/money";
import { discountedLineMinor, documentDraft, type DocumentDraft } from "../../domain/document";
import { TEMPLATE_REF_KEY } from "./templates/template-model";
/** Matches backend MAX_MINOR (10^13 minor units). */
export const MAX_DOCUMENT_MINOR = 10_000_000_000_000;
const calendar = z
  .string()
  .refine((v) => dateOnlySchema.safeParse(v).success, "Enter a valid date");
const decimal = z
  .string()
  .refine(
    (v) => v.trim() !== "" && Number.isFinite(Number(v)),
    "Enter a finite number",
  );
const positive = decimal.refine(
  (v) => Number(v) >= 0,
  "Must be zero or greater",
);
const percent = positive.refine((v) => Number(v) <= 100, "Must not exceed 100")
  .refine((v) => Math.abs(Number(v) * 1000 - Math.round(Number(v) * 1000)) < 1e-7, "Use at most 3 decimal places");
const itemDiscount = percent;
export const documentFormSchema = z.object({
  quotePricingMode: z.enum(["priced", "rates_only"]),
  reference: z.string(),
  clientId: z.string(),
  projectId: z.string(),
  clientDisplayName: z.string(),
  clientName: z.string().trim().min(1, "Client name is required"),
  clientEmail: z.string(),
  clientAddress: z.string(),
  clientTaxId: z.string().max(50, "Use 50 characters or fewer"),
  project: z.string(),
  issueDate: calendar,
  dueDate: z.union([calendar, z.literal("")]),
  currencyCode: z
    .string()
    .refine((v) => !!normalizeCurrency(v), "Choose a supported currency"),
  notes: z.string(),
  subject: z.string(),
  salutation: z.string(),
  documentTitle: z.string().max(80, "Use 80 characters or fewer"),
  paymentTerms: z.string(),
  bankDetails: z.string(),
  pdfLayout: z.string(),
  tableLabel: z.string(),
  taxPercent: percent,
  pricesIncludeTax: z.boolean(),
  retentionPercent: percent,
  retentionReleaseDate: z.union([calendar, z.literal("")]),
  discountValue: positive,
  discountIsPercent: z.boolean(),
  shippingCharges: decimal,
  adjustment: decimal,
  roundOff: decimal,
  postTaxAdjustments: z.array(z.object({
    label: z.string().refine((v) => !!v.trim() && Array.from(v.trim()).length <= 100, "Enter a label of up to 100 characters"),
    type: z.enum(["fixed", "percent"]),
    value: decimal,
  })).max(20, "Use at most 20 adjustments"),
  showSubtotal: z.boolean(),
  hideTableHeaders: z.boolean(),
  hiddenColumns: z.array(z.string()).optional(),
  isCustomTable: z.boolean(),
  items: z.array(
    z.object({
      description: z.string(),
      quantity: decimal,
      unitPrice: decimal,
      type: z.enum(["standard", "flatFee", "descriptionOnly"]),
      itemId: z.number().int().positive().safe().optional(),
      taxCategory: z.enum(["standard", "zero_rated", "exempt", "reverse_charge"]).optional(),
      taxRate: z.union([percent, z.literal("")]).optional(),
      discountPercent: z.union([itemDiscount, z.literal("")]).optional(),
    }),
  ),
  customFields: z.array(z.object({ label: z.string(), value: z.string() })),
  templateCustomization: z
    .record(z.string(), z.unknown())
    .optional()
    .nullable(),
  /** Library template this document's design was copied from (display only; see `TEMPLATE_REF_KEY`). */
  templateRef: z.string().nullable().optional(),
  /** Canvas design the document prints from (`LAYOUT_SNAPSHOT_KEY`); `null` means the fixed-section layout. */
  templateLayoutV2: z.record(z.string(), z.unknown()).optional().nullable(),
}).superRefine((value, context) => {
  if (value.discountIsPercent && Number(value.discountValue) > 100) {
    context.addIssue({ code: "custom", path: ["discountValue"], message: "Discount cannot exceed 100%" });
  }
  if (value.discountIsPercent && Math.abs(Number(value.discountValue) * 1000 - Math.round(Number(value.discountValue) * 1000)) >= 1e-7) {
    context.addIssue({ code: "custom", path: ["discountValue"], message: "Use at most 3 decimal places" });
  }
  const factor = 10 ** exponentForCurrency(value.currencyCode);
  let subtotalMinor = 0;
  value.items.forEach((item, index) => {
    if (!value.isCustomTable && item.type !== "descriptionOnly" && (Number(item.unitPrice) !== 0 || (item.type === "standard" && Number(item.quantity) !== 1)) && !item.description.trim()) {
      context.addIssue({ code: "custom", path: ["items", index, "description"], message: "Add a description for this item" });
    }
    if (item.type === "descriptionOnly") return;
    const qty = item.type === "flatFee" ? 1 : Number(item.quantity);
    const price = Number(item.unitPrice);
    if (!Number.isFinite(qty) || !Number.isFinite(price)) return;
    const lineMinor = Math.round(qty * price * factor);
    if (!Number.isFinite(lineMinor) || Math.abs(lineMinor) > MAX_DOCUMENT_MINOR) {
      context.addIssue({
        code: "custom",
        path: ["items", index, "unitPrice"],
        message: "Line amount exceeds maximum supported document limit",
      });
      return;
    }
    const discount = Number(item.discountPercent || 0);
    if (Number.isFinite(discount) && discount >= 0 && discount <= 100) {
      subtotalMinor += discountedLineMinor({ type: item.type, quantity: qty, unitPrice: price, discountPercent: discount }, exponentForCurrency(value.currencyCode));
    }
  });
  if (!value.isCustomTable && subtotalMinor === 0 && !value.discountIsPercent && Math.round(Number(value.discountValue) * factor) !== 0) {
    context.addIssue({ code: "custom", path: ["discountValue"], message: "A fixed discount requires a nonzero document subtotal. Use an adjustment if needed." });
  }
  if (Math.abs(subtotalMinor) > MAX_DOCUMENT_MINOR) {
    context.addIssue({
      code: "custom",
      path: ["items"],
      message: "Document subtotal exceeds maximum supported limit",
    });
  }
  if (value.quotePricingMode === "rates_only" && value.postTaxAdjustments.length > 0)
    context.addIssue({ code: "custom", path: ["quotePricingMode"], message: "Remove post-tax adjustments before using rates-only pricing" });
  value.postTaxAdjustments.forEach((row, index) => {
    const amount = Number(row.value);
    if (!Number.isFinite(amount) || !row.value.trim()) return;
    if (row.type === "percent" && (Math.abs(amount) > 100 || Math.abs(amount * 1000 - Math.round(amount * 1000)) >= 1e-7))
      context.addIssue({ code: "custom", path: ["postTaxAdjustments", index, "value"], message: "Use -100 to 100% with at most 3 decimal places" });
    if (row.type === "fixed" && (Math.abs(amount * factor - Math.round(amount * factor)) >= 1e-7 || Math.abs(amount * factor) > MAX_DOCUMENT_MINOR))
      context.addIssue({ code: "custom", path: ["postTaxAdjustments", index, "value"], message: "Use a supported amount with the currency's precision" });
  });
  const extraFields = [
    ["shippingCharges", Number(value.shippingCharges)],
    ["adjustment", Number(value.adjustment)],
    ["roundOff", Number(value.roundOff)],
    ...(value.discountIsPercent ? [] : ([["discountValue", Number(value.discountValue)]] as const)),
  ] as const;
  for (const [field, amount] of extraFields) {
    if (
      Number.isFinite(amount) &&
      Math.abs(Math.round(amount * factor)) > MAX_DOCUMENT_MINOR
    ) {
      context.addIssue({
        code: "custom",
        path: [field],
        message: "Amount exceeds maximum supported document limit",
      });
    }
  }
});
export type DocumentForm = z.infer<typeof documentFormSchema>;
export function formDefaults(d: DocumentDraft): DocumentForm {
  return {
    ...d,
    quotePricingMode:
      d.kind === "quote" && d.metaJson.quote_pricing_mode === "rates_only"
        ? "rates_only"
        : "priced",
    clientDisplayName:
      typeof d.metaJson.client_display_name === "string"
        ? d.metaJson.client_display_name
        : "",
    clientId: d.clientId?.toString() ?? "",
    projectId: d.projectId?.toString() ?? "",
    dueDate: d.dueDate ?? "",
    retentionReleaseDate: d.retentionReleaseDate ?? "",
    documentTitle:
      typeof d.metaJson.document_title === "string"
        ? d.metaJson.document_title
        : "",
    tableLabel:
      typeof d.metaJson.table_label === "string" ? d.metaJson.table_label : "",
    taxPercent: String(d.taxPercent),
    pricesIncludeTax: Boolean(d.pricesIncludeTax),
    retentionPercent: String(d.retentionPercent),
    discountValue: String(d.discountValue),
    shippingCharges: String(d.shippingCharges),
    adjustment: String(d.adjustment),
    roundOff: String(d.roundOff),
    postTaxAdjustments: d.metaJson.post_tax_adjustments == null ? [] :
      (Array.isArray(d.metaJson.post_tax_adjustments) ? d.metaJson.post_tax_adjustments : [null]).map((raw) => {
        const entry = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
        return {
          label: typeof entry.label === "string" && (entry.type === "fixed" || entry.type === "percent") ? entry.label : "",
          type: entry.type === "percent" ? "percent" as const : "fixed" as const,
          value: typeof entry.value === "number" && Number.isFinite(entry.value) ? String(entry.value) : "",
        };
      }),
    hideTableHeaders: d.hideTableHeaders,
    hiddenColumns: Array.isArray(d.metaJson.hidden_columns)
      ? d.metaJson.hidden_columns.filter(
          (col): col is string => typeof col === "string",
        )
      : [],
    items: (d.items.length
      ? d.items
      : [
          {
            description: "",
            quantity: 1,
            unitPrice: 0,
            type: "standard" as const,
          },
        ]
    ).map(({ taxRate, taxCategory, discountPercent, quantity, unitPrice, ...rest }) => ({
      ...rest,
      quantity: String(quantity),
      unitPrice: String(unitPrice),
      taxCategory,
      ...(discountPercent !== undefined ? { discountPercent: String(discountPercent) } : {}),
      ...(taxRate !== undefined ? { taxRate: String(taxRate) } : {}),
    })),
    customFields: Array.isArray(d.metaJson.custom_fields)
      ? d.metaJson.custom_fields.filter(
          (v): v is { label: string; value: string } =>
            !!v &&
            typeof v === "object" &&
            typeof v.label === "string" &&
            typeof v.value === "string",
        )
      : [],
    templateCustomization:
      d.metaJson.template_customization &&
      typeof d.metaJson.template_customization === "object"
        ? (d.metaJson.template_customization as Record<string, unknown>)
        : null,
    templateRef:
      typeof d.metaJson[TEMPLATE_REF_KEY] === "string"
        ? d.metaJson[TEMPLATE_REF_KEY]
        : null,
    templateLayoutV2:
      d.metaJson.template_layout_v2 &&
      typeof d.metaJson.template_layout_v2 === "object"
        ? (d.metaJson.template_layout_v2 as Record<string, unknown>)
        : null,
  };
}
export function formDraft(base: DocumentDraft, v: DocumentForm): DocumentDraft {
  const metaJson: Record<string, unknown> = {
    ...base.metaJson,
    ...(base.kind === "quote"
      ? { quote_pricing_mode: v.quotePricingMode }
      : {}),
    table_label: v.tableLabel,
    client_display_name: v.clientDisplayName,
    custom_fields: v.customFields,
    hide_table_headers: v.hideTableHeaders,
    template_customization:
      v.templateCustomization ?? base.metaJson.template_customization ?? null,
  };
  if (v.postTaxAdjustments.length) metaJson.post_tax_adjustments = v.postTaxAdjustments.map((row) => ({ label: row.label.trim(), type: row.type, value: Number(row.value) }));
  else delete metaJson.post_tax_adjustments;
  // A key that was never stored is not written (a document without a template reference stays as it is).
  // The client's tax number is kept in the document (a snapshot, like the name and address); empty removes the key.
  const clientTaxId = (v.clientTaxId ?? "").trim();
  if (clientTaxId) metaJson.client_tax_id = clientTaxId;
  else delete metaJson.client_tax_id;
  const documentTitle = (v.documentTitle ?? "").trim();
  if (documentTitle) metaJson.document_title = documentTitle;
  else delete metaJson.document_title;
  if (v.templateRef) metaJson[TEMPLATE_REF_KEY] = v.templateRef;
  else delete metaJson[TEMPLATE_REF_KEY];
  // A design copied into the document is written as is; a form that holds none removes any stored one.
  if (v.templateLayoutV2) metaJson.template_layout_v2 = v.templateLayoutV2;
  else delete metaJson.template_layout_v2;
  const hiddenColumns = (v.hiddenColumns ?? []).filter(
    (col): col is string => typeof col === "string" && col.trim() !== "",
  );
  if (hiddenColumns.length > 0) metaJson.hidden_columns = hiddenColumns;
  else delete metaJson.hidden_columns;
  return documentDraft({
    ...base,
    ...v,
    clientTaxId,
    clientId: v.clientId ? Number(v.clientId) : null,
    projectId: v.projectId ? Number(v.projectId) : null,
    currencyCode: normalizeCurrency(v.currencyCode),
    dueDate: v.dueDate || null,
    retentionReleaseDate: v.retentionReleaseDate || null,
    ...Object.fromEntries(
      (
        [
          "taxPercent",
          "retentionPercent",
          "discountValue",
          "shippingCharges",
          "adjustment",
          "roundOff",
        ] as const
      ).map((k) => [k, Number(v[k])]),
    ),
    items: v.items.map((i) => ({
      ...i,
      quantity: Number(i.quantity),
      unitPrice: Number(i.unitPrice),
      taxRate: i.taxRate !== undefined && i.taxRate !== "" ? Number(i.taxRate) : undefined,
      discountPercent: i.discountPercent !== undefined && i.discountPercent !== "" ? Number(i.discountPercent) : undefined,
    })),
    metaJson,
  });
}
