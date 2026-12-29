import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Button, ConfirmDialog, DataTable, ErrorState, FilterField, Input, LoadingState, Select } from "../../design-system";
import { SettingsSection } from "../../layouts";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { safeMessage } from "../../api/errors";
import { employeesApi } from "../../api/employees";
import { projectsApi } from "../../api/projects";
import { clientsApi } from "../../api/clients";
import { suppliersApi } from "../../api/suppliers";
import { itemsApi } from "../../api/items";
import { priceListsApi } from "../../api/price-lists";
import { timesheetsApi } from "../../api/timesheets";
import { financeApi } from "../../api/employee-finance";
import { payrollApi } from "../../api/payroll";
import { letterDraftsApi, lettersApi } from "../../api/letters";
import { documentsApi, paymentsApi } from "../../api/documents";
import { formatMoney } from "../../domain/money";
import { goodsApi } from "../../api/goods";
import { recurringApi } from "../../api/recurring";
import { proformasApi } from "../../api/proformas";
import { settingsApi } from "../../api/settings";
import { billingApi } from "../../api/billing";
import { documentTemplatesApi } from "../../api/document-templates";

const choices = [
  { id: "taxes", label: "Tax rates", module: "*" },
  { id: "templates", label: "Document templates", module: "*" },
  { id: "employees", label: "Employees", module: "employees" },
  { id: "compensations", label: "Compensation revisions", module: "employees" },
  { id: "employeeDocuments", label: "Employee documents", module: "employees" },
  { id: "employeeAttachments", label: "Employee files", module: "employees" },
  { id: "projects", label: "Projects", module: "projects" },
  { id: "contracts", label: "Contracts", module: "projects" },
  { id: "contractItems", label: "Contract items", module: "projects" },
  { id: "changeOrders", label: "Change orders", module: "projects" },
  { id: "milestones", label: "Project milestones", module: "projects" },
  { id: "expenses", label: "Project expenses", module: "projects" },
  { id: "clients", label: "Clients", module: "clients" },
  { id: "suppliers", label: "Suppliers", module: "suppliers" },
  { id: "items", label: "Items", module: "price_book" },
  { id: "priceLists", label: "Price lists", module: "price_book" },
  { id: "timesheets", label: "Timesheets", module: "timesheets" },
  { id: "advances", label: "Advance requests", module: "employees" },
  { id: "loans", label: "Loan requests", module: "employees" },
  { id: "reimbursements", label: "Reimbursement requests", module: "employees" },
  { id: "payroll", label: "Pay runs", module: "payroll" },
  { id: "payGroups", label: "Pay groups", module: "payroll" },
  { id: "payRules", label: "Pay rate rules", module: "payroll" },
  { id: "letters", label: "Letters", module: "letters" },
  { id: "letterDrafts", label: "Document drafts", module: "letters" },
  { id: "quote", label: "Quotes", module: "quotes" },
  { id: "invoice", label: "Invoices", module: "invoices" },
  { id: "credit_note", label: "Credit notes", module: "invoices" },
  { id: "proforma", label: "Proformas", module: "invoices" },
  { id: "payments", label: "Payments", module: "payments" },
  { id: "paymentReversals", label: "Reversed payments", module: "payments" },
  { id: "goods", label: "Goods ledger entries", module: "goods_ledger" },
  { id: "recurring", label: "Recurring schedules", module: "invoices" },
] as const;
type Kind = typeof choices[number]["id"];
type RecordRow = { id: number; name: string; canDelete?: boolean; deleteReason?: string | null; deletionPending?: boolean; canReverse?: boolean; canRestore?: boolean; groupSize?: number };

