import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Button,
  Dialog,
  ConfirmDialog,
  DataTable,
  DateText,
  StatusBadge,
  InlineAlert,
  RHFField,
  RHFSelect,
  RHFTextarea,
  DetailPanel,
  SearchBar,
  Select,
} from "../../design-system";
import { Plus, Download, Trash2, UploadCloud, FileText } from "lucide-react";
import { FormPage } from "../../layouts";
import { dateOnlySchema } from "../../domain/dates";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { canManage } from "../../auth/permissions";
import { employeesApi } from "../../api/employees";
import { safeMessage, isAbort } from "../../api/errors";
import { useResourceAction } from "../../api/resource-hooks";
import { useEmployeeResource, workforceResources } from "./hooks";
import type { Attachment, EmployeeDocument } from "./model";
const date = z
  .string()
  .refine(
    (v) => !v || dateOnlySchema.safeParse(v).success,
    "Enter a valid date.",
  );
const documentFormSchema = z
  .object({
    document_type: z.string().trim().min(1),
    title: z.string().trim().min(1, "Title is required."),
    document_number: z.string(),
    issue_date: date,
    expiry_date: date,
    status: z.string(),
    notes: z.string(),
    attachment_id: z.string(),
  })
  .refine(
    (v) => !v.expiry_date || !v.issue_date || v.expiry_date >= v.issue_date,
    {
      path: ["expiry_date"],
      message: "Expiry must be on or after issue date.",
    },
  );
