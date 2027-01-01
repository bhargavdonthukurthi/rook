import { useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import { Pause, Pencil, Play, Plus, Repeat, Trash2 } from "lucide-react";
import {
  Badge,
  Breadcrumbs,
  Button,
  ConfirmDialog,
  Combobox,
  CurrencyAmount,
  DataTable,
  DateText,
  Dialog,
  ErrorState,
  FormField,
  InlineAlert,
  Input,
  ListHeader,
  MoneyInput,
  Select,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
  useOptionalToast,
} from "../../design-system";
import { useAuth } from "../../auth/provider";
import { canEditNonRetail, canManage } from "../../auth/permissions";
import { useWorkspace } from "../../app/workspace-context";
import { orgCalendarDate } from "../../domain/dates";
import { safeMessage } from "../../api/errors";
import { useWriteKey } from "../../api/idempotency";
import { useResourceAction } from "../../api/resource-hooks";
import { useClientSearch, useProjectSearch } from "../../api/record-search";
import {
  recurringApi,
  useRecurringSchedules,
  type RecurringSchedule,
} from "../../api/recurring";
import { ListPage } from "../../layouts";
import { ClientDialog } from "../clients/public";

type DraftLine = {
  description: string;
  quantity: string;
  unit_price_minor: number | null;
};

function scheduleSettingsNeedReview(schedule: RecurringSchedule) {
  const tax = schedule.tax_rate;
  const due = schedule.due_days;
  return tax === null || tax < 0 || tax > 100 ||
    Math.abs(tax * 1000 - Math.round(tax * 1000)) >= 1e-7 ||
    due === null || due < 0 || due > 3650;
}

export default function RecurringInvoicesPage() {
  const navigate = useNavigate();
  const { store } = useAuth();
  const { context, organization, role, modules } = useWorkspace();
  const toast = useOptionalToast();
  const currency = organization.currency;
  const canEdit = canEditNonRetail(role);
  const canDelete = canManage(role);

  const query = useRecurringSchedules();

  const failure = useRef("");
  const scheduleWrite = useWriteKey(`recurring-schedule:${context.userId}:${context.orgId}`);
  const action = useResourceAction((error) => { failure.current = safeMessage(error); }, { waitForRefresh: false });
  const [removing, setRemoving] = useState<RecurringSchedule | null>(null);
  const [removingLine, setRemovingLine] = useState<number | null>(null);

  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<RecurringSchedule | null>(null);
  const [clientId, setClientId] = useState("");
  const [creatingClient, setCreatingClient] = useState(false);
  const [projectId, setProjectId] = useState("");
  const clientsQuery = useClientSearch(open, Number(clientId) || undefined);
  const projectsQuery = useProjectSearch(open && modules.includes("projects"), Number(projectId) || undefined, Number(clientId) || undefined);
  const [title, setTitle] = useState("");
  const [frequency, setFrequency] = useState<"weekly" | "monthly" | "quarterly">(
    "monthly",
  );
  const [nextRunDate, setNextRunDate] = useState(orgCalendarDate(organization.timezone).date);
  const [dueDays, setDueDays] = useState("30");
  const [taxRate, setTaxRate] = useState("0");
  const [note, setNote] = useState("");
  const [lines, setLines] = useState<DraftLine[]>([
    { description: "Monthly Retainer", quantity: "1", unit_price_minor: null },
  ]);
  const [formError, setFormError] = useState<string | null>(null);
  const [uncertainCreate, setUncertainCreate] = useState(false);

  const clients = clientsQuery.data ?? [];
  const projects = projectsQuery.data ?? [];
  const rows = (query.data?.data ?? []).filter((row) => !row.archived_at);
  const listStale = query.isRefetchError && Boolean(query.data);
  const selectedProject = projects.find((project) => String(project.id) === projectId);
  const projectMismatch = Boolean(clientId && selectedProject?.client_id && String(selectedProject.client_id) !== clientId);

  function openCreateDialog() {
    setEditing(null);
    setClientId("");
    setProjectId("");
    setTitle("");
    setFrequency("monthly");
    setNextRunDate(orgCalendarDate(organization.timezone).date);
    setDueDays("30");
    setTaxRate("0");
    setNote("");
    setLines([
      { description: "Monthly Retainer", quantity: "1", unit_price_minor: null },
    ]);
    setFormError(null);
    setOpen(true);
  }

  function openEditDialog(sched: RecurringSchedule) {
    setEditing(sched);
    setClientId(String(sched.client_id));
    setProjectId(sched.project_id ? String(sched.project_id) : "");
    setTitle(sched.title);
    setFrequency(sched.frequency);
    setNextRunDate(sched.next_run_date);
    setDueDays(sched.due_days === null ? "" : String(sched.due_days));
    setTaxRate(sched.tax_rate === null ? "" : String(sched.tax_rate));
    setNote(sched.note ?? "");
    setLines(
      sched.lines_json.length > 0
        ? sched.lines_json.map((l) => ({
            description: l.description,
            quantity: String(l.quantity),
            unit_price_minor: l.unit_price_minor,
          }))
        : [{ description: "", quantity: "1", unit_price_minor: null }],
    );
    setFormError(scheduleSettingsNeedReview(sched)
      ? "Review the payment due days and tax rate before saving."
      : null);
    setOpen(true);
  }

  const columns = useMemo<ColumnDef<RecurringSchedule>[]>(
    () => [
      tableTextColumn({
        id: "title",
        header: "Schedule",
        accessorKey: "title",
        enableHiding: false,
        cell: ({ row }) => (
          <div className="flex items-center gap-2">
            <span className="font-medium">{row.original.title}</span>
            {!row.original.active && <Badge tone="neutral">Paused</Badge>}
            {scheduleSettingsNeedReview(row.original) && <Badge tone="warning">Settings need review</Badge>}
          </div>
        ),
      }),
      tableTextColumn({
        id: "client_name",
        header: "Client",
        accessorKey: "client_name",
      }),
      tableTextColumn({
        id: "last_invoice_reference",
        header: "Latest invoice",
        cell: ({ row }) => row.original.last_invoice_id ? (
          <Link className="underline" to={`/org/${context.orgId}/invoices/${row.original.last_invoice_id}`}>
            {row.original.last_invoice_reference || "View invoice"}
          </Link>
        ) : <span className="text-muted-foreground">No active invoices</span>,
      }),
      tableTokenColumn({
        id: "frequency",
        header: "Frequency",
        accessorKey: "frequency",
        cell: ({ row }) => (
          <Badge tone="neutral">{row.original.frequency}</Badge>
        ),
      }),
      tableTokenColumn({
        id: "next_run_date",
        header: "Next invoice",
        accessorKey: "next_run_date",
        cell: ({ row }) => <DateText value={row.original.next_run_date} />,
      }),
      tableAmountColumn({
        id: "amount",
        header: "Before tax",
        cell: ({ row }) => {
          const total = row.original.lines_json.reduce(
            (sum, l) => sum + Math.round(l.quantity * l.unit_price_minor),
            0,
          );
          return <CurrencyAmount minor={total} currency={row.original.currency || currency} />;
        },
      }),
      tableTokenColumn(
        {
          id: "actions",
          header: "",
          cell: ({ row }) => {
            const item = row.original;
            return (
              <div className="flex items-center justify-end gap-1">
                {canEdit && (
                  <>
                    <Button
                      type="button"
                      size="xs"
                      variant="secondary"
                      pending={action.pending}
                      disabled={listStale}
                      onClick={() => {
                        void (async () => {
                          let generatedId: number | null = null;
                          let refNo = "";
                          const ok = await action.run(
                            async () => {
                              const res = await recurringApi.generateNow(
                                store.api,
                                context,
                                item.id,
                                item.next_run_date,
                                item.revision,
                              );
                              generatedId = res.document_id;
                              refNo = res.reference_no;
                            },
                            ["recurring-invoices", "documents"],
                            "",
                          );
                          if (ok && generatedId) {
                            toast?.notify({
                              tone: "success",
                              title: refNo
                                ? `Draft ${refNo} created`
                                : "Draft invoice created",
                            });
                            void navigate(
                              `/org/${context.orgId}/invoices/${generatedId}`,
                            );
                          }
                        })();
                      }}
                    >
                      <Play size={12} aria-hidden="true" />
                      Create draft
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      aria-label={`${item.active ? "Pause" : "Resume"} ${item.title}`}
                      disabled={action.pending || listStale}
                      onClick={() => {
                        void action.run(
                          () =>
                            recurringApi.toggle(
                              store.api,
                              context,
                              item.id,
                              !item.active,
                              item.revision,
                            ),
                          ["recurring-invoices"],
                          item.active ? "Schedule paused." : "Schedule resumed.",
                        );
                      }}
                    >
                      <Pause size={13} aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      aria-label={`Edit ${item.title}`}
                      disabled={action.pending || listStale}
                      onClick={() => openEditDialog(item)}
                    >
                      <Pencil size={13} aria-hidden="true" />
                    </Button>
                  </>
                )}
                {canDelete && (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    aria-label={`Archive ${item.title}`}
                    disabled={action.pending || listStale}
                    onClick={() => setRemoving(item)}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </Button>
                )}
              </div>
            );
          },
        },
        "actions",
      ),
    ],
    [action, canDelete, canEdit, context, currency, listStale, navigate, store.api, toast],
  );

  const previewSubtotal = lines.reduce<number | null>((sum, line) => {
    const quantity = Number(line.quantity);
    if (sum === null || !line.quantity.trim() || !Number.isFinite(quantity) || quantity <= 0 || line.unit_price_minor === null || !Number.isSafeInteger(line.unit_price_minor) || line.unit_price_minor < 0) return null;
    const amount = Math.round(quantity * line.unit_price_minor);
    const next = sum + amount;
    return Number.isSafeInteger(amount) && Number.isSafeInteger(next) ? next : null;
  }, 0);
  const previewDueDate = (() => {
    const days = Number(dueDays);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(nextRunDate) || !dueDays.trim() || !Number.isInteger(days) || days < 0 || days > 3650) return null;
    const date = new Date(`${nextRunDate}T00:00:00Z`);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== nextRunDate) return null;
    date.setUTCDate(date.getUTCDate() + days);
    const result = date.toISOString().slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(result) ? result : null;
  })();

  async function handleSave() {
    const validLines = lines.map((line) => ({
      description: line.description.trim(),
      quantity: line.quantity.trim() ? Number(line.quantity) : Number.NaN,
      unit_price_minor: line.unit_price_minor,
    }));
    if (!clientId || !title.trim() || !nextRunDate) {
      setFormError("Choose a client, enter a title and select the next invoice date.");
      return;
    }
    if (projectMismatch) {
      setFormError("The selected project belongs to another customer. Choose a matching project or clear it.");
      return;
    }
    if (validLines.length === 0 || validLines.some((line) =>
      !line.description || !Number.isFinite(line.quantity) || line.quantity <= 0 ||
      line.unit_price_minor === null || !Number.isSafeInteger(line.unit_price_minor) || line.unit_price_minor < 0
    )) {
      setFormError("Complete every line with a description, positive quantity and a rate of zero or more.");
      return;
    }
    const parsedDue = Number(dueDays);
    const parsedTax = Number(taxRate);
    if (!dueDays.trim() || !Number.isInteger(parsedDue) || parsedDue < 0 || parsedDue > 3650) {
      setFormError("Payment due days must be a whole number between 0 and 3650.");
      return;
    }
    if (!taxRate.trim() || !Number.isFinite(parsedTax) || parsedTax < 0 || parsedTax > 100) {
      setFormError("Tax must be between 0 and 100 percent.");
      return;
    }
    if (Math.abs(parsedTax * 1000 - Math.round(parsedTax * 1000)) >= 1e-7) {
      setFormError("Tax rate can have at most 3 decimal places.");
      return;
    }
    setFormError(null);

    const payload = {
      client_id: Number(clientId),
      project_id: projectId ? Number(projectId) : undefined,
      title: title.trim(),
      frequency,
      next_run_date: nextRunDate,
      due_days: parsedDue,
      tax_rate: parsedTax,
      lines: validLines.map((line) => ({ ...line, unit_price_minor: line.unit_price_minor! })),
      note: note.trim(),
    };

    failure.current = "";
    const ok = await action.run(
      async () => {
        if (editing) {
          await recurringApi.update(store.api, context, editing.id, { ...payload, expected_run_date: editing.next_run_date, expected_revision: editing.revision });
        } else {
          await recurringApi.create(store.api, context, payload, scheduleWrite.key());
          scheduleWrite.renew();
        }
      },
      ["recurring-invoices"],
      "",
    );
    if (!ok) {
      setFormError(failure.current || "Could not save recurring schedule.");
      if (!editing) setUncertainCreate(true);
      return;
    }
    setUncertainCreate(false);
    toast?.notify({
      tone: "success",
      title: editing ? "Recurring schedule updated" : "Recurring schedule saved",
    });
    setOpen(false);
  }

  return (
    <ListPage
      operational
      title="Recurring Invoices & Retainers"
      description="Automate repeating retainer and maintenance billing schedules. Due active schedules generate draft invoices daily."
      breadcrumbs={
        <Breadcrumbs
          bare
          items={[
            { label: "Invoices", href: `/org/${context.orgId}/invoices` },
            { label: "Recurring & Retainers" },
          ]}
        />
      }
      filters={
        <ListHeader
          icon={<Repeat />}
          objectLabel="Recurring & Retainers"
          title="All schedules"
          primaryAction={
            canEdit ? (
              <Button
                type="button"
                variant="primary"
                onClick={openCreateDialog}
              >
                <Plus size={16} aria-hidden="true" />
                New schedule
              </Button>
            ) : undefined
          }
        />
      }
    >
      {listStale && <InlineAlert tone="warning" action={<Button type="button" variant="secondary" size="sm" onClick={() => void query.refetch()}>Retry</Button>}>
        The schedule list could not be refreshed. Refresh before changing a schedule.
      </InlineAlert>}
      {query.isError && !query.data ? (
        <ErrorState
          description={safeMessage(query.error)}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <DataTable<RecurringSchedule>
          operational={{ userId: context.userId, orgId: context.orgId, tableId: "invoices.recurring" }}
          mode="client"
          label="Recurring schedules"
          itemLabel={["schedule", "schedules"]}
          columns={columns}
          data={rows}
          loading={query.isLoading}
          getRowId={(r) => String(r.id)}
        />
      )}

      <Dialog
        open={open}
        size="lg"
        onOpenChange={(nextOpen) => { if (!action.pending) setOpen(nextOpen); }}
        title={
          editing
            ? `Edit ${editing.title}`
            : "New recurring invoice schedule"
        }
        description="Configure repeating billing terms, tax rate, and line items."
        footer={
          <>
            <Button
              type="button"
              variant="secondary"
              disabled={action.pending}
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              pending={action.pending}
              onClick={() => void handleSave()}
            >
              <Repeat size={15} aria-hidden="true" />
              Save schedule
            </Button>
          </>
        }
      >
        <fieldset disabled={action.pending} className="space-y-4">
          {formError && <InlineAlert tone="error">{formError}</InlineAlert>}
          {uncertainCreate && !editing && <InlineAlert tone="warning">If the save result is uncertain, retry with the same details or check the schedule list before starting another. <Button type="button" variant="secondary" size="sm" disabled={action.pending} onClick={() => { scheduleWrite.renew(); setUncertainCreate(false); setFormError(null); }}>I checked; start a new schedule</Button></InlineAlert>}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <FormField label="Client" required>
              <Combobox
                aria-label="Client"
                value={clientId || null}
                onValueChange={(value) => {
                  setClientId(value ?? "");
                }}
                options={clients.map((client) => ({ value: String(client.id), label: client.name }))}
                onQueryChange={clientsQuery.setQuery}
                filterOptions={false}
                loading={clientsQuery.isFetching}
                emptyText={clientsQuery.isError ? "Clients could not be loaded." : "No matching clients"}
                placeholder="Search clients"
              />
            </FormField>
            {modules.includes("clients") && canEdit && <div className="md:col-span-2"><Button type="button" variant="ghost" size="sm" onClick={() => setCreatingClient(true)}><Plus aria-hidden="true" /> New customer</Button></div>}
            <FormField label="Schedule title" required>
              <Input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Monthly Support Retainer"
              />
            </FormField>
            <FormField label="Frequency">
              <Select
                value={frequency}
                onChange={(e) =>
                  setFrequency(
                    e.target.value as "weekly" | "monthly" | "quarterly",
                  )
                }
              >
                <option value="weekly">Weekly</option>
                <option value="monthly">Monthly</option>
                <option value="quarterly">Quarterly</option>
              </Select>
            </FormField>
            <FormField label="Next run date">
              <Input
                type="date"
                value={nextRunDate}
                onChange={(e) => setNextRunDate(e.target.value)}
              />
            </FormField>
            <FormField label="Payment due days">
              <Input
                type="number"
                min="0"
                value={dueDays}
                onChange={(e) => setDueDays(e.target.value)}
              />
            </FormField>
            <FormField label="Tax rate (%)">
              <Input
                type="number"
                min="0"
                step="any"
                value={taxRate}
                onChange={(e) => setTaxRate(e.target.value)}
              />
            </FormField>
          </div>
          <p className="text-xs text-muted-foreground">
            Every{" "}
            {frequency === "weekly"
              ? "week"
              : frequency === "quarterly"
                ? "quarter"
                : "month"}
            {nextRunDate ? `, starting ${nextRunDate}` : ""}; payment due in{" "}
            {Math.max(0, Number(dueDays) || 0)} day
            {Number(dueDays) === 1 ? "" : "s"}. Generated invoices start as
            drafts for review.
          </p>
          <div className="flex flex-wrap gap-4 text-sm" aria-live="polite">
            <span>Estimated before tax: {previewSubtotal === null ? "Complete line items" : <CurrencyAmount minor={previewSubtotal} currency={editing?.currency || currency} />}</span>
            {previewDueDate && <span>First invoice due: <DateText value={previewDueDate} /></span>}
          </div>
          {projectMismatch && <InlineAlert tone="warning">The linked project belongs to another customer. Choose a matching project or clear it before saving.</InlineAlert>}
          {modules.includes("projects") && (
            <FormField label="Project (optional)">
              <Combobox
                aria-label="Project (optional)"
                value={projectId || null}
                onValueChange={(value) => setProjectId(value ?? "")}
                options={projects.filter((project) => !project.client_id || String(project.client_id) === clientId || String(project.id) === projectId).map((project) => ({ value: String(project.id), label: project.name }))}
                onQueryChange={projectsQuery.setQuery}
                filterOptions={false}
                loading={projectsQuery.isFetching}
                emptyText={projectsQuery.isError ? "Projects could not be loaded." : "No matching projects"}
                placeholder="No project"
                clearable
              />
            </FormField>
          )}
          <div className="space-y-2">
            {lines.map((line, idx) => (
              <div
                key={idx}
                className="grid grid-cols-1 md:grid-cols-12 gap-2 items-end"
              >
                <div className="md:col-span-6">
                  <FormField label={`Line ${idx + 1} description`}>
                    <Input
                      value={line.description}
                      onChange={(e) =>
                        setLines((prev) =>
                          prev.map((row, i) =>
                            i === idx
                              ? { ...row, description: e.target.value }
                              : row,
                          ),
                        )
                      }
                      placeholder="Service or retainer description"
                    />
                  </FormField>
                </div>
                <div className="md:col-span-2">
                  <FormField label={`Line ${idx + 1} quantity`}>
                    <Input
                      type="number"
                      min="0.01"
                      step="any"
                      value={line.quantity}
                      onChange={(e) =>
                        setLines((prev) =>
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
                <div className="md:col-span-3">
                  <FormField label={`Line ${idx + 1} unit price`}>
                    <MoneyInput
                      currency={editing?.currency || currency}
                      value={line.unit_price_minor}
                      onChange={(val) =>
                        setLines((prev) =>
                          prev.map((row, i) =>
                            i === idx
                              ? { ...row, unit_price_minor: val }
                              : row,
                          ),
                        )
                      }
                    />
                  </FormField>
                </div>
                <div className="md:col-span-1 flex justify-end">
                  {lines.length > 1 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      aria-label={`Remove line ${idx + 1}`}
                      onClick={() => {
                        if (line.description.trim() || line.unit_price_minor !== null || line.quantity.trim() !== "1") {
                          setRemovingLine(idx);
                        } else {
                          setLines((prev) => prev.filter((_, i) => i !== idx));
                        }
                      }}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </Button>
                  )}
                </div>
              </div>
            ))}
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() =>
                setLines((prev) => [
                  ...prev,
                  { description: "", quantity: "1", unit_price_minor: null },
                ])
              }
            >
              <Plus size={14} aria-hidden="true" />
              Add line
            </Button>
          </div>
          <FormField label="Invoice note (optional)">
            <Input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Optional payment or scope notes"
            />
          </FormField>
        </fieldset>
      </Dialog>

      {removingLine !== null && <ConfirmDialog
        open
        title={`Remove line ${removingLine + 1}?`}
        description="This clears the line's description, quantity and rate from the schedule."
        confirmLabel="Remove line"
        onOpenChange={(nextOpen) => { if (!nextOpen) setRemovingLine(null); }}
        onConfirm={() => {
          setLines((previous) => previous.filter((_, index) => index !== removingLine));
          setRemovingLine(null);
        }}
      />}

      {creatingClient && <ClientDialog quick quickDescription="Add a customer for this recurring schedule." close={() => setCreatingClient(false)} onSaved={(client) => setClientId(String(client.id))} />}

      {removing && (
        <ConfirmDialog
          open
          title={`Archive ${removing.title}?`}
          description="This stops the schedule from creating drafts. You can restore it in Cleanup. Previously generated invoices remain available."
          confirmLabel="Confirm archive"
          onOpenChange={(open) => {
            if (!open) setRemoving(null);
          }}
          onConfirm={async () => {
            if (listStale) throw new Error("Refresh the schedule list before archiving.");
            const ok = await action.run(
              () => recurringApi.archive(store.api, context, removing.id),
              ["recurring-invoices"],
              "Schedule archived.",
            );
            if (ok) setRemoving(null);
          }}
        />
      )}
    </ListPage>
  );
}
