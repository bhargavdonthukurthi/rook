import { useMemo, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  FileUpload,
  FormDialog,
  FormField,
  Input,
  RHFField,
  RHFSelect,
  Select,
} from "../../../design-system";
import { LETTER_TYPE_OPTIONS } from "./letter-types";
import {
  PAPERS,
  resolveMarginsMm,
  resolvePaper,
} from "./page-settings";
import { SettingsLink } from "./template-controls";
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
  designById,
  designSchema,
  designsForKind,
  type TemplateCapabilityContext,
  type TemplateKind,
  type TemplateLibrary,
} from "./template-model";
import type {
  PageConfig,
  PaperSize,
  TemplateLayoutSchema,
} from "./types/template-schema";

export type HeaderSetupMode = "letterhead" | "letterhead_overlay" | "branded";

export interface NewTemplateSetup {
  headerMode: HeaderSetupMode;
  topMarginMm: number;
  bottomMarginMm: number;
  paperSize: PaperSize;
  orientation: PageConfig["orientation"];
}

/** Default top/bottom safe zone in mm aligned with `reserveLetterheadSpace` (>= 105pt / >= 60pt). */
export const LETTERHEAD_DEFAULT_SAFE_TOP_MM = 38;
export const LETTERHEAD_DEFAULT_SAFE_BOTTOM_MM = 22;

export function applyNewTemplateSetup(
  schema: TemplateLayoutSchema,
  setup: NewTemplateSetup,
): TemplateLayoutSchema {
  const basePage = schema.pageConfig;
  const classic = basePage.chrome === "classic";
  const currentMargins = basePage.marginsMm ?? {
    top: 15,
    right: 15,
    bottom: 15,
    left: 15,
  };
  const currentHeaderMode: HeaderSetupMode = basePage.isPreprintedLetterhead
    ? basePage.headerOnLetterhead === "print"
      ? "letterhead_overlay"
      : "letterhead"
    : "branded";
  const currentPaper = resolvePaper(basePage).id;
  const currentOrientation = basePage.orientation ?? "portrait";

  // When nothing about header mode, margins, paper or orientation differs from the starter's defaults,
  // return the starter schema untouched so its snapshot remains exact.
  const currentSafeTop = currentMargins.top;
  const currentSafeBottom = currentMargins.bottom;
  if (
    setup.headerMode === currentHeaderMode &&
    setup.paperSize === currentPaper &&
    setup.orientation === currentOrientation &&
    setup.topMarginMm === currentSafeTop &&
    setup.bottomMarginMm === currentSafeBottom
  ) {
    return schema;
  }

  const nextMargins =
    setup.headerMode === "branded" && classic && setup.topMarginMm === currentSafeTop
      ? currentMargins
      : {
          ...currentMargins,
          top: setup.topMarginMm,
          bottom: setup.bottomMarginMm,
        };

  const nextPageConfig: PageConfig = {
    ...basePage,
    size: setup.paperSize === "letter" ? "LETTER" : "A4",
    paperSize: setup.paperSize,
    orientation: setup.orientation,
    isPreprintedLetterhead: setup.headerMode !== "branded",
    marginsMm: nextMargins,
    ...(setup.headerMode === "letterhead"
      ? { headerOnLetterhead: "hide" as const }
      : setup.headerMode === "letterhead_overlay"
        ? { headerOnLetterhead: "print" as const }
        : {}),
  };
  if (setup.headerMode === "branded") {
    delete nextPageConfig.headerOnLetterhead;
  }

  return {
    ...schema,
    pageConfig: nextPageConfig,
  };
}

function resolveStartSchema(
  from: StartFrom,
  library: TemplateLibrary,
  kind: TemplateKind,
): { schema: TemplateLayoutSchema; category?: string } | null {
  if (from.type === "template") {
    const item = library.items.find(
      (candidate) => candidate.id === from.id && candidate.kind === kind,
    );
    return item
      ? { schema: item.layoutSchemaV2, category: item.category ?? undefined }
      : null;
  }
  const design = designById(from.id);
  return design ? { schema: designSchema(design), category: design.category } : null;
}