function DocumentDialog({
  employeeId,
  attachments,
  close,
}: {
  employeeId: number;
  attachments: Attachment[];
  close: () => void;
}) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const action = useResourceAction();
  const form = useForm<z.infer<typeof documentFormSchema>>({
    resolver: zodResolver(documentFormSchema),
    defaultValues: {
      document_type: "PASSPORT",
      title: "",
      document_number: "",
      issue_date: "",
      expiry_date: "",
      status: "VERIFIED",
      notes: "",
      attachment_id: "",
    },
  });
  return (
    <Dialog
      open
      title="Register employee document"
      description="Compliance metadata; document numbers are masked by the server."
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
    >
      <FormPage
        title="Document details"
        unsaved={form.formState.isDirty}
        onSubmit={form.handleSubmit(async (v) => {
          const attachment = attachments.find(
            (a) => String(a.id) === v.attachment_id,
          );
          if (v.attachment_id && !attachment) {
            form.setError("attachment_id", {
              message: "Select a file belonging to this employee.",
            });
            return;
          }
          await action.run(async () => {
            await employeesApi.saveDocument(store.api, context, employeeId, {
              ...v,
              attachment_id: attachment?.id ?? null,
              file_url: "",
              issue_date: v.issue_date || null,
              expiry_date: v.expiry_date || null,
              meta_json: {},
            });
            if (store.isCurrent(context)) {
              form.reset();
              close();
            }
          }, workforceResources);
        })}
        saveActions={
          <>
            <Button
              disabled={action.pending}
              variant="secondary"
              onClick={close}
            >
              Cancel
            </Button>
            <Button type="submit" pending={action.pending}>
              Register document
            </Button>
          </>
        }
      >
        <fieldset disabled={action.pending} className="field-stack">
          <RHFSelect
            control={form.control}
            name="document_type"
            label="Document type"
            options={[
              "PASSPORT",
              "VISA",
              "NATIONAL_ID",
              "CONTRACT",
              "CERTIFICATE",
              "OTHER",
            ].map((value) => ({ value, label: value.replaceAll("_", " ") }))}
          />
          {(
            ["title", "document_number", "issue_date", "expiry_date"] as const
          ).map((name) => (
            <RHFField
              key={name}
              control={form.control}
              name={name}
              label={
                {
                  title: "Title",
                  document_number: "Document number",
                  issue_date: "Issue date",
                  expiry_date: "Expiry date",
                }[name]
              }
              inputProps={{ type: name.endsWith("_date") ? "date" : undefined }}
            />
          ))}
          <RHFSelect
            control={form.control}
            name="status"
            label="Document status"
            options={["PENDING", "VERIFIED", "REJECTED"].map((value) => ({
              value,
              label: value,
            }))}
          />
          <RHFSelect
            control={form.control}
            name="attachment_id"
            label="Employee file"
            options={[
              { value: "", label: "No file" },
              ...attachments.map((a) => ({
                value: String(a.id),
                label: a.filename,
              })),
            ]}
          />
          <RHFTextarea
            control={form.control}
            name="notes"
            label="Document notes"
          />
        </fieldset>
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      </FormPage>
    </Dialog>
  );
}
/** File state belongs to this mounted employee only; no arbitrary file_url is ever fetched. */
export function FilesPanel({ employeeId }: { employeeId: number }) {
  const { store } = useAuth();
  const { context, role } = useWorkspace();
  const docs = useEmployeeResource("documents", employeeId);
  const attachments = useEmployeeResource("attachments", employeeId);
  const action = useResourceAction();
  const [adding, setAdding] = useState(false);
  const [receipt, setReceipt] = useState<Attachment>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [removing, setRemoving] = useState<{
    document?: EmployeeDocument;
    attachment?: Attachment;
  }>();
  const [download, setDownload] = useState<{ url: string; name: string }>();
  const [search, setSearch] = useState("");
  const [type, setType] = useState("");
  const lifetime = useRef<{
    active: boolean;
    controller?: AbortController;
    url?: string;
  }>({ active: true });
  useEffect(() => {
    const owned = lifetime.current;
    owned.active = true;
    return () => {
      owned.active = false;
      owned.controller?.abort();
      if (owned.url) URL.revokeObjectURL(owned.url);
    };
  }, []);
  const current = () => lifetime.current.active && store.isCurrent(context);
  const known = (attachments.data ?? []).filter(
    (a) => a.owner_id === employeeId && a.owner_type === "employee",
  );
  if (receipt && !known.some((a) => a.id === receipt.id)) known.push(receipt);
  async function refresh() {
    await Promise.all([docs.refetch(), attachments.refetch()]);
  }
  async function upload(file: File) {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      const saved = await employeesApi.upload(
        store.api,
        context,
        employeeId,
        file,
      );
      if (current()) {
        setReceipt(saved);
        await refresh();
      }
    } catch (e) {
      if (current() && !isAbort(e)) setError(safeMessage(e));
    } finally {
      if (current()) setPending(false);
    }
  }
  async function read(row: Attachment) {
    if (pending) return;
    setPending(true);
    setError("");
    const controller = new AbortController();
    lifetime.current.controller = controller;
    try {
      const blob = await employeesApi.content(
        store.api,
        context,
        employeeId,
        row,
        controller.signal,
      );
      if (current() && !controller.signal.aborted) {
        if (lifetime.current.url) URL.revokeObjectURL(lifetime.current.url);
        const url = URL.createObjectURL(blob);
        lifetime.current.url = url;
        setDownload({ url, name: row.filename });
      }
    } catch (e) {
      if (current() && !isAbort(e)) setError(safeMessage(e));
    } finally {
      if (current()) setPending(false);
    }
  }
  const closeDownload = () => {
    if (lifetime.current.url) URL.revokeObjectURL(lifetime.current.url);
    lifetime.current.url = undefined;
    setDownload(undefined);
  };
  const filtered = (docs.data ?? []).filter(
    (d) =>
      d.employee_id === employeeId &&
      (!type || d.document_type === type) &&
      (!search ||
        [d.title, d.document_number_masked, d.notes, d.document_type].some(
          (v) => v.toLowerCase().includes(search.toLowerCase()),
        )),
  );
  return (
    <div className="page-content">
      <DetailPanel
        title="Documents & compliance"
        actions={
          role !== "viewer" && (
            <Button
              disabled={attachments.isPending || attachments.isError}
              onClick={() => setAdding(true)}
              size="sm"
              className="gap-1.5"
            >
              <Plus className="h-4 w-4" />
              Add document
            </Button>
          )
        }
      >
        <div className="metric-grid">
          <SearchBar
            label="Search employee documents"
            value={search}
            onValueChange={setSearch}
          />
          <label>
            Document type
            <Select value={type} onChange={(e) => setType(e.target.value)}>
              <option value="">All types</option>
              {[...new Set((docs.data ?? []).map((d) => d.document_type))].map(
                (t) => (
                  <option key={t}>{t}</option>
                ),
              )}
            </Select>
          </label>
          <Button
            variant="secondary"
            disabled={pending}
            onClick={() => void refresh()}
          >
            Refresh file visibility
          </Button>
        </div>
        {receipt && (
          <InlineAlert>
            {receipt.filename} uploaded (file {receipt.id}).
            {docs.isError
              ? " The upload is saved; compliance visibility could not refresh. Use Refresh file visibility."
              : ""}
          </InlineAlert>
        )}
        <DataTable
          mode="client"
          label="Employee documents"
          data={filtered}
          getRowId={(r) => String(r.id)}
          loading={docs.isPending}
          error={docs.isError ? safeMessage(docs.error) : undefined}
          onRetry={() => void docs.refetch()}
          columns={[
            { accessorKey: "title", header: "Title" },
            { accessorKey: "document_type", header: "Type" },
            { accessorKey: "document_number_masked", header: "Number" },
            {
              accessorKey: "issue_date",
              header: "Issued",
              cell: ({ row }) => <DateText value={row.original.issue_date} />,
            },
            {
              accessorKey: "expiry_date",
              header: "Expiry",
              cell: ({ row }) => <DateText value={row.original.expiry_date} />,
            },
            {
              accessorKey: "status",
              header: "Verification",
              cell: ({ row }) => (
                <StatusBadge
                  domain="employee_document"
                  value={row.original.status}
                />
              ),
            },
            {
              accessorKey: "temporal_status",
              header: "Validity",
              cell: ({ row }) => (
                <StatusBadge
                  domain="employee_document"
                  value={row.original.temporal_status}
                />
              ),
            },
            { accessorKey: "notes", header: "Notes" },
            {
              id: "actions",
              header: "Actions",
              cell: ({ row }) => {
                const doc = row.original;
                const attachment = known.find(
                  (a) => a.id === doc.attachment_id,
                );
                return (
                  <div className="flex items-center justify-end gap-1">
                    {attachment ? (
                      <Button
                        disabled={pending}
                        variant="secondary"
                        size="sm"
                        className="h-7 px-2 text-xs gap-1"
                        onClick={() => void read(attachment)}
                      >
                        <Download className="h-3 w-3" />
                        Download
                      </Button>
                    ) : doc.attachment_id ? (
                      <span className="text-xs text-text-muted italic">Unavailable</span>
                    ) : null}
                    {canManage(role) && (
                      <Button
                        disabled={pending || action.pending}
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-xs gap-1 text-destructive hover:text-destructive"
                        onClick={() => setRemoving({ document: doc })}
                      >
                        <Trash2 className="h-3 w-3" />
                        Delete
                      </Button>
                    )}
                  </div>
                );
              },
            },
          ]}
        />
      </DetailPanel>
      <DetailPanel title="Employee files">
        {role !== "viewer" && (
          <div className="mb-4 p-4 rounded-xl border border-dashed border-border bg-surface-subtle/40 flex flex-col sm:flex-row items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-lg bg-surface border border-border flex items-center justify-center shrink-0 text-text-muted">
                <UploadCloud className="h-5 w-5" />
              </div>
              <div>
                <p className="text-xs font-semibold text-text-primary">
                  Upload employee verification file
                </p>
                <p className="text-[11px] text-text-muted">
                  Maximum 5 MB. PDF, PNG, JPG accepted. Automatically registers as a compliance attachment.
                </p>
              </div>
            </div>
            <label className="cursor-pointer">
              <input
                className="sr-only"
                type="file"
                disabled={pending}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) void upload(file);
                }}
              />
              <span className="button button-secondary control-sm gap-1.5 cursor-pointer">
                <Plus className="h-3.5 w-3.5" />
                Select file
              </span>
            </label>
          </div>
        )}
        <DataTable
          mode="client"
          label="Employee files"
          data={known}
          getRowId={(r) => String(r.id)}
          loading={attachments.isPending}
          error={
            attachments.isError ? safeMessage(attachments.error) : undefined
          }
          onRetry={() => void attachments.refetch()}
          columns={[
            {
              accessorKey: "filename",
              header: "File",
              cell: ({ row }) => (
                <div className="flex items-center gap-2">
                  <FileText className="h-3.5 w-3.5 text-text-muted shrink-0" />
                  <span className="font-medium text-text-primary text-xs truncate max-w-xs">
                    {row.original.filename}
                  </span>
                </div>
              ),
            },
            {
              accessorKey: "mime_type",
              header: "Type",
              cell: ({ row }) => (
                <span className="font-mono text-[11px] text-text-muted">
                  {row.original.mime_type}
                </span>
              ),
            },
            {
              accessorKey: "size_bytes",
              header: "Size",
              meta: { align: "right" },
              cell: ({ row }) => {
                const b = row.original.size_bytes;
                const kb = (b / 1024).toFixed(1);
                return (
                  <span className="text-xs tabular-nums text-text-secondary">
                    {kb} KB
                  </span>
                );
              },
            },
            {
              id: "actions",
              header: "Actions",
              cell: ({ row }) => (
                <div className="flex items-center justify-end gap-1">
                  <Button
                    disabled={pending}
                    variant="secondary"
                    size="sm"
                    className="h-7 px-2 text-xs gap-1"
                    onClick={() => void read(row.original)}
                  >
                    <Download className="h-3 w-3" />
                    Download
                  </Button>
                  {canManage(role) && (
                    <Button
                      disabled={pending || action.pending}
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-xs gap-1 text-destructive hover:text-destructive"
                      onClick={() => setRemoving({ attachment: row.original })}
                    >
                      <Trash2 className="h-3 w-3" />
                      Delete
                    </Button>
                  )}
                </div>
              ),
            },
          ]}
        />
      </DetailPanel>
      {error && <InlineAlert tone="error">{error}</InlineAlert>}
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      {adding && (
        <DocumentDialog
          employeeId={employeeId}
          attachments={known}
          close={() => setAdding(false)}
        />
      )}
      {download && (
        <Dialog
          open
          title="File ready"
          description={download.name}
          onOpenChange={(open) => {
            if (!open) closeDownload();
          }}
        >
          <a
            className="button button-primary control-md"
            href={download.url}
            download={download.name}
          >
            Save {download.name}
          </a>
          <Button onClick={closeDownload}>Close file</Button>
        </Dialog>
      )}
      {removing && (
        <ConfirmDialog
          open
          title="Delete employee file or document"
          description="This permanently removes the selected record. Deleting a compliance document also removes its linked attachment."
          confirmLabel="Confirm file deletion"
          onOpenChange={(open) => {
            if (!open) setRemoving(undefined);
          }}
          onConfirm={async () => {
            if (
              !(await action.run(async () => {
                if (removing.document) {
                  if (removing.document.employee_id !== employeeId)
                    throw Error("Document does not belong to this employee.");
                  await employeesApi.deleteDocument(
                    store.api,
                    context,
                    employeeId,
                    removing.document.id,
                  );
                } else if (removing.attachment)
                  await employeesApi.deleteAttachment(
                    store.api,
                    context,
                    employeeId,
                    removing.attachment,
                  );
                if (current()) {
                  if (
                    receipt?.id ===
                    (removing.attachment?.id ??
                      removing.document?.attachment_id)
                  )
                    setReceipt(undefined);
                  closeDownload();
                  setRemoving(undefined);
                }
              }, workforceResources))
            )
              throw Error("Deletion failed.");
          }}
        />
      )}
    </div>
  );
}
