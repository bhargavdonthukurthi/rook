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
import { Link2, X } from "lucide-react";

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

  const currentProjectId = form.watch("projectId");
  const linkedProject = projects.find((p) => String(p.id) === currentProjectId);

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

  function revertToSavedClient() {
    if (selectedClient) {
      chooseClient(String(selectedClient.id));
    }
  }

  return (
    <section className="bg-card rounded-xl border border-border p-5 shadow-sm space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
          Bill to
        </h2>
      </div>

      <fieldset disabled={locked} className="space-y-4">
        {hasClientsModule && (
          <div className="space-y-2">
            <RHFSelect
              control={form.control}
              name="clientId"
              label="Saved client"
              onValueChange={chooseClient}
              options={[
                { value: "", label: "Enter details manually" },
                ...clients.map((c) => ({
                  value: String(c.id),
                  label: c.name,
                })),
              ]}
            />
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-xs h-7 px-2"
              onClick={() => chooseClient(form.getValues("clientId"))}
            >
              Apply selected client details
            </Button>
          </div>
        )}

        {selectedClient && (
          <div className="bg-muted/40 rounded-lg border border-border p-3 space-y-1">
            <div className="flex items-center justify-between">
              <p className="font-semibold text-foreground">
                {selectedClient.name}
              </p>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-xs h-6 px-2"
                onClick={revertToSavedClient}
              >
                Use saved client details
              </Button>
            </div>
            {selectedClient.email && (
              <p className="text-xs text-muted-foreground">
                {selectedClient.email}
              </p>
            )}
            {selectedClient.address && (
              <p className="text-xs text-muted-foreground whitespace-pre-line mt-1">
                {selectedClient.address}
              </p>
            )}
          </div>
        )}

        {/* Input Fields */}
        <div className="space-y-3">
          <RHFField
            control={form.control}
            name="clientName"
            label="Client name"
            required
          />
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <RHFField
              control={form.control}
              name="clientEmail"
              label="Client email"
            />
            <RHFField
              control={form.control}
              name="salutation"
              label="Salutation"
            />
          </div>
          <RHFTextarea
            control={form.control}
            name="clientAddress"
            label="Client address"
          />
        </div>

        {/* Project Section */}
        <div className="pt-2 border-t border-border/60">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-end">
            {hasProjectsModule && (
              <div className="space-y-2">
                <RHFSelect
                  control={form.control}
                  name="projectId"
                  label="Saved project"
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
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-xs h-7 px-2"
                  onClick={() => {
                    const p = projects.find(
                      (proj) => String(proj.id) === form.getValues("projectId"),
                    );
                    if (p) form.setValue("project", p.name, { shouldDirty: true });
                  }}
                >
                  Apply selected project name
                </Button>
              </div>
            )}
            <div className="relative">
              <RHFField
                control={form.control}
                name="project"
                label="Project name"
                hint={linkedProject ? "Linked to saved project" : undefined}
                onValueChange={(val) => {
                  if (linkedProject && linkedProject.name !== val) {
                    form.setValue("projectId", "", { shouldDirty: true });
                  }
                }}
              />
              {linkedProject && (
                <span
                  title="Linked to saved project"
                  className="absolute top-8 right-2 text-primary flex items-center gap-1 text-xs"
                >
                  <Link2 className="h-4 w-4" />
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Optional Details: Subject and Custom Fields */}
        <div className="pt-2 border-t border-border/60 space-y-3">
          {showSubject && (
            <div className="flex items-start gap-2">
              <div className="flex-1">
                <RHFField
                  control={form.control}
                  name="subject"
                  label="Subject"
                  placeholder="e.g. Progress billing for Tower A, phase 2"
                />
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label="Remove subject"
                className="mt-6 h-9 w-9 p-0 text-muted-foreground hover:text-foreground"
                onClick={() => {
                  form.setValue("subject", "", { shouldDirty: true });
                  setShowSubject(false);
                }}
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          )}

          {customFields.fields.map((field, index) => (
            <div key={field.id} className="flex items-start gap-2">
              <div className="w-1/3">
                <RHFField
                  control={form.control}
                  name={`customFields.${index}.label`}
                  label={index === 0 ? "Field name" : undefined}
                  placeholder="e.g. PO number"
                />
              </div>
              <div className="flex-1">
                <RHFField
                  control={form.control}
                  name={`customFields.${index}.value`}
                  label={index === 0 ? "Value" : undefined}
                  placeholder="Value"
                />
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label="Remove field"
                className={`h-9 w-9 p-0 text-muted-foreground hover:text-foreground ${index === 0 ? "mt-6" : "mt-0"}`}
                onClick={() => customFields.remove(index)}
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          ))}

          {/* Action Chips */}
          <div className="flex flex-wrap gap-2 pt-1">
            {!showSubject && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="text-xs h-7 rounded-full px-3"
                onClick={() => setShowSubject(true)}
              >
                + Add subject
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="text-xs h-7 rounded-full px-3"
              onClick={() => customFields.append({ label: "PO number", value: "" })}
            >
              + Add PO number
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="text-xs h-7 rounded-full px-3"
              onClick={() => customFields.append({ label: "", value: "" })}
            >
              + Add field
            </Button>
          </div>
        </div>
      </fieldset>
    </section>
  );
}
