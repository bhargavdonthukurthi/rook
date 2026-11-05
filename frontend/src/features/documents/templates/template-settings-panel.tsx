import { useId, type ReactNode } from "react";
import {
  Button,
  ColorField,
  DetailPanel,
  FormField,
  Input,
  Select,
} from "../../../design-system";
import type { Organization } from "../../../api/contracts";
import {
  defaultDocumentTitle,
  type DocumentTemplateConfig,
} from "../template-customization";
import { pdfLayoutLabels } from "./pdf-layouts";
import { SectionList } from "./section-list";
import { getPresetSchemaV2 } from "./template-migration";
import { TableColumnManager } from "./dnd/table-column-manager";
import type {
  DocumentTitleBlock,
  DynamicTableBlock,
  TitleLayoutStyle,
} from "./types/template-schema";
import {
  DENSITY_OPTIONS,
  GRID_STYLE_OPTIONS,
  HEADER_STYLE_OPTIONS,
  ORG_DEFAULT_LAYOUT_LABEL,
  layoutForcesBoxedTotals,
} from "./template-labels";
import { TEMPLATE_TEXT_LIMITS, type TemplateKind } from "./template-model";
import type { TemplateValue } from "./template-value";
import "./templates.css";

export interface TemplateSettingsPanelProps {
  /** The kind is fixed for a template; it only changes placeholders and which options apply (bank details: invoices). */
  kind: TemplateKind;
  value: TemplateValue;
  onChange: (next: TemplateValue) => void;
  /** Every control is disabled; sections can still be opened. */
  readOnly?: boolean;
  /** The organization whose real details the page prints (used to say when a detail is not set). */
  org: Organization;
  /** Whether the organization has uploaded a logo. */
  hasLogo: boolean;
}

type BooleanKey = {
  [K in keyof DocumentTemplateConfig]-?: DocumentTemplateConfig[K] extends boolean
    ? K
    : never;
}[keyof DocumentTemplateConfig];
type TextKey = {
  [K in keyof DocumentTemplateConfig]-?: DocumentTemplateConfig[K] extends string
    ? K
    : never;
}[keyof DocumentTemplateConfig];

const ORG_DEFAULT = "default";

function orgHas(org: Organization, key: string): boolean {
  const field = (org as Record<string, unknown>)[key];
  return typeof field === "string" && field.trim() !== "";
}

