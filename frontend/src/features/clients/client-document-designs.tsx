import {
  DetailGrid,
  DetailPanel,
  FormField,
  InlineAlert,
  Select,
} from "../../design-system";
import {
  useClientTemplateDefaults,
  useDocumentTemplates,
  useSetClientTemplateDefault,
} from "../../api/document-templates";
import { safeMessage } from "../../api/errors";
import { useWorkspace } from "../../app/workspace-context";
import type { TemplateKind } from "../documents/templates/template-model";

/** The document kinds a customer can have a default design for, with the module each needs. */
const KINDS: readonly {
  kind: Extract<TemplateKind, "quote" | "invoice">;
  module: string;
  label: string;
}[] = [
  { kind: "quote", module: "quotes", label: "Quotes" },
  { kind: "invoice", module: "invoices", label: "Invoices" },
];
const ORG_DEFAULT = "";
const ORG_DEFAULT_LABEL = "Organization default";

/**
 * "Default document designs" on a customer: the own template new quotes and invoices for this customer start from. Owners
 * and admins choose it from a list of their own templates of that kind; everyone else reads it. A customer without one
 * (or whose template is gone) starts from the organization's default, as before.
 */
export function ClientDocumentDesigns(props: {
  clientId: number;
  modules: readonly string[];
}) {
  // A cashier has no access to templates (the server refuses them), so the section is not offered at all.
  const { role } = useWorkspace();
  return role === "cashier" ? null : <DesignsPanel {...props} />;
}

function DesignsPanel({
  clientId,
  modules,
}: {
  clientId: number;
  modules: readonly string[];
}) {
  const { library, canEdit } = useDocumentTemplates();
  const defaults = useClientTemplateDefaults(clientId);
  const setter = useSetClientTemplateDefault();
  const shown = KINDS.filter((entry) => modules.includes(entry.module));
  if (shown.length === 0) return null;

  const nameOf = (kind: TemplateKind, id: string | null | undefined) =>
    (id &&
      library.items.find((item) => item.id === id && item.kind === kind)
        ?.name) ||
    ORG_DEFAULT_LABEL;

  return (
    <DetailPanel title="Default document designs">
      <p className="text-secondary">
        New quotes and invoices for this customer start from these templates.
        Without one they start from the organization default.
      </p>
      {defaults.isError && (
        <InlineAlert tone="error">{safeMessage(defaults.error)}</InlineAlert>
      )}
      {setter.error && <InlineAlert tone="error">{setter.error}</InlineAlert>}
      {canEdit ? (
        <div className="field-stack">
          {shown.map(({ kind, label }) => {
            const own = library.items.filter((item) => item.kind === kind);
            const current = defaults.data?.[kind] ?? null;
            const value = own.some((item) => item.id === current)
              ? (current as string)
              : ORG_DEFAULT;
            return (
              <FormField key={kind} label={`${label} design`}>
                <Select
                  value={value}
                  disabled={!defaults.isSuccess || setter.pending}
                  onChange={(event) =>
                    void setter.set(
                      clientId,
                      kind,
                      event.target.value === ORG_DEFAULT
                        ? null
                        : event.target.value,
                      "Default design saved.",
                    )
                  }
                >
                  <option value={ORG_DEFAULT}>{ORG_DEFAULT_LABEL}</option>
                  {own.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </Select>
              </FormField>
            );
          })}
        </div>
      ) : (
        <DetailGrid
          items={shown.map(({ kind, label }) => ({
            label: `${label} design`,
            value: defaults.isSuccess
              ? nameOf(kind, defaults.data[kind])
              : undefined,
          }))}
        />
      )}
    </DetailPanel>
  );
}