export function CleanupSection() {
  const { context, modules } = useWorkspace();
  const { store } = useAuth();
  const queryClient = useQueryClient();
  const available = choices.filter((choice) => choice.id === "templates" ? ["quotes", "invoices", "letters", "sales", "customer_accounts", "payments"].some((module) => modules.includes(module)) : (choice.module === "*" || modules.includes(choice.module)));
  const [selection, setSelection] = useState<Kind | "">("");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [search]);
  const [page, setPage] = useState(0);
  const [activeRules, setActiveRules] = useState(false);
  const [intent, setIntent] = useState<{ kind: "archive" | "restore" | "delete" | "reverse"; row: RecordRow } | null>(null);
  const selected = available.some((choice) => choice.id === selection) ? selection : "";
  const query = useQuery({
    queryKey: queryKey(context, "cleanup", selected, page, activeRules, debouncedSearch),
    enabled: !!selected && selected !== "templates",
    queryFn: async (): Promise<{ rows: RecordRow[]; hasMore: boolean }> => {
      const api = store.api;
      if (selected === "taxes") return { rows: (await settingsApi.archivedTaxes(api, context)).map((row) => ({ id: row.id, name: `${row.name} · ${row.percent}%` })), hasMore: false };
      if (selected === "employeeDocuments" || selected === "employeeAttachments") return { rows: (await employeesApi.archivedEmployeeFiles(api, context, selected === "employeeDocuments" ? "documents" : "attachments")).map((row) => ({ id: row.id, name: row.name, canDelete: row.can_delete, deleteReason: row.delete_reason, deletionPending: row.deletion_pending })), hasMore: false };
      if (selected === "compensations") return { rows: (await employeesApi.archivedCompensations(api, context)).map((row) => ({ id: row.id, name: `${row.employee_name} · ${row.effective_from}`, canDelete: false })), hasMore: false };
      if (selected === "employees") {
        const records = await employeesApi.archived(api, context, debouncedSearch, page * 100);
        return { rows: records.slice(0, 100), hasMore: records.length > 100 };
      }
      if (selected === "contracts" || selected === "contractItems" || selected === "changeOrders") {
        const kind = selected === "contracts" ? "contracts" : selected === "contractItems" ? "items" : "changes";
        const records = await billingApi.archivedRecords(api, context, kind, { q: debouncedSearch, limit: 101, offset: page * 100 });
        return { rows: records.slice(0, 100).map((row) => ({ id: row.id, name: row.name, canDelete: row.can_delete })), hasMore: records.length > 100 };
      }
      if (selected === "milestones" || selected === "expenses") {
        const records = await projectsApi.archivedRecords(api, context, selected, { q: debouncedSearch, limit: 101, offset: page * 100 });
        return { rows: records.slice(0, 100).map((row) => ({ id: row.id, name: `${row.project_name} · ${row.name}`, canDelete: row.can_delete })), hasMore: records.length > 100 };
      }
      if (selected === "projects" || selected === "clients") {
        const params = { archived: true, q: debouncedSearch, limit: 100, offset: page * 100 };
        const result = selected === "projects" ? await projectsApi.search(api, context, params) : await clientsApi.search(api, context, params);
        return { rows: result.data, hasMore: result.total > (page + 1) * 100 };
      }
      if (selected === "suppliers") {
        const records = await suppliersApi.archived(api, context, debouncedSearch, page * 100);
        return { rows: records.slice(0, 100), hasMore: records.length > 100 };
      }
      if (selected === "timesheets") {
        const records = await timesheetsApi.archived(api, context, { q: debouncedSearch, limit: 101, offset: page * 100 });
        return { rows: records.slice(0, 100).map((row) => ({ id: row.id, name: `${row.employee_name} · ${row.work_date} · ${row.total_hours} h`, canDelete: !["APPROVED", "LOCKED"].includes(row.status) && !row.invoice_id })), hasMore: records.length > 100 };
      }
      if (selected === "payRules" && activeRules) return { rows: (await employeesApi.payRateRules(api, context)).map((row) => ({ id: row.id, name: `${row.rule_type} rule #${row.id}`, canDelete: false })), hasMore: false };
      if (selected === "payGroups" || selected === "payRules") return { rows: (await employeesApi.archivedPayrollSetup(api, context, selected === "payGroups" ? "groups" : "rules")).map((row) => ({ id: row.id, name: row.name, canDelete: row.can_delete })), hasMore: false };
      if (selected === "payroll") return { rows: (await payrollApi.list(api, context)).filter((row) => !!row.archived_at).map((row) => ({ id: row.id, name: `${row.run_number} · ${row.title}`, canDelete: ["DRAFT", "CALCULATED", "CANCELLED"].includes(row.status) })), hasMore: false };
      if (selected === "letters") {
        const rows = await lettersApi.list(api, context, undefined, { archived: true, q: debouncedSearch, limit: 200, offset: page * 200 });
        return { rows: rows.map((row) => ({ id: row.id, name: `${row.subject || row.letter_type} · ${row.candidate_name || "Recipient"}` })), hasMore: rows.length === 200 };
      }
      if (selected === "letterDrafts") {
        const rows = await letterDraftsApi.list(api, context, undefined, true, { q: debouncedSearch, limit: 101, offset: page * 100 });
        return { rows: rows.slice(0, 100).map((row) => ({ id: row.id, name: row.title || "Untitled document" })), hasMore: rows.length > 100 };
      }
      if (selected === "quote" || selected === "invoice" || selected === "credit_note") {
        const result = await documentsApi.listAnyPaged(api, context, selected, undefined, { archived: true, q: debouncedSearch, limit: 100, offset: page * 100 });
        return { rows: result.data.map((row) => ({ id: row.id, name: `${row.reference || "Draft"} · ${row.recipient || "Recipient"}`, canDelete: row.status === "draft" })), hasMore: result.total > (page + 1) * 100 };
      }
      if (selected === "proforma") {
        const result = await proformasApi.archived(api, context, { q: debouncedSearch, limit: 100, offset: page * 100 });
        return { rows: result.data.map((row) => ({ id: row.id, name: row.reference, canDelete: !row.issued_at, deleteReason: row.issued_at ? "Issued proformas must be retained." : null })), hasMore: result.has_more };
      }
      if (selected === "recurring") return { rows: (await recurringApi.list(api, context)).data.filter((row) => !!row.archived_at).map((row) => ({ id: row.id, name: row.title, canDelete: !row.last_run_at })), hasMore: false };
      if (selected === "payments") return { rows: (await paymentsApi.archived(api, context)).map((row) => ({ id: row.id, name: `${row.invoice_ref || "Invoice"} · ${row.payment_date} · ${formatMoney(row.amount_minor, row.currency)}`, canDelete: false, canReverse: row.can_reverse, groupSize: row.group_size, deleteReason: row.can_reverse ? row.group_size ? `Split payment: reversing this group affects ${row.group_size} invoice entries.` : "Payment history is protected; reverse to correct the invoice." : row.reverse_reason || "This payment has protected linked history." })), hasMore: false };
      if (selected === "paymentReversals") return { rows: (await paymentsApi.reversals(api, context)).map((row) => ({ id: row.id, name: `${row.invoice_ref || "Invoice"} · ${row.reversed_at} · ${formatMoney(row.amount_minor ?? 0, row.currency)}`, canDelete: false, canRestore: false, deleteReason: "Reversal history is retained." })), hasMore: false };
      if (selected === "goods") return { rows: (await goodsApi.archived(api, context)).map((row) => ({ id: row.id, name: `${row.direction === "IN" ? "Holding" : "Release"} · ${row.description || "Goods"} · ${row.entry_date}`, canDelete: false })), hasMore: false };
      if (selected === "advances" || selected === "loans" || selected === "reimbursements") return { rows: (await financeApi.archived(api, context, selected)).map((row) => ({ id: row.id, name: `${row.employee_name} · ${row.reference}`, canDelete: row.status === (selected === "reimbursements" ? "DRAFT" : "REQUESTED") })), hasMore: false };
      if (selected === "items") {
        const result = await itemsApi.list(api, context, { archived: true, q: debouncedSearch, limit: 100, offset: page * 100 });
        return { rows: result.data.filter((row) => !!row.archived_at), hasMore: result.total > (page + 1) * 100 };
      }
      if (selected === "priceLists") {
        const result = await priceListsApi.list(api, context, { archived_only: true, q: debouncedSearch, limit: 100, offset: page * 100 });
        return { rows: result.data, hasMore: result.total > (page + 1) * 100 };
      }
      return { rows: [], hasMore: false };
    },
  });
  async function apply(row: RecordRow, kind: "archive" | "restore" | "delete" | "reverse") {
    const api = store.api;
    const id = row.id;
    try {
    if (selected === "payments") {
      if (kind === "reverse" && row.groupSize) await paymentsApi.reverseGroup(api, context, id);
      else await paymentsApi[kind === "reverse" ? "reverse" : "restore"](api, context, id);
    }
    else if (selected === "payRules" && kind === "archive") await employeesApi.archivePayrollSetup(api, context, "rules", id);
    else if (selected === "taxes") await settingsApi[kind === "delete" ? "removeTax" : "restoreTax"](api, context, id);
    else if (selected === "employeeDocuments" || selected === "employeeAttachments") await employeesApi[kind === "delete" ? "removeArchivedEmployeeFile" : "restoreEmployeeFile"](api, context, selected === "employeeDocuments" ? "documents" : "attachments", id);
    else if (selected === "compensations" && kind === "restore") await employeesApi.restoreCompensation(api, context, id);
    else if (selected === "employees") {
      if (kind === "restore") await employeesApi.lifecycle(api, context, id, "restore");
      else await employeesApi.remove(api, context, id);
    } else if (selected === "contracts" || selected === "contractItems" || selected === "changeOrders") {
      const recordKind = selected === "contracts" ? "contracts" : selected === "contractItems" ? "items" : "changes";
      await billingApi[kind === "delete" ? "removeArchivedRecord" : "restoreRecord"](api, context, recordKind, id);
    } else if (selected === "milestones" || selected === "expenses") await projectsApi[kind === "delete" ? "removeArchivedRecord" : "restoreRecord"](api, context, selected, id);
    else if (selected === "projects") await projectsApi[kind === "delete" ? "remove" : "restore"](api, context, id);
    else if (selected === "clients") await clientsApi[kind === "delete" ? "remove" : "restore"](api, context, id);
    else if (selected === "suppliers") await suppliersApi[kind === "delete" ? "remove" : "restore"](api, context, id);
    else if (selected === "items") await itemsApi[kind === "delete" ? "remove" : "restore"](api, context, id);
    else if (selected === "priceLists") await priceListsApi[kind === "delete" ? "remove" : "restore"](api, context, id);
    else if (selected === "timesheets") await timesheetsApi[kind === "delete" ? "remove" : "restore"](api, context, id);
    else if (selected === "payGroups" || selected === "payRules") {
      if (kind === "delete" && selected === "payGroups") await employeesApi.removePayGroup(api, context, id);
      else if (kind === "restore") await employeesApi.restorePayrollSetup(api, context, selected === "payGroups" ? "groups" : "rules", id);
    }
    else if (selected === "payroll") await payrollApi[kind === "delete" ? "remove" : "restore"](api, context, id);
    else if (selected === "letters") await lettersApi[kind === "delete" ? "remove" : "restoreRecord"](api, context, id);
    else if (selected === "letterDrafts") await letterDraftsApi[kind === "delete" ? "remove" : "restore"](api, context, id);
    else if (selected === "quote" || selected === "invoice" || selected === "credit_note") await documentsApi[kind === "delete" ? "remove" : "restore"](api, context, id);
    else if (selected === "proforma") {
      if (kind === "delete") await proformasApi.remove(api, context, id);
      else if (kind === "restore") await proformasApi.archive(api, context, id, false);
    }
    else if (selected === "recurring") await recurringApi[kind === "delete" ? "remove" : "restore"](api, context, id);
    else if (selected === "goods" && kind === "restore") await goodsApi.restore(api, context, id);
    else if (selected === "advances" || selected === "loans" || selected === "reimbursements") await financeApi[kind === "delete" ? "remove" : "restore"](api, context, selected, id);
    setIntent(null);
    } finally {
      // A refresh failure must not turn a completed archive action into a failed write.
      await queryClient.invalidateQueries({ predicate: (entry) => entry.queryKey[0] === context.sessionKey && entry.queryKey[3] === context.orgId }).catch(() => undefined);
    }
  }
  const visible = ["clients", "projects", "contracts", "contractItems", "changeOrders", "milestones", "expenses", "items", "priceLists", "letters", "suppliers", "timesheets", "employees", "quote", "invoice", "credit_note", "proforma"].includes(selected) ? (query.data?.rows ?? []) : (query.data?.rows ?? []).filter((row) => row.name.toLowerCase().includes(search.toLowerCase()));
  return (
    <SettingsSection title="Cleanup" description="Review archived records, restore them, or permanently delete eligible records.">
      <FilterField label="Record type"><Select value={selected} onChange={(event) => { setSelection(event.target.value as Kind | ""); setPage(0); setSearch(""); setActiveRules(false); }}><option value="">Choose a record type</option>{available.map((choice) => <option key={choice.id} value={choice.id}>{choice.label}</option>)}</Select></FilterField>
      {selected === "payRules" && <FilterField label="View"><Select value={activeRules ? "active" : "archived"} onChange={(event) => setActiveRules(event.target.value === "active")}><option value="archived">Archived pay rate rules</option><option value="active">Unarchived pay rate rules</option></Select></FilterField>}
      {selected === "templates" && <TemplateCleanup />}
      {selected && selected !== "templates" && <FilterField label="Search records"><Input value={search} onChange={(event) => { setSearch(event.target.value); setPage(0); }} /></FilterField>}
      {query.isLoading && selected && selected !== "templates" && <LoadingState label="Loading archived records" />}
      {query.isError && <ErrorState description={safeMessage(query.error)} onRetry={() => void query.refetch()} />}
      {query.isSuccess && <DataTable<RecordRow>
        mode="client" variant="embedded" pageSize={10} label={activeRules && selected === "payRules" ? "Unarchived pay rate rules" : "Archived records"}
        data={visible} getRowId={(row) => String(row.id)}
        emptyTitle={activeRules && selected === "payRules" ? "No unarchived pay rate rules found" : "No archived records found"} emptyDescription="Try another record type or search."
        columns={[
          { accessorKey: "name", header: "Record", cell: ({ row }) => <span>{row.original.name}{row.original.canDelete === false && !(activeRules && selected === "payRules") && <small className="text-muted"> · {row.original.deleteReason || "Permanent deletion unavailable"}</small>}{row.original.deletionPending && <small className="text-muted"> · Deletion incomplete; retry to finish</small>}</span> },
          { id: "actions", header: "Actions", enableSorting: false, cell: ({ row }) => activeRules && selected === "payRules" ? <Button variant="secondary" aria-label={`Archive ${row.original.name}`} onClick={() => setIntent({ kind: "archive", row: row.original })}>Archive</Button> : <span className="flex flex-wrap gap-2">{!row.original.deletionPending && row.original.canRestore !== false && <Button variant="secondary" aria-label={`Restore ${row.original.name}`} onClick={() => setIntent({ kind: "restore", row: row.original })}>Restore</Button>}{row.original.canReverse && <Button variant="destructive" aria-label={`Reverse ${row.original.name}`} onClick={() => setIntent({ kind: "reverse", row: row.original })}>{row.original.groupSize ? "Reverse split payment" : "Reverse payment"}</Button>}{row.original.canDelete !== false && <Button variant="destructive" aria-label={`Delete ${row.original.name} permanently`} onClick={() => setIntent({ kind: "delete", row: row.original })}>{row.original.deletionPending ? "Retry deletion" : "Delete permanently"}</Button>}</span> },
        ] satisfies ColumnDef<RecordRow>[]}
      />}
      {(selected === "items" || selected === "priceLists" || selected === "letters" || selected === "letterDrafts" || selected === "suppliers" || selected === "timesheets" || selected === "employees" || selected === "clients" || selected === "projects" || selected === "contracts" || selected === "contractItems" || selected === "changeOrders" || selected === "milestones" || selected === "expenses" || selected === "quote" || selected === "invoice" || selected === "credit_note" || selected === "proforma") && <div className="flex gap-2"><Button variant="secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</Button><Button variant="secondary" disabled={!query.data?.hasMore} onClick={() => setPage(page + 1)}>Next</Button></div>}
      {intent && <ConfirmDialog open title={`${intent.kind === "archive" ? "Archive" : intent.kind === "restore" ? "Restore" : intent.kind === "reverse" ? "Reverse payment for" : "Permanently delete"} ${intent.row.name}?`} description={intent.kind === "reverse" ? intent.row.groupSize ? `This reverses all ${intent.row.groupSize} entries in the split payment and recalculates their invoice balances. An audit record will be kept. It does not issue a refund.` : "This reverses the payment and recalculates the invoice balance. An audit record will be kept. It does not issue a refund." : intent.kind === "archive" ? "Archive this rate rule? It will end no later than the current UTC date and remain applicable to earlier work dates. Restoring it will not reopen its end date." : intent.kind === "restore" ? (selected === "payRules" ? "The rule will return to the list with its existing end date. Create a new rule to apply a rate after that date." : selected === "compensations" ? "The revision will return with its existing end date. Create a new revision for later dates." : "The record will be available again. Its existing history remains intact.") : "This permanently removes the record. Records with protected history cannot be deleted."} confirmLabel={intent.kind === "reverse" ? "Confirm reversal" : intent.kind === "archive" ? "Confirm archive" : intent.kind === "restore" ? "Confirm restore" : "Confirm deletion"} onOpenChange={(open) => { if (!open) setIntent(null); }} onConfirm={() => apply(intent.row, intent.kind)} />}
    </SettingsSection>
  );
}

