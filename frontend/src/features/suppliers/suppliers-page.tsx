import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import { useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2, Truck, Wallet } from "lucide-react";
import {
  Button,
  ConfirmDialog,
  DataTable,
  Dialog,
  ErrorState,
  FormField,
  InlineAlert,
  Input,
  ListHeader,
  MoneyText,
  RowActions,
  SummaryStrip,
  SummaryTile,
  useOptionalToast,
} from "../../design-system";
import { queryKey } from "../../auth/session";
import { useAuth } from "../../auth/provider";
import { canManage } from "../../auth/permissions";
import { useWorkspace } from "../../app/workspace-context";
import { useNewDeepLink } from "../../app/use-new-deep-link";
import { safeMessage } from "../../api/errors";
import { useResourceAction } from "../../api/resource-hooks";
import {
  supplierResources,
  suppliersApi,
  useSuppliers,
  type Supplier,
} from "../../api/suppliers";
import { PageHeader } from "../../layouts/page-templates";

export default function SuppliersPage() {
  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const toast = useOptionalToast();
  const [search, setSearch] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  useNewDeepLink(() => setCreateOpen(true));

  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [taxId, setTaxId] = useState("");
  const [termsDays, setTermsDays] = useState("30");
  const [address, setAddress] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const query = useSuppliers(search);
  const queryClient = useQueryClient();
  const action = useResourceAction();
  const canCreate = canManage(role) || role === "member";
  const canDelete = canManage(role);
  const currency = organization.currency;
  const [removing, setRemoving] = useState<Supplier | null>(null);

  const rows = query.data?.data ?? [];
  const totalPayable = query.data?.total_payable_minor ?? 0;

  const columns = useMemo<ColumnDef<Supplier>[]>(
    () => [
      {
        id: "name",
        header: "Supplier",
        accessorKey: "name",
        cell: ({ row }) => (
          <Link
            to={`/org/${context.orgId}/suppliers/${row.original.id}`}
            className="font-medium underline-offset-4 hover:underline"
          >
            {row.original.name}
          </Link>
        ),
      },
      {
        id: "phone",
        header: "Phone",
        accessorKey: "phone",
        cell: ({ row }) => row.original.phone || "—",
      },
      {
        id: "tax_id",
        header: "Tax / GST ID",
        accessorKey: "tax_id",
        cell: ({ row }) => row.original.tax_id || "—",
      },
      {
        id: "bill_count",
        header: "Bills",
        accessorKey: "bill_count",
        meta: { align: "right" },
        cell: ({ row }) => row.original.bill_count ?? 0,
      },
      {
        id: "payable_minor",
        header: "Balance payable",
        accessorKey: "payable_minor",
        meta: { align: "right" },
        cell: ({ row }) => (
          <MoneyText
            minor={row.original.payable_minor ?? 0}
            currency={currency}
          />
        ),
      },
      ...(canDelete
        ? [
            {
              id: "actions",
              header: "",
              cell: ({ row }: { row: { original: Supplier } }) => (
                <RowActions
                  subject={row.original.name}
                  items={[
                    {
                      label: "Delete supplier",
                      icon: <Trash2 />,
                      destructive: true,
                      disabled: (row.original.bill_count ?? 0) > 0,
                      disabledReason:
                        (row.original.bill_count ?? 0) > 0
                          ? "Suppliers with recorded bills cannot be deleted."
                          : undefined,
                      onSelect: () => setRemoving(row.original),
                    },
                  ]}
                />
              ),
            },
          ]
        : []),
    ],
    [canDelete, context.orgId, currency],
  );

  async function handleCreate() {
    if (!name.trim()) {
      setFormError("Supplier name is required.");
      return;
    }
    setFormError(null);
    const parsedTerms = Number.parseInt(termsDays, 10);
    const ok = await action.run(
      async () => {
        await suppliersApi.create(store.api, context, {
          name: name.trim(),
          phone: phone.trim() || undefined,
          email: email.trim() || undefined,
          tax_id: taxId.trim() || undefined,
          payment_terms_days: Number.isFinite(parsedTerms)
            ? Math.max(0, parsedTerms)
            : 30,
          address: address.trim() || undefined,
        });
      },
      supplierResources,
      "",
    );
    if (!ok) {
      setFormError("Could not save supplier. Please try again.");
      return;
    }
    toast?.notify({ tone: "success", title: `Added ${name.trim()}` });
    setName("");
    setPhone("");
    setEmail("");
    setTaxId("");
    setTermsDays("30");
    setAddress("");
    setCreateOpen(false);
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Suppliers & Payables"
        description="Track vendors, record purchase bills that restock inventory, and settle supplier balances."
        actions={
          canCreate ? (
            <Button
              type="button"
              variant="primary"
              onClick={() => setCreateOpen(true)}
            >
              <Plus size={16} aria-hidden="true" />
              New supplier
            </Button>
          ) : undefined
        }
      />

      <SummaryStrip label="Accounts payable summary">
        <SummaryTile
          scope="suppliers"
          label="Total payable"
          icon={Wallet}
          pending={query.isLoading}
          value={<MoneyText minor={totalPayable} currency={currency} />}
        />
        <SummaryTile
          scope="suppliers"
          label="Active suppliers"
          icon={Truck}
          pending={query.isLoading}
          value={query.data?.count ?? 0}
        />
      </SummaryStrip>

      <div className="flex flex-wrap items-center justify-between gap-4">
        <ListHeader title="Vendors" objectLabel="supplier" />
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search suppliers by name or phone"
          aria-label="Search suppliers"
        />
      </div>

      {query.isError ? (
        <ErrorState
          description={safeMessage(query.error)}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <DataTable<Supplier>
          mode="client"
          label="Suppliers"
          columns={columns}
          data={rows}
          loading={query.isLoading}
          getRowId={(r) => String(r.id)}
          emptyAction={
            canCreate ? (
              <Button
                type="button"
                variant="primary"
                onClick={() => setCreateOpen(true)}
              >
                New supplier
              </Button>
            ) : undefined
          }
        />
      )}

      <Dialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        title="New supplier"
        description="Add a vendor to track purchase bills and stock receipts."
        footer={
          <>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setCreateOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              pending={action.pending}
              onClick={() => void handleCreate()}
            >
              Save supplier
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {formError && <InlineAlert tone="error">{formError}</InlineAlert>}
          <FormField label="Supplier name" required>
            <Input
              id="sup-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Metro Wholesale Distributors"
            />
          </FormField>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <FormField label="Phone">
              <Input
                id="sup-phone"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="Phone number"
              />
            </FormField>
            <FormField label="Email">
              <Input
                id="sup-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="accounts@supplier.com"
              />
            </FormField>
            <FormField label="Tax / GST ID">
              <Input
                id="sup-tax"
                value={taxId}
                onChange={(e) => setTaxId(e.target.value)}
                placeholder="GSTIN / TRN"
              />
            </FormField>
            <FormField label="Payment terms (days)">
              <Input
                id="sup-terms"
                type="number"
                min={0}
                value={termsDays}
                onChange={(e) => setTermsDays(e.target.value)}
              />
            </FormField>
          </div>
          <FormField label="Address">
            <Input
              id="sup-addr"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="Street, city"
            />
          </FormField>
        </div>
      </Dialog>

      {removing && (
        <ConfirmDialog
          open
          title={`Delete ${removing.name}?`}
          description="This permanently deletes this supplier. Suppliers with existing purchase bills cannot be deleted."
          confirmLabel="Confirm deletion"
          onOpenChange={(open) => {
            if (!open) setRemoving(null);
          }}
          onConfirm={async () => {
            try {
              await suppliersApi.remove(store.api, context, removing.id);
              await Promise.all(
                supplierResources.map((r) =>
                  queryClient.invalidateQueries({
                    queryKey: queryKey(context, r),
                  }),
                ),
              );
              toast?.notify({ tone: "success", title: "Supplier deleted." });
              setRemoving(null);
            } catch (err) {
              throw new Error(safeMessage(err), { cause: err });
            }
          }}
        />
      )}
    </div>
  );
}
