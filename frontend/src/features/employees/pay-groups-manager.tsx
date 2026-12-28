import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { ArrowLeft, Pencil, Plus, Trash2 } from "lucide-react";
import {
  Button,
  EmptyState,
  InlineAlert,
  RHFField,
  RHFSelect,
  RHFTextarea,
} from "../../design-system";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { useResourceAction } from "../../api/resource-hooks";
import { employeesApi } from "../../api/employees";
import type { PayGroupPayload } from "../../api/generated";
import type { PayGroup } from "./model";

export const PAY_GROUP_FREQUENCIES = [
  "WEEKLY",
  "BIWEEKLY",
  "SEMI_MONTHLY",
  "MONTHLY",
] as const;

const frequencyLabel = (value: string) =>
  value.replaceAll("_", " ").toLowerCase();

/** Hours stay text in the form; empty input fails validation instead of coercing to 0. */
const hoursField = (max: number, unit: string) =>
  z
    .string()
    .trim()
    .min(1, `Enter ${unit} hours.`)
    .refine(
      (v) => Number.isFinite(Number(v)) && Number(v) >= 1 && Number(v) <= max,
      `Use a number between 1 and ${max}.`,
    );

export const payGroupFormSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Enter a name.")
    .max(120, "Keep the name under 120 characters."),
  frequency: z.enum(PAY_GROUP_FREQUENCIES),
  standard_hours_per_day: hoursField(24, "standard day"),
  standard_hours_per_week: hoursField(168, "standard week"),
  description: z.string(),
});
export type PayGroupForm = z.infer<typeof payGroupFormSchema>;

const formDefaults = (group?: PayGroup): PayGroupForm => ({
  name: group?.name ?? "",
  frequency: (PAY_GROUP_FREQUENCIES as readonly string[]).includes(
    group?.frequency ?? "",
  )
    ? (group!.frequency as PayGroupForm["frequency"])
    : "MONTHLY",
  standard_hours_per_day: String(group?.standard_hours_per_day ?? 8),
  standard_hours_per_week: String(group?.standard_hours_per_week ?? 40),
  description: group?.description ?? "",
});

/** The backend UPDATE replaces every column, so existing metadata is passed through untouched. */
const payload = (
  values: PayGroupForm,
  existing?: PayGroup,
): PayGroupPayload => ({
  name: values.name,
  frequency: values.frequency,
  standard_hours_per_day: Number(values.standard_hours_per_day),
  standard_hours_per_week: Number(values.standard_hours_per_week),
  description: values.description,
  ...(existing ? { meta_json: existing.meta_json } : {}),
});

/**
 * Pay-group maintenance rendered as a view-swap child of the compensation dialog.
 * List and create/edit forms live in this one view; delete confirms inline on the row,
 * so no second modal ever stacks on the dialog.
 */
