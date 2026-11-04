import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type { UseFormReturn } from "react-hook-form";
import { LayoutTemplate } from "lucide-react";
import {
  Button,
  ConfirmDialog,
  FormField,
  Select,
  buttonVariants,
} from "../../../design-system";
import { useWorkspace } from "../../../app/workspace-context";
import { useDocumentTemplates } from "../../../api/document-templates";
import type { DocumentForm } from "../schemas";
import {
  CUSTOM_DESIGN_LABEL,
  DEFAULT_DESIGN_LABEL,
  applySource,
  designState,
  documentDesignValue,
  sourceName,
  writeDesign,
  type DesignSource,
} from "./document-design";
import { DocumentDesignDialog } from "./document-design-dialog";
import { isPdfLayoutId, pdfLayoutLabel } from "./pdf-layouts";
import {
  STARTERS,
  orgDefaultLayout,
  starterById,
  type TemplateKind,
} from "./template-model";
import type { TemplateValue } from "./template-value";

export const DESIGN_FIELD_LABEL = "Document design";
export const CUSTOMISE_LABEL = "Customise this document";
export const RESET_LABEL = "Reset to template";
export const MANAGE_LABEL = "Manage templates";

/** Option values: a library template, a starter, or the two states that name a design that is not in the list. */
const TEMPLATE_PREFIX = "t:";
const STARTER_PREFIX = "s:";
const CUSTOM_VALUE = "custom";
const DEFAULT_VALUE = "";

/**
 * The one design control of a document: which template it uses, customising it for this document only, going back to the
 * template, and a way to the template library. Choosing a template copies it into the document form (see
 * `writeDesign`); later edits to the template never change the document.
 *
 * `readOnly` is a viewer: the row names the design and offers nothing to change. `disabled` is a temporary lock (saving,
 * or an unfinished step after a save).
 */
export function DocumentDesignRow({
  form,
  kind,
  disabled = false,
  readOnly = false,
}: {
  form: UseFormReturn<DocumentForm>;
  kind: TemplateKind;
  disabled?: boolean;
  readOnly?: boolean;
}) {
  const { organization, context } = useWorkspace();
  const { library } = useDocumentTemplates();
  const customization = form.watch("templateCustomization");
  const templateRef = form.watch("templateRef");
  const pdfLayout = form.watch("pdfLayout") || "letterhead";
  const [customising, setCustomising] = useState(false);
  const [resetting, setResetting] = useState<DesignSource | null>(null);

  const state = useMemo(
    () =>
      designState({
        kind,
        library,
        customization,
        templateRef,
        pdfLayout,
        org: organization,
      }),
    [kind, library, customization, templateRef, pdfLayout, organization],
  );
  const templates = library.items.filter((item) => item.kind === kind);

  const value =
    state.kind === "template"
      ? `${TEMPLATE_PREFIX}${state.item.id}`
      : state.kind === "starter"
        ? `${STARTER_PREFIX}${state.starter.id}`
        : state.kind === "custom"
          ? CUSTOM_VALUE
          : DEFAULT_VALUE;
  const locked = disabled || readOnly;

  function choose(next: string) {
    if (next.startsWith(TEMPLATE_PREFIX)) {
      const item = templates.find(
        (candidate) => candidate.id === next.slice(TEMPLATE_PREFIX.length),
      );
      if (item) applySource(form, { type: "template", item }, kind);
    } else if (next.startsWith(STARTER_PREFIX)) {
      const starter = starterById(next.slice(STARTER_PREFIX.length));
      if (starter) applySource(form, { type: "starter", starter }, kind);
    }
  }

  // What the dialog starts from: the design this document prints now, on the layout it prints on.
  const initial = useMemo<TemplateValue>(() => {
    const current = documentDesignValue(customization ?? {}, pdfLayout, organization, kind);
    return {
      config: current.config,
      // An id the PDF engine does not know prints as the standard layout, so the panel shows that.
      pdfLayout: isPdfLayoutId(pdfLayout) ? pdfLayout : "modern",
    };
  }, [customization, pdfLayout, organization, kind]);

  const manageHref = `/org/${context.orgId}/documents/templates${kind === "invoice" ? "?kind=invoice" : ""}`;
  const resetSource = state.kind === "custom" ? state.source : null;

  return (
    <section
      className="document-editor-template-controls"
      aria-label="Document design"
    >
      <div className="document-editor-template-inline">
        <FormField label={DESIGN_FIELD_LABEL}>
          <Select value={value} disabled={locked} onChange={(e) => choose(e.target.value)}>
            {state.kind === "default" && (
              <option value={DEFAULT_VALUE} disabled>
                {DEFAULT_DESIGN_LABEL}
              </option>
            )}
            {state.kind === "custom" && (
              <option value={CUSTOM_VALUE} disabled>
                {CUSTOM_DESIGN_LABEL}
              </option>
            )}
            {templates.length > 0 && (
              <optgroup label="Your templates">
                {templates.map((item) => (
                  <option key={item.id} value={`${TEMPLATE_PREFIX}${item.id}`}>
                    {item.name}
                  </option>
                ))}
              </optgroup>
            )}
            <optgroup label="Starters">
              {STARTERS.map((starter) => (
                <option key={starter.id} value={`${STARTER_PREFIX}${starter.id}`}>
                  {starter.name}
                </option>
              ))}
            </optgroup>
          </Select>
        </FormField>
        {!readOnly && (
          <>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled}
              onClick={() => setCustomising(true)}
            >
              <LayoutTemplate aria-hidden="true" />
              <span>{CUSTOMISE_LABEL}</span>
            </Button>
            {resetSource && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={disabled}
                onClick={() => setResetting(resetSource)}
              >
                {RESET_LABEL}
              </Button>
            )}
          </>
        )}
        <Link
          to={manageHref}
          className={buttonVariants({ variant: "ghost", size: "sm" })}
        >
          {MANAGE_LABEL}
        </Link>
      </div>
      <p className="field-hint">{`Page layout: ${pdfLayoutLabel(pdfLayout).label}`}</p>
      {customising && (
        <DocumentDesignDialog
          kind={kind}
          initial={initial}
          onClose={() => setCustomising(false)}
          onApply={(applied) => {
            // A null layout is "the organization's default": the preview drew that, so the document takes it.
            writeDesign(
              form,
              applied.config,
              applied.pdfLayout ?? orgDefaultLayout(organization) ?? "letterhead",
              templateRef ?? null,
            );
            setCustomising(false);
          }}
        />
      )}
      <ConfirmDialog
        open={resetting !== null}
        title="Reset this document's design?"
        description={
          resetting
            ? `Replace this document's design with "${sourceName(resetting)}". Changes made for this document are lost.`
            : ""
        }
        confirmLabel="Reset design"
        destructive={false}
        onOpenChange={(open) => {
          if (!open) setResetting(null);
        }}
        onConfirm={() => {
          if (resetting) applySource(form, resetting, kind);
          setResetting(null);
        }}
      />
    </section>
  );
}
