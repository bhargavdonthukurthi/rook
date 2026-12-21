import { useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import { useQueryClient } from "@tanstack/react-query";
import {
  Banknote,
  Download,
  FilePlus2,
  Pencil,
  Plus,
  Trash2,
  Truck,
} from "lucide-react";
import {
  Badge,
  Breadcrumbs,
  Button,
  ConfirmDialog,
  Combobox,
  CurrencyAmount,
  DataTable,
  DateText,
  DetailGrid,
  DetailPanel,
  Dialog,
  ErrorState,
  FileUpload,
  FormField,
  HighlightsPanel,
  InlineAlert,
  Input,
  LoadingState,
  MoneyInput,
  MoneyText,
  RelatedList,
  Select,
  StatusBadge,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  buttonVariants,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
  useOptionalToast,
  useTabParam,
  type DetailGridItem,
  type HighlightField,
} from "../../design-system";
import { DetailPage, RecordPage } from "../../layouts";
import { useAuth } from "../../auth/provider";
import { canManage } from "../../auth/permissions";
import { queryKey } from "../../auth/session";
import { useWorkspace } from "../../app/workspace-context";
import { today } from "../../domain/dates";
import { formatFileSize, formatNumber } from "../../domain/number-format";
import { orgTaxJurisdiction, shortTaxIdLabel } from "../../domain/sales-tax";
import { parseBankDetails } from "../../domain/bank-details";
import { maskSecret } from "../employees/public";
import { safeMessage } from "../../api/errors";
import { useItems } from "../../api/items";
import { useResourceAction } from "../../api/resource-hooks";
import { useProjectSearch } from "../../api/record-search";
import {
  supplierResources,
  suppliersApi,
  useSupplierAttachments,
  useSupplierStatement,
  type PurchaseEntry,
  type SupplierAttachment,
} from "../../api/suppliers";
import { SupplierDialog } from "./supplier-dialog";

type BillLineDraft = {
  item_id: string;
  description: string;
  quantity: string;
  unit_cost_minor: number | null;
};

type ParsedBillLine = {
  id: string;
  description: string;
  quantity: number;
  unit_cost_minor: number;
};

function addCalendarDays(dateStr: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) return dateStr;
  const utc = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const next = new Date(utc + days * 86_400_000);
  const y = next.getUTCFullYear();
  const m = String(next.getUTCMonth() + 1).padStart(2, "0");
  const d = String(next.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function metaString(
  meta: Record<string, unknown> | undefined,
  key: string,
): string {
  const val = meta?.[key];
  return typeof val === "string" ? val : "";
}

function readEntryLines(itemsJson: unknown): ParsedBillLine[] {
  if (!Array.isArray(itemsJson)) return [];
  return itemsJson
    .filter((item): item is Record<string, unknown> =>
      Boolean(item && typeof item === "object"),
    )
    .map((item, idx) => ({
      id: String(idx),
      description:
        typeof item.description === "string" ? item.description : "Line item",
      quantity:
        typeof item.quantity === "number" && Number.isFinite(item.quantity)
          ? item.quantity
          : 1,
      unit_cost_minor:
        typeof item.unit_cost_minor === "number" &&
        Number.isFinite(item.unit_cost_minor)
          ? item.unit_cost_minor
          : 0,
    }));
}

function licenseExpiryBadge(
  expiryDate: string,
  todayDate: string,
): { tone: "danger" | "warning" | "neutral"; label: string } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expiryDate)) return null;
  const expMs = Date.parse(`${expiryDate}T00:00:00Z`);
  const nowMs = Date.parse(`${todayDate}T00:00:00Z`);
  if (!Number.isFinite(expMs) || !Number.isFinite(nowMs)) return null;
  const diffDays = Math.floor((expMs - nowMs) / 86_400_000);
  if (diffDays < 0) {
    return { tone: "danger", label: "Expired" };
  }
  if (diffDays <= 30) {
    return { tone: "warning", label: `Expires in ${diffDays}d` };
  }
  return null;
}

const TAX_TREATMENT_LABELS: Record<string, string> = {
  registered: "Tax Registered (Standard)",
  unregistered: "Unregistered / Non-taxable",
  reverse_charge: "Reverse Charge Mechanism (RCM)",
  exempt: "Zero-Rated / Exempt",
};

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  bank: "Bank transfer / IBAN",
  cheque: "Cheque",
  cash: "Cash",
  upi: "UPI / Instant Transfer",
  card: "Corporate Card",
};

const STRUCTURED_BANK_LABELS: {
  key: string;
  label: string;
  sensitive: boolean;
  mono: boolean;
}[] = [
  { key: "beneficiary_name", label: "Beneficiary name", sensitive: false, mono: false },
  { key: "bank_name", label: "Bank name", sensitive: false, mono: false },
  { key: "account_number", label: "Account number", sensitive: true, mono: true },
  { key: "iban", label: "IBAN", sensitive: true, mono: true },
  { key: "swift_bic", label: "SWIFT / BIC", sensitive: false, mono: true },
  { key: "ifsc_code", label: "IFSC / Routing code", sensitive: true, mono: true },
  { key: "upi_id", label: "UPI ID", sensitive: true, mono: true },
];

const SUPPLIER_TABS = ["ledger", "details"] as const;
type SupplierTab = (typeof SUPPLIER_TABS)[number];

function StateShell({
  title,
  listPath,
  children,
}: {
  title: string;
  listPath: string;
  children: ReactNode;
}) {
  return (
    <DetailPage
      title={title}
      breadcrumbs={
        <Breadcrumbs
          bare
          items={[
            { label: "Suppliers", href: listPath },
            { label: title },
          ]}
        />
      }
    >
      {children}
    </DetailPage>
  );
}

