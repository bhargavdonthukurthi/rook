import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import { useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Trash2, Truck, Wallet, AlertTriangle } from "lucide-react";
import {
  Badge,
  Button,
  ConfirmDialog,
  CurrencyAmount,
  DataTable,
  ErrorState,
  ListHeader,
  MoneyText,
  FilterField,
  RowActions,
  Select,
  StatusBadge,
  SummaryStrip,
  SummaryTile,
  readTableState,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
  useOptionalToast,
  writeTableState,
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
import { ModuleReportPage } from "../../layouts/module-report";
import { SupplierDialog } from "./supplier-dialog";

export default function SuppliersPage() {
  const [params] = useSearchParams();
  return params.get("section") === "report" ? <SuppliersReport /> : <SupplierRecords />;
}

function SupplierRecords() {
  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const toast = useOptionalToast();
  const [editing, setEditing] = useState<Supplier | "new" | null>(null);
  useNewDeepLink(() => setEditing("new"));

  const [params, setParams] = useSearchParams();
  const showArchived = params.get("show") === "archived";
  const category = params.get("category") ?? "";
  const tableState = readTableState(params);
  const query = useSuppliers(tableState.globalFilter, category);
  const allCategories = useSuppliers("", "");
  const queryClient = useQueryClient();
  const canCreate = canManage(role) || role === "member";
  const canDelete = canManage(role);
  const currency = organization.currency;
  const taxLabel = shortTaxIdLabel(orgTaxJurisdiction(organization));
  const [removing, setRemoving] = useState<Supplier | null>(null);
  const [lifecycle, setLifecycle] = useState<{supplier: Supplier; kind: "archive" | "restore"} | null>(null);
  function setShowArchived(archived: boolean) {
    const updated = new URLSearchParams(params);
    if (archived) updated.set("show", "archived");
    else updated.delete("show");
    updated.delete("table.page");
    setParams(updated, { replace: true });
  }
  function setCategory(nextCategory: string) {
    const updated = new URLSearchParams(params);
    if (nextCategory) updated.set("category", nextCategory);
    else updated.delete("category");
    updated.delete("table.page");
    setParams(updated, { replace: true });
  }
  const categories = useMemo(() => {
    const values = new Set<string>();
    for (const s of allCategories.data?.data ?? []) {
      const cat =
        typeof s.meta_json?.category === "string"
          ? s.meta_json.category.trim()
          : "";
      if (cat) values.add(cat);
    }
    if (category) values.add(category);
    return [...values].sort((a, b) => a.localeCompare(b));
  }, [allCategories.data, category]);

  const rows = (query.data?.data ?? []).filter((supplier) => Boolean(supplier.archived_at) === showArchived);

  const columns = useMemo<ColumnDef<Supplier>[]>(
    () => [
      tableTextColumn({
        id: "name",
        enableHiding: false,
        header: "Supplier",
        accessorKey: "name",
        cell: ({ row }) => {
          const meta = row.original.meta_json;
          const code = typeof meta?.vendor_code === "string" ? meta.vendor_code.trim() : "";
          const cat = typeof meta?.category === "string" ? meta.category.trim() : "";
          return (
            <div className="flex flex-col gap-0.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <Link
                  to={`/org/${context.orgId}/suppliers/${row.original.id}`}
                  className="font-medium underline-offset-4 hover:underline"
                >
                  {row.original.name}
                </Link>
                {code && (
                  <Badge tone="neutral">{code}</Badge>
                )}
              </div>
              {cat && <span className="text-xs text-muted-foreground">{cat}</span>}
            </div>
          );
        },
      }),
      tableTextColumn({
        id: "contact",
        header: "Contact",
        cell: ({ row }) => {
          const contactName =
            typeof row.original.meta_json?.primary_contact_name === "string"
              ? row.original.meta_json.primary_contact_name.trim()
              : "";
          return (
            <div className="flex flex-col text-xs">
              {contactName && <span className="font-medium text-sm">{contactName}</span>}
              <span className="text-muted-foreground">
                {row.original.phone || row.original.email || "—"}
              </span>
            </div>
          );
        },
      }),
      tableTokenColumn({
        id: "tax_id",
        header: taxLabel,
        accessorKey: "tax_id",
        cell: ({ row }) => row.original.tax_id || "—",
      }),
      tableTokenColumn({
        id: "status",
        header: "Status",
        accessorKey: "status",
        cell: ({ row }) => (
          <StatusBadge domain="supplier" value={row.original.status || "Active"} />
        ),
      }),
      tableAmountColumn({
        id: "bill_count",
        header: "Bills",
        accessorKey: "bill_count",
        cell: ({ row }) => row.original.bill_count ?? 0,
      }),
      tableAmountColumn({
        id: "overdue_minor",
        header: "Overdue",
        accessorKey: "overdue_minor",
        cell: ({ row }) =>
          (row.original.overdue_minor ?? 0) > 0 ? (
            <span className="text-destructive font-medium">
              <CurrencyAmount minor={row.original.overdue_minor} currency={currency} />
            </span>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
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
      operational
      title="Suppliers & Payables"
      description="Track vendors, record purchase bills that restock inventory, and settle supplier balances."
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
          operational={{ userId: context.userId, orgId: context.orgId, tableId: "suppliers" }}
          mode="client"
          label="Suppliers"
          state={tableState}
          onStateChange={(state) => setParams(writeTableState(params, state), { replace: true })}
          itemLabel={["supplier", "suppliers"]}
          filterChips={[
            ...(showArchived
              ? [
                  {
                    id: "archived",
                    label: "Archived suppliers",
                    onRemove: () => setShowArchived(false),
                  },
                ]
              : []),
            ...(category
              ? [
                  {
                    id: "category",
                    label: `Category: ${category}`,
                    onRemove: () => setCategory(""),
                  },
                ]
              : []),
          ]}
          isFiltered={showArchived || category !== ""}
          onClearAllFilters={(next) => {
            const updated = writeTableState(params, next);
            updated.delete("show");
            updated.delete("category");
            setParams(updated, { replace: true });
          }}
          columns={columns}
          data={rows}
          filters={
            <>
              <FilterField label="Category">
                <Select
                  value={category}
                  onChange={(event) => setCategory(event.target.value)}
                >
                  <option value="">All categories</option>
                  {categories.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </Select>
              </FilterField>
              <FilterField label="View">
                <Select
                  value={showArchived ? "archived" : "active"}
                  onChange={(event) =>
                    setShowArchived(event.target.value === "archived")
                  }
                >
                  <option value="active">Active suppliers</option>
                  <option value="archived">Archived suppliers</option>
                </Select>
              </FilterField>
            </>
          }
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

function SuppliersReport() {
  const { organization } = useWorkspace();
  const query = useSuppliers();
  const data = query.data;
  return (
    <ModuleReportPage title="Suppliers and payables report">
      {query.isError ? (
        <ErrorState description={safeMessage(query.error)} onRetry={() => void query.refetch()} />
      ) : (
        <SummaryStrip label="Accounts payable summary">
          <SummaryTile label="Total payable" scope="suppliers" icon={Wallet} pending={query.isLoading}
            value={data ? <MoneyText minor={data.total_payable_minor ?? 0} currency={organization.currency} /> : "Unavailable"} />
          <SummaryTile label="Overdue payable" scope="suppliers" icon={AlertTriangle}
            tone={(data?.total_overdue_minor ?? 0) > 0 ? "danger" : "neutral"} pending={query.isLoading}
            value={data ? <MoneyText minor={data.total_overdue_minor ?? 0} currency={organization.currency} /> : "Unavailable"} />
          <SummaryTile label="Active suppliers" scope="suppliers" icon={Truck} pending={query.isLoading}
            value={data?.count ?? "Unavailable"} />
        </SummaryStrip>
      )}
    </ModuleReportPage>
  );
}
