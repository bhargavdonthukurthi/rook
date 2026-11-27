import { useMemo, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  FileUpload,
  FormDialog,
  RHFField,
  RHFSelect,
} from "../../../design-system";
import { LETTER_TYPE_OPTIONS } from "./letter-types";
import { KIND_LABEL, KIND_TYPE_LABEL } from "./template-labels";
import {
  MAX_TEMPLATE_FILE_BYTES,
  parseTemplateFile,
  type ParsedTemplateFile,
} from "./template-import-export";
import { nameTaken } from "./template-names";
import {
  TEMPLATE_TEXT_LIMITS,
  blankDesignForKind,
  designsForKind,
  type TemplateCapabilityContext,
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
  capabilityContext,
  initialStart,
  onCreate,
  close,
}: {
  kind: TemplateKind;
  library: TemplateLibrary;
  capabilityContext?: TemplateCapabilityContext;
  initialStart?: StartFrom;
  /** Resolves when the template was created; a rejection keeps the dialog open and shows its message. */
  onCreate: (
    name: string,
    from: StartFrom,
    category: string | null,
  ) => Promise<void>;
  close: () => void;
}) {
  const schema = useMemo(
    () =>
      z.object({
        name: nameSchema(library, kind),
        start: z.string().min(1, "Choose where to start from."),
        letterType: z.string(),
      }),
    [library, kind],
  );
  type Values = z.infer<typeof schema>;
  const options = [
    ...designsForKind(kind, capabilityContext).map((design) => ({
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
      letterType: "",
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
        await onCreate(values.name, from, values.letterType || null);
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
        {kind === "letter" && (
          <RHFSelect
            control={form.control}
            name="letterType"
            label="Letter type"
            options={LETTER_TYPE_OPTIONS}
            hint="Each letter type can have its own default template."
          />
        )}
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

/**
 * Imports a template file (`<name>.rook-template.json`, made by "Export"). The file is read and checked as soon as it is
 * chosen, so the problem is shown before anything is saved; "Import template" is available only for a usable file.
 */
export function ImportTemplateDialog({
  onImport,
  close,
}: {
  /** Resolves when the template was created; a rejection keeps the dialog open and shows its message. */
  onImport: (file: Extract<ParsedTemplateFile, { ok: true }>) => Promise<void>;
  close: () => void;
}) {
  const [files, setFiles] = useState<File[]>([]);
  const [parsed, setParsed] = useState<ParsedTemplateFile | null>(null);
  const latest = useRef<File | undefined>(undefined);
  async function choose(next: File[]) {
    const file = next[0];
    latest.current = file;
    setFiles(next);
    setParsed(null);
    if (!file) return;
    let result: ParsedTemplateFile;
    try {
      // A file over the limit is refused by its size, without reading it.
      result = parseTemplateFile(
        file.size > MAX_TEMPLATE_FILE_BYTES ? "" : await file.text(),
        file.size,
      );
    } catch {
      result = { ok: false, message: "This file could not be read." };
    }
    if (latest.current === file) setParsed(result);
  }
  const ready = parsed?.ok ? parsed : null;
  return (
    <FormDialog
      open
      title="Import template"
      description="Choose a template file made with Export, here or in another organization. It is added as a new template; nothing you have is changed."
      submitLabel="Import template"
      submitDisabled={!ready}
      dirty={files.length > 0}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      onSubmit={async () => {
        if (!ready) return;
        await onImport(ready);
        close();
      }}
    >
      <div className="field-stack">
        <FileUpload
          label="Template file"
          accept=".json,application/json"
          value={files}
          onChange={(next) => void choose(next)}
          error={parsed && !parsed.ok ? parsed.message : undefined}
        />
        {ready && (
          <p className="text-secondary">
            {`Ready to import "${ready.name}" as ${/^[aeiou]/i.test(KIND_TYPE_LABEL[ready.kind]) ? "an" : "a"} ${KIND_TYPE_LABEL[ready.kind].toLowerCase()} template.`}
          </p>
        )}
      </div>
    </FormDialog>
  );
}