export default function SupplierDetailPage() {
  const { supplierId } = useParams();
  const id = Number(supplierId);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { store } = useAuth();
  const { context, organization, role, modules } = useWorkspace();
  const toast = useOptionalToast();
  const currency = organization.currency;
  const canEdit = canManage(role) || role === "member";
  const canDelete = canManage(role);
  const mayRevealSensitive = canManage(role);

  const [tab, setTab] = useTabParam(SUPPLIER_TABS, "ledger");
  const [editOpen, setEditOpen] = useState(false);
  const [billOpen, setBillOpen] = useState(false);
  const [payOpen, setPayOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [lifecycle, setLifecycle] = useState<"archive" | "restore" | null>(null);
  const [selectedEntry, setSelectedEntry] = useState<PurchaseEntry | null>(null);
  const [entryEditing, setEntryEditing] = useState(false);
  const [confirmVoidEntry, setConfirmVoidEntry] = useState<PurchaseEntry | null>(
    null,
  );
  const [taxRevealed, setTaxRevealed] = useState(false);
  const [bankRevealed, setBankRevealed] = useState(false);
  const [attachmentPending, setAttachmentPending] = useState(false);

  const query = useSupplierStatement(id);
  const attachmentsQuery = useSupplierAttachments(id, tab === "details");
  const itemsQuery = useItems({ limit: 200, offset: 0 });
  const lowStockQuery = useItems(
    { stock: "low", limit: 50, offset: 0 },
    billOpen && modules.includes("inventory"),
  );
  const action = useResourceAction();

  const defaultDate = String(today(organization));
  const [billDate, setBillDate] = useState<string>(defaultDate);
  const [billDueDate, setBillDueDate] = useState<string>("");
  const [billDueTouched, setBillDueTouched] = useState(false);
  const [billRef, setBillRef] = useState("");
  const [billVendorInvoiceNo, setBillVendorInvoiceNo] = useState("");
  const [billProjectId, setBillProjectId] = useState("");
  const [billNote, setBillNote] = useState("");
  const [billPaidNow, setBillPaidNow] = useState<number | null>(null);
  const [billMethod, setBillMethod] = useState("bank");
  const [billLines, setBillLines] = useState<BillLineDraft[]>([
    { item_id: "", description: "", quantity: "1", unit_cost_minor: null },
  ]);
  const [billError, setBillError] = useState<string | null>(null);

  const [editEntryDate, setEditEntryDate] = useState("");
  const [editDueDate, setEditDueDate] = useState("");
  const [editReferenceNo, setEditReferenceNo] = useState("");
  const [editVendorInvoiceNo, setEditVendorInvoiceNo] = useState("");
  const [editMethod, setEditMethod] = useState("bank");
  const [editProjectId, setEditProjectId] = useState("");
  const [editNote, setEditNote] = useState("");
  const [editEntryError, setEditEntryError] = useState<string | null>(null);
  const projectsQuery = useProjectSearch((billOpen || entryEditing) && modules.includes("projects"), Number(entryEditing ? editProjectId : billProjectId) || undefined);

  const [payDate, setPayDate] = useState<string>(defaultDate);
  const [payAmount, setPayAmount] = useState<number | null>(null);
  const [payMethod, setPayMethod] = useState("bank");
  const [payRef, setPayRef] = useState("");
  const [payNote, setPayNote] = useState("");
  const [payError, setPayError] = useState<string | null>(null);

  const items = itemsQuery.data?.data ?? [];

  function openEntryDetail(entry: PurchaseEntry) {
    setSelectedEntry(entry);
    setEntryEditing(false);
    setEditEntryError(null);
    setEditEntryDate(entry.entry_date);
    setEditDueDate(entry.due_date ?? "");
    setEditReferenceNo(entry.reference_no ?? "");
    setEditVendorInvoiceNo(metaString(entry.meta_json, "vendor_invoice_no"));
    setEditMethod(entry.method ?? "bank");
    setEditProjectId(entry.project_id ? String(entry.project_id) : "");
    setEditNote(entry.note ?? "");
  }

  function openBillDialog() {
    const terms = query.data?.supplier.payment_terms_days ?? 30;
    const baseDate = billDate || defaultDate;
    setBillDueDate(addCalendarDays(baseDate, terms));
    setBillDueTouched(false);
    setBillError(null);
    setBillOpen(true);
  }

  const columns = useMemo<ColumnDef<PurchaseEntry>[]>(
    () => [
      tableTokenColumn({
        id: "entry_date",
        header: "Date",
        accessorKey: "entry_date",
        cell: ({ row }) => <DateText value={row.original.entry_date} />,
      }),
      tableTokenColumn({
        id: "due_date",
        header: "Due date",
        accessorKey: "due_date",
        cell: ({ row }) =>
          row.original.due_date ? (
            <DateText value={row.original.due_date} />
          ) : (
            "—"
          ),
      }),
      tableTokenColumn(
        {
          id: "reference_no",
          header: "Reference",
          accessorKey: "reference_no",
        },
        "reference",
      ),
      tableTokenColumn({
        id: "entry_type",
        header: "Type",
        accessorKey: "entry_type",
        cell: ({ row }) => (
          <Badge
            tone={row.original.entry_type === "BILL" ? "warning" : "success"}
          >
            {row.original.entry_type === "BILL" ? "Purchase bill" : "Payment"}
          </Badge>
        ),
      }),
      tableTokenColumn({
        id: "status",
        header: "Status",
        accessorKey: "status",
        cell: ({ row }) => {
          const entry = row.original;
          if (entry.status === "VOID") {
            return <Badge tone="neutral">Void</Badge>;
          }
          if (entry.entry_type === "BILL") {
            if (entry.overdue) {
              return <Badge tone="danger">Overdue</Badge>;
            }
            if ((entry.unpaid_minor ?? 0) > 0) {
              return <Badge tone="warning">Unpaid</Badge>;
            }
            return <Badge tone="success">Settled</Badge>;
          }
          return <Badge tone="success">Posted</Badge>;
        },
      }),
      tableTextColumn({
        id: "note",
        header: "Details",
        accessorKey: "note",
        cell: ({ row }) =>
          row.original.note ||
          (row.original.method ? `Method: ${row.original.method}` : "—"),
      }),
      tableAmountColumn({
        id: "amount_minor",
        header: "Amount",
        accessorKey: "amount_minor",
        cell: ({ row }) => (
          <CurrencyAmount minor={row.original.amount_minor} currency={currency} />
        ),
      }),
      {
        id: "actions",
        header: "",
        cell: ({ row }) => (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => openEntryDetail(row.original)}
          >
            View
          </Button>
        ),
      },
    ],
    [currency],
  );

  async function handleSaveBill() {
    const validLines = billLines
      .map((l) => ({
        item_id: l.item_id ? Number(l.item_id) : undefined,
        description: l.description.trim(),
        quantity: Number.parseFloat(l.quantity),
        unit_cost_minor: l.unit_cost_minor ?? 0,
      }))
      .filter(
        (l) =>
          l.description.length > 0 &&
          Number.isFinite(l.quantity) &&
          l.quantity > 0,
      );

    if (validLines.length === 0) {
      setBillError("Add at least one line with description and quantity > 0.");
      return;
    }
    setBillError(null);

    const vendorInv = billVendorInvoiceNo.trim();
    const ok = await action.run(
      async () => {
        await suppliersApi.recordBill(store.api, context, id, {
          entry_date: billDate,
          due_date: billDueDate.trim() || undefined,
          reference_no: billRef.trim() || undefined,
          note: billNote.trim(),
          lines: validLines,
          paid_now_minor: billPaidNow ?? 0,
          method: (billPaidNow ?? 0) > 0 ? billMethod : undefined,
          project_id: billProjectId ? Number(billProjectId) : undefined,
          meta_json: vendorInv ? { vendor_invoice_no: vendorInv } : undefined,
        });
      },
      supplierResources,
      "",
    );

    if (!ok) {
      setBillError("Failed to record purchase bill.");
      return;
    }

    toast?.notify({
      tone: "success",
      title: "Purchase bill recorded & stock updated",
    });
    setBillRef("");
    setBillVendorInvoiceNo("");
    setBillProjectId("");
    setBillNote("");
    setBillPaidNow(null);
    setBillDueTouched(false);
    setBillLines([
      { item_id: "", description: "", quantity: "1", unit_cost_minor: null },
    ]);
    setBillOpen(false);
  }

  async function handleSavePayment() {
    if (!payAmount || payAmount <= 0) {
      setPayError("Enter a payment amount greater than 0.");
      return;
    }
    setPayError(null);

    const ok = await action.run(
      async () => {
        await suppliersApi.recordPayment(store.api, context, id, {
          entry_date: payDate,
          amount_minor: payAmount,
          method: payMethod,
          reference_no: payRef.trim() || undefined,
          note: payNote.trim(),
        });
      },
      supplierResources,
      "",
    );

    if (!ok) {
      setPayError("Failed to record supplier payment.");
      return;
    }

    toast?.notify({ tone: "success", title: "Supplier payment recorded" });
    setPayAmount(null);
    setPayRef("");
    setPayNote("");
    setPayOpen(false);
  }

  async function handleUpdateEntry() {
    if (!selectedEntry) return;
    setEditEntryError(null);
    const vendorInv = editVendorInvoiceNo.trim();
    const ok = await action.run(
      async () => {
        const updated = await suppliersApi.updateEntry(
          store.api,
          context,
          id,
          selectedEntry.id,
          {
            entry_date: editEntryDate || undefined,
            due_date:
              selectedEntry.entry_type === "BILL"
                ? editDueDate || undefined
                : undefined,
            reference_no: editReferenceNo.trim() || undefined,
            method:
              selectedEntry.entry_type === "PAYMENT" ? editMethod : undefined,
            project_id: editProjectId ? Number(editProjectId) : undefined,
            note: editNote.trim(),
            meta_json: vendorInv
              ? { vendor_invoice_no: vendorInv }
              : selectedEntry.meta_json,
          },
        );
        const refreshed = updated.entries.find((e) => e.id === selectedEntry.id);
        setSelectedEntry(refreshed ?? null);
      },
      supplierResources,
      "",
    );
    if (!ok) {
      setEditEntryError("Failed to update ledger entry.");
      return;
    }
    setEntryEditing(false);
    toast?.notify({ tone: "success", title: "Ledger entry updated" });
  }

  async function handleUploadAttachment(file: File) {
    setAttachmentPending(true);
    try {
      await suppliersApi.uploadAttachment(store.api, context, id, file);
      await queryClient.invalidateQueries({
        queryKey: queryKey(context, "suppliers", "attachments", id),
      });
      toast?.notify({ tone: "success", title: `Uploaded ${file.name}` });
    } catch (err) {
      toast?.notify({ tone: "error", title: safeMessage(err) });
    } finally {
      setAttachmentPending(false);
    }
  }

  async function handleDownloadAttachment(att: SupplierAttachment) {
    try {
      const blob = await suppliersApi.downloadAttachment(
        store.api,
        context,
        att.id,
      );
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = att.filename || `attachment-${att.id}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      toast?.notify({ tone: "error", title: safeMessage(err) });
    }
  }

  async function handleDeleteAttachment(att: SupplierAttachment) {
    setAttachmentPending(true);
    try {
      await suppliersApi.deleteAttachment(store.api, context, att.id);
      await queryClient.invalidateQueries({
        queryKey: queryKey(context, "suppliers", "attachments", id),
      });
      toast?.notify({ tone: "success", title: `Removed ${att.filename}` });
    } catch (err) {
      toast?.notify({ tone: "error", title: safeMessage(err) });
    } finally {
      setAttachmentPending(false);
    }
  }

  const listPath = `/org/${context.orgId}/suppliers`;

  if (query.isPending) {
    return (
      <StateShell title="Loading..." listPath={listPath}>
        <LoadingState label="Loading supplier" />
      </StateShell>
    );
  }

  if (query.isError || !query.data) {
    return (
      <StateShell title="Supplier Not Found" listPath={listPath}>
        <ErrorState
          title="Could not load supplier"
          description={
            query.error
              ? safeMessage(query.error)
              : "This supplier does not exist or could not be found."
          }
          onRetry={() => void query.refetch()}
          action={
            <Link
              to={listPath}
              className={buttonVariants({ variant: "secondary" })}
            >
              Back to Suppliers
            </Link>
          }
        />
      </StateShell>
    );
  }

  const supplier = query.data.supplier;
  const summary = query.data.summary;
  const entries = query.data.entries ?? [];

  const overdueMinor = summary?.overdue_minor ?? 0;
  const overdueBillCount = summary?.overdue_bill_count ?? 0;

  const highlightFields: HighlightField[] = [
    { label: "Phone", value: supplier.phone, omitWhenEmpty: true },
    {
      label: "Email", omitWhenEmpty: true,
      value: supplier.email ? (
        <a href={`mailto:${supplier.email}`}>{supplier.email}</a>
      ) : undefined,
    },
    { label: "Payment terms", value: `${supplier.payment_terms_days} days` },
    {
      label: "Total billed", kind: "financial" as const,
      value: (
        <MoneyText
          minor={summary?.total_billed_minor ?? 0}
          currency={currency}
        />
      ),
    },
    {
      label: "Total paid", kind: "financial" as const,
      value: (
        <MoneyText
          minor={summary?.total_paid_minor ?? 0}
          currency={currency}
        />
      ),
    },
    {
      label: "Balance payable", kind: "financial" as const,
      value: (
        <MoneyText minor={summary?.balance_minor ?? 0} currency={currency} />
      ),
    },
    ...(overdueMinor > 0
      ? [
          {
            kind: "financial",
            label: `Overdue (${overdueBillCount} ${overdueBillCount === 1 ? "bill" : "bills"})`,
            value: (
              <span className="text-danger font-medium">
                <MoneyText minor={overdueMinor} currency={currency} />
              </span>
            ),
          } satisfies HighlightField,
        ]
      : []),
  ];

  const meta = supplier.meta_json;
  const taxLabel = shortTaxIdLabel(orgTaxJurisdiction(organization));
  const hasSensitiveTax = Boolean(supplier.tax_id.trim());
  const vendorCode = metaString(meta, "vendor_code");
  const category = metaString(meta, "category");
  const primaryContactName = metaString(meta, "primary_contact_name");
  const primaryContactRole = metaString(meta, "primary_contact_role");
  const remittanceEmail = metaString(meta, "remittance_email");
  const website = metaString(meta, "website");
  const creditLimitNote = metaString(meta, "credit_limit_note");
  const taxTreatment = metaString(meta, "tax_treatment");
  const tradeLicenseNo = metaString(meta, "trade_license_no");
  const tradeLicenseExpiry = metaString(meta, "trade_license_expiry");
  const preferredPaymentMethod = metaString(meta, "preferred_payment_method");
  const licenseBadge = tradeLicenseExpiry
    ? licenseExpiryBadge(tradeLicenseExpiry, defaultDate)
    : null;

  const profileItems: DetailGridItem[] = [
    { label: "Supplier name", value: supplier.name },
    ...(vendorCode ? [{ label: "Vendor code", value: vendorCode }] : []),
    ...(category ? [{ label: "Category", value: category }] : []),
    ...(primaryContactName
      ? [
          {
            label: "Primary contact",
            value: primaryContactRole
              ? `${primaryContactName} (${primaryContactRole})`
              : primaryContactName,
          },
        ]
      : []),
    ...(supplier.phone ? [{ label: "Phone", value: supplier.phone }] : []),
    {
      label: "Email",
      value: supplier.email ? (
        <a href={`mailto:${supplier.email}`}>{supplier.email}</a>
      ) : undefined,
    },
    ...(remittanceEmail
      ? [
          {
            label: "Remittance email",
            value: <a href={`mailto:${remittanceEmail}`}>{remittanceEmail}</a>,
          },
        ]
      : []),
    ...(website ? [{ label: "Website", value: website }] : []),
    { label: "Payment terms", value: `${supplier.payment_terms_days} days` },
    ...(creditLimitNote
      ? [{ label: "Credit terms / limit", value: creditLimitNote }]
      : []),
    {
      label: "Address",
      value: supplier.address ? (
        <span className="whitespace-pre-line">{supplier.address}</span>
      ) : undefined,
    },
    ...(supplier.notes
      ? [
          {
            label: "Notes",
            value: (
              <span className="whitespace-pre-line">{supplier.notes}</span>
            ),
          },
        ]
      : []),
  ];

  const complianceItems: DetailGridItem[] = [
    hasSensitiveTax
      ? {
          label: taxLabel,
          kind: "masked",
          mask: maskSecret(supplier.tax_id),
          revealedValue: taxRevealed ? (
            <span className="detail-field-mono">{supplier.tax_id}</span>
          ) : undefined,
        }
      : { label: taxLabel, empty: true },
    {
      label: "Tax treatment",
      value: taxTreatment
        ? TAX_TREATMENT_LABELS[taxTreatment] ?? taxTreatment
        : "Not specified",
    },
    {
      label: "Trade license / CR #",
      value: tradeLicenseNo || undefined,
      empty: !tradeLicenseNo,
    },
    {
      label: "License expiry",
      value: tradeLicenseExpiry ? (
        <span className="inline-flex items-center gap-2">
          <DateText value={tradeLicenseExpiry} />
          {licenseBadge && (
            <Badge tone={licenseBadge.tone}>{licenseBadge.label}</Badge>
          )}
        </span>
      ) : undefined,
      empty: !tradeLicenseExpiry,
    },
  ];

  const structuredBankObj =
    meta?.bank_details && typeof meta.bank_details === "object"
      ? (meta.bank_details as Record<string, unknown>)
      : undefined;
  const structuredBankFields = STRUCTURED_BANK_LABELS.map((spec) => {
    const raw = structuredBankObj?.[spec.key];
    return typeof raw === "string" && raw.trim()
      ? { ...spec, value: raw.trim() }
      : null;
  }).filter((item): item is NonNullable<typeof item> => item !== null);

  const bankFields =
    structuredBankFields.length > 0
      ? structuredBankFields
      : parseBankDetails(supplier.notes ?? "");
  const hasSensitiveBank = bankFields.some((f) => f.sensitive);
  const bankItems: DetailGridItem[] = [
    ...(preferredPaymentMethod
      ? [
          {
            label: "Preferred payment",
            value:
              PAYMENT_METHOD_LABELS[preferredPaymentMethod] ??
              preferredPaymentMethod,
          } satisfies DetailGridItem,
        ]
      : []),
    ...bankFields.map((field) => {
      if (!field.sensitive) {
        return { label: field.label, value: field.value };
      }
      return {
        label: field.label,
        kind: "masked" as const,
        mask: maskSecret(field.value),
        revealedValue: bankRevealed ? (
          field.mono ? (
            <span className="detail-field-mono">{field.value}</span>
          ) : (
            field.value
          )
        ) : undefined,
      };
    }),
  ];
  const attachments = attachmentsQuery.data ?? [];

  return (
    <Tabs
      value={tab}
      onValueChange={(next) => setTab(next as SupplierTab)}
      style={{ display: "contents" }}
    >
      <RecordPage
        breadcrumbs={
          <Breadcrumbs
            bare
            items={[
              { label: "Suppliers", href: listPath },
              { label: supplier.name || "Supplier" },
            ]}
          />
        }
        highlights={
          <HighlightsPanel
            icon={<Truck />}
            objectLabel="Supplier"
            title={supplier.name || "Supplier"}
            status={
              supplier.archived_at ? <Badge>Archived</Badge> : <StatusBadge
                domain="supplier"
                value={supplier.status || "active"}
              />
            }
            fields={highlightFields}
            actions={
              canEdit ? (
                <>
                  {!supplier.archived_at && <>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => setEditOpen(true)}
                  >
                    <Pencil size={16} aria-hidden="true" />
                    Edit supplier
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => setPayOpen(true)}
                  >
                    <Banknote size={16} aria-hidden="true" />
                    Pay supplier
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    onClick={openBillDialog}
                  >
                    <FilePlus2 size={16} aria-hidden="true" />
                    Record purchase bill
                  </Button>
                  </>}
                  {canDelete && <Button type="button" variant="secondary" onClick={() => setLifecycle(supplier.archived_at ? "restore" : "archive")}>{supplier.archived_at ? "Restore supplier" : "Archive supplier"}</Button>}
                  {canDelete && supplier.archived_at && entries.length === 0 && (
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => setConfirmDeleteOpen(true)}
                    >
                      <Trash2 size={16} aria-hidden="true" />
                      Delete supplier
                    </Button>
                  )}
                </>
              ) : undefined
            }
          />
        }
        tabs={
          <TabsList label="Supplier sections">
            <TabsTrigger value="ledger" count={entries.length}>
              Ledger
            </TabsTrigger>
            <TabsTrigger value="details">Details</TabsTrigger>
          </TabsList>
        }
      >
        <TabsContent value="ledger" className="page-content">
          <RelatedList
            title="Supplier ledger"
            count={entries.length}
            state={entries.length === 0 ? "empty" : "ready"}
            emptyText="No bills or payments recorded for this supplier yet."
            flush
            onNew={canEdit && !supplier.archived_at ? openBillDialog : undefined}
            newLabel="Record purchase bill"
          >
            <DataTable<PurchaseEntry>
              mode="client"
              label="Supplier ledger"
              itemLabel={["entry", "entries"]}
              columns={columns}
              data={entries}
              loading={query.isLoading}
              getRowId={(r) => String(r.id)}
            />
          </RelatedList>
        </TabsContent>

        <TabsContent value="details" className="page-content">
          <DetailPanel
            title="Supplier profile & contacts"
            actions={
              canEdit ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setEditOpen(true)}
                >
                  Edit
                </Button>
              ) : undefined
            }
          >
            <DetailGrid aria-label="Supplier profile" items={profileItems} />
          </DetailPanel>

          <DetailPanel
            title="Tax & compliance"
            actions={
              hasSensitiveTax && mayRevealSensitive ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  aria-pressed={taxRevealed}
                  onClick={() => setTaxRevealed((prev) => !prev)}
                >
                  {taxRevealed ? "Hide tax ID" : "Reveal tax ID"}
                </Button>
              ) : undefined
            }
          >
            <DetailGrid aria-label="Tax and compliance" items={complianceItems} />
            {hasSensitiveTax && !mayRevealSensitive && (
              <p className="text-secondary">
                Tax ID details are masked. Only owners and admins can reveal them.
              </p>
            )}
          </DetailPanel>

          {bankItems.length > 0 && (
            <DetailPanel
              title="Bank details"
              actions={
                hasSensitiveBank && mayRevealSensitive ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    aria-pressed={bankRevealed}
                    onClick={() => setBankRevealed((prev) => !prev)}
                  >
                    {bankRevealed ? "Hide bank details" : "Reveal bank details"}
                  </Button>
                ) : undefined
              }
            >
              <DetailGrid aria-label="Bank details" items={bankItems} />
              {hasSensitiveBank && !mayRevealSensitive && (
                <p className="text-secondary">
                  Bank account details are masked. Only owners and admins can reveal them.
                </p>
              )}
            </DetailPanel>
          )}

          <DetailPanel title="Compliance documents">
            <div className="space-y-4">
              <p className="text-secondary">
                Trade licenses, VAT certificates, signed vendor agreements, and supplier rate cards.
              </p>
              {canEdit && (
                <FileUpload
                  label="Upload compliance document"
                  value={[]}
                  disabled={attachmentPending}
                  onChange={(files) => {
                    const first = files[0];
                    if (first) void handleUploadAttachment(first);
                  }}
                />
              )}
              <DataTable<SupplierAttachment>
                mode="client"
                variant="embedded"
                label="Compliance documents"
                itemLabel={["document", "documents"]}
                data={attachments}
                loading={attachmentsQuery.isPending}
                error={
                  attachmentsQuery.isError
                    ? safeMessage(attachmentsQuery.error)
                    : undefined
                }
                onRetry={() => void attachmentsQuery.refetch()}
                emptyTitle="No compliance documents"
                emptyDescription="Upload trade licenses, VAT certificates, or agreements for this supplier."
                getRowId={(r) => String(r.id)}
                columns={[
                  tableTextColumn({
                    id: "filename",
                    header: "File",
                    accessorKey: "filename",
                  }),
                  tableTokenColumn({
                    id: "size_bytes",
                    header: "Size",
                    accessorKey: "size_bytes",
                    cell: ({ row }) => formatFileSize(row.original.size_bytes),
                  }),
                  tableTokenColumn({
                    id: "created_at",
                    header: "Uploaded",
                    accessorKey: "created_at",
                    cell: ({ row }) => (
                      <DateText value={row.original.created_at.slice(0, 10)} />
                    ),
                  }),
                  {
                    id: "actions",
                    header: "",
                    cell: ({ row }) => (
                      <div className="flex items-center justify-end gap-1.5">
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          onClick={() =>
                            void handleDownloadAttachment(row.original)
                          }
                        >
                          <Download size={14} aria-hidden="true" />
                          Download
                        </Button>
                        {canEdit && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            disabled={attachmentPending}
                            aria-label={`Delete ${row.original.filename}`}
                            onClick={() =>
                              void handleDeleteAttachment(row.original)
                            }
                          >
                            <Trash2 size={14} aria-hidden="true" />
                          </Button>
                        )}
                      </div>
                    ),
                  },
                ]}
              />
            </div>
          </DetailPanel>
        </TabsContent>
      </RecordPage>

      <Dialog
        open={billOpen}
        onOpenChange={setBillOpen}
        size="lg"
        title="Record purchase bill"
        description="Tracked items automatically receive a purchase stock movement."
        footer={
          <>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setBillOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              pending={action.pending}
              onClick={() => void handleSaveBill()}
            >
              Save purchase bill
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {billError && <InlineAlert tone="error">{billError}</InlineAlert>}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <FormField label="Bill date" required>
              <Input
                id="bill-date"
                type="date"
                value={billDate}
                onChange={(e) => {
                  const next = e.target.value;
                  setBillDate(next);
                  if (!billDueTouched) {
                    setBillDueDate(
                      addCalendarDays(next, supplier.payment_terms_days ?? 30),
                    );
                  }
                }}
              />
            </FormField>
            <FormField label="Due date">
              <Input
                id="bill-due-date"
                type="date"
                value={billDueDate}
                onChange={(e) => {
                  setBillDueTouched(true);
                  setBillDueDate(e.target.value);
                }}
              />
            </FormField>
            <FormField label="Internal reference #">
              <Input
                id="bill-ref"
                value={billRef}
                onChange={(e) => setBillRef(e.target.value)}
                placeholder="Auto if empty"
              />
            </FormField>
            <FormField label="Vendor invoice #">
              <Input
                id="bill-vendor-invoice-no"
                value={billVendorInvoiceNo}
                onChange={(e) => setBillVendorInvoiceNo(e.target.value)}
                placeholder="Supplier's invoice number"
              />
            </FormField>
          </div>

          <div className="space-y-3">
            {billLines.map((line, idx) => (
              <div
                key={idx}
                className="grid grid-cols-1 md:grid-cols-12 gap-2 items-end border-b border-border pb-3"
              >
                <div className="md:col-span-4">
                  <FormField label={idx === 0 ? "Price book item" : ""}>
                    <Select
                      id={`bill-item-${idx}`}
                      value={line.item_id}
                      onChange={(e) => {
                        const chosenId = e.target.value;
                        const found = items.find(
                          (it) => String(it.id) === chosenId,
                        );
                        setBillLines((prev) =>
                          prev.map((row, i) =>
                            i === idx
                              ? {
                                  ...row,
                                  item_id: chosenId,
                                  description: found
                                    ? found.name
                                    : row.description,
                                  unit_cost_minor:
                                    found?.cost_price_minor ??
                                    row.unit_cost_minor,
                                }
                              : row,
                          ),
                        );
                      }}
                    >
                      <option value="">Custom / non-stock line</option>
                      {items.map((it) => (
                        <option key={it.id} value={String(it.id)}>
                          {it.name} {it.sku ? `(${it.sku})` : ""}
                        </option>
                      ))}
                    </Select>
                  </FormField>
                </div>
                <div className="md:col-span-3">
                  <FormField label={idx === 0 ? "Description" : ""}>
                    <Input
                      id={`bill-desc-${idx}`}
                      value={line.description}
                      onChange={(e) =>
                        setBillLines((prev) =>
                          prev.map((row, i) =>
                            i === idx
                              ? { ...row, description: e.target.value }
                              : row,
                          ),
                        )
                      }
                      placeholder="Item description"
                    />
                  </FormField>
                </div>
                <div className="md:col-span-2">
                  <FormField label={idx === 0 ? "Qty" : ""}>
                    <Input
                      id={`bill-qty-${idx}`}
                      type="number"
                      min="0.001"
                      step="any"
                      value={line.quantity}
                      onChange={(e) =>
                        setBillLines((prev) =>
                          prev.map((row, i) =>
                            i === idx
                              ? { ...row, quantity: e.target.value }
                              : row,
                          ),
                        )
                      }
                    />
                  </FormField>
                </div>
                <div className="md:col-span-2">
                  <FormField label={idx === 0 ? "Unit cost" : ""}>
                    <MoneyInput
                      id={`bill-cost-${idx}`}
                      currency={currency}
                      value={line.unit_cost_minor}
                      onChange={(val) =>
                        setBillLines((prev) =>
                          prev.map((row, i) =>
                            i === idx ? { ...row, unit_cost_minor: val } : row,
                          ),
                        )
                      }
                    />
                  </FormField>
                </div>
                <div className="md:col-span-1 flex justify-end">
                  {billLines.length > 1 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      aria-label="Remove line"
                      onClick={() =>
                        setBillLines((prev) => prev.filter((_, i) => i !== idx))
                      }
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </Button>
                  )}
                </div>
              </div>
            ))}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() =>
                  setBillLines((prev) => [
                    ...prev,
                    {
                      item_id: "",
                      description: "",
                      quantity: "1",
                      unit_cost_minor: null,
                    },
                  ])
                }
              >
                <Plus size={14} aria-hidden="true" />
                Add line
              </Button>
              {(lowStockQuery.data?.data?.length ?? 0) > 0 && (
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  onClick={() => {
                    const lowItems = lowStockQuery.data?.data ?? [];
                    setBillLines(
                      lowItems.map((it) => {
                        const deficitMilli =
                          (it.reorder_level_milli ?? 0) -
                          (it.stock_on_hand_milli ?? 0);
                        const qty =
                          deficitMilli > 0
                            ? Math.ceil(deficitMilli / 1000)
                            : 1;
                        return {
                          item_id: String(it.id),
                          description: it.name,
                          quantity: String(qty),
                          unit_cost_minor: it.cost_price_minor ?? null,
                        };
                      }),
                    );
                  }}
                >
                  Load low-stock items ({lowStockQuery.data?.data?.length})
                </Button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <FormField label="Paid now (optional)">
              <MoneyInput
                id="bill-paid-now"
                currency={currency}
                value={billPaidNow}
                onChange={setBillPaidNow}
              />
            </FormField>
            <FormField label="Payment method">
              <Select
                id="bill-method"
                value={billMethod}
                onChange={(e) => setBillMethod(e.target.value)}
              >
                <option value="bank">Bank transfer</option>
                <option value="cash">Cash</option>
                <option value="upi">UPI</option>
                <option value="card">Card</option>
              </Select>
            </FormField>
          </div>
          <FormField label="Note">
            <Input
              id="bill-note"
              value={billNote}
              onChange={(e) => setBillNote(e.target.value)}
              placeholder="Optional note"
            />
          </FormField>
          {modules.includes("projects") && (
            <FormField label="Link to project (job costing, optional)">
              <Combobox
                id="bill-project"
                value={billProjectId || null}
                onValueChange={(value) => setBillProjectId(value ?? "")}
                options={projectsQuery.data.map((project) => ({ value: String(project.id), label: project.name }))}
                onQueryChange={projectsQuery.setQuery}
                filterOptions={false}
                loading={projectsQuery.isFetching}
                emptyText={projectsQuery.isError ? "Projects could not be loaded." : "No matching projects."}
                placeholder="No project"
                clearable
              />
            </FormField>
          )}
        </div>
      </Dialog>

      <Dialog
        open={payOpen}
        onOpenChange={setPayOpen}
        title="Pay supplier"
        description="Record a payment against this supplier's payable balance."
        footer={
          <>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setPayOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              pending={action.pending}
              onClick={() => void handleSavePayment()}
            >
              Record payment
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {payError && <InlineAlert tone="error">{payError}</InlineAlert>}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <FormField label="Payment date" required>
              <Input
                id="pay-date"
                type="date"
                value={payDate}
                onChange={(e) => setPayDate(e.target.value)}
              />
            </FormField>
            <FormField label="Amount" required>
              <MoneyInput
                id="pay-amt"
                currency={currency}
                value={payAmount}
                onChange={setPayAmount}
              />
            </FormField>
            <FormField label="Method">
              <Select
                id="pay-method"
                value={payMethod}
                onChange={(e) => setPayMethod(e.target.value)}
              >
                <option value="bank">Bank transfer</option>
                <option value="cash">Cash</option>
                <option value="upi">UPI</option>
                <option value="card">Card</option>
              </Select>
            </FormField>
            <FormField label="Reference #">
              <Input
                id="pay-ref"
                value={payRef}
                onChange={(e) => setPayRef(e.target.value)}
                placeholder="UTR / Cheque #"
              />
            </FormField>
          </div>
          <FormField label="Note">
            <Input
              id="pay-note"
              value={payNote}
              onChange={(e) => setPayNote(e.target.value)}
              placeholder="Optional note"
            />
          </FormField>
        </div>
      </Dialog>

      {selectedEntry && (
        <Dialog
          open
          size="lg"
          onOpenChange={(open) => {
            if (!open) {
              setSelectedEntry(null);
              setEntryEditing(false);
            }
          }}
          title={
            selectedEntry.entry_type === "BILL"
              ? `Purchase bill ${selectedEntry.reference_no}`
              : `Supplier payment ${selectedEntry.reference_no}`
          }
          description={
            selectedEntry.status === "VOID"
              ? "This ledger entry has been voided and is excluded from totals."
              : "Inspect itemized bill lines, edit dates/references, or void this entry."
          }
          footer={
            entryEditing ? (
              <>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => setEntryEditing(false)}
                >
                  Cancel edit
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  pending={action.pending}
                  onClick={() => void handleUpdateEntry()}
                >
                  Save changes
                </Button>
              </>
            ) : (
              <>
                {canEdit && selectedEntry.status !== "VOID" && (
                  <>
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => setConfirmVoidEntry(selectedEntry)}
                    >
                      Void entry
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => setEntryEditing(true)}
                    >
                      <Pencil size={15} aria-hidden="true" />
                      Edit details
                    </Button>
                  </>
                )}
                <Button
                  type="button"
                  variant="primary"
                  onClick={() => setSelectedEntry(null)}
                >
                  Close
                </Button>
              </>
            )
          }
        >
          <div className="space-y-4">
            {editEntryError && (
              <InlineAlert tone="error">{editEntryError}</InlineAlert>
            )}
            {entryEditing ? (
              <div className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <FormField label="Entry date" required>
                    <Input
                      id="edit-entry-date"
                      type="date"
                      value={editEntryDate}
                      onChange={(e) => setEditEntryDate(e.target.value)}
                    />
                  </FormField>
                  {selectedEntry.entry_type === "BILL" && (
                    <FormField label="Due date">
                      <Input
                        id="edit-entry-due-date"
                        type="date"
                        value={editDueDate}
                        onChange={(e) => setEditDueDate(e.target.value)}
                      />
                    </FormField>
                  )}
                  <FormField label="Reference #">
                    <Input
                      id="edit-entry-ref"
                      value={editReferenceNo}
                      onChange={(e) => setEditReferenceNo(e.target.value)}
                    />
                  </FormField>
                  {selectedEntry.entry_type === "BILL" ? (
                    <FormField label="Vendor invoice #">
                      <Input
                        id="edit-entry-vendor-inv"
                        value={editVendorInvoiceNo}
                        onChange={(e) =>
                          setEditVendorInvoiceNo(e.target.value)
                        }
                      />
                    </FormField>
                  ) : (
                    <FormField label="Payment method">
                      <Select
                        id="edit-entry-method"
                        value={editMethod}
                        onChange={(e) => setEditMethod(e.target.value)}
                      >
                        <option value="bank">Bank transfer</option>
                        <option value="cash">Cash</option>
                        <option value="upi">UPI</option>
                        <option value="card">Card</option>
                      </Select>
                    </FormField>
                  )}
                </div>
                {selectedEntry.entry_type === "BILL" &&
                  modules.includes("projects") && (
                    <FormField label="Project">
                      <Combobox
                        id="edit-entry-project"
                        value={editProjectId || null}
                        onValueChange={(value) => setEditProjectId(value ?? "")}
                        options={projectsQuery.data.map((project) => ({ value: String(project.id), label: project.name }))}
                        onQueryChange={projectsQuery.setQuery}
                        filterOptions={false}
                        loading={projectsQuery.isFetching}
                        emptyText={projectsQuery.isError ? "Projects could not be loaded." : "No matching projects."}
                        placeholder="No project"
                        clearable
                      />
                    </FormField>
                  )}
                <FormField label="Note">
                  <Input
                    id="edit-entry-note"
                    value={editNote}
                    onChange={(e) => setEditNote(e.target.value)}
                  />
                </FormField>
              </div>
            ) : (
              <>
                <DetailGrid
                  aria-label="Ledger entry details"
                  items={[
                    {
                      label: "Entry date",
                      value: <DateText value={selectedEntry.entry_date} />,
                    },
                    ...(selectedEntry.entry_type === "BILL"
                      ? [
                          {
                            label: "Due date",
                            value: selectedEntry.due_date ? (
                              <DateText value={selectedEntry.due_date} />
                            ) : (
                              "—"
                            ),
                          } satisfies DetailGridItem,
                        ]
                      : []),
                    { label: "Reference #", value: selectedEntry.reference_no },
                    ...(metaString(selectedEntry.meta_json, "vendor_invoice_no")
                      ? [
                          {
                            label: "Vendor invoice #",
                            value: metaString(
                              selectedEntry.meta_json,
                              "vendor_invoice_no",
                            ),
                          } satisfies DetailGridItem,
                        ]
                      : []),
                    {
                      label: "Total amount",
                      value: (
                        <MoneyText
                          minor={selectedEntry.amount_minor}
                          currency={currency}
                        />
                      ),
                    },
                    ...(selectedEntry.tax_minor
                      ? [
                          {
                            label: `Tax (${selectedEntry.tax_rate ?? 0}%)`,
                            value: (
                              <MoneyText
                                minor={selectedEntry.tax_minor}
                                currency={currency}
                              />
                            ),
                          } satisfies DetailGridItem,
                        ]
                      : []),
                    ...(selectedEntry.entry_type === "BILL" &&
                    selectedEntry.status !== "VOID"
                      ? [
                          {
                            label: "Remaining unpaid",
                            value: (
                              <MoneyText
                                minor={selectedEntry.unpaid_minor ?? 0}
                                currency={currency}
                              />
                            ),
                          } satisfies DetailGridItem,
                        ]
                      : []),
                    ...(selectedEntry.method
                      ? [
                          {
                            label: "Payment method",
                            value:
                              PAYMENT_METHOD_LABELS[selectedEntry.method] ??
                              selectedEntry.method,
                          } satisfies DetailGridItem,
                        ]
                      : []),
                    ...(selectedEntry.note
                      ? [
                          {
                            label: "Note",
                            value: selectedEntry.note,
                          } satisfies DetailGridItem,
                        ]
                      : []),
                  ]}
                />
                {readEntryLines(selectedEntry.items_json).length > 0 && (
                  <div className="space-y-2">
                    <DataTable<ParsedBillLine>
                      mode="client"
                      variant="embedded"
                      label="Bill items"
                      itemLabel={["item", "items"]}
                      data={readEntryLines(selectedEntry.items_json)}
                      getRowId={(row) => row.id}
                      columns={[
                        tableTextColumn({
                          id: "description",
                          header: "Description",
                          accessorKey: "description",
                        }),
                        tableTokenColumn({
                          id: "quantity",
                          header: "Qty",
                          accessorKey: "quantity",
                          cell: ({ row }) =>
                            formatNumber(row.original.quantity, {
                              maximumFractionDigits: 3,
                            }),
                        }),
                        tableAmountColumn({
                          id: "unit_cost_minor",
                          header: "Unit cost",
                          accessorKey: "unit_cost_minor",
                          cell: ({ row }) => (
                            <CurrencyAmount
                              minor={row.original.unit_cost_minor}
                              currency={currency}
                            />
                          ),
                        }),
                        tableAmountColumn({
                          id: "line_total_minor",
                          header: "Line total",
                          accessorFn: (row) =>
                            Math.round(row.quantity * row.unit_cost_minor),
                          cell: ({ row }) => (
                            <CurrencyAmount
                              minor={Math.round(
                                row.original.quantity *
                                  row.original.unit_cost_minor,
                              )}
                              currency={currency}
                            />
                          ),
                        }),
                      ]}
                    />
                  </div>
                )}
              </>
            )}
          </div>
        </Dialog>
      )}

      {confirmVoidEntry && (
        <ConfirmDialog
          open
          title={`Void ${confirmVoidEntry.reference_no}?`}
          description={
            confirmVoidEntry.entry_type === "BILL"
              ? "Voiding this purchase bill reverses any linked inventory stock receipts and excludes the bill from payable balances."
              : "Voiding this payment restores the supplier's open payable balance."
          }
          confirmLabel="Void entry"
          onOpenChange={(open) => {
            if (!open) setConfirmVoidEntry(null);
          }}
          onConfirm={async () => {
            try {
              const updated = await suppliersApi.voidEntry(
                store.api,
                context,
                id,
                confirmVoidEntry.id,
              );
              await Promise.all(
                supplierResources.map((r) =>
                  queryClient.invalidateQueries({
                    queryKey: queryKey(context, r),
                  }),
                ),
              );
              const refreshed = updated.entries.find(
                (e) => e.id === confirmVoidEntry.id,
              );
              setSelectedEntry(refreshed ?? null);
              setConfirmVoidEntry(null);
              toast?.notify({ tone: "success", title: "Entry voided" });
            } catch (err) {
              throw new Error(safeMessage(err), { cause: err });
            }
          }}
        />
      )}

      {editOpen && (
        <SupplierDialog
          current={supplier}
          close={() => setEditOpen(false)}
        />
      )}

      {lifecycle && <ConfirmDialog open title={`${lifecycle === "archive" ? "Archive" : "Restore"} supplier`} description={`${lifecycle === "archive" ? "Archive" : "Restore"} ${supplier.name}? Existing records remain available.`} confirmLabel={lifecycle === "archive" ? "Confirm archive" : "Confirm restore"} onOpenChange={(open) => { if (!open) setLifecycle(null); }} onConfirm={async () => { try { await suppliersApi[lifecycle](store.api, context, id); await Promise.all(supplierResources.map((resource) => queryClient.invalidateQueries({ queryKey: queryKey(context, resource) }))); setLifecycle(null); } catch (err) { throw new Error(safeMessage(err), { cause: err }); } }} />}
      {confirmDeleteOpen && (
        <ConfirmDialog
          open
          title={`Delete ${supplier.name}?`}
          description="This permanently deletes this supplier. Suppliers with existing ledger entries cannot be deleted."
          confirmLabel="Confirm deletion"
          onOpenChange={setConfirmDeleteOpen}
          onConfirm={async () => {
            try {
              await suppliersApi.remove(store.api, context, id);
              await Promise.all(
                supplierResources.map((r) =>
                  queryClient.invalidateQueries({
                    queryKey: queryKey(context, r),
                  }),
                ),
              );
              toast?.notify({ tone: "success", title: "Supplier deleted." });
              navigate(listPath);
            } catch (err) {
              throw new Error(safeMessage(err), { cause: err });
            }
          }}
        />
      )}
    </Tabs>
  );
}