/** A labelled checkbox row with an optional hint under it. */
function Toggle({
  label,
  checked,
  onChange,
  hint,
  disabled,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  hint?: ReactNode;
  disabled?: boolean;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  return (
    <div className="tpl-check">
      <label htmlFor={id} className="tpl-check-label">
        <Input
          id={id}
          type="checkbox"
          className="tpl-checkbox"
          checked={checked}
          disabled={disabled}
          aria-describedby={hint ? hintId : undefined}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span>{label}</span>
      </label>
      {hint && (
        <p id={hintId} className="field-hint tpl-check-hint">
          {hint}
        </p>
      )}
    </div>
  );
}

/** Fields that exist only while their switch is on. */
function Revealed({ children }: { children: ReactNode }) {
  return <div className="tpl-revealed">{children}</div>;
}

function Section({
  title,
  defaultOpen = false,
  readOnly,
  children,
}: {
  title: string;
  defaultOpen?: boolean;
  readOnly: boolean;
  children: ReactNode;
}) {
  return (
    <DetailPanel title={title} collapsible defaultOpen={defaultOpen}>
      {/* The fieldset locks the controls only: the section header stays operable so a read-only viewer can still open it. */}
      <fieldset className="tpl-fieldset" disabled={readOnly}>
        <legend className="sr-only">{title}</legend>
        {children}
      </fieldset>
    </DetailPanel>
  );
}

/**
 * Every setting of a document template, in plain words, over a controlled `value`. It fetches nothing and knows no routes:
 * the template editor page embeds it beside the live preview, and a single document's design dialog can embed the same
 * panel. Sections are collapsible; `readOnly` disables the controls (a viewer, or a starter).
 */
export function TemplateSettingsPanel({
  kind,
  value,
  onChange,
  readOnly = false,
  org,
  hasLogo,
}: TemplateSettingsPanelProps) {
  const { config, pdfLayout } = value;
  const L = TEMPLATE_TEXT_LIMITS;
  const set = <K extends keyof DocumentTemplateConfig>(
    key: K,
    next: DocumentTemplateConfig[K],
  ) => {
    let nextSchema = value.layoutSchemaV2;
    if (nextSchema && (key === "documentTitle" || key === "referencePrefix")) {
      nextSchema = structuredClone(nextSchema);
      for (const r of nextSchema.rows) {
        for (const c of r.columns) {
          if (c.block.type === "document_title") {
            if (key === "documentTitle") {
              c.block.title = (next as string) || defaultDocumentTitle(kind);
            }
            if (key === "referencePrefix") {
              c.block.referenceLabel = (next as string) || "Ref:";
            }
          }
        }
      }
    }
    onChange({
      ...value,
      config: { ...config, [key]: next },
      layoutSchemaV2: nextSchema,
    });
  };

  const titleBlock = value.layoutSchemaV2?.rows
    .flatMap((r) => r.columns.map((c) => c.block))
    .find((b) => b.type === "document_title") as DocumentTitleBlock | undefined;

  const updateTitleBlock = (patch: Partial<DocumentTitleBlock>) => {
    if (!value.layoutSchemaV2) return;
    const updatedSchema = structuredClone(value.layoutSchemaV2);
    for (const r of updatedSchema.rows) {
      for (const c of r.columns) {
        if (c.block.type === "document_title") {
          c.block = { ...c.block, ...patch };
        }
      }
    }
    onChange({ ...value, layoutSchemaV2: updatedSchema });
  };
  const toggle = (key: BooleanKey, label: string, hint?: ReactNode) => (
    <Toggle
      label={label}
      checked={config[key]}
      onChange={(checked) => set(key, checked)}
      hint={hint}
    />
  );
  const text = (
    key: TextKey,
    label: string,
    max: number,
    options: { placeholder?: string; hint?: string } = {},
  ) => (
    <FormField label={label} hint={options.hint}>
      <Input
        type="text"
        value={config[key]}
        maxLength={max}
        placeholder={options.placeholder}
        onChange={(event) => set(key, event.target.value)}
      />
    </FormField>
  );
  const notSet = (key: string) =>
    orgHas(org, key) ? undefined : "Not set for your company yet, so nothing prints.";

  const forcedBoxed = layoutForcesBoxedTotals(pdfLayout);
  const layout = pdfLayoutLabels.find((item) => item.id === pdfLayout);
  const pageHint = layout
    ? layout.description
    : "Keeps the page layout of the document. New documents use your organization's default.";
  const logoHint = !hasLogo
    ? "Upload a logo in Settings > Branding"
    : pdfLayout === "letterhead"
      ? "The Letterhead page layout prints your letterhead instead of the logo."
      : undefined;

  return (
    <div className="tpl-settings">
      <Section title="Brand" defaultOpen readOnly={readOnly}>
        <div style={{ marginBottom: "12px" }}>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
            <Button
              variant="secondary"
              disabled={readOnly}
              onClick={() => {
                const ipcSchema = getPresetSchemaV2("subcontractor_ipc");
                onChange({
                  ...value,
                  layoutSchemaV2: ipcSchema,
                  config: {
                    ...config,
                    headerLayout: "standard",
                    showRetention: true,
                    showTaxBreakdown: true,
                  },
                });
              }}
            >
              Apply Subcontractor Preset
            </Button>
            <Button
              variant="secondary"
              disabled={readOnly}
              onClick={() => {
                const agencySchema = getPresetSchemaV2("clean_service_quote");
                onChange({
                  ...value,
                  layoutSchemaV2: agencySchema,
                  config: {
                    ...config,
                    headerLayout: "modern",
                    // eslint-disable-next-line local/feature-policy -- user document preset accent colour (design-standard §7)
                    accentColor: "#0284C7",
                  },
                });
              }}
            >
              Apply Agency Preset
            </Button>
          </div>
        </div>
        <ColorField
          label="Accent colour"
          value={config.accentColor}
          onChange={(hex) => set("accentColor", hex)}
          hint="Colours the document title and highlights. Table headings use it when their style is Solid colour."
        />
        <Toggle
          label="Show logo"
          checked={config.showLogo}
          onChange={(checked) => set("showLogo", checked)}
          disabled={!hasLogo}
          hint={logoHint}
        />
        {toggle("showArabicName", "Show Arabic name", notSet("name_arabic"))}
        {toggle("showTagline", "Show tagline", notSet("tagline"))}
        {toggle(
          "showContactInfo",
          "Show address, email and phone",
          orgHas(org, "address") || orgHas(org, "email") || orgHas(org, "phone")
            ? undefined
            : "Not set for your company yet, so nothing prints.",
        )}
        {toggle("showTaxId", "Show tax registration number", notSet("tax_id"))}
        {toggle(
          "showRegistration",
          "Show company registration number",
          notSet("registration_number"),
        )}
      </Section>

      <Section title="Header" readOnly={readOnly}>
        {text("documentTitle", "Document title", L.documentTitle, {
          placeholder: defaultDocumentTitle(kind),
          hint: `Leave it blank to print ${defaultDocumentTitle(kind)}.`,
        })}
        {value.layoutSchemaV2 && titleBlock && (
          <>
            <FormField
              label="Title layout"
              hint="Choose how the title, reference number, and date are arranged."
            >
              <Select
                value={
                  titleBlock.layoutStyle ??
                  (kind === "invoice"
                    ? "center_title_ref_left_date_right"
                    : "left_title_badge_right")
                }
                disabled={readOnly}
                onChange={(event) => {
                  const style = event.target.value as TitleLayoutStyle;
                  updateTitleBlock({
                    layoutStyle: style,
                    underline:
                      style === "center_title_ref_left_date_right"
                        ? true
                        : titleBlock.underline,
                  });
                }}
              >
                <option value="center_title_ref_left_date_right">
                  Centered title (Ref on left, Date on right)
                </option>
                <option value="left_title_badge_right">
                  Left title with reference badge
                </option>
                <option value="center_title_only">
                  Centered title only
                </option>
                <option value="left_title_only">
                  Left title only
                </option>
              </Select>
            </FormField>
            <Toggle
              label="Underline document title"
              checked={
                titleBlock.underline ??
                (titleBlock.layoutStyle === "center_title_ref_left_date_right" ||
                  (!titleBlock.layoutStyle && kind === "invoice"))
              }
              disabled={readOnly}
              onChange={(checked) => updateTitleBlock({ underline: checked })}
              hint="Underlines the document title, standard for UAE Tax Invoices."
            />
            {(titleBlock.layoutStyle === "center_title_ref_left_date_right" ||
              (!titleBlock.layoutStyle && kind === "invoice")) && (
              <FormField label="Date label" hint="Printed before the document date.">
                <Input
                  type="text"
                  value={titleBlock.dateLabel ?? "Date:"}
                  maxLength={L.prefix}
                  placeholder="Date:"
                  disabled={readOnly}
                  onChange={(event) =>
                    updateTitleBlock({ dateLabel: event.target.value })
                  }
                />
              </FormField>
            )}
          </>
        )}
        {text("referencePrefix", "Reference label", L.prefix, {
          placeholder: "Ref:",
          hint: "Printed before the document number.",
        })}
        {text("recipientPrefix", "Bill to label", L.prefix, {
          placeholder: "To,",
          hint: "Printed before the client's name.",
        })}
      </Section>

      <Section title="Client details" readOnly={readOnly}>
        {toggle("showClientAddress", "Show client address")}
        {toggle("showClientEmail", "Show client email")}
        {toggle("showProject", "Show project")}
        {toggle("showSubject", "Show subject")}
      </Section>

      <Section title="Table" defaultOpen readOnly={readOnly}>
        <Toggle
          label="Show column headings"
          checked={!config.hideTableHeaders}
          onChange={(checked) => set("hideTableHeaders", !checked)}
          hint="Turn off when the headings are already printed on your letterhead."
        />
        <FormField
          label="Header style"
          hint={
            HEADER_STYLE_OPTIONS.find((o) => o.value === config.tableHeaderStyle)
              ?.hint
          }
        >
          <Select
            value={config.tableHeaderStyle}
            onChange={(event) =>
              set(
                "tableHeaderStyle",
                event.target.value as DocumentTemplateConfig["tableHeaderStyle"],
              )
            }
          >
            {HEADER_STYLE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField label="Grid">
          <Select
            value={config.tableGridStyle}
            onChange={(event) =>
              set(
                "tableGridStyle",
                event.target.value as DocumentTemplateConfig["tableGridStyle"],
              )
            }
          >
            {GRID_STYLE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField label="Row spacing">
          <Select
            value={config.tableDensity}
            onChange={(event) =>
              set(
                "tableDensity",
                event.target.value as DocumentTemplateConfig["tableDensity"],
              )
            }
          >
            {DENSITY_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </FormField>
        {(() => {
          if (!value.layoutSchemaV2) return null;
          const tableBlock = value.layoutSchemaV2.rows
            .flatMap((r) => r.columns.map((c) => c.block))
            .find((b) => b.type === "dynamic_table") as DynamicTableBlock | undefined;
          if (!tableBlock) return null;
          return (
            <div style={{ marginTop: "16px" }}>
              <TableColumnManager
                block={tableBlock}
                onChange={(patch) => {
                  const updatedSchema = structuredClone(value.layoutSchemaV2!);
                  for (const r of updatedSchema.rows) {
                    for (const c of r.columns) {
                      if (c.block.type === "dynamic_table" && c.block.id === tableBlock.id) {
                        c.block = { ...c.block, ...patch };
                      }
                    }
                  }
                  onChange({ ...value, layoutSchemaV2: updatedSchema });
                }}
              />
            </div>
          );
        })()}
      </Section>

      <Section title="Totals" readOnly={readOnly}>
        {toggle("showSubtotal", "Subtotal line")}
        {toggle("showTaxBreakdown", "Tax line")}
        {toggle(
          "showRetention",
          "Retention line",
          "Printed only on documents that hold retention.",
        )}
        <Toggle
          label="Boxed totals"
          checked={config.totalsStyle === "boxed" || forcedBoxed}
          onChange={(checked) =>
            set("totalsStyle", checked ? "boxed" : "inline")
          }
          disabled={forcedBoxed}
          hint={
            forcedBoxed
              ? `The ${layout?.label ?? "selected"} page layout always boxes the totals.`
              : undefined
          }
        />
      </Section>

      <Section title="Footer" readOnly={readOnly}>
        {text("notesTitle", "Notes heading", L.heading)}
        {text("termsTitle", "Terms heading", L.heading)}
        {kind === "invoice" &&
          toggle(
            "showBankDetails",
            "Show bank details",
            "Printed when your organization has bank details.",
          )}
        {toggle("showSignatoryBlock", "Signature line")}
        {config.showSignatoryBlock && (
          <Revealed>
            {text("signatoryName", "Signatory name", L.signatory)}
            {text("signatoryTitle", "Signatory title", L.signatory)}
          </Revealed>
        )}
        {toggle("showStampBox", "Stamp box")}
        {config.showStampBox && (
          <Revealed>
            {text("stampBoxLabel", "Stamp box label", L.stampLabel)}
          </Revealed>
        )}
      </Section>

      <Section title="Page" readOnly={readOnly}>
        <FormField label="Paper and margins" hint={pageHint}>
          <Select
            value={pdfLayout ?? ORG_DEFAULT}
            onChange={(event) =>
              onChange({
                ...value,
                pdfLayout:
                  event.target.value === ORG_DEFAULT ? null : event.target.value,
              })
            }
          >
            <option value={ORG_DEFAULT}>{ORG_DEFAULT_LAYOUT_LABEL}</option>
            {pdfLayoutLabels.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </Select>
        </FormField>
        <div className="tpl-order">
          <h3 className="tpl-order-title">Section order</h3>
          <p className="field-hint">
            Use the arrows to move a section up or down, and the eye to hide or
            show it.
          </p>
          <SectionList
            blockOrder={config.blockOrder}
            hiddenBlocks={config.hiddenBlocks}
            disabled={readOnly}
            onChange={(patch) =>
              onChange({ ...value, config: { ...config, ...patch } })
            }
          />
        </div>
      </Section>
    </div>
  );
}