function TemplateCleanup() {
  const { context } = useWorkspace();
  const { store } = useAuth();
  const queryClient = useQueryClient();
  const [intent, setIntent] = useState<{ kind: "restore" | "delete"; row: { id: string; name: string; kind: string; can_delete: boolean } } | null>(null);
  const query = useQuery({ queryKey: queryKey(context, "cleanup", "templates"), queryFn: () => documentTemplatesApi.archived(store.api, context) });
  type Row = { id: string; name: string; kind: string; can_delete: boolean };
  async function apply() {
    if (!intent) return;
    try {
      if (intent.kind === "restore") await documentTemplatesApi.restoreArchived(store.api, context, intent.row.id);
      else await documentTemplatesApi.deleteArchived(store.api, context, intent.row.id);
      setIntent(null);
    } finally {
      await queryClient.invalidateQueries({ predicate: (entry) => entry.queryKey[0] === context.sessionKey && entry.queryKey[3] === context.orgId });
    }
  }
  return <>
    {query.isPending && <LoadingState label="Loading archived templates" />}
    {query.isError && <ErrorState description={safeMessage(query.error)} onRetry={() => void query.refetch()} />}
    {query.isSuccess && <DataTable<Row> mode="client" label="Archived templates" data={query.data} getRowId={(row) => row.id} emptyTitle="No archived templates" emptyDescription="Archived templates will appear here." columns={[
      { accessorKey: "name", header: "Template", cell: ({ row }) => <span>{row.original.name} · {row.original.kind}{!row.original.can_delete && <small className="text-muted"> · Linked history is retained</small>}</span> },
      { id: "actions", header: "Actions", enableSorting: false, cell: ({ row }) => <span className="flex flex-wrap gap-2"><Button variant="secondary" aria-label={`Restore ${row.original.name}`} onClick={() => setIntent({ kind: "restore", row: row.original })}>Restore</Button>{row.original.can_delete && <Button variant="destructive" aria-label={`Delete ${row.original.name} permanently`} onClick={() => setIntent({ kind: "delete", row: row.original })}>Delete permanently</Button>}</span> },
    ] satisfies ColumnDef<Row>[]} />}
    {intent && <ConfirmDialog open title={`${intent.kind === "restore" ? "Restore" : "Permanently delete"} ${intent.row.name}?`} description={intent.kind === "restore" ? "The template will be available again, but will not automatically become the default." : "This permanently removes the template and its saved versions."} confirmLabel={intent.kind === "restore" ? "Confirm restore" : "Confirm deletion"} onOpenChange={(open) => { if (!open) setIntent(null); }} onConfirm={apply} />}
  </>;
}