function setupDefaultsForSchema(schema: TemplateLayoutSchema): NewTemplateSetup {
  const p = schema.pageConfig;
  const headerMode: HeaderSetupMode = p.isPreprintedLetterhead
    ? p.headerOnLetterhead === "print"
      ? "letterhead_overlay"
      : "letterhead"
    : "branded";
  const resolved = resolveMarginsMm(p.marginsMm, p.chrome === "classic");
  return {
    headerMode,
    topMarginMm: p.isPreprintedLetterhead
      ? Math.max(Math.round(resolved.top), LETTERHEAD_DEFAULT_SAFE_TOP_MM)
      : p.marginsMm.top,
    bottomMarginMm: p.isPreprintedLetterhead
      ? Math.max(Math.round(resolved.bottom), LETTERHEAD_DEFAULT_SAFE_BOTTOM_MM)
      : p.marginsMm.bottom,
    paperSize: resolvePaper(p).id,
    orientation: p.orientation ?? "portrait",
  };
}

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
  suggestedName,
  orgId,
  hasLetterhead = false,
  onCreate,
  close,
}: {
  kind: TemplateKind;
  library: TemplateLibrary;
  capabilityContext?: TemplateCapabilityContext;
  initialStart?: StartFrom;
  /** Pre-filled free template name when opening from a starter or "Start from blank". */
  suggestedName?: string;
  orgId?: number;
  hasLetterhead?: boolean;
  /** Resolves when the template was created; a rejection keeps the dialog open and shows its message. */
  onCreate: (
    name: string,
    from: StartFrom,
    category: string | null,
    setup: NewTemplateSetup,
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
  const defaultStart: StartFrom = initialStart ?? {
    type: "design",
    id: blankDesignForKind(kind).id,
  };
  const initialResolved = useMemo(
    () => resolveStartSchema(defaultStart, library, kind),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- initialStart & kind initialize dialog defaults once per mount
    [kind],
  );
  const initialSetup = useMemo(
    () =>
      initialResolved
        ? setupDefaultsForSchema(initialResolved.schema)
        : ({
            headerMode: "branded",
            topMarginMm: 15,
            bottomMarginMm: 15,
            paperSize: "a4",
            orientation: "portrait",
          } satisfies NewTemplateSetup),
    [initialResolved],
  );
  const [setup, setSetup] = useState<NewTemplateSetup>(initialSetup);
  const [setupDirty, setSetupDirty] = useState(false);

  const starterDesigns = designsForKind(kind, capabilityContext);
  const initialDesignMissing =
    defaultStart.type === "design" &&
    !starterDesigns.some((design) => design.id === defaultStart.id)
      ? designById(defaultStart.id)
      : undefined;

  const options = [
    ...(initialDesignMissing
      ? [
          {
            value: startValue({ type: "design", id: initialDesignMissing.id }),
            label: `${initialDesignMissing.name} (starter)`,
          },
        ]
      : []),
    ...starterDesigns.map((design) => ({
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
      name: suggestedName ?? "",
      start: startValue(defaultStart),
      letterType:
        kind === "letter" && initialResolved?.category
          ? initialResolved.category
          : "",
    },
  });

  const handleHeaderModeChange = (mode: HeaderSetupMode) => {
    setSetupDirty(true);
    setSetup((prev) => {
      if (mode === "branded") {
        const startFrom = parseStart(form.getValues("start"));
        const base = startFrom
          ? resolveStartSchema(startFrom, library, kind)?.schema.pageConfig
              .marginsMm
          : undefined;
        return {
          ...prev,
          headerMode: mode,
          topMarginMm: base?.top ?? 15,
          bottomMarginMm: base?.bottom ?? 15,
        };
      }
      return {
        ...prev,
        headerMode: mode,
        topMarginMm: Math.max(prev.topMarginMm, LETTERHEAD_DEFAULT_SAFE_TOP_MM),
        bottomMarginMm: Math.max(
          prev.bottomMarginMm,
          LETTERHEAD_DEFAULT_SAFE_BOTTOM_MM,
        ),
      };
    });
  };

  const handleStartChange = (nextStartValue: string) => {
    form.setValue("start", nextStartValue, { shouldDirty: true });
    const parsed = parseStart(nextStartValue);
    if (!parsed) return;
    const resolved = resolveStartSchema(parsed, library, kind);
    if (!resolved) return;
    if (kind === "letter") {
      form.setValue("letterType", resolved.category ?? "", {
        shouldDirty: true,
      });
    }
    if (!setupDirty) {
      setSetup(setupDefaultsForSchema(resolved.schema));
    }
  };

  const noun = KIND_LABEL[kind].one;
  return (
    <FormDialog
      open
      title="New template"
      description={`Configure letterhead background, paper size and starting layout for your ${noun} template.`}
      submitLabel="Create template"
      dirty={form.formState.isDirty || setupDirty}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      onSubmit={form.handleSubmit(async (values) => {
        const from = parseStart(values.start);
        if (!from) return;
        await onCreate(values.name, from, values.letterType || null, setup);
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
          onValueChange={(value) => handleStartChange(value)}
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

        <fieldset className="border-0 p-0 m-0">
          <legend className="text-sm font-medium text-foreground mb-2">
            Header &amp; letterhead
          </legend>
          <div className="tpl-choice-group" role="radiogroup" aria-label="Header and letterhead">
            <label
              htmlFor="tpl-header-letterhead"
              className="tpl-choice-card"
              data-selected={setup.headerMode === "letterhead"}
            >
              <Input
                id="tpl-header-letterhead"
                type="radio"
                name="headerMode"
                value="letterhead"
                checked={setup.headerMode === "letterhead"}
                onChange={() => handleHeaderModeChange("letterhead")}
                className="tpl-choice-radio"
              />
              <span className="tpl-choice-body">
                <span className="tpl-choice-title">Use my letterhead background</span>
                <span className="tpl-choice-desc">
                  Reserves top &amp; bottom space for your letterhead file and leaves the built-in company header out.
                </span>
                {!hasLetterhead && orgId !== undefined && (
                  <span className="tpl-choice-desc">
                    No letterhead uploaded yet —{" "}
                    <SettingsLink orgId={orgId} section="branding" external>
                      upload one in Settings ↗
                    </SettingsLink>
                  </span>
                )}
              </span>
            </label>

            <label
              htmlFor="tpl-header-overlay"
              className="tpl-choice-card"
              data-selected={setup.headerMode === "letterhead_overlay"}
            >
              <Input
                id="tpl-header-overlay"
                type="radio"
                name="headerMode"
                value="letterhead_overlay"
                checked={setup.headerMode === "letterhead_overlay"}
                onChange={() => handleHeaderModeChange("letterhead_overlay")}
                className="tpl-choice-radio"
              />
              <span className="tpl-choice-body">
                <span className="tpl-choice-title">Letterhead + company details on top</span>
                <span className="tpl-choice-desc">
                  Uses your letterhead background and also prints your company header details over it.
                </span>
              </span>
            </label>

            <label
              htmlFor="tpl-header-branded"
              className="tpl-choice-card"
              data-selected={setup.headerMode === "branded"}
            >
              <Input
                id="tpl-header-branded"
                type="radio"
                name="headerMode"
                value="branded"
                checked={setup.headerMode === "branded"}
                onChange={() => handleHeaderModeChange("branded")}
                className="tpl-choice-radio"
              />
              <span className="tpl-choice-body">
                <span className="tpl-choice-title">Company details header (plain paper)</span>
                <span className="tpl-choice-desc">
                  Draws your logo, company name, address, and TRN directly on a clean page.
                </span>
              </span>
            </label>
          </div>
        </fieldset>

        {setup.headerMode !== "branded" && (
          <div className="tpl-margin-grid">
            <FormField
              label="Top safe margin (mm)"
              hint="Space reserved for your letterhead header."
            >
              <Input
                type="number"
                min={15}
                max={120}
                value={setup.topMarginMm}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  if (!Number.isNaN(val)) {
                    setSetupDirty(true);
                    setSetup((prev) => ({
                      ...prev,
                      topMarginMm: Math.min(120, Math.max(15, val)),
                    }));
                  }
                }}
              />
            </FormField>
            <FormField
              label="Bottom safe margin (mm)"
              hint="Space reserved for your letterhead footer."
            >
              <Input
                type="number"
                min={15}
                max={90}
                value={setup.bottomMarginMm}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  if (!Number.isNaN(val)) {
                    setSetupDirty(true);
                    setSetup((prev) => ({
                      ...prev,
                      bottomMarginMm: Math.min(90, Math.max(15, val)),
                    }));
                  }
                }}
              />
            </FormField>
          </div>
        )}

        <div className="tpl-margin-grid">
          <FormField label="Paper size">
            <Select
              value={setup.paperSize}
              onChange={(e) => {
                setSetupDirty(true);
                setSetup((prev) => ({
                  ...prev,
                  paperSize: e.target.value as PaperSize,
                }));
              }}
            >
              {PAPERS.map((paper) => (
                <option key={paper.id} value={paper.id}>
                  {paper.label}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField label="Orientation">
            <Select
              value={setup.orientation}
              onChange={(e) => {
                setSetupDirty(true);
                setSetup((prev) => ({
                  ...prev,
                  orientation: e.target.value as PageConfig["orientation"],
                }));
              }}
            >
              <option value="portrait">Portrait</option>
              <option value="landscape">Landscape</option>
            </Select>
          </FormField>
        </div>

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
