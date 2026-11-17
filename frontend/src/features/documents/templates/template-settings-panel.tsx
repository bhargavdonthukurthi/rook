import { useId, useState, type ReactNode } from "react";
import {
  Button,
  ButtonGroup,
  ColorField,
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
import { getPresetSchemaV2, mapHeaderLayout } from "./template-migration";
import { TableColumnManager } from "./dnd/table-column-manager";
import type {
  BrandConfig,
  DocumentTitleBlock,
  DynamicTableBlock,
  PageConfig,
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
  /** Every control is disabled; tabs can still be opened. */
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
const DEFAULT_MARGINS = { top: 15, right: 15, bottom: 15, left: 15 };

const TABS = [
  { id: "brand", label: "Brand" },
  { id: "page", label: "Page" },
  { id: "content", label: "Content" },
  { id: "table", label: "Table" },
  { id: "layout", label: "Layout" },
] as const;
type TabId = (typeof TABS)[number]["id"];

const EN_FONTS: PageConfig["fontFamilyEn"][] = [
  "Inter",
  "Plus Jakarta Sans",
  "Roboto",
  "Times New Roman",
];
const AR_FONTS: PageConfig["fontFamilyAr"][] = [
  "Cairo",
  "Tajawal",
  "Noto Naskh Arabic",
];
const MARGIN_SIDES = [
  { side: "top", label: "Top margin (mm)" },
  { side: "right", label: "Right margin (mm)" },
  { side: "bottom", label: "Bottom margin (mm)" },
  { side: "left", label: "Left margin (mm)" },
] as const;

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

/** One tab's controls. The fieldset locks the controls only; the tab strip stays operable for read-only viewers. */
function TabPanel({
  id,
  title,
  readOnly,
  children,
}: {
  id: TabId;
  title: string;
  readOnly: boolean;
  children: ReactNode;
}) {
  return (
    <div id={`tpl-panel-${id}`} role="group" aria-labelledby={`tpl-tab-${id}`}>
      <fieldset className="tpl-fieldset" disabled={readOnly}>
        <legend className="sr-only">{title}</legend>
        {children}
      </fieldset>
    </div>
  );
}

/**
 * Every setting of a document template, in plain words, over a controlled `value`. It fetches nothing and knows no routes:
 * the template editor page embeds it beside the live canvas, and a single document's design dialog can embed the same
 * panel. Controls are grouped in tabs; `readOnly` disables the controls (a viewer, or a starter).
 */
export function TemplateSettingsPanel({
  kind,
  value,
  onChange,
  readOnly = false,
  org,
  hasLogo,
}: TemplateSettingsPanelProps) {
  const [tab, setTab] = useState<TabId>("brand");
  const { config, pdfLayout } = value;
  const L = TEMPLATE_TEXT_LIMITS;
  const pageConfig = value.layoutSchemaV2?.pageConfig;
  const margins = pageConfig?.marginsMm ?? DEFAULT_MARGINS;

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

  /** Writes a brand setting to the V1 config (drives the PDF) and the V2 brandConfig (drives the canvas) together. */
  const setBrand = (
    configPatch: Partial<DocumentTemplateConfig>,
    brandPatch: Partial<BrandConfig>,
  ) => {
    const schema = value.layoutSchemaV2;
    onChange({
      ...value,
      config: { ...config, ...configPatch },
      layoutSchemaV2: schema
        ? {
            ...schema,
            brandConfig: { ...schema.brandConfig, ...brandPatch },
          }
        : schema,
    });
  };

  const updatePageConfig = (patch: Partial<PageConfig>) => {
    const schema = value.layoutSchemaV2;
    if (!schema) return;
    onChange({
      ...value,
      layoutSchemaV2: {
        ...schema,
        pageConfig: { ...schema.pageConfig, ...patch },
      },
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
  const brandToggle = (
    key: BooleanKey,
    brandKey: keyof BrandConfig,
    label: string,
    hint?: ReactNode,
  ) => (
    <Toggle
      label={label}
      checked={config[key]}
      onChange={(checked) => setBrand({ [key]: checked }, { [brandKey]: checked })}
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

  const tableBlock = value.layoutSchemaV2?.rows
    .flatMap((r) => r.columns.map((c) => c.block))
    .find((b) => b.type === "dynamic_table") as DynamicTableBlock | undefined;

  return (
    <div className="tpl-settings tpl-settings-tabbed">
      <ButtonGroup label="Template settings" className="tpl-tabs">
        {TABS.map((item) => (
          <Button
            key={item.id}
            id={`tpl-tab-${item.id}`}
            variant="secondary"
            className="tpl-tab"
            aria-pressed={tab === item.id}
            aria-controls={`tpl-panel-${item.id}`}
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </Button>
        ))}
      </ButtonGroup>

      <div className="tpl-studio-controls">
        {tab === "brand" && (
          <TabPanel id="brand" title="Brand" readOnly={readOnly}>
            <ColorField
              label="Accent colour"
              value={config.accentColor}
              onChange={(hex) =>
                setBrand({ accentColor: hex }, { accentColor: hex })
              }
              hint="Colours the document title and highlights. Table headings use it when their style is Solid colour."
            />
            <FormField label="Header layout">
              <Select
                value={config.headerLayout}
                onChange={(event) => {
                  const next = event.target
                    .value as DocumentTemplateConfig["headerLayout"];
                  setBrand(
                    { headerLayout: next },
                    { headerLayout: mapHeaderLayout(next) },
                  );
                }}
              >
                <option value="standard">Standard (bilingual, 3 columns)</option>
                <option value="modern">Modern (logo and name left)</option>
                <option value="letterhead">Letterhead (banner)</option>
                <option value="minimal">Minimal (left aligned)</option>
              </Select>
            </FormField>
            <Toggle
              label="Show logo"
              checked={config.showLogo}
              onChange={(checked) =>
                setBrand({ showLogo: checked }, { showLogo: checked })
              }
              disabled={!hasLogo}
              hint={logoHint}
            />
            {brandToggle(
              "showArabicName",
              "showArabicName",
              "Show Arabic name",
              notSet("name_arabic"),
            )}
            {brandToggle(
              "showTagline",
              "showTagline",
              "Show tagline",
              notSet("tagline"),
            )}
            {brandToggle(
              "showContactInfo",
              "showContactDetails",
              "Show address, email and phone",
              orgHas(org, "address") || orgHas(org, "email") || orgHas(org, "phone")
                ? undefined
                : "Not set for your company yet, so nothing prints.",
            )}
            {brandToggle(
              "showTaxId",
              "showTrn",
              "Show tax registration number",
              notSet("tax_id"),
            )}
            {brandToggle(
              "showRegistration",
              "showCrn",
              "Show company registration number",
              notSet("registration_number"),
            )}
          </TabPanel>
        )}

        {tab === "page" && (
          <TabPanel id="page" title="Page" readOnly={readOnly}>
            <FormField label="PDF page layout" hint={pageHint}>
              <Select
                value={pdfLayout ?? ORG_DEFAULT}
                onChange={(event) =>
                  onChange({
                    ...value,
                    pdfLayout:
                      event.target.value === ORG_DEFAULT
                        ? null
                        : event.target.value,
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
            {pageConfig && (
              <>
                <div className="tpl-tab-sep" aria-hidden="true" />
                <p className="tpl-tab-subhead">Canvas page</p>
                <FormField label="English font">
                  <Select
                    value={pageConfig.fontFamilyEn}
                    onChange={(event) =>
                      updatePageConfig({
                        fontFamilyEn: event.target
                          .value as PageConfig["fontFamilyEn"],
                      })
                    }
                  >
                    {EN_FONTS.map((font) => (
                      <option key={font} value={font}>
                        {font}
                      </option>
                    ))}
                  </Select>
                </FormField>
                <FormField label="Arabic font">
                  <Select
                    value={pageConfig.fontFamilyAr}
                    onChange={(event) =>
                      updatePageConfig({
                        fontFamilyAr: event.target
                          .value as PageConfig["fontFamilyAr"],
                      })
                    }
                  >
                    {AR_FONTS.map((font) => (
                      <option key={font} value={font}>
                        {font}
                      </option>
                    ))}
                  </Select>
                </FormField>
                <FormField label="Base font size">
                  <Select
                    value={String(pageConfig.baseFontSizePt)}
                    onChange={(event) =>
                      updatePageConfig({
                        baseFontSizePt: Number(event.target.value) as 9 | 10 | 11,
                      })
                    }
                  >
                    <option value="9">9 pt (compact)</option>
                    <option value="10">10 pt (standard)</option>
                    <option value="11">11 pt (large)</option>
                  </Select>
                </FormField>
                <FormField label="Orientation">
                  <Select
                    value={pageConfig.orientation}
                    onChange={(event) =>
                      updatePageConfig({
                        orientation: event.target
                          .value as PageConfig["orientation"],
                      })
                    }
                  >
                    <option value="portrait">Portrait</option>
                    <option value="landscape">Landscape</option>
                  </Select>
                </FormField>
                <div className="tpl-margin-grid">
                  {MARGIN_SIDES.map(({ side, label }) => (
                    <FormField key={side} label={label}>
                      <Input
                        type="number"
                        min={0}
                        max={50}
                        step={1}
                        value={margins[side]}
                        onChange={(event) => {
                          const n = Number(event.target.value);
                          if (Number.isNaN(n)) return;
                          updatePageConfig({
                            marginsMm: {
                              ...margins,
                              [side]: Math.min(50, Math.max(0, n)),
                            },
                          });
                        }}
                      />
                    </FormField>
                  ))}
                </div>
                <FormField
                  label="Watermark text"
                  hint="Printed faintly behind the page, for example DRAFT."
                >
                  <Input
                    type="text"
                    value={pageConfig.watermark?.text ?? ""}
                    maxLength={30}
                    placeholder="DRAFT"
                    onChange={(event) => {
                      const next = event.target.value;
                      updatePageConfig({
                        watermark: {
                          ...pageConfig.watermark,
                          enabled: next !== "",
                          text: next || undefined,
                          opacityPct: pageConfig.watermark?.opacityPct ?? 6,
                        },
                      });
                    }}
                  />
                </FormField>
              </>
            )}
          </TabPanel>
        )}

        {tab === "content" && (
          <TabPanel id="content" title="Content" readOnly={readOnly}>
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
                    <option value="center_title_only">Centered title only</option>
                    <option value="left_title_only">Left title only</option>
                  </Select>
                </FormField>
                <Toggle
                  label="Underline document title"
                  checked={
                    titleBlock.underline ??
                    (titleBlock.layoutStyle === "center_title_ref_left_date_right" ||
                      (!titleBlock.layoutStyle && kind === "invoice"))
                  }
                  onChange={(checked) => updateTitleBlock({ underline: checked })}
                  hint="Underlines the document title, standard for UAE Tax Invoices."
                />
                {(titleBlock.layoutStyle === "center_title_ref_left_date_right" ||
                  (!titleBlock.layoutStyle && kind === "invoice")) && (
                  <FormField
                    label="Date label"
                    hint="Printed before the document date."
                  >
                    <Input
                      type="text"
                      value={titleBlock.dateLabel ?? "Date:"}
                      maxLength={L.prefix}
                      placeholder="Date:"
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

            <div className="tpl-tab-sep" aria-hidden="true" />
            <p className="tpl-tab-subhead">Client details</p>
            {toggle("showClientAddress", "Show client address")}
            {toggle("showClientEmail", "Show client email")}
            {toggle("showProject", "Show project")}
            {toggle("showSubject", "Show subject")}

            <div className="tpl-tab-sep" aria-hidden="true" />
            <p className="tpl-tab-subhead">Footer text</p>
            {text("notesTitle", "Notes heading", L.heading)}
            {text("termsTitle", "Terms heading", L.heading)}
          </TabPanel>
        )}

        {tab === "table" && (
          <TabPanel id="table" title="Table and totals" readOnly={readOnly}>
            <Toggle
              label="Show column headings"
              checked={!config.hideTableHeaders}
              onChange={(checked) => set("hideTableHeaders", !checked)}
              hint="Turn off when the headings are already printed on your letterhead."
            />
            <FormField
              label="Header style"
              hint={
                HEADER_STYLE_OPTIONS.find(
                  (o) => o.value === config.tableHeaderStyle,
                )?.hint
              }
            >
              <Select
                value={config.tableHeaderStyle}
                onChange={(event) =>
                  set(
                    "tableHeaderStyle",
                    event.target
                      .value as DocumentTemplateConfig["tableHeaderStyle"],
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
            {value.layoutSchemaV2 && tableBlock && (
              <TableColumnManager
                block={tableBlock}
                onChange={(patch) => {
                  const updatedSchema = structuredClone(value.layoutSchemaV2!);
                  for (const r of updatedSchema.rows) {
                    for (const c of r.columns) {
                      if (
                        c.block.type === "dynamic_table" &&
                        c.block.id === tableBlock.id
                      ) {
                        c.block = { ...c.block, ...patch };
                      }
                    }
                  }
                  onChange({ ...value, layoutSchemaV2: updatedSchema });
                }}
              />
            )}

            <div className="tpl-tab-sep" aria-hidden="true" />
            <p className="tpl-tab-subhead">Totals</p>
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

            <div className="tpl-tab-sep" aria-hidden="true" />
            <p className="tpl-tab-subhead">Signatures and extras</p>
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
            {text("footerNote", "Footer note", L.heading, {
              hint: "Printed at the bottom of the page.",
            })}
          </TabPanel>
        )}

        {tab === "layout" && (
          <TabPanel id="layout" title="Layout and presets" readOnly={readOnly}>
            <p className="tpl-tab-subhead">Presets</p>
            <div className="tpl-preset-row">
              <Button
                variant="secondary"
                disabled={readOnly}
                onClick={() =>
                  onChange({
                    ...value,
                    layoutSchemaV2: getPresetSchemaV2("subcontractor_ipc"),
                    config: {
                      ...config,
                      headerLayout: "standard",
                      showRetention: true,
                      showTaxBreakdown: true,
                    },
                  })
                }
              >
                Apply Subcontractor Preset
              </Button>
              <Button
                variant="secondary"
                disabled={readOnly}
                onClick={() =>
                  onChange({
                    ...value,
                    layoutSchemaV2: getPresetSchemaV2("clean_service_quote"),
                    config: {
                      ...config,
                      headerLayout: "modern",
                      // eslint-disable-next-line local/feature-policy -- user document preset accent colour (design-standard §7)
                      accentColor: "#0284C7",
                    },
                  })
                }
              >
                Apply Agency Preset
              </Button>
            </div>
            <div className="tpl-tab-sep" aria-hidden="true" />
            <p className="tpl-tab-subhead">Section order</p>
            <p className="field-hint">
              Use the arrows to move a section up or down, and the eye to hide
              or show it.
            </p>
            <SectionList
              blockOrder={config.blockOrder}
              hiddenBlocks={config.hiddenBlocks}
              disabled={readOnly}
              onChange={(patch) =>
                onChange({ ...value, config: { ...config, ...patch } })
              }
            />
          </TabPanel>
        )}
      </div>
    </div>
  );
}
