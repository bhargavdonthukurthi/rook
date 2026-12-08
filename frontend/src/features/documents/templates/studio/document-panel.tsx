import { useState, type ReactNode } from "react";
import {
  Button,
  ColorField,
  FormField,
  IconButton,
  Input,
  Select,
} from "../../../../design-system";
import { Plus, Trash2 } from "lucide-react";
import type { Organization } from "../../../../api/contracts";
import type { LabelLanguage } from "../label-dictionary";
import { Revealed, SettingsLink, Toggle } from "../template-controls";
import {
  DEFAULT_PAGE_BACKGROUND,
  DEFAULT_PAGE_BORDER,
  PAGE_BACKGROUND_SWATCHES,
  PAGE_BORDER_SWATCHES,
  PAPERS,
  marginLabelMm,
  resolveMarginsMm,
  resolvePaper,
} from "../page-settings";
import {
  CUSTOM_FIELD_TYPES,
  FOOTER_TEXT_LIMIT,
  type BrandConfig,
  type CustomFieldDef,
  type CustomFieldType,
  type HeaderOnLetterhead,
  type PageChrome,
  type PageConfig,
  type PageNumberFormat,
  type PageNumberPosition,
  type PaperSize,
  type TemplateLayoutSchema,
} from "../types/template-schema";
import { customFieldSlug } from "../variables";
import { VariableField } from "../variable-field";
import { NumberField } from "./number-field";

/** The two ways a letterhead page can treat the company details (stored as `pageConfig.headerOnLetterhead`). */
const LETTERHEAD_DETAILS: { value: HeaderOnLetterhead; label: string }[] = [
  { value: "print", label: "Print them" },
  {
    value: "hide",
    label: "Leave empty (letterhead has them)",
  },
];

/** The language of the fixed labels the app prints (stored as `pageConfig.labelLanguage`; absent is English). */
const LABEL_LANGUAGE_CHOICES: { value: LabelLanguage; label: string }[] = [
  { value: "en", label: "English" },
  { value: "ar", label: "Arabic" },
  { value: "both", label: "English and Arabic" },
];

/** The page style (stored as `pageConfig.chrome`; absent is standard). */
const PAGE_STYLE_CHOICES: { value: PageChrome; label: string }[] = [
  { value: "standard", label: "Standard" },
  { value: "classic", label: "Classic (header and footer on every page)" },
];

/** Where the page label prints: `default` is "as the page style does" (the key is absent). */
const PAGE_NUMBER_CHOICES: { value: PageNumberPosition | "default"; label: string }[] = [
  { value: "default", label: "As the page style does" },
  { value: "footer_left", label: "Left of the footer" },
  { value: "footer_center", label: "Centre of the footer" },
  { value: "footer_right", label: "Right of the footer" },
  { value: "none", label: "No page number" },
];

const PAGE_NUMBER_FORMAT_CHOICES: { value: PageNumberFormat; label: string }[] = [
  { value: "page_of", label: "Page 1 of 3" },
  { value: "page_only", label: "Page 1" },
];

// Not offered here, because the PDF never reads them: the secondary tint colour and the English / Arabic font families
// (the PDF has one fixed typeface). They stay in the stored design untouched, so older templates still round-trip.
const FONT_SIZES: PageConfig["baseFontSizePt"][] = [9, 10, 11];
const MARGIN_SIDES = [
  { side: "top", label: "Top" },
  { side: "right", label: "Right" },
  { side: "bottom", label: "Bottom" },
  { side: "left", label: "Left" },
] as const;

const DEFAULT_MARGINS = { top: 15, right: 15, bottom: 15, left: 15 };
export const WATERMARK_TEXT_LIMIT = 40;

/**
 * The PDF draws a watermark in English or Arabic (Arabic is shaped like every other Arabic text). Any other script
 * (Cyrillic, Chinese, Devanagari, symbols) has no glyphs in the document fonts and would print nothing, so the
 * input refuses it with this message instead of letting it save silently.
 */
export const WATERMARK_SCRIPT_MESSAGE =
  "The watermark can use English or Arabic letters, numbers and punctuation only.";
export function watermarkTextProblem(value: string): string | undefined {
  return /^[\p{Script=Latin}\p{Script=Arabic}\p{N}\p{P}\p{Zs}\p{M}]*$/u.test(value)
    ? undefined
    : WATERMARK_SCRIPT_MESSAGE;
}

export function orgHas(org: Organization, key: string): boolean {
  const field = (org as Record<string, unknown>)[key];
  return typeof field === "string" && field.trim() !== "";
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="studio-section" aria-label={title}>
      <h2 className="studio-section-title">{title}</h2>
      <div className="studio-fields">{children}</div>
    </section>
  );
}

