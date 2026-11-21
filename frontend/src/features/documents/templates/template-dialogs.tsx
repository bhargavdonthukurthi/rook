import { useMemo } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { FormDialog, RHFField, RHFSelect } from "../../../design-system";
import { KIND_LABEL } from "./template-labels";
import { nameTaken } from "./template-names";
import {
  TEMPLATE_TEXT_LIMITS,
  blankDesignForKind,
  designsForKind,
  type TemplateKind,
  type TemplateLibrary,
} from "./template-model";

function nameSchema(
  library: TemplateLibrary,
  kind: TemplateKind,
  exceptId?: string,
) {
  return z
    .string()
    .trim()
    .min(1, "Give the template a name.")
    .max(
      TEMPLATE_TEXT_LIMITS.name,
      `Use ${TEMPLATE_TEXT_LIMITS.name} characters or fewer.`,
    )
    .refine(
      (name) => !nameTaken(library, kind, name, exceptId),
      "A template with this name already exists.",
    );
}

/** Where a new template starts: a built-in starter, or a copy of one of the organization's own templates. */
export type StartFrom =
  | { type: "design"; id: string }
  | { type: "template"; id: string };

const startValue = (from: StartFrom) => `${from.type}:${from.id}`;
function parseStart(value: string): StartFrom | null {
  const [type, ...rest] = value.split(":");
  const id = rest.join(":");
  if ((type === "design" || type === "template") && id) return { type, id };
  return null;
}

export function NewTemplateDialog({
  kind,
  library,
  initialStart,
  onCreate,
  close,
}: {
  kind: TemplateKind;
  library: TemplateLibrary;
  initialStart?: StartFrom;
  /** Resolves when the template was created; a rejection keeps the dialog open and shows its message. */
  onCreate: (name: string, from: StartFrom) => Promise<void>;
  close: () => void;
}) {
  const schema = useMemo(
    () =>
      z.object({
        name: nameSchema(library, kind),
        start: z.string().min(1, "Choose where to start from."),
      }),
    [library, kind],
  );
  type Values = z.infer<typeof schema>;
  const options = [
    ...designsForKind(kind).map((design) => ({
      value: startValue({ type: "design", id: design.id }),
      label: design.blank ? "Blank" : `${design.name} (starter)`,
    })),
    ...library.items
      .filter((item) => item.kind === kind)
      .map((item) => ({
        value: startValue({ type: "template", id: item.id }),
        label: `${item.name} (your template)`,
      })),
  ];
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: "",
      start: startValue(
        initialStart ?? { type: "design", id: blankDesignForKind(kind).id },
      ),
    },
  });
  const noun = KIND_LABEL[kind].one;
  return (
    <FormDialog
      open
      title="New template"
      description={`A template sets how your ${KIND_LABEL[kind].many} look. Start from a starter or copy one of your own templates, then change what you need.`}
      submitLabel="Create template"
      dirty={form.formState.isDirty}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      onSubmit={form.handleSubmit(async (values) => {
        const from = parseStart(values.start);
        if (!from) return;
        await onCreate(values.name, from);
        close();
      })}
    >
      <div className="field-stack">
        <RHFField
          control={form.control}
          name="name"
          label="Name"
          required
          hint={`For example Standard ${noun}.`}
          inputProps={{ maxLength: TEMPLATE_TEXT_LIMITS.name }}
        />
        <RHFSelect
          control={form.control}
          name="start"
          label="Start from"
          options={options}
        />
        <p className="text-secondary">
          This template is for {KIND_LABEL[kind].many}. The type cannot be
          changed later.
        </p>
      </div>
    </FormDialog>
  );
}

export function RenameTemplateDialog({
  kind,
  library,
  templateId,
  currentName,
  onRename,
  close,
}: {
  kind: TemplateKind;
  library: TemplateLibrary;
  templateId: string;
  currentName: string;
  onRename: (name: string) => Promise<void>;
  close: () => void;
}) {
  const schema = useMemo(
    () => z.object({ name: nameSchema(library, kind, templateId) }),
    [library, kind, templateId],
  );
  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { name: currentName },
  });
  return (
    <FormDialog
      open
      title="Rename template"
      description="Renaming does not change the design. Documents already made from this template keep their design."
      submitLabel="Save name"
      dirty={form.formState.isDirty}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      onSubmit={form.handleSubmit(async (values) => {
        await onRename(values.name);
        close();
      })}
    >
      <div className="field-stack">
        <RHFField
          control={form.control}
          name="name"
          label="Name"
          required
          inputProps={{ maxLength: TEMPLATE_TEXT_LIMITS.name }}
        />
      </div>
    </FormDialog>
  );
}
