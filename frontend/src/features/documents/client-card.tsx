import { useState, useEffect } from "react";
import { useFieldArray, type UseFormReturn } from "react-hook-form";
import {
  Button,
  RHFField,
  RHFTextarea,
  RHFSelect,
} from "../../design-system";
import type { Client, Project } from "../../api/resource-schemas";
import { clientDisplayName } from "../clients/schemas";
import type { DocumentForm } from "./schemas";
import {
  Building2,
  Mail,
  MapPin,
  Plus,
  Trash2,
  X,
  FileText,
  Briefcase,
  UserCheck,
} from "lucide-react";

export function ClientCard({
  form,
  locked,
  clients,
  projects,
  hasClientsModule,
  hasProjectsModule,
  initialClientId,
}: {
  form: UseFormReturn<DocumentForm>;
  locked: boolean;
  clients: Client[];
  projects: Project[];
  hasClientsModule: boolean;
  hasProjectsModule: boolean;
  initialClientId?: number;
}) {
  const currentClientId = form.watch("clientId");
  const selectedClient = clients.find((c) => String(c.id) === currentClientId);

  const customFields = useFieldArray({
    control: form.control,
    name: "customFields",
  });

  const subjectValue = form.watch("subject");
  const [showSubject, setShowSubject] = useState(
    () => typeof subjectValue === "string" && subjectValue.trim().length > 0,
  );

  const [editDetails, setEditDetails] = useState(false);

  const currentProjectId = form.watch("projectId");
  const [showProjectPicker, setShowProjectPicker] = useState(
    () => !!currentProjectId || !!form.watch("project"),
  );

  function chooseClient(id: string) {
    form.setValue("clientId", id, { shouldDirty: true });
    const c = clients.find((client) => String(client.id) === id);
    if (c) {
      form.setValue("clientName", c.name, { shouldDirty: true });
      form.setValue("clientDisplayName", clientDisplayName(c), {
        shouldDirty: true,
      });
      form.setValue("clientEmail", c.email ?? "", { shouldDirty: true });
      form.setValue("clientAddress", c.address ?? "", { shouldDirty: true });
      if (typeof c.meta_json?.salutation === "string") {
        form.setValue("salutation", c.meta_json.salutation, {
          shouldDirty: true,
        });
      }
      setEditDetails(false);
    } else {
      setEditDetails(true);
    }
  }

  // Preload initial client from route query params if specified
  useEffect(() => {
    if (initialClientId && clients.length > 0 && form.getValues("clientId") === "") {
      const c = clients.find((cl) => cl.id === initialClientId);
      if (c) {
        form.setValue("clientId", String(c.id));
        form.setValue("clientName", c.name);
        form.setValue("clientDisplayName", clientDisplayName(c));
        if (typeof c.meta_json?.salutation === "string") {
          form.setValue("salutation", c.meta_json.salutation);
        }
        form.setValue("clientEmail", c.email ?? "");
        form.setValue("clientAddress", c.address ?? "");
      }
    }
  }, [clients, initialClientId, form]);

  const clientName = form.watch("clientName") || selectedClient?.name || "";
  const clientEmail = form.watch("clientEmail") || selectedClient?.email || "";
  const clientAddress = form.watch("clientAddress") || selectedClient?.address || "";

  const initials = clientName
    ? clientName
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((p) => p[0] ?? "")
        .join("")
        .toUpperCase()
    : "CL";

  return (
    <div className="space-y-4 min-w-0 max-w-full">
      {/* Client Header / Bill To */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Building2 className="h-4 w-4 text-brand" />
          <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
            Billed To / Customer
          </h3>
        </div>
        {hasClientsModule && (
          <div className="w-64">
            <RHFSelect
              control={form.control}
              name="clientId"
              label=""
              onValueChange={chooseClient}
              options={[
                { value: "", label: "Manual details..." },
                ...clients.map((c) => ({
                  value: String(c.id),
                  label: c.name,
                })),
              ]}
            />
          </div>
        )}
      </div>

      <fieldset disabled={locked} className="space-y-3 min-w-0 max-w-full [min-inline-size:0]">
        {/* If a client is selected or clientName is already filled and not editing manually, show sleek summary card */}
        {(selectedClient || (clientName && clientName.trim())) && !editDetails ? (
          <div className="bg-surface-subtle/60 rounded-xl border border-border/80 p-4 transition-all">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="h-10 w-10 rounded-lg bg-brand/10 text-brand flex items-center justify-center font-bold text-sm shrink-0 border border-brand/20">
                  {initials}
                </div>
                <div className="space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-semibold text-foreground text-sm">
                      {clientName}
                    </span>
                    {selectedClient ? (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20">
                        <UserCheck className="h-3 w-3" />
                        Saved client
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-surface-subtle text-muted-foreground border border-border">
                        Direct recipient
                      </span>
                    )}
                  </div>

                  {clientEmail && (
                    <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <Mail className="h-3.5 w-3.5" />
                      <span>{clientEmail}</span>
                    </div>
                  )}

                  {clientAddress && (
                    <div className="flex items-start gap-1.5 text-xs text-muted-foreground mt-1">
                      <MapPin className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                      <span className="whitespace-pre-line leading-relaxed">
                        {clientAddress}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-xs h-7 px-2.5 cursor-pointer"
                  onClick={() => setEditDetails(true)}
                >
                  Edit details
                </Button>
                {selectedClient && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="text-xs h-7 px-2 text-muted-foreground hover:text-foreground cursor-pointer"
                    onClick={() => chooseClient("")}
                  >
                    <X className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
            </div>
          </div>
        ) : (
          /* Manual / Editable Client Inputs */
          <div className="bg-surface-subtle/30 rounded-xl border border-border p-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-muted-foreground">
                {selectedClient ? "Edit Client Details for this Document" : "Recipient Details"}
              </span>
              {(selectedClient || clientName) && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-xs h-6 px-2 cursor-pointer"
                  onClick={() => setEditDetails(false)}
                >
                  Done / Collapse
                </Button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <RHFField
                control={form.control}
                name="clientName"
                label="Client / Business name"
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

            <RHFTextarea
              control={form.control}
              name="clientAddress"
              label="Billing address"
              inputProps={{
                rows: 2,
                placeholder: "Street address, City, Country, Tax / VAT ID",
              }}
            />
          </div>
        )}

        {/* Project Linker */}
        {showProjectPicker && (
          <div className="bg-surface-subtle/40 rounded-xl border border-border/80 p-3 flex items-center gap-3">
            <Briefcase className="h-4 w-4 text-muted-foreground shrink-0" />
            <div className="flex-1 grid grid-cols-1 sm:grid-cols-2 gap-3">
              {hasProjectsModule ? (
                <RHFSelect
                  control={form.control}
                  name="projectId"
                  label="Linked Project"
                  onValueChange={(id) => {
                    const p = projects.find((proj) => String(proj.id) === id);
                    if (p) {
                      form.setValue("project", p.name, { shouldDirty: true });
                    } else {
                      form.setValue("projectId", "", { shouldDirty: true });
                    }
                  }}
                  options={[
                    { value: "", label: "No linked project" },
                    ...projects.map((p) => ({
                      value: String(p.id),
                      label: p.name,
                    })),
                  ]}
                />
              ) : null}
              <RHFField
                control={form.control}
                name="project"
                label="Project name / Tag"
                inputProps={{ placeholder: "e.g. Tower A Renovation" }}
              />
            </div>
            <button
              type="button"
              className="text-muted-foreground hover:text-foreground h-8 w-8 flex items-center justify-center rounded-md"
              onClick={() => {
                form.setValue("projectId", "", { shouldDirty: true });
                form.setValue("project", "", { shouldDirty: true });
                setShowProjectPicker(false);
              }}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Subject Line Field */}
        {showSubject && (
          <div className="flex items-center gap-2">
            <div className="flex-1">
              <RHFField
                control={form.control}
                name="subject"
                label="Subject / Work Description"
                inputProps={{
                  placeholder: "e.g. ELECTRICAL SUBCONTRACT WORKS - PHASE 1",
                }}
              />
            </div>
            <button
              type="button"
              aria-label="Remove subject"
              className="mt-6 text-muted-foreground hover:text-foreground h-9 w-9 flex items-center justify-center rounded-md hover:bg-muted"
              onClick={() => {
                form.setValue("subject", "", { shouldDirty: true });
                setShowSubject(false);
              }}
            >
              <X className="h-4 w-4" />
            </button>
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
                <button
                  type="button"
                  aria-label={`Remove field ${index + 1}`}
                  className="mt-5 h-9 w-9 flex items-center justify-center rounded-md text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                  onClick={() => customFields.remove(index)}
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Optional Field Quick Chips */}
        <div className="flex items-center gap-2 flex-wrap pt-1">
          {!showSubject && (
            <button
              type="button"
              onClick={() => setShowSubject(true)}
              className="inline-flex items-center gap-1.5 text-xs h-7 px-2.5 rounded-full border border-border bg-background hover:bg-muted text-secondary hover:text-foreground transition-colors cursor-pointer"
            >
              <FileText className="h-3 w-3" />
              <span>+ Add Subject</span>
            </button>
          )}

          {!showProjectPicker && (
            <button
              type="button"
              onClick={() => setShowProjectPicker(true)}
              className="inline-flex items-center gap-1.5 text-xs h-7 px-2.5 rounded-full border border-border bg-background hover:bg-muted text-secondary hover:text-foreground transition-colors cursor-pointer"
            >
              <Briefcase className="h-3 w-3" />
              <span>+ Link Project</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              customFields.append({ label: "PO Number", value: "" });
            }}
            className="inline-flex items-center gap-1.5 text-xs h-7 px-2.5 rounded-full border border-border bg-background hover:bg-muted text-secondary hover:text-foreground transition-colors cursor-pointer"
          >
            <Plus className="h-3 w-3" />
            <span>+ Add PO # / Field</span>
          </button>
        </div>
      </fieldset>
    </div>
  );
}
