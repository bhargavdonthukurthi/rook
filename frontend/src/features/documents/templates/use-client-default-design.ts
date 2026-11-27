import { useEffect, useRef, useState } from "react";
import type { UseFormReturn } from "react-hook-form";
import { useWorkspace } from "../../../app/workspace-context";
import {
  useClientTemplateDefaults,
  useDocumentTemplates,
} from "../../../api/document-templates";
import type { DocumentForm } from "../schemas";
import { writeDesign } from "./document-design";
import {
  isTemplateAllowed,
  resolveInitialTemplate,
  startFromTemplate,
  type InitialTemplate,
  type TemplateCapabilityContext,
  type TemplateItem,
  type TemplateKind,
  type TemplateLibrary,
} from "./template-model";

/**
 * The template a customer's NEW documents of this kind start from: the customer's own default when it set one and the
 * template still exists in the library and is of this kind. `null` otherwise (no customer, no default, the request
 * failed or is still loading): the organization's default then applies, as it always did.
 */
export function clientDefaultItem(
  library: TemplateLibrary,
  kind: TemplateKind,
  templateId: string | null | undefined,
  capabilityContext?: TemplateCapabilityContext,
): TemplateItem | null {
  if (!templateId) return null;
  const item =
    library.items.find((item) => item.id === templateId && item.kind === kind) ??
    null;
  if (!item || !isTemplateAllowed(item, capabilityContext)) return null;
  return item;
}

const clientNumber = (value: string): number | null => {
  const id = Number(value);
  return value !== "" && Number.isSafeInteger(id) && id > 0 ? id : null;
};

/**
 * Keeps the design of a NEW document in step with its customer. Precedence: the customer's default template, then the
 * organization's default template, then today's behaviour (the built-in design). When the person picks another customer,
 * the design follows ONLY while they have not chosen a design themselves (`choseDesign`); after that the choice stays.
 *
 * `startedFromClient` says the document was already started from the customer's default (the form page did it before the
 * form opened), so opening it changes nothing. `enabled` is false for a saved or duplicated document, which keeps its design.
 * `fromClient` is true while the design on screen is the customer's default: the row says so.
 */
export function useClientDefaultDesign({
  form,
  kind,
  enabled,
  startedFromClient = false,
}: {
  form: UseFormReturn<DocumentForm>;
  kind: TemplateKind;
  enabled: boolean;
  startedFromClient?: boolean;
}): { fromClient: boolean; choseDesign: () => void } {
  const { organization, modules, role } = useWorkspace();
  const capabilityContext: TemplateCapabilityContext = {
    modules,
    organization,
    role,
  };
  const { library } = useDocumentTemplates();
  const clientId = clientNumber(form.watch("clientId"));
  const templateRef = form.watch("templateRef");
  const defaults = useClientTemplateDefaults(clientId, enabled);
  const [chose, setChose] = useState(false);
  // A form opened for a customer fills that customer in a moment later: until a customer has been seen there is nothing to follow.
  const seenClient = useRef(false);
  // The template this hook (or the form page) applied for a customer: only a design still equal to it is replaced.
  const applied = useRef<string | null>(
    startedFromClient ? (form.getValues("templateRef") ?? null) : null,
  );
  const item = clientDefaultItem(
    library,
    kind,
    clientId ? defaults.data?.[kind] : null,
    capabilityContext,
  );
  // Nothing to decide until the customer's defaults are known.
  const settled = clientId === null || defaults.isSuccess || defaults.isError;
  const itemId = item?.id ?? null;
  const writeStart = (start: InitialTemplate) =>
    writeDesign(
      form,
      start.config,
      start.pdfLayout,
      start.templateRef,
      start.layoutSchemaV2,
    );

  useEffect(() => {
    if (clientId !== null) seenClient.current = true;
    if (!enabled || chose || !settled) return;
    if (clientId === null && !seenClient.current) return;
    // A failed request tells nothing about the customer: leave the design as it is.
    if (clientId !== null && defaults.isError) return;
    const current = form.getValues("templateRef") ?? null;
    if (item) {
      if (current !== item.id) writeStart(startFromTemplate(organization, item));
      applied.current = item.id;
    } else if (applied.current !== null) {
      // The customer has no default now (another customer, or none): back to the organization's start, if the design
      // is still the one that was applied for the previous customer.
      if (current === applied.current) {
        writeStart(
          resolveInitialTemplate(
            organization,
            kind,
            library,
            null,
            capabilityContext,
          ),
        );
      }
      applied.current = null;
    }
    // `item` is read through its id: the library object changes on every refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, chose, settled, clientId, itemId, defaults.isError, kind]);

  return {
    fromClient: enabled && !chose && !!item && templateRef === item.id,
    choseDesign: () => setChose(true),
  };
}
