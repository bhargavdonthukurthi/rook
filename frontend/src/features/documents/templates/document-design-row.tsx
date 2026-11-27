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
import { useClientDefaultDesign } from "./use-client-default-design";
import { useDocumentTemplates } from "../../../api/document-templates";
import type { DocumentForm } from "../schemas";
import {
  CUSTOM_DESIGN_LABEL,
  DEFAULT_DESIGN_LABEL,
  DESIGN_TOO_LARGE_NOTICE,
  applySource,
  designState,
  snapshotBytes,
  snapshotFit,
  type DesignSource,
} from "./document-design";
import {
  designById,
  designsForKind,
  isTemplateAllowed,
  type TemplateKind,
} from "./template-model";

export const DESIGN_FIELD_LABEL = "Document design";
export const MANAGE_LABEL = "Manage templates";
/** Said under the row while the design on screen is the customer's own default template. */
export const CLIENT_DEFAULT_HINT = "Default for this customer";
/** Same wording as the editor's size meter: a design documents cannot keep prints the standard layout. */
export const TOO_LARGE_NOTICE = DESIGN_TOO_LARGE_NOTICE;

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
  followClient,
}: {
  form: UseFormReturn<DocumentForm>;
  kind: TemplateKind;
  disabled?: boolean;
  readOnly?: boolean;
  /**
   * Present for a NEW document only: its design follows the customer's default template until the person chooses a design
   * (see `useClientDefaultDesign`). `startedFromClient`: the page already started it from that default.
   */
  followClient?: { startedFromClient: boolean };
}) {
  const { organization, context, modules, role } = useWorkspace();
  const capabilityContext = { modules, organization, role };
  const { library } = useDocumentTemplates();
  const snapshot = form.watch("templateLayoutV2");
  const customization = form.watch("templateCustomization");
  const templateRef = form.watch("templateRef");
  const [tooLarge, setTooLarge] = useState(false);
  const clientDesign = useClientDefaultDesign({
    form,
    kind,
    enabled: !!followClient && !readOnly,
    startedFromClient: followClient?.startedFromClient,
  });
  // A new document starts from the default template without a copy of its design when that design is too large for a
  // document to keep: say so here instead of letting the PDF fall back to the standard layout unannounced.
  const startedFrom = templateRef
    ? library.items.find((item) => item.id === templateRef)
    : undefined;
  const heldTooLarge =
    !snapshot &&
    !!startedFrom &&
    snapshotFit(snapshotBytes(startedFrom.layoutSchemaV2)) === "over";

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
  const templates = library.items.filter(
    (item) =>
      offered.includes(item.kind) &&
      (item.id === templateRef || isTemplateAllowed(item, capabilityContext)),
  );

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
    if (source) {
      // A design the person chose stays, whichever customer they pick next.
      clientDesign.choseDesign();
      setTooLarge(!applySource(form, source, kind));
    }
  }

  const manageHref = `/org/${context.orgId}/documents/templates${kind === "invoice" ? "?kind=invoice" : ""}`;

  return (
    <section
      className="document-editor-template-controls"
      aria-label="Document design"
    >
      <div className="document-editor-template-inline">
        <FormField
          label={DESIGN_FIELD_LABEL}
          hint={clientDesign.fromClient ? CLIENT_DEFAULT_HINT : undefined}
        >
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
            {offered.map((offeredKind) => {
              const allowedDesigns = designsForKind(
                offeredKind,
                capabilityContext,
              );
              if (allowedDesigns.length === 0) return null;
              return (
                <optgroup
                  key={offeredKind}
                  label={
                    offeredKind === kind ? "Designs" : "Letters and agreements"
                  }
                >
                  {allowedDesigns.map((design) => (
                    <option
                      key={design.id}
                      value={`${DESIGN_PREFIX}${design.id}`}
                    >
                      {design.blank && offeredKind !== kind
                        ? "Blank letter"
                        : design.name}
                    </option>
                  ))}
                </optgroup>
              );
            })}
          </Select>
        </FormField>
        <Link
          to={manageHref}
          className={buttonVariants({ variant: "ghost", size: "sm" })}
        >
          {MANAGE_LABEL}
        </Link>
      </div>
      {(tooLarge || heldTooLarge) && (
        <InlineAlert tone="warning">{TOO_LARGE_NOTICE}</InlineAlert>
      )}
    </section>
  );
}
