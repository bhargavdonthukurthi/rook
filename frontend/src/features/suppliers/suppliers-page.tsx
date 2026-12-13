import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import { useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Trash2, Truck, Wallet } from "lucide-react";
import {
  Button,
  ConfirmDialog,
  CurrencyAmount,
  DataTable,
  ErrorState,
  ListHeader,
  MoneyText,
  RowActions,
  FilterField,
  Select,
  SummaryStrip,
  SummaryTile,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
  useOptionalToast,
} from "../../design-system";
import { queryKey } from "../../auth/session";
import { useAuth } from "../../auth/provider";
import { canManage } from "../../auth/permissions";
import { useWorkspace } from "../../app/workspace-context";
import { orgTaxJurisdiction, shortTaxIdLabel } from "../../domain/sales-tax";
import { useNewDeepLink } from "../../app/use-new-deep-link";
import { safeMessage } from "../../api/errors";
import {
  supplierResources,
  suppliersApi,
  useSuppliers,
  type Supplier,
} from "../../api/suppliers";
import { ListPage } from "../../layouts";
import { SupplierDialog } from "./supplier-dialog";

export default function SuppliersPage() {
  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const toast = useOptionalToast();
  const [editing, setEditing] = useState<Supplier | "new" | null>(null);
  useNewDeepLink(() => setEditing("new"));

  const query = useSuppliers();
  const queryClient = useQueryClient();
  const canCreate = canManage(role) || role === "member";
  const canDelete = canManage(role);
  const currency = organization.currency;
  const taxLabel = shortTaxIdLabel(orgTaxJurisdiction(organization));
  const [removing, setRemoving] = useState<Supplier | null>(null);
  const [lifecycle, setLifecycle] = useState<{supplier: Supplier; kind: "archive" | "restore"} | null>(null);
  const [showArchived, setShowArchived] = useState(false);

  const rows = (query.data?.data ?? []).filter((supplier) => Boolean(supplier.archived_at) === showArchived);
  const totalPayable = query.data?.total_payable_minor ?? 0;

  const columns = useMemo<ColumnDef<Supplier>[]>(
    () => [
      tableTextColumn({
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
      }),
      tableTokenColumn({
        id: "phone",
        header: "Phone",
        accessorKey: "phone",
        cell: ({ row }) => row.original.phone || "—",
      }),
      tableTokenColumn({
        id: "tax_id",
        header: taxLabel,
        accessorKey: "tax_id",
        cell: ({ row }) => row.original.tax_id || "—",
      }),
      tableAmountColumn({
        id: "bill_count",
        header: "Bills",
        accessorKey: "bill_count",
        cell: ({ row }) => row.original.bill_count ?? 0,
      }),
      tableAmountColumn({
        id: "payable_minor",
        header: "Balance payable",
        accessorKey: "payable_minor",
        cell: ({ row }) => (
          <CurrencyAmount
            minor={row.original.payable_minor ?? 0}
            currency={currency}
          />
        ),
      }),
      ...(canCreate || canDelete
        ? [
            tableTokenColumn<Supplier>(
              {
                id: "actions",
                header: "",
                cell: ({ row }) => (
                  <RowActions
                    subject={row.original.name}
                    primary={
                      canCreate && !row.original.archived_at
                        ? {
                            label: "Edit",
                            icon: <Pencil />,
                            onSelect: () => setEditing(row.original),
                          }
                        : undefined
                    }
                    items={
                      canDelete
                        ? [
                            { label: row.original.archived_at ? "Restore supplier" : "Archive supplier", onSelect: () => setLifecycle({ supplier: row.original, kind: row.original.archived_at ? "restore" : "archive" }) },
                            ...(row.original.archived_at ? [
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
                            }] : []),
                          ]
                        : []
                    }
                  />
                ),
              },
              "actions",
            ),
          ]
        : []),
    ],
    [canCreate, canDelete, context.orgId, currency, taxLabel],
  );

  return (
    <ListPage
      title="Suppliers & Payables"
      description="Track vendors, record purchase bills that restock inventory, and settle supplier balances."
      metrics={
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
      }
      filters={
        <ListHeader
          icon={<Truck />}
          objectLabel="Suppliers"
          title="Vendors"
          primaryAction={
            canCreate && !showArchived ? (
              <Button
                type="button"
                variant="primary"
                onClick={() => setEditing("new")}
              >
                <Plus size={16} aria-hidden="true" />
                New supplier
              </Button>
            ) : undefined
          }
        />
      }
    >
      {query.isError ? (
        <ErrorState
          description={safeMessage(query.error)}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <DataTable<Supplier>
          mode="client"
          label="Suppliers"
          itemLabel={["supplier", "suppliers"]}
          columns={columns}
          data={rows}
          filters={<FilterField label="View"><Select value={showArchived ? "archived" : "active"} onChange={(event) => setShowArchived(event.target.value === "archived")}><option value="active">Active suppliers</option><option value="archived">Archived suppliers</option></Select></FilterField>}
          loading={query.isLoading}
          getRowId={(r) => String(r.id)}
          emptyAction={
            canCreate ? (
              <Button
                type="button"
                variant="primary"
                onClick={() => setEditing("new")}
              >
                New supplier
              </Button>
            ) : undefined
          }
        />
      )}

      {editing && (
        <SupplierDialog
          current={editing === "new" ? undefined : editing}
          close={() => setEditing(null)}
        />
      )}

      {lifecycle && <ConfirmDialog open title={`${lifecycle.kind === "archive" ? "Archive" : "Restore"} supplier`} description={`${lifecycle.kind === "archive" ? "Archive" : "Restore"} ${lifecycle.supplier.name}? Existing records remain available.`} confirmLabel={lifecycle.kind === "archive" ? "Confirm archive" : "Confirm restore"} onOpenChange={(open) => { if (!open) setLifecycle(null); }} onConfirm={async () => { try { await suppliersApi[lifecycle.kind](store.api, context, lifecycle.supplier.id); await Promise.all(supplierResources.map((resource) => queryClient.invalidateQueries({ queryKey: queryKey(context, resource) }))); setLifecycle(null); } catch (err) { throw new Error(safeMessage(err), { cause: err }); } }} />}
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
    </ListPage>
  );
}
