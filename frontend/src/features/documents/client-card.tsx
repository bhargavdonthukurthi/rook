import { useState, useEffect, useRef } from "react";
import { useFieldArray, type UseFormReturn } from "react-hook-form";
import {
  Badge,
  Button,
  ConfirmDialog,
  IconButton,
  InlineAlert,
  RHFCombobox,
  RHFField,
  RHFTextarea,
  cn,
} from "../../design-system";
import type { Client, Project } from "../../api/resource-schemas";
import { ClientDialog, clientDisplayName } from "../clients/public";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { canEditNonRetail } from "../../auth/permissions";
import type { DocumentForm } from "./schemas";
import {
  Building2,
  Plus,
  Trash2,
  X,
  FileText,
  Briefcase,
  UserCheck,
  Mail,
  MapPin,
} from "lucide-react";

export function ClientCard({
  form,
  locked,
  clients,
  projects,
  hasClientsModule,
  hasProjectsModule,
  initialClientId,
  onClientQuery,
  onProjectQuery,
  clientsLoading,
  projectsLoading,
}: {
  form: UseFormReturn<DocumentForm>;
  locked: boolean;
  clients: Client[];
  projects: Project[];
  hasClientsModule: boolean;
  hasProjectsModule: boolean;
  initialClientId?: number;
  onClientQuery?: (query: string) => void;
  onProjectQuery?: (query: string) => void;
  clientsLoading?: boolean;
  projectsLoading?: boolean;
}) {
  const { role, context } = useWorkspace();
  const { store } = useAuth();
  const customerScope = JSON.stringify([context.sessionKey, context.generation, context.orgId, context.userId]);
  const [creatingClient, setCreatingClient] = useState(false);
  const [replacementClient, setReplacementClient] = useState<{ client: Client; newlyCreated: boolean; scope: string } | null>(null);
  const [oneTimeComplete, setOneTimeComplete] = useState(() => !form.getValues("clientId") && !!form.getValues("clientName").trim());
  const [oneTimeEditing, setOneTimeEditing] = useState(() => !hasClientsModule);
  const initialClientApplied = useRef(false);
  const customFields = useFieldArray({
    control: form.control,
    name: "customFields",
  });

  const subjectValue = form.watch("subject");
  const [showSubject, setShowSubject] = useState(
    () => typeof subjectValue === "string" && subjectValue.trim().length > 0,
  );

  const [showRecipientExtras, setShowRecipientExtras] = useState(false);
  const salutation = form.watch("salutation");
  const displayName = form.watch("clientDisplayName");
  const currentClientId = form.watch("clientId");
  // The combobox filters on label and description; fold the display name into the description.
  const clientOptions = clients.map((client) => ({
    value: String(client.id),
    label: client.name,
    description:
      [
        client.email,
        clientDisplayName(client) !== client.name && clientDisplayName(client),
      ]
        .filter(Boolean)
        .join(" · ") || undefined,
  }));
  const [editDetails, setEditDetails] = useState(false);
  const recipientHasErrors = Boolean(
    form.formState.errors.clientName || form.formState.errors.clientEmail ||
    form.formState.errors.clientAddress || form.formState.errors.clientTaxId ||
    form.formState.errors.clientDisplayName || form.formState.errors.salutation,
  );

  const clientName = form.watch("clientName");
  useEffect(() => {
    if (!currentClientId && recipientHasErrors) setOneTimeEditing(true);
  }, [currentClientId, recipientHasErrors]);
  useEffect(() => {
    // Recovery or reloading can replace the snapshot after this component has mounted.
    if (!currentClientId && !oneTimeEditing) setOneTimeComplete(Boolean(clientName.trim()));
  }, [clientName, currentClientId, oneTimeEditing]);

  function applyClient(c: Client) {
    form.setValue("clientId", String(c.id), { shouldDirty: true });
    initialClientApplied.current = true;
    setOneTimeComplete(false);
    setOneTimeEditing(false);
    setEditDetails(false);
    form.setValue("clientName", c.name, { shouldDirty: true });
    form.setValue("clientDisplayName", clientDisplayName(c), { shouldDirty: true });
    form.setValue("clientEmail", c.email ?? "", { shouldDirty: true });
    form.setValue("clientAddress", c.address ?? "", { shouldDirty: true });
    form.setValue("clientTaxId", c.tax_id ?? "", { shouldDirty: true });
    form.setValue("salutation", typeof c.meta_json?.salutation === "string" ? c.meta_json.salutation : "", { shouldDirty: true });
  }
  function requestClient(client: Client, newlyCreated = false) {
    if (String(client.id) === currentClientId) return;
    const snapshotFields = ["clientName", "clientDisplayName", "clientEmail", "clientAddress", "clientTaxId", "salutation"] as const;
    const hasSnapshot = snapshotFields.some((field) => form.getValues(field).trim());
    if (hasSnapshot) setReplacementClient({ client, newlyCreated, scope: customerScope });
    else applyClient(client);
  }
  function chooseClient(id: string) {
    initialClientApplied.current = true;
    const c = clients.find((client) => String(client.id) === id);
    if (c) {
      // The controlled field is updated by RHFCombobox before this callback. Keep the
      // previous association until the owner confirms replacing the billing snapshot.
      form.setValue("clientId", currentClientId, { shouldDirty: true });
      requestClient(c);
    } else {
      form.setValue("clientId", id, { shouldDirty: true });
      if (!id) {
        // Keep the document snapshot as a one-time customer when unlinking.
        setOneTimeComplete(Boolean(form.getValues("clientName").trim()));
        setOneTimeEditing(!form.getValues("clientName").trim());
      }
      setEditDetails(false);
    }
  }

  const currentProjectId = form.watch("projectId");
  const linkedProject = projects.find((project) => String(project.id) === currentProjectId);
  const projectMismatch = Boolean(currentClientId && linkedProject?.client_id && String(linkedProject.client_id) !== currentClientId);
  const [showProjectPicker, setShowProjectPicker] = useState(
    () => !!currentProjectId || !!form.watch("project"),
  );

  // Preload initial client from route query params if specified
  useEffect(() => {
    if (initialClientApplied.current) return;
    const snapshotFields = ["clientName", "clientDisplayName", "clientEmail", "clientAddress", "clientTaxId", "salutation"] as const;
    if (form.getValues("clientId") || oneTimeEditing || snapshotFields.some((field) => form.getValues(field).trim() !== "" || form.getFieldState(field).isDirty)) {
      initialClientApplied.current = true;
      return;
    }
    if (
      initialClientId &&
      clients.length > 0 &&
      form.getValues("clientId") === ""
    ) {
      const c = clients.find((cl) => cl.id === initialClientId);
      if (c) {
        initialClientApplied.current = true;
        form.setValue("clientId", String(c.id));
        form.setValue("clientName", c.name);
        form.setValue("clientDisplayName", clientDisplayName(c));
        if (typeof c.meta_json?.salutation === "string") {
          form.setValue("salutation", c.meta_json.salutation);
        }
        form.setValue("clientEmail", c.email ?? "");
        form.setValue("clientAddress", c.address ?? "");
        form.setValue("clientTaxId", c.tax_id ?? "");
      }
    }
  }, [clients, initialClientId, form, oneTimeEditing]);

  return (
    <div className="space-y-4 min-w-0 max-w-full">
      {/* Client Header / Bill To */}
      <div className="document-editor-recipient-heading">
        <div className="flex items-center gap-2">
          <Building2 className="h-4 w-4 text-brand" />
          <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
            Bill to
          </h3>
        </div>
        {hasClientsModule && (
          <div className="document-editor-client-picker document-editor-client-search">
            <RHFCombobox
              control={form.control}
              name="clientId"
              label="Saved client"
              disabled={locked}
              options={clientOptions}
              placeholder="Search name or email, or enter details manually"
              emptyText="No matching clients. Clear the search or enter details manually."
              onQueryChange={onClientQuery}
              filterOptions={!onClientQuery}
              loading={clientsLoading}
              onValueChange={(id) => chooseClient(id ?? "")}
            />
          </div>
        )}
      </div>
      {hasClientsModule && !locked && canEditNonRetail(role) && <Button type="button" variant="ghost" size="sm" onClick={() => setCreatingClient(true)}><Plus aria-hidden="true" /> New customer</Button>}
      {creatingClient && <ClientDialog quick close={() => setCreatingClient(false)} onSaved={(client) => requestClient(client, true)} />}
      <ConfirmDialog
        open={Boolean(replacementClient)}
        title="Replace customer details?"
        description={replacementClient?.newlyCreated
          ? "The new customer has been saved. Selecting them replaces the billing details on this document; cancel to keep the current details."
          : "Selecting another customer replaces the billing details on this document. The saved customer records will not be changed."}
        confirmLabel="Replace customer details"
        destructive={false}
        onOpenChange={(open) => { if (!open) setReplacementClient(null); }}
        onConfirm={() => {
          if (!replacementClient || replacementClient.scope !== customerScope || !store.isCurrent(context)) {
            throw new Error("The workspace changed. Select the customer again.");
          }
          applyClient(replacementClient.client);
        }}
      />

      <fieldset
        disabled={locked}
        className="space-y-3 min-w-0 max-w-full [min-inline-size:0]"
      >
        {currentClientId && (
          <div className="document-editor-client-overview">
            <div className="document-editor-client-summary flex items-start justify-between gap-4">
              <div className="document-editor-client-identity flex items-start gap-3">
                <div
                  className="document-editor-client-avatar"
                  aria-hidden="true"
                >
                  {(form.watch("clientName") || "?").slice(0, 2).toUpperCase()}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-semibold text-foreground text-sm">
                      {form.watch("clientName") || "Customer name required"}
                    </span>
                    <Badge tone="success">
                      <UserCheck className="h-3 w-3" aria-hidden="true" />
                      Saved client
                    </Badge>
                  </div>

                  {form.watch("clientEmail") && (
                    <p className="text-xs text-muted-foreground flex items-center gap-1.5 mt-1">
                      <Mail className="h-3 w-3 text-muted-foreground" />
                      {form.watch("clientEmail")}
                    </p>
                  )}
                  {form.watch("clientAddress") && (
                    <p className="text-xs text-muted-foreground flex items-start gap-1.5 mt-1">
                      <MapPin className="h-3 w-3 text-muted-foreground mt-0.5 shrink-0" />
                      <span className="whitespace-pre-line">
                        {form.watch("clientAddress")}
                      </span>
                    </p>
                  )}
                </div>
              </div>

              <div className="document-editor-client-actions flex items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="document-editor-client-action"
                  onClick={() => setEditDetails((prev) => !prev)}
                >
                  {editDetails ? "Done / Collapse" : "Edit details"}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label="Remove selected client"
                  className="document-editor-client-action text-muted-foreground"
                  onClick={() => {
                    chooseClient("");
                    setEditDetails(false);
                  }}
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          </div>
        )}
        {!currentClientId && oneTimeComplete && <div className="document-editor-client-overview">
          <div className="document-editor-client-summary flex items-start justify-between gap-4">
            <div className="min-w-0"><div className="flex items-center gap-2 flex-wrap"><span className="font-semibold">{form.watch("clientName")}</span><Badge tone="neutral">One-time customer</Badge></div>{form.watch("clientEmail") && <p>{form.watch("clientEmail")}</p>}{form.watch("clientAddress") && <p className="whitespace-pre-line">{form.watch("clientAddress")}</p>}</div>
            <Button type="button" variant="ghost" size="sm" onClick={() => { setOneTimeComplete(false); setOneTimeEditing(true); }}>Edit details</Button>
          </div>
        </div>}

        {!currentClientId && !oneTimeComplete && !oneTimeEditing && hasClientsModule && !recipientHasErrors && (
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">Select a saved customer above, or enter details for this document only.</p>
            <Button type="button" variant="secondary" size="sm" onClick={() => { initialClientApplied.current = true; setOneTimeEditing(true); }}>Enter one-time customer</Button>
          </div>
        )}

        {/* Recipient Details */}
        <div
          className={cn(
            "document-editor-recipient-fields space-y-3",
            !recipientHasErrors && ((currentClientId && !editDetails) || (!currentClientId && (oneTimeComplete || (!oneTimeEditing && hasClientsModule)))) && "hidden",
          )}
        >
          {currentClientId && (
            <div className="flex items-center justify-between pb-2 border-b border-border/50">
              <span className="text-xs font-medium text-muted-foreground">
                Editing details for this document. The saved customer will not be changed.
              </span>
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <RHFField
              control={form.control}
              name="clientName"
              label="Client / Business Name"
              altLabel="Client name"
              required
              inputProps={{ placeholder: "Acme Corp or John Doe" }}
            />
            <RHFField
              control={form.control}
              name="clientEmail"
              label="Client email"
              inputProps={{ type: "email", placeholder: "billing@acme.com" }}
            />
          </div>

          {(showRecipientExtras ||
            salutation ||
            displayName ||
            form.formState.errors.salutation ||
            form.formState.errors.clientDisplayName) && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <RHFField
                control={form.control}
                name="salutation"
                label="Attention / Salutation"
                inputProps={{ placeholder: "Attn: Finance Dept" }}
              />
              <RHFField
                control={form.control}
                name="clientDisplayName"
                label="Display name (optional)"
                inputProps={{ placeholder: "Optional short label" }}
              />
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <RHFField
              control={form.control}
              name="clientTaxId"
              label="Client tax number"
              inputProps={{ maxLength: 50, placeholder: "GST, VAT or TRN" }}
            />
          </div>

          <RHFTextarea
            control={form.control}
            name="clientAddress"
            label="Billing address"
            inputProps={{
              rows: 3,
              autoComplete: "street-address",
              placeholder: "Building, street\nCity, State / Emirate, Postal code\nCountry",
            }}
          />
          {!currentClientId && <Button type="button" variant="secondary" size="sm" disabled={!form.watch("clientName").trim()} onClick={() => { setOneTimeComplete(true); setOneTimeEditing(false); }}>Use one-time customer</Button>}
        </div>

        {/* Project Linker (only when Projects is enabled, or read/remove historical link) */}
        {showProjectPicker && (hasProjectsModule || Boolean(currentProjectId || form.getValues("project"))) && (
          <div className="document-editor-project-fields flex items-center gap-3">
            <Briefcase className="h-4 w-4 text-muted-foreground shrink-0" />
            <div className="flex-1 grid grid-cols-1 sm:grid-cols-2 gap-3">
              {hasProjectsModule ? (
                <RHFCombobox
                  control={form.control}
                  name="projectId"
                  label="Linked Project"
                  placeholder="Search projects"
                  clearable
                  onQueryChange={onProjectQuery}
                  filterOptions={!onProjectQuery}
                  loading={projectsLoading}
                  onValueChange={(id) => {
                    const p = projects.find((proj) => String(proj.id) === id);
                    if (p) {
                      form.setValue("project", p.name, { shouldDirty: true });
                    } else {
                      form.setValue("projectId", "", { shouldDirty: true });
                    }
                  }}
                  options={projects.map((p) => ({ value: String(p.id), label: p.name }))}
                />
              ) : null}
              <RHFField
                control={form.control}
                name="project"
                label="Project name / Tag"
                inputProps={{ placeholder: "e.g. Tower A Renovation" }}
              />
            </div>
            <IconButton
              type="button"
              variant="ghost"

              label="Remove project"
              onClick={() => {
                form.setValue("projectId", "", { shouldDirty: true });
                form.setValue("project", "", { shouldDirty: true });
                setShowProjectPicker(false);
              }}
            >
              <X className="h-4 w-4" />
            </IconButton>
          </div>
        )}

        {projectMismatch && <InlineAlert tone="warning">The linked project belongs to a different customer. Choose a matching project or remove the link before changing either association.</InlineAlert>}

        {/* Subject Line Field */}
        {showSubject && (
          <div className="flex items-center gap-2">
            <div className="flex-1">
              <RHFField
                control={form.control}
                name="subject"
                label={
                  hasProjectsModule
                    ? "Subject / Work Description"
                    : "Subject / Reference"
                }
                inputProps={{
                  placeholder: hasProjectsModule
                    ? "e.g. ELECTRICAL SUBCONTRACT WORKS - PHASE 1"
                    : "e.g. Monthly Retainer or Order Reference",
                }}
              />
            </div>
            <IconButton
              type="button"
              variant="ghost"

              label="Remove subject"
              className="mt-6"
              onClick={() => {
                form.setValue("subject", "", { shouldDirty: true });
                setShowSubject(false);
              }}
            >
              <X className="h-4 w-4" />
            </IconButton>
          </div>
        )}

        {/* Custom Fields */}
        {customFields.fields.length > 0 && (
          <div className="space-y-2 pt-1">
            <span className="text-xs font-semibold text-muted-foreground">
              Custom Reference Fields
            </span>
            {customFields.fields.map((field, index) => (
              <div key={field.id} className="flex items-center gap-2">
                <div className="w-1/3">
                  <RHFField
                    control={form.control}
                    name={`customFields.${index}.label`}
                    label={`Field label ${index + 1}`}
                    inputProps={{ placeholder: "e.g. PO Number, Site" }}
                  />
                </div>
                <div className="flex-1">
                  <RHFField
                    control={form.control}
                    name={`customFields.${index}.value`}
                    label={`Field value ${index + 1}`}
                    inputProps={{ placeholder: "Value" }}
                  />
                </div>
                <IconButton
                  type="button"
                  variant="ghost"

                  label={`Remove field ${index + 1}`}
                  className="mt-5"
                  onClick={() => customFields.remove(index)}
                >
                  <Trash2 className="h-4 w-4" />
                </IconButton>
              </div>
            ))}
          </div>
        )}

        <details className="document-editor-add-details">
          <summary>Project, PO and contact details</summary>
          <div className="document-editor-add-detail-actions">
            {!showRecipientExtras && !salutation && !displayName && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setShowRecipientExtras(true);
                  setEditDetails(true);
                }}
              >
                <UserCheck className="h-4 w-4" />
                Attention / display name
              </Button>
            )}
            {!showSubject && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setShowSubject(true)}
              >
                <FileText className="h-4 w-4" />
                Add subject
              </Button>
            )}
            {hasProjectsModule && !showProjectPicker && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setShowProjectPicker(true)}
              >
                <Briefcase className="h-4 w-4" />
                Link project
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() =>
                customFields.append({ label: "PO Number", value: "" })
              }
            >
              <Plus className="h-4 w-4" />
              Add PO # / field
            </Button>
          </div>
        </details>
      </fieldset>
    </div>
  );
}
