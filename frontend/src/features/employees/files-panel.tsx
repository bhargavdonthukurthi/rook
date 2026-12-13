import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Button,
  buttonVariants,
  Dialog,
  ConfirmDialog,
  DataTable,
  DateText,
  FileUpload,
  FilterField,
  FormDialog,
  StatusBadge,
  InlineAlert,
  RHFField,
  RHFSelect,
  RHFTextarea,
  RowActions,
  DetailPanel,
  Select,
  statusLabel,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
} from "../../design-system";
import { cn } from "../../design-system/utils";
import { Plus, Download, Trash2 } from "lucide-react";
import { UnsavedChangesGuard } from "../../layouts/unsaved-changes";
import { dateOnlySchema } from "../../domain/dates";
import { formatFileSize } from "../../domain/number-format";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { canManage } from "../../auth/permissions";
import { employeesApi } from "../../api/employees";
import { safeMessage, isAbort } from "../../api/errors";
import { useResourceAction } from "../../api/resource-hooks";
import { useEmployeeResource, workforceResources } from "./hooks";
import type { Attachment, EmployeeDocument } from "./model";
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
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
const documentTypes = [
  "PASSPORT",
  "VISA",
  "NATIONAL_ID",
  "CONTRACT",
  "CERTIFICATE",
  "OTHER",
];
const typeLabel = (value: string) => value.replaceAll("_", " ");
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
    <FormDialog
      open
      title="Register employee document"
      description="Compliance metadata; document numbers are masked by the server."
      dirty={form.formState.isDirty}
      submitLabel="Register document"
      pending={action.pending}
      error={action.error}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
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
    >
      <UnsavedChangesGuard unsaved={form.formState.isDirty} />
      <RHFSelect
        control={form.control}
        name="document_type"
        label="Document type"
        options={documentTypes.map((value) => ({
          value,
          label: typeLabel(value),
        }))}
      />
      {(["title", "document_number", "issue_date", "expiry_date"] as const).map(
        (name) => (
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
        ),
      )}
      <RHFSelect
        control={form.control}
        name="status"
        label="Document status"
        options={["PENDING", "VERIFIED", "REJECTED"].map((value) => ({
          value,
          label: statusLabel("employee_document", value),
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
      <RHFTextarea control={form.control} name="notes" label="Document notes" />
    </FormDialog>
  );
}
/** File state belongs to this mounted employee only; no arbitrary file_url is ever fetched. */
export function FilesPanel({ employeeId }: { employeeId: number }) {
  const { store } = useAuth();
  const { context, role } = useWorkspace();
  const docs = useEmployeeResource("documents", employeeId);
  const attachments = useEmployeeResource("attachments", employeeId);
  const failure = useRef("");
  const action = useResourceAction((e) => {
    failure.current = safeMessage(e);
  });
  const [adding, setAdding] = useState(false);
  const [receipt, setReceipt] = useState<Attachment>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [removing, setRemoving] = useState<{
    document?: EmployeeDocument;
    attachment?: Attachment;
  }>();
  const [download, setDownload] = useState<{ url: string; name: string }>();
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
    (d) => d.employee_id === employeeId && (!type || d.document_type === type),
  );
  const manage = canManage(role);
  return (
    <div className="page-content">
      {error && <InlineAlert tone="error">{error}</InlineAlert>}
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      {receipt && docs.isError && (
        <InlineAlert tone="warning">
          {receipt.filename} uploaded (file {receipt.id}). The upload is saved;
          compliance visibility could not refresh. Use Refresh file visibility.
        </InlineAlert>
      )}
      {receipt && !docs.isError && (
        <InlineAlert tone="success">{receipt.filename} uploaded.</InlineAlert>
      )}
      <DetailPanel
        title="Documents & compliance"
        actions={
          role !== "viewer" && (
            <Button
              disabled={attachments.isPending || attachments.isError}
              onClick={() => setAdding(true)}
              size="sm"
            >
              <Plus aria-hidden="true" />
              Add document
            </Button>
          )
        }
      >
        <DataTable<(typeof filtered)[number]>
          mode="client"
          variant="embedded"
          label="Employee documents"
          data={filtered}
          getRowId={(r) => String(r.id)}
          loading={docs.isPending}
          error={docs.isError ? safeMessage(docs.error) : undefined}
          onRetry={() => void docs.refetch()}
          isFiltered={!!type}
          onResetFilters={() => setType("")}
          emptyTitle="No compliance documents"
          emptyDescription="Register passports, visas, contracts and certificates to track expiry."
          filters={
            <>
              <FilterField label="Type">
                <Select value={type} onChange={(e) => setType(e.target.value)}>
                  <option value="">All types</option>
                  {[
                    ...new Set((docs.data ?? []).map((d) => d.document_type)),
                  ].map((t) => (
                    <option key={t} value={t}>
                      {typeLabel(t)}
                    </option>
                  ))}
                </Select>
              </FilterField>
              <Button
                variant="secondary"
                disabled={pending}
                onClick={() => void refresh()}
              >
                Refresh file visibility
              </Button>
            </>
          }
          columns={[
            tableTextColumn({ accessorKey: "title", header: "Title" }),
            tableTokenColumn({
              accessorKey: "document_type",
              header: "Type",
              cell: ({ row }) => typeLabel(row.original.document_type),
            }),
            tableTokenColumn({
              accessorKey: "document_number_masked",
              header: "Number",
            }),
            tableTokenColumn({
              accessorKey: "issue_date",
              header: "Issued",
              cell: ({ row }) => <DateText value={row.original.issue_date} />,
            }),
            tableTokenColumn({
              accessorKey: "expiry_date",
              header: "Expiry",
              cell: ({ row }) => <DateText value={row.original.expiry_date} />,
            }),
            tableTokenColumn({
              accessorKey: "status",
              header: "Verification",
              cell: ({ row }) => (
                <StatusBadge
                  domain="employee_document"
                  value={row.original.status}
                />
              ),
            }),
            tableTokenColumn({
              accessorKey: "temporal_status",
              header: "Validity",
              cell: ({ row }) => (
                <StatusBadge
                  domain="employee_document"
                  value={row.original.temporal_status}
                />
              ),
            }),
            tableTextColumn({ accessorKey: "notes", header: "Notes" }),
            tableTokenColumn(
              {
                id: "actions",
                header: "Actions",
                enableSorting: false,
                cell: ({ row }) => {
                  const doc = row.original;
                  const attachment = known.find(
                    (a) => a.id === doc.attachment_id,
                  );
                  return (
                    <div className="row-actions">
                      {attachment ? (
                        <RowActions
                          subject={doc.title}
                          primary={{
                            label: "Download",
                            icon: <Download />,
                            disabled: pending,
                            onSelect: () => void read(attachment),
                          }}
                          items={
                            manage
                              ? [
                                  {
                                    label: "Archive",
                                    icon: <Trash2 />,
                                    destructive: true,
                                  disabled: pending || action.pending,
                                  onSelect: () =>
                                    setRemoving({ document: doc }),
                                },
                              ]
                            : []
                        }
                      />
                    ) : (
                      <>
                        {doc.attachment_id && (
                          <span className="text-muted">File unavailable</span>
                        )}
                        {manage && (
                          <RowActions
                            subject={doc.title}
                            items={[
                              {
                                label: "Archive",
                                icon: <Trash2 />,
                                destructive: true,
                                disabled: pending || action.pending,
                                  onSelect: () =>
                                    setRemoving({ document: doc }),
                              },
                            ]}
                          />
                        )}
                      </>
                    )}
                  </div>
                );
              },
            },
            "actions",
            ),
          ]}
        />
      </DetailPanel>
      <DetailPanel title="Upload and other files">
        {role !== "viewer" && (
          <FileUpload
            label="Upload employee verification file"
            hint="Automatically registers as a compliance attachment."
            accept=".pdf,.png,.jpg,.jpeg"
            maxSizeBytes={MAX_UPLOAD_BYTES}
            disabled={pending}
            value={[]}
            onChange={(files) => {
              const file = files[0];
              if (file) void upload(file);
            }}
          />
        )}
        <DataTable<(typeof known)[number]>
          mode="client"
          variant="embedded"
          label="Employee files"
          data={known.filter(
            (file) =>
              !(docs.data ?? []).some((doc) => doc.attachment_id === file.id),
          )}
          getRowId={(r) => String(r.id)}
          loading={attachments.isPending}
          error={
            attachments.isError ? safeMessage(attachments.error) : undefined
          }
          onRetry={() => void attachments.refetch()}
          emptyTitle="No other files"
          emptyDescription="Files linked to a compliance document appear in the documents list above."
          columns={[
            tableTextColumn({ accessorKey: "filename", header: "File" }),
            tableTokenColumn({
              accessorKey: "mime_type",
              header: "Type",
              cell: ({ row }) => (
                <span className="detail-field-mono">
                  {row.original.mime_type}
                </span>
              ),
            }),
            tableAmountColumn({
              accessorKey: "size_bytes",
              header: "Size",
              cell: ({ row }) => formatFileSize(row.original.size_bytes),
            }),
            tableTokenColumn(
              {
                id: "actions",
                header: "Actions",
                enableSorting: false,
                cell: ({ row }) => (
                  <RowActions
                    subject={row.original.filename}
                    primary={{
                      label: "Download",
                      icon: <Download />,
                      disabled: pending,
                      onSelect: () => void read(row.original),
                    }}
                    items={
                      manage
                        ? [
                            {
                              label: "Archive",
                              icon: <Trash2 />,
                              destructive: true,
                              disabled: pending || action.pending,
                              onSelect: () =>
                                setRemoving({ attachment: row.original }),
                            },
                          ]
                        : []
                    }
                  />
                ),
              },
              "actions",
            ),
          ]}
        />
      </DetailPanel>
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
          size="sm"
          title="File ready"
          description={download.name}
          onOpenChange={(open) => {
            if (!open) closeDownload();
          }}
          footer={
            <>
              <Button variant="secondary" onClick={closeDownload}>
                Close file
              </Button>
              <a
                className={cn(buttonVariants({ variant: "primary" }))}
                href={download.url}
                download={download.name}
              >
                Save {download.name}
              </a>
            </>
          }
        >
          <p className="text-secondary">
            The file is held in this browser tab only and is discarded when you
            close this dialog.
          </p>
        </Dialog>
      )}
      {removing && (
        <ConfirmDialog
          open
          title="Archive employee file or document"
          description={
            removing.document
              ? "Archive this compliance document? Its linked file remains available separately and can be archived from the files list."
              : "Archive this file? Its contents remain available after restoration. Archive any linked document first."
          }
          confirmLabel="Confirm archive"
          onOpenChange={(open) => {
            if (!open) setRemoving(undefined);
          }}
          onConfirm={async () => {
            failure.current = "";
            if (
              !(await action.run(async () => {
                if (removing.document) {
                  if (removing.document.employee_id !== employeeId)
                    throw Error("Document does not belong to this employee.");
                  await employeesApi.archiveEmployeeFile(store.api, context, "documents", removing.document.id);
                } else if (removing.attachment)
                  {
                    if (removing.attachment.owner_id !== employeeId || removing.attachment.owner_type !== "employee") throw Error("File does not belong to this employee.");
                    await employeesApi.archiveEmployeeFile(store.api, context, "attachments", removing.attachment.id);
                  }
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
              throw Error(failure.current || "Archive failed.");
          }}
        />
      )}
    </div>
  );
}
