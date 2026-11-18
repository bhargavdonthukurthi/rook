import type { ReactNode } from "react";
import {
  ColorField,
  FormField,
  Input,
  Select,
} from "../../../../design-system";
import type { Organization } from "../../../../api/contracts";
import { Revealed, Toggle } from "../template-controls";
import type {
  BrandConfig,
  PageConfig,
  TemplateLayoutSchema,
} from "../types/template-schema";
import { NumberField } from "./number-field";

const HEADER_LAYOUTS: { value: BrandConfig["headerLayout"]; label: string }[] =
  [
    { value: "bilingual_3col", label: "Standard (bilingual, 3 columns)" },
    { value: "split_2col", label: "Split (name left, details right)" },
    { value: "banner_full", label: "Banner (full width)" },
    { value: "minimal_left", label: "Minimal (left aligned)" },
  ];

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
const FONT_SIZES: PageConfig["baseFontSizePt"][] = [9, 10, 11];
const MARGIN_SIDES = [
  { side: "top", label: "Top" },
  { side: "right", label: "Right" },
  { side: "bottom", label: "Bottom" },
  { side: "left", label: "Left" },
] as const;

const DEFAULT_MARGINS = { top: 15, right: 15, bottom: 15, left: 15 };
export const WATERMARK_TEXT_LIMIT = 40;

function orgHas(org: Organization, key: string): boolean {
  const field = (org as Record<string, unknown>)[key];
  return typeof field === "string" && field.trim() !== "";
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="studio-section" aria-label={title}>
      <h3 className="studio-section-title">{title}</h3>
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
        <ColorField
          label="Secondary tint"
          value={brand.secondaryTintColor}
          onChange={(hex) => onBrandConfig({ secondaryTintColor: hex }, "tint")}
          hint="A light shade behind cards and table stripes."
        />
      </Group>

      <Group title="Header">
        <FormField label="Header layout">
          <Select
            value={brand.headerLayout}
            onChange={(event) =>
              onBrandConfig({
                headerLayout: event.target.value as BrandConfig["headerLayout"],
              })
            }
          >
            {HEADER_LAYOUTS.map((layout) => (
              <option key={layout.value} value={layout.value}>
                {layout.label}
              </option>
            ))}
          </Select>
        </FormField>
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
        <Toggle
          label="Printed on preprinted letterhead"
          checked={page.isPreprintedLetterhead}
          onChange={(checked) =>
            onPageConfig({ isPreprintedLetterhead: checked })
          }
          hint="Leaves the header area empty so your own stationery shows through."
        />
      </Group>

      <Group title="Typography">
        <FormField label="English font">
          <Select
            value={page.fontFamilyEn}
            onChange={(event) =>
              onPageConfig({
                fontFamilyEn: event.target.value as PageConfig["fontFamilyEn"],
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
            value={page.fontFamilyAr}
            onChange={(event) =>
              onPageConfig({
                fontFamilyAr: event.target.value as PageConfig["fontFamilyAr"],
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

      <Group title="Watermark">
        <Toggle
          label="Show watermark"
          checked={watermark.enabled}
          onChange={(checked) => setWatermark({ enabled: checked })}
          hint="Prints faintly behind the content on every page."
        />
        {watermark.enabled && (
          <Revealed>
            <FormField label="Watermark text">
              <Input
                type="text"
                value={watermark.text ?? ""}
                maxLength={WATERMARK_TEXT_LIMIT}
                placeholder="DRAFT"
                onChange={(event) =>
                  setWatermark({ text: event.target.value }, "watermark-text")
                }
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
