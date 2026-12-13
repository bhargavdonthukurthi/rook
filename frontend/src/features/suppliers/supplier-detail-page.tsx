import { useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import { useQueryClient } from "@tanstack/react-query";
import {
  Banknote,
  FilePlus2,
  Pencil,
  Plus,
  Receipt,
  Trash2,
  Truck,
  Wallet,
} from "lucide-react";
import {
  Badge,
  Breadcrumbs,
  Button,
  ConfirmDialog,
  CurrencyAmount,
  DataTable,
  DateText,
  DetailGrid,
  DetailPanel,
  Dialog,
  ErrorState,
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
  SummaryStrip,
  SummaryTile,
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
import { orgTaxJurisdiction, shortTaxIdLabel } from "../../domain/sales-tax";
import { parseBankDetails } from "../../domain/bank-details";
import { maskSecret } from "../employees/public";
import { safeMessage } from "../../api/errors";
import { useItems } from "../../api/items";
import { useProjects, useResourceAction } from "../../api/resource-hooks";
import {
  supplierResources,
  suppliersApi,
  useSupplierStatement,
  type PurchaseEntry,
} from "../../api/suppliers";
import { SupplierDialog } from "./supplier-dialog";

type BillLineDraft = {
  item_id: string;
  description: string;
  quantity: string;
  unit_cost_minor: number | null;
};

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
  const [taxRevealed, setTaxRevealed] = useState(false);
  const [bankRevealed, setBankRevealed] = useState(false);

  const query = useSupplierStatement(id);
  const itemsQuery = useItems({ limit: 200, offset: 0 });
  const lowStockQuery = useItems(
    { stock: "low", limit: 50, offset: 0 },
    billOpen && modules.includes("inventory"),
  );
  const projectsQuery = useProjects(billOpen && modules.includes("projects"));
  const action = useResourceAction();

  const defaultDate = String(today(organization));
  const [billDate, setBillDate] = useState<string>(defaultDate);
  const [billRef, setBillRef] = useState("");
  const [billProjectId, setBillProjectId] = useState("");
  const [billNote, setBillNote] = useState("");
  const [billPaidNow, setBillPaidNow] = useState<number | null>(null);
  const [billMethod, setBillMethod] = useState("bank");
  const [billLines, setBillLines] = useState<BillLineDraft[]>([
    { item_id: "", description: "", quantity: "1", unit_cost_minor: null },
  ]);
  const [billError, setBillError] = useState<string | null>(null);

  const [payDate, setPayDate] = useState<string>(defaultDate);
  const [payAmount, setPayAmount] = useState<number | null>(null);
  const [payMethod, setPayMethod] = useState("bank");
  const [payRef, setPayRef] = useState("");
  const [payNote, setPayNote] = useState("");
  const [payError, setPayError] = useState<string | null>(null);

  const items = itemsQuery.data?.data ?? [];

  const columns = useMemo<ColumnDef<PurchaseEntry>[]>(
    () => [
      tableTokenColumn({
        id: "entry_date",
        header: "Date",
        accessorKey: "entry_date",
        cell: ({ row }) => <DateText value={row.original.entry_date} />,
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

    const ok = await action.run(
      async () => {
        await suppliersApi.recordBill(store.api, context, id, {
          entry_date: billDate,
          reference_no: billRef.trim() || undefined,
          note: billNote.trim(),
          lines: validLines,
          paid_now_minor: billPaidNow ?? 0,
          method: (billPaidNow ?? 0) > 0 ? billMethod : undefined,
          project_id: billProjectId ? Number(billProjectId) : undefined,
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
    setBillProjectId("");
    setBillNote("");
    setBillPaidNow(null);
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

  const highlightFields: HighlightField[] = [
    { label: "Phone", value: supplier.phone },
    {
      label: "Email",
      value: supplier.email ? (
        <a href={`mailto:${supplier.email}`}>{supplier.email}</a>
      ) : undefined,
    },
    { label: "Payment terms", value: `${supplier.payment_terms_days} days` },
    {
      label: "Total billed",
      value: (
        <MoneyText
          minor={summary?.total_billed_minor ?? 0}
          currency={currency}
        />
      ),
    },
    {
      label: "Total paid",
      value: (
        <MoneyText
          minor={summary?.total_paid_minor ?? 0}
          currency={currency}
        />
      ),
    },
    {
      label: "Balance payable",
      value: (
        <MoneyText minor={summary?.balance_minor ?? 0} currency={currency} />
      ),
    },
  ];

  const taxLabel = shortTaxIdLabel(orgTaxJurisdiction(organization));
  const hasSensitiveTax = Boolean(supplier.tax_id.trim());
  const profileItems: DetailGridItem[] = [
    { label: "Supplier name", value: supplier.name },
    { label: "Phone", value: supplier.phone },
    {
      label: "Email",
      value: supplier.email ? (
        <a href={`mailto:${supplier.email}`}>{supplier.email}</a>
      ) : undefined,
    },
    { label: "Payment terms", value: `${supplier.payment_terms_days} days` },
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
      label: "Address",
      value: supplier.address ? (
        <span className="whitespace-pre-line">{supplier.address}</span>
      ) : undefined,
    },
  ];

  const bankFields = parseBankDetails(supplier.notes ?? "");
  const hasSensitiveBank = bankFields.some((f) => f.sensitive);
  const bankItems: DetailGridItem[] = bankFields.map((field) => {
    if (!field.sensitive) {
      return { label: field.label, value: field.value };
    }
    return {
      label: field.label,
      kind: "masked",
      mask: maskSecret(field.value),
      revealedValue: bankRevealed ? (
        field.mono ? (
          <span className="detail-field-mono">{field.value}</span>
        ) : (
          field.value
        )
      ) : undefined,
    };
  });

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
                    onClick={() => setBillOpen(true)}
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
          <SummaryStrip label="Supplier ledger summary">
            <SummaryTile
              scope="supplier-detail"
              label="Total billed"
              icon={Receipt}
              pending={query.isLoading}
              value={
                <MoneyText
                  minor={summary?.total_billed_minor ?? 0}
                  currency={currency}
                />
              }
            />
            <SummaryTile
              scope="supplier-detail"
              label="Total paid"
              icon={Banknote}
              pending={query.isLoading}
              value={
                <MoneyText
                  minor={summary?.total_paid_minor ?? 0}
                  currency={currency}
                />
              }
            />
            <SummaryTile
              scope="supplier-detail"
              label="Balance payable"
              icon={Wallet}
              pending={query.isLoading}
              value={
                <MoneyText
                  minor={summary?.balance_minor ?? 0}
                  currency={currency}
                />
              }
            />
          </SummaryStrip>

          <RelatedList
            title="Supplier ledger"
            count={entries.length}
            state={entries.length === 0 ? "empty" : "ready"}
            emptyText="No bills or payments recorded for this supplier yet."
            flush
            onNew={canEdit && !supplier.archived_at ? () => setBillOpen(true) : undefined}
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
            title="Supplier profile"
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
            <DetailGrid aria-label="Supplier profile" items={profileItems} />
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
                onChange={(e) => setBillDate(e.target.value)}
              />
            </FormField>
            <FormField label="Supplier bill #">
              <Input
                id="bill-ref"
                value={billRef}
                onChange={(e) => setBillRef(e.target.value)}
                placeholder="Auto if empty"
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
              <Select
                id="bill-project"
                value={billProjectId}
                onChange={(e) => setBillProjectId(e.target.value)}
              >
                <option value="">No project</option>
                {(projectsQuery.data ?? []).map((p) => (
                  <option key={p.id} value={String(p.id)}>
                    {p.name}
                  </option>
                ))}
              </Select>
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