export function PayGroupsManager({
  groups,
  selectedId,
  onCreated,
  onSelectedCleared,
  back,
}: {
  groups: PayGroup[];
  /** Pay group currently chosen in the compensation form, if any. */
  selectedId: number | null;
  onCreated: (id: number) => void;
  /** Called when the deleted group was the selected one so the parent clears the field. */
  onSelectedCleared: () => void;
  back: () => void;
}) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const action = useResourceAction();
  const [editing, setEditing] = useState<PayGroup | "new" | null>(null);
  const [confirming, setConfirming] = useState<number | null>(null);
  const form = useForm<PayGroupForm>({
    resolver: zodResolver(payGroupFormSchema),
    defaultValues: formDefaults(
      editing && editing !== "new" ? editing : undefined,
    ),
  });

  const save = form.handleSubmit(async (values) => {
    const existing = editing && editing !== "new" ? editing : undefined;
    let createdId: number | undefined;
    const ok = await action.run(async () => {
      const saved = existing
        ? await employeesApi.updatePayGroup(
            store.api,
            context,
            existing.id,
            payload(values, existing),
          )
        : await employeesApi.createPayGroup(
            store.api,
            context,
            payload(values),
          );
      createdId = saved.id;
    }, ["pay-groups"], existing ? "Pay group updated." : "Pay group created.");
    if (!ok) return;
    setEditing(null);
    if (!existing && createdId !== undefined) onCreated(createdId);
  });

  const remove = async (group: PayGroup) => {
    const ok = await action.run(
      async () => {
        await employeesApi.archivePayrollSetup(store.api, context, "groups", group.id);
      },
      ["pay-groups"],
      "Pay group archived.",
    );
    if (!ok) return;
    setConfirming(null);
    if (selectedId === group.id) onSelectedCleared();
  };

  if (editing !== null) {
    const editingExisting = editing !== "new" ? editing : undefined;
    return (
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <fieldset className="field-stack" disabled={action.pending}>
          <InlineAlert tone="info" title="Grouping label only">
            Pay groups organize workers for reference. They do not control
            working hours, overtime thresholds, or payroll calculations.
          </InlineAlert>
          <div className="field-grid">
            <div className="field-grid-wide">
              <RHFField
                control={form.control}
                name="name"
                label="Pay group name"
                required
              />
            </div>
            <RHFSelect
              control={form.control}
              name="frequency"
              label="Pay frequency (label)"
              options={PAY_GROUP_FREQUENCIES.map((value) => ({
                value,
                label: frequencyLabel(value),
              }))}
            />
            {editingExisting && (
              <>
                <RHFField
                  control={form.control}
                  name="standard_hours_per_day"
                  label="Legacy day hours (inactive)"
                  hint="Stored for reference only; does not affect calculations."
                  inputProps={{ inputMode: "decimal", readOnly: true }}
                />
                <RHFField
                  control={form.control}
                  name="standard_hours_per_week"
                  label="Legacy week hours (inactive)"
                  hint="Stored for reference only; does not affect calculations."
                  inputProps={{ inputMode: "decimal", readOnly: true }}
                />
              </>
            )}
            <div className="field-grid-wide">
              <RHFTextarea
                control={form.control}
                name="description"
                label="Description"
              />
            </div>
          </div>
        </fieldset>
        {action.error && (
          <p role="alert" className="field-error">
            {action.error}
          </p>
        )}
        <div className="dialog-footer-row">
          <Button
            variant="secondary"
            disabled={action.pending}
            onClick={() => setEditing(null)}
          >
            <ArrowLeft aria-hidden="true" />
            Back to pay groups
          </Button>
          <Button type="submit" pending={action.pending}>
            {editing === "new" ? "Create pay group" : "Save pay group"}
          </Button>
        </div>
      </form>
    );
  }

  return (
    <div className="field-stack">
      {groups.length === 0 ? (
        <EmptyState
          title="No pay groups yet"
          description="Pay groups set a shared pay frequency and standard hours for groups of workers."
        />
      ) : (
        <ul className="pay-group-list">
          {groups.map((group) => (
            <li key={group.id} className="pay-group-row">
              <div className="pay-group-row-main">
                <div className="pay-group-row-text">
                  <span className="pay-group-row-name">
                    {group.name}
                    {selectedId === group.id && (
                      <span className="text-secondary"> · selected</span>
                    )}
                  </span>
                  <span className="text-secondary">
                    {frequencyLabel(group.frequency)} · {group.standard_hours_per_day}h/day ·{" "}
                    {group.standard_hours_per_week}h/week
                    {group.description ? ` · ${group.description}` : ""}
                  </span>
                </div>
                <div className="pay-group-row-actions">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setConfirming(null);
                      setEditing(group);
                    }}
                  >
                    <Pencil aria-hidden="true" />
                    Edit {group.name}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={action.pending}
                    onClick={() =>
                      setConfirming(confirming === group.id ? null : group.id)
                    }
                  >
                    <Trash2 aria-hidden="true" />
                    Archive {group.name}
                  </Button>
                </div>
              </div>
              {confirming === group.id && (
                <div className="pay-group-confirm">
                  <InlineAlert tone="warning">
                    Archive this pay group? Existing employee history remains available, and the group can be restored in Cleanup.
                  </InlineAlert>
                  <div className="pay-group-row-actions">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={action.pending}
                      onClick={() => setConfirming(null)}
                    >
                      Cancel
                    </Button>
                    <Button
                      variant="destructive"
                      size="sm"
                      pending={action.pending}
                      onClick={() => void remove(group)}
                    >
                      Confirm archive
                    </Button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {action.error && confirming === null && (
        <p role="alert" className="field-error">
          {action.error}
        </p>
      )}
      <div className="dialog-footer-row">
        <Button variant="secondary" onClick={back}>
          <ArrowLeft aria-hidden="true" />
          Back to compensation
        </Button>
        <Button onClick={() => setEditing("new")}>
          <Plus aria-hidden="true" />
          New pay group
        </Button>
      </div>
    </div>
  );
}
