import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type { UseFormReturn } from "react-hook-form";
import {
  FormField,
  InlineAlert,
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
  type DesignSource,
} from "./document-design";
import {
  designById,
  designsForKind,
  type TemplateKind,
} from "./template-model";

export const DESIGN_FIELD_LABEL = "Document design";
export const MANAGE_LABEL = "Manage templates";
export const TOO_LARGE_NOTICE =
  "This design is too large to attach to the document, so the document keeps the layout it had.";

/** Option values: a library template, a built-in design, or the two states that name a design that is not in the list. */
const TEMPLATE_PREFIX = "t:";
const DESIGN_PREFIX = "d:";
const CUSTOM_VALUE = "custom";
const DEFAULT_VALUE = "";

/** A quote can also be a letter or an agreement, so its list offers those designs too. */
function kindsOffered(kind: TemplateKind): TemplateKind[] {
  return kind === "quote" ? ["quote", "letter"] : [kind];
}

/**
 * The one design control of a document: which template or design it uses, and a way to the template library. Choosing
 * one copies its canvas into the document form (see `writeDesign`); later edits to the template never change the
 * document, and the design itself is only ever edited in the template.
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
  const snapshot = form.watch("templateLayoutV2");
  const customization = form.watch("templateCustomization");
  const templateRef = form.watch("templateRef");
  const [tooLarge, setTooLarge] = useState(false);

  const state = useMemo(
    () =>
      designState({
        kind,
        library,
        snapshot,
        customization,
        templateRef,
        org: organization,
      }),
    [kind, library, snapshot, customization, templateRef, organization],
  );
  const offered = kindsOffered(kind);
  const templates = library.items.filter((item) => offered.includes(item.kind));

  const value =
    state.kind === "template"
      ? `${TEMPLATE_PREFIX}${state.item.id}`
      : state.kind === "design"
        ? `${DESIGN_PREFIX}${state.design.id}`
        : state.kind === "custom"
          ? CUSTOM_VALUE
          : DEFAULT_VALUE;
  const locked = disabled || readOnly;

  function choose(next: string) {
    let source: DesignSource | null = null;
    if (next.startsWith(TEMPLATE_PREFIX)) {
      const item = templates.find(
        (candidate) => candidate.id === next.slice(TEMPLATE_PREFIX.length),
      );
      if (item) source = { type: "template", item };
    } else if (next.startsWith(DESIGN_PREFIX)) {
      const design = designById(next.slice(DESIGN_PREFIX.length));
      if (design && offered.includes(design.kind)) source = { type: "design", design };
    }
    if (source) setTooLarge(!applySource(form, source, kind));
  }

  const manageHref = `/org/${context.orgId}/documents/templates${kind === "invoice" ? "?kind=invoice" : ""}`;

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
                {state.source
                  ? `${CUSTOM_DESIGN_LABEL}: ${
                      state.source.type === "template"
                        ? state.source.item.name
                        : state.source.design.name
                    }`
                  : CUSTOM_DESIGN_LABEL}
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
            {offered.map((offeredKind) => (
              <optgroup
                key={offeredKind}
                label={offeredKind === kind ? "Designs" : "Letters and agreements"}
              >
                {designsForKind(offeredKind).map((design) => (
                  <option key={design.id} value={`${DESIGN_PREFIX}${design.id}`}>
                    {design.blank && offeredKind !== kind ? "Blank letter" : design.name}
                  </option>
                ))}
              </optgroup>
            ))}
          </Select>
        </FormField>
        <Link
          to={manageHref}
          className={buttonVariants({ variant: "ghost", size: "sm" })}
        >
          {MANAGE_LABEL}
        </Link>
      </div>
      {tooLarge && <InlineAlert tone="warning">{TOO_LARGE_NOTICE}</InlineAlert>}
    </section>
  );
}