/**
 * The Document tab: settings of the whole page, never of one block. Every control writes the layout's `pageConfig` or
 * `brandConfig`; the sheet in the middle follows at once.
 */
export function DocumentPanel({
  schema,
  readOnly,
  organization,
  hasLogo,
  onPageConfig,
  onBrandConfig,
  onCustomFields,
}: {
  schema: TemplateLayoutSchema;
  readOnly: boolean;
  organization: Organization;
  hasLogo: boolean;
  onPageConfig: (patch: Partial<PageConfig>, source?: string) => void;
  onBrandConfig: (patch: Partial<BrandConfig>, source?: string) => void;
  onCustomFields?: (fields: CustomFieldDef[]) => void;
}) {
  const { pageConfig: page, brandConfig: brand } = schema;
  const [watermarkProblem, setWatermarkProblem] = useState<string>();
  // "Same on all sides" is a way of editing, not a stored setting: it starts off so each side can be typed on its own.
  const [linkedMargins, setLinkedMargins] = useState(false);
  const classicPage = page.chrome === "classic";
  // What each side holds in the design (15 mm is the canvas default) and what the page prints with: under Classic a side
  // still at the default is the classic page's own margin, which is what the box shows (nothing is stored until it is typed).
  const margins = page.marginsMm ?? DEFAULT_MARGINS;
  const shownMargins = resolveMarginsMm(margins, classicPage);
  const border = page.pageBorder;
  const paper = resolvePaper(page);
  const setBorder = (
    patch: Partial<NonNullable<PageConfig["pageBorder"]>>,
    source?: string,
  ) =>
    onPageConfig(
      { pageBorder: { ...DEFAULT_PAGE_BORDER, ...border, ...patch } },
      source,
    );
  const choosePaper = (id: PaperSize) =>
    // A4 and Letter keep writing the older `size` (the stored design stays valid for older readers); the other papers
    // write `paperSize`, which wins over `size`.
    onPageConfig(
      id === "a4" || id === "letter"
        ? {
            size: id === "a4" ? "A4" : "LETTER",
            ...(page.paperSize !== undefined ? { paperSize: undefined } : {}),
          }
        : { paperSize: id },
    );
  const watermark = page.watermark ?? { enabled: false, opacityPct: 6 };
  const setWatermark = (
    patch: Partial<NonNullable<PageConfig["watermark"]>>,
    source?: string,
  ) =>
    onPageConfig(
      {
        watermark: {
          enabled: false,
          opacityPct: 6,
          ...page.watermark,
          ...patch,
        },
      },
      source,
    );
  const detailsChoice: HeaderOnLetterhead =
    page.headerOnLetterhead === "print" ? "print" : "hide";
  const effect = !page.isPreprintedLetterhead
    ? "No letterhead: your company details print at the top of the first page."
    : detailsChoice === "print"
      ? "The PDF shows your letterhead on every page and prints your company details on top of it."
      : "The PDF shows your letterhead on every page and leaves the space for company details empty.";
  const notSet = (key: string) =>
    orgHas(organization, key)
      ? undefined
      : "Not set for your company yet, so nothing prints.";

  return (
    <fieldset className="studio-panel studio-doc-panel" disabled={readOnly}>
      <legend className="sr-only">Document settings</legend>

      <Group title="Brand">
        <ColorField
          label="Accent colour"
          value={brand.accentColor}
          onChange={(hex) => onBrandConfig({ accentColor: hex }, "accent")}
          hint="Colours the title, rules and solid table headings."
        />
      </Group>

      <Group title="Header">
        <Toggle
          label="Show logo"
          checked={brand.showLogo}
          disabled={!hasLogo}
          onChange={(checked) => onBrandConfig({ showLogo: checked })}
          hint={hasLogo ? undefined : "Upload a logo in Settings > Branding"}
        />
        <Toggle
          label="Show Arabic name"
          checked={brand.showArabicName}
          onChange={(checked) => onBrandConfig({ showArabicName: checked })}
          hint={notSet("name_arabic")}
        />
        <Toggle
          label="Show tagline"
          checked={brand.showTagline}
          onChange={(checked) => onBrandConfig({ showTagline: checked })}
          hint={notSet("tagline")}
        />
        <Toggle
          label="Show address, email and phone"
          checked={brand.showContactDetails}
          onChange={(checked) => onBrandConfig({ showContactDetails: checked })}
          hint={
            orgHas(organization, "address") ||
            orgHas(organization, "email") ||
            orgHas(organization, "phone")
              ? undefined
              : "Not set for your company yet, so nothing prints."
          }
        />
        <Toggle
          label="Show tax registration number"
          checked={brand.showTrn}
          onChange={(checked) => onBrandConfig({ showTrn: checked })}
          hint={notSet("tax_id")}
        />
        {brand.showTrn && (
          <Revealed>
            <FormField label="Tax number label">
              <Input
                type="text"
                value={brand.trnLabel}
                maxLength={30}
                onChange={(event) =>
                  onBrandConfig({ trnLabel: event.target.value }, "trn-label")
                }
              />
            </FormField>
          </Revealed>
        )}
        <Toggle
          label="Show company registration number"
          checked={brand.showCrn}
          onChange={(checked) => onBrandConfig({ showCrn: checked })}
          hint={notSet("registration_number")}
        />
        {brand.showCrn && (
          <Revealed>
            <FormField label="Registration number label">
              <Input
                type="text"
                value={brand.crnLabel}
                maxLength={30}
                onChange={(event) =>
                  onBrandConfig({ crnLabel: event.target.value }, "crn-label")
                }
              />
            </FormField>
          </Revealed>
        )}
      </Group>

      <Group title="Page">
        <FormField
          label="Page style"
          hint={
            page.chrome === "classic"
              ? "Classic prints the company header and a rule on every page, and a contact line with the page number at the foot."
              : "Standard prints the company header on the first page and the page number at the left foot."
          }
        >
          <Select
            value={page.chrome ?? "standard"}
            onChange={(event) =>
              onPageConfig({ chrome: event.target.value as PageChrome })
            }
          >
            {PAGE_STYLE_CHOICES.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField label="Page size">
          <Select
            value={paper.id}
            onChange={(event) => choosePaper(event.target.value as PaperSize)}
          >
            {PAPERS.map((choice) => (
              <option key={choice.id} value={choice.id}>
                {choice.label}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField label="Orientation">
          <Select
            value={page.orientation}
            onChange={(event) =>
              onPageConfig({
                orientation: event.target.value as PageConfig["orientation"],
              })
            }
          >
            <option value="portrait">Portrait</option>
            <option value="landscape">Landscape</option>
          </Select>
        </FormField>
        <Toggle
          label="Same margin on all sides"
          checked={linkedMargins}
          onChange={(checked) => {
            setLinkedMargins(checked);
            // Linking evens the sides out at the top margin; nothing is written when they already agree.
            if (
              checked &&
              MARGIN_SIDES.some(
                ({ side }) => shownMargins[side] !== shownMargins.top,
              )
            )
              onPageConfig(
                {
                  marginsMm: {
                    top: marginLabelMm(shownMargins.top),
                    right: marginLabelMm(shownMargins.top),
                    bottom: marginLabelMm(shownMargins.top),
                    left: marginLabelMm(shownMargins.top),
                  },
                },
                "margin-all",
              );
          }}
          hint="While on, changing one margin changes all four."
        />
        <div className="studio-margin-grid">
          {MARGIN_SIDES.map(({ side, label }) => (
            <NumberField
              key={side}
              label={`${label} margin`}
              unit="mm"
              min={0}
              max={50}
              value={
                classicPage ? marginLabelMm(shownMargins[side]) : margins[side]
              }
              {...(classicPage && side === "top"
                ? {
                    hint: "The header keeps its own space, so a smaller top margin still starts below it.",
                  }
                : {})}
              {...(classicPage && side === "bottom"
                ? {
                    hint: "The footer keeps its own space, so a smaller bottom margin still stops above it.",
                  }
                : {})}
              onChange={(next) =>
                linkedMargins
                  ? onPageConfig(
                      {
                        marginsMm: {
                          top: next,
                          right: next,
                          bottom: next,
                          left: next,
                        },
                      },
                      "margin-all",
                    )
                  : onPageConfig(
                      { marginsMm: { ...margins, [side]: next } },
                      `margin-${side}`,
                    )
              }
            />
          ))}
        </div>
        <FormField
          label="Page numbers"
          hint="Where the page number prints. The footer text stays where it is."
        >
          <Select
            value={page.pageNumbers ?? "default"}
            onChange={(event) =>
              onPageConfig({
                pageNumbers:
                  event.target.value === "default"
                    ? undefined
                    : (event.target.value as PageNumberPosition),
              })
            }
          >
            {PAGE_NUMBER_CHOICES.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </Select>
        </FormField>
        {page.pageNumbers !== "none" && (
          <FormField label="Page number format">
            <Select
              value={page.pageNumberFormat ?? "page_of"}
              onChange={(event) =>
                onPageConfig({
                  pageNumberFormat: event.target.value as PageNumberFormat,
                })
              }
            >
              {PAGE_NUMBER_FORMAT_CHOICES.map((choice) => (
                <option key={choice.value} value={choice.value}>
                  {choice.label}
                </option>
              ))}
            </Select>
          </FormField>
        )}
        <Toggle
          label="Fill the page with a colour"
          checked={!!page.pageBackground}
          onChange={(checked) =>
            onPageConfig({
              pageBackground: checked ? DEFAULT_PAGE_BACKGROUND : undefined,
            })
          }
          hint="Every page is painted with this colour behind the text and your letterhead."
        />
        {page.pageBackground && (
          <Revealed>
            <ColorField
              label="Page background colour"
              value={page.pageBackground}
              swatches={PAGE_BACKGROUND_SWATCHES}
              onChange={(hex) =>
                onPageConfig({ pageBackground: hex }, "page-background")
              }
            />
          </Revealed>
        )}
        <Toggle
          label="Print a border on every page"
          checked={!!border}
          onChange={(checked) =>
            onPageConfig({
              pageBorder: checked ? { ...DEFAULT_PAGE_BORDER } : undefined,
            })
          }
        />
        {border && (
          <Revealed>
            <NumberField
              label="Border width"
              unit="pt"
              min={0.25}
              max={6}
              step={0.25}
              value={border.widthPt}
              onChange={(widthPt) => setBorder({ widthPt }, "border-width")}
            />
            <ColorField
              label="Border colour"
              value={border.color}
              swatches={PAGE_BORDER_SWATCHES}
              onChange={(color) => setBorder({ color }, "border-color")}
            />
            <NumberField
              label="Border distance from the edge"
              unit="mm"
              min={0}
              max={30}
              value={border.insetMm}
              onChange={(insetMm) => setBorder({ insetMm }, "border-inset")}
            />
          </Revealed>
        )}
      </Group>

      <Group title="Letterhead">
        <Toggle
          label="Print on my letterhead"
          checked={page.isPreprintedLetterhead}
          onChange={(checked) =>
            onPageConfig({ isPreprintedLetterhead: checked })
          }
          hint={
            orgHas(organization, "letterhead_url") ? (
              "Shows the letterhead you uploaded behind the page, as it prints."
            ) : (
              <>
                No letterhead uploaded yet:{" "}
                <SettingsLink orgId={organization.id} section="branding">
                  add it in Settings &gt; Branding &amp; Assets
                </SettingsLink>
              </>
            )
          }
        />
        {page.isPreprintedLetterhead && (
          <Revealed>
            <FormField label="Company details on the letterhead page">
              <Select
                value={detailsChoice}
                onChange={(event) =>
                  onPageConfig({
                    headerOnLetterhead: event.target.value as HeaderOnLetterhead,
                  })
                }
              >
                {LETTERHEAD_DETAILS.map((choice) => (
                  <option key={choice.value} value={choice.value}>
                    {choice.label}
                  </option>
                ))}
              </Select>
            </FormField>
          </Revealed>
        )}
        <p className="field-hint" data-testid="letterhead-effect">
          {effect}
        </p>
      </Group>

      <Group title="Typography">
        <FormField label="Base font size">
          <Select
            value={String(page.baseFontSizePt)}
            onChange={(event) =>
              onPageConfig({
                baseFontSizePt: Number(
                  event.target.value,
                ) as PageConfig["baseFontSizePt"],
              })
            }
          >
            {FONT_SIZES.map((size) => (
              <option key={size} value={String(size)}>
                {`${size} pt`}
              </option>
            ))}
          </Select>
        </FormField>
      </Group>

      <Group title="Printed text">
        <Toggle
          label="Print the document's additional details"
          checked={page.printCustomFields !== false}
          onChange={(checked) => onPageConfig({ printCustomFields: checked })}
          hint="The extra label and value lines typed on a quote or invoice print as an Additional details block. The sample preview has none."
        />
        <VariableField
          label="Footer text on every page"
          value={page.footerText ?? ""}
          onChange={(next) =>
            onPageConfig(
              { footerText: next.slice(0, FOOTER_TEXT_LIMIT) },
              "footer-text",
            )
          }
          hint={`Printed at the foot of every page next to the page number, up to ${FOOTER_TEXT_LIMIT} characters.`}
          disabled={readOnly}
        />
        <FormField
          label="Language of the fixed labels"
          hint="Labels the app adds itself (Date, Account name, Retention release and so on). Your own titles, column names and notes print as you typed them."
        >
          <Select
            value={page.labelLanguage ?? "en"}
            onChange={(event) =>
              onPageConfig({
                labelLanguage: event.target.value as LabelLanguage,
              })
            }
          >
            {LABEL_LANGUAGE_CHOICES.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </Select>
        </FormField>
      </Group>

      <Group title="Watermark">
        <Toggle
          label="Show watermark"
          checked={watermark.enabled}
          onChange={(checked) => setWatermark({ enabled: checked })}
          hint="Prints faintly behind the content on every page."
        />
        {watermark.enabled && (
          <Revealed>
            <FormField label="Watermark text" error={watermarkProblem}>
              <Input
                type="text"
                value={watermark.text ?? ""}
                maxLength={WATERMARK_TEXT_LIMIT}
                placeholder="DRAFT"
                onChange={(event) => {
                  const problem = watermarkTextProblem(event.target.value);
                  setWatermarkProblem(problem);
                  // Refused text is not stored: the field keeps what it had.
                  if (!problem)
                    setWatermark({ text: event.target.value }, "watermark-text");
                }}
              />
            </FormField>
            <NumberField
              label="Watermark opacity"
              unit="%"
              min={0}
              max={100}
              value={watermark.opacityPct}
              onChange={(next) =>
                setWatermark({ opacityPct: next }, "watermark-opacity")
              }
            />
          </Revealed>
        )}
      </Group>

      {onCustomFields && (
        <Group title="Custom form fields">
          <p className="field-hint">
            Define custom inputs (`{"{{custom.key}}"}`) prompted whenever a document is issued from this template.
          </p>
          {(schema.customFields ?? []).map((field, index) => {
            const fields = schema.customFields ?? [];
            const updateField = (patch: Partial<CustomFieldDef>) =>
              onCustomFields(
                fields.map((item, i) => (i === index ? { ...item, ...patch } : item)),
              );
            return (
              <div key={`${field.key}-${index}`} className="tpl-inspector-item">
                <FormField label={`Field ${index + 1} label`}>
                  <Input
                    type="text"
                    value={field.label}
                    onChange={(event) => {
                      const label = event.target.value;
                      const slug = customFieldSlug(label);
                      const prevSlug = customFieldSlug(field.label);
                      updateField({
                        label,
                        ...(slug &&
                        (field.key === prevSlug ||
                          !field.key ||
                          /^field_\d+$/.test(field.key))
                          ? { key: slug }
                          : {}),
                      });
                    }}
                  />
                </FormField>
                <FormField
                  label={`Field ${index + 1} variable key`}
                  hint={`Use {{custom.${field.key || "field_key"}}} in text blocks.`}
                >
                  <Input
                    type="text"
                    value={field.key}
                    onChange={(event) => {
                      const clean = event.target.value
                        .toLowerCase()
                        .replace(/[^a-z0-9_]/g, "");
                      if (clean) updateField({ key: clean });
                    }}
                  />
                </FormField>
                <FormField label={`Field ${index + 1} type`}>
                  <Select
                    value={field.type}
                    onChange={(event) =>
                      updateField({ type: event.target.value as CustomFieldType })
                    }
                  >
                    {CUSTOM_FIELD_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </Select>
                </FormField>
                {field.type === "select" && (
                  <FormField label={`Field ${index + 1} options (comma-separated)`}>
                    <Input
                      type="text"
                      value={(field.options ?? []).join(", ")}
                      onChange={(event) =>
                        updateField({
                          options: event.target.value
                            .split(",")
                            .map((s) => s.trim())
                            .filter(Boolean),
                        })
                      }
                    />
                  </FormField>
                )}
                <Toggle
                  label={`Require field ${index + 1}`}
                  checked={field.required === true}
                  onChange={(required) => updateField({ required })}
                />
                <IconButton
                  label={`Remove custom field ${index + 1}`}
                  onClick={() =>
                    onCustomFields(fields.filter((_, i) => i !== index))
                  }
                >
                  <Trash2 size={14} aria-hidden="true" />
                </IconButton>
              </div>
            );
          })}
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              const fields = schema.customFields ?? [];
              let n = fields.length + 1;
              while (fields.some((f) => f.key === `field_${n}`)) n += 1;
              onCustomFields([
                ...fields,
                { key: `field_${n}`, label: `Custom field ${n}`, type: "text" },
              ]);
            }}
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            Add custom field
          </Button>
        </Group>
      )}
    </fieldset>
  );
}
