import { useState, type ReactNode } from "react";
import {
  ColorField,
  FormField,
  Input,
  Select,
} from "../../../../design-system";
import type { Organization } from "../../../../api/contracts";
import type { LabelLanguage } from "../label-dictionary";
import { Revealed, SettingsLink, Toggle } from "../template-controls";
import {
  FOOTER_TEXT_LIMIT,
  type BrandConfig,
  type HeaderOnLetterhead,
  type PageChrome,
  type PageConfig,
  type TemplateLayoutSchema,
} from "../types/template-schema";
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

function orgHas(org: Organization, key: string): boolean {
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
}: {
  schema: TemplateLayoutSchema;
  readOnly: boolean;
  organization: Organization;
  hasLogo: boolean;
  onPageConfig: (patch: Partial<PageConfig>, source?: string) => void;
  onBrandConfig: (patch: Partial<BrandConfig>, source?: string) => void;
}) {
  const { pageConfig: page, brandConfig: brand } = schema;
  const [watermarkProblem, setWatermarkProblem] = useState<string>();
  const margins = page.marginsMm ?? DEFAULT_MARGINS;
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
            value={page.size}
            onChange={(event) =>
              onPageConfig({ size: event.target.value as PageConfig["size"] })
            }
          >
            <option value="A4">A4 (210 x 297 mm)</option>
            <option value="LETTER">Letter (216 x 279 mm)</option>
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
        <div className="studio-margin-grid">
          {MARGIN_SIDES.map(({ side, label }) => (
            <NumberField
              key={side}
              label={`${label} margin`}
              unit="mm"
              min={0}
              max={50}
              value={margins[side]}
              onChange={(next) =>
                onPageConfig(
                  { marginsMm: { ...margins, [side]: next } },
                  `margin-${side}`,
                )
              }
            />
          ))}
        </div>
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
    </fieldset>
  );
}
