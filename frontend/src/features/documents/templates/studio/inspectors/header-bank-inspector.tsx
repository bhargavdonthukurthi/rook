import { Plus } from "lucide-react";
import { Button, FormField, Select } from "../../../../../design-system";
import { useOptionalWorkspaceCapabilities } from "../../../../../app/capabilities";
import type { Organization } from "../../../../../api/contracts";
import { NumberField } from "../number-field";
import {
  HEADER_FIELD_SOURCES,
  resolveHeader,
  seedHeaderSlots,
  type HeaderElement,
  type HeaderSlotKey,
} from "../../header-model";
import { marginLabelMm, resolveMarginsMm } from "../../page-settings";
import {
  Revealed,
  SettingsLink,
  Toggle,
  type SettingsSection,
} from "../../template-controls";
import { TextStyleSection } from "../../text-style-section";
import type { TemplateVariable } from "../../variables";
import { VariableField } from "../../variable-field";
import {
  DEFAULT_BANK_INTRO,
  HEADER_ALIGNS,
  HEADER_COLORS,
  HEADER_LOGO_POSITIONS,
  HEADER_OFFSET_MAX_MM,
  HEADER_SIZE_NAMES,
  HEADER_SLOT_KINDS,
  IMAGE_BLOCK_SOURCES,
  PAGE_BREAK_ROOM_MAX_MM,
  type BankDetailsBlock,
  type BankDetailsStyle,
  type CompanyHeaderBlock,
  type DividerBlock,
  type HeaderSlotEntry,
  type HeaderSlotKind,
  type HeaderSlots,
  type HeaderStyleLook,
  type ImageBlock,
  type PageBreakBlock,
  type PageConfig,
  type PaymentTermsBlock,
  type SignatureColumn,
  type SignatureMatrixBlock,
  type SpacerBlock,
  type TemplateLayoutSchema,
} from "../../types/template-schema";
import {
  AdvancedSection,
  AlignSelect,
  ChoiceSelect,
  ColorSelect,
  Group,
  LIST_STYLE_OPTIONS,
  RowTools,
  TextField,
  move,
  type Patch,
} from "./shared";

const BANK_STYLE_OPTIONS: { value: BankDetailsStyle; label: string }[] = [
  { value: "plain", label: "Lines" },
  { value: "box", label: "Framed box" },
];

const IMAGE_SOURCE_LABELS: Record<ImageBlock["source"], string> = {
  logo: "Company logo",
  letterhead: "Letterhead",
  stamp: "Company stamp",
  signature: "Signature",
};

const IMAGE_SIZES: { value: NonNullable<ImageBlock["size"]>; label: string }[] = [
  { value: "small", label: "Small" },
  { value: "medium", label: "Medium" },
  { value: "large", label: "Large" },
];

const HEADER_TOGGLES = [
  ["showLogo", "Show logo"],
  ["showArabicName", "Show Arabic name"],
  ["showTagline", "Show tagline"],
  ["showContactDetails", "Show contact details"],
  ["showTrn", "Show TRN"],
  ["showCrn", "Show CRN"],
] as const;

const HEADER_ALIGN_OPTIONS: { value: (typeof HEADER_ALIGNS)[number]; label: string }[] = [
  { value: "left", label: "Left" },
  { value: "center", label: "Centre" },
  { value: "right", label: "Right" },
];

const HEADER_SIZE_OPTIONS: { value: (typeof HEADER_SIZE_NAMES)[number]; label: string }[] = [
  { value: "small", label: "Small" },
  { value: "medium", label: "Medium" },
  { value: "large", label: "Large" },
];

const HEADER_COLOR_OPTIONS: { value: (typeof HEADER_COLORS)[number]; label: string }[] = [
  { value: "accent", label: "Brand colour" },
  { value: "dark", label: "Dark" },
  { value: "muted", label: "Grey" },
];

const HEADER_LOGO_OPTIONS: { value: (typeof HEADER_LOGO_POSITIONS)[number]; label: string }[] = [
  { value: "above", label: "Above the name" },
  { value: "left", label: "Left of the name" },
  { value: "right", label: "Right of the name" },
];

const HEADER_ELEMENT_SECTION: Record<HeaderElement, SettingsSection> = {
  logo: "branding",
  name: "profile",
  arabicName: "branding",
  tagline: "profile",
  address: "profile",
  email: "profile",
  phone: "profile",
  taxId: "profile",
  registrationNumber: "profile",
};

const SLOT_KIND_LABELS: Record<HeaderSlotKind, string> = {
  logo: "Logo",
  name: "Company name",
  arabic_name: "Arabic name",
  tagline: "Tagline",
  contact: "Address, email & phone",
  trn: "Tax registration (TRN)",
  crn: "Company registration (CRN)",
  text: "Custom text",
};

const SLOT_TITLES: Record<HeaderSlotKey, string> = {
  start: "Start (Left)",
  middle: "Middle (Center)",
  end: "End (Right)",
};

const HEADER_LOOK_OPTIONS: { value: HeaderStyleLook; label: string }[] = [
  { value: "classic", label: "Classic (logo and name with a rule)" },
  { value: "standard", label: "Standard (stacked)" },
];

const organizationText = (organization: Organization | undefined, field: string): string => {
  const value = (organization as Record<string, unknown> | undefined)?.[field];
  return typeof value === "string" ? value.trim() : "";
};

export function BankInspector({
  block,
  set,
  organization,
}: {
  block: BankDetailsBlock;
  set: Patch<BankDetailsBlock>;
  organization?: Organization;
}) {
  const orgBank =
    typeof (organization as Record<string, unknown> | undefined)?.bank_details === "string"
      ? ((organization as Record<string, unknown>).bank_details as string).trim()
      : "";
  return (
    <>
      <TextField label="Title" value={block.title ?? ""} onChange={(title) => set({ title })} />
      <ChoiceSelect
        label="Bank details style"
        value={block.style ?? "plain"}
        options={BANK_STYLE_OPTIONS}
        hint="A framed box prints a sentence and the details in aligned rows inside a thin frame."
        onChange={(style) => set({ style })}
      />
      {block.style === "box" && (
        <Revealed>
          <TextField
            label="Sentence above the details"
            value={block.intro ?? DEFAULT_BANK_INTRO}
            onChange={(intro) => set({ intro })}
          />
        </Revealed>
      )}
      <Group title="Shared bank source">
        <p className="field-hint">
          Automatically pulls live from Organization Settings → Settlement account (unless overridden on an individual invoice).
        </p>
        {orgBank ? (
          <pre className="whitespace-pre-wrap text-xs bg-surface-subtle border border-border p-2 font-mono text-foreground">
            {orgBank}
          </pre>
        ) : (
          <p className="text-xs text-muted-foreground">
            No bank details configured in Organization Settings yet (preview shows sample bank data).
          </p>
        )}
        {organization && (
          <p className="field-hint">
            <SettingsLink orgId={organization.id} section="preferences" external>
              Edit shared bank details in Settings ↗
            </SettingsLink>
          </p>
        )}
      </Group>
    </>
  );
}

export function TermsInspector({
  block,
  set,
  variables,
}: {
  block: PaymentTermsBlock;
  set: Patch<PaymentTermsBlock>;
  variables: readonly TemplateVariable[];
}) {
  const terms = block.terms;
  return (
    <>
      <TextField label="Title" value={block.title ?? ""} onChange={(title) => set({ title })} />
      <ChoiceSelect
        label="List style"
        value={block.listStyle ?? "plain"}
        options={LIST_STYLE_OPTIONS}
        hint="Bullets print each line of the payment terms with a bullet."
        onChange={(listStyle) => set({ listStyle })}
      />
      {terms.map((term, i) => (
        <Group key={i} title={`Term ${i + 1}`}>
          <VariableField
            label={`Term ${i + 1}`}
            value={term}
            variables={variables}
            onChange={(next) => set({ terms: terms.map((t, idx) => (idx === i ? next : t)) })}
          />
          <RowTools
            noun={`term ${i + 1}`}
            index={i}
            count={terms.length}
            onMove={(to) => set({ terms: move(terms, i, to) })}
            onRemove={() => set({ terms: terms.filter((_, idx) => idx !== i) })}
          />
        </Group>
      ))}
      <Button variant="secondary" onClick={() => set({ terms: [...terms, ""] })}>
        <Plus aria-hidden="true" />
        Add term
      </Button>
    </>
  );
}

export function SignatureInspector({
  block,
  set,
}: {
  block: SignatureMatrixBlock;
  set: Patch<SignatureMatrixBlock>;
}) {
  const capabilities = useOptionalWorkspaceCapabilities();
  const cols = block.columns;
  const update = (i: number, patch: Partial<SignatureColumn>) =>
    set({ columns: cols.map((c, idx) => (idx === i ? { ...c, ...patch } : c)) });
  return (
    <>
      {cols.map((col, i) => (
        <Group key={i} title={`Column ${i + 1}`}>
          <TextField label={`Column ${i + 1} label`} value={col.label} onChange={(label) => update(i, { label })} />
          <TextField label={`Column ${i + 1} name`} value={col.name ?? ""} onChange={(name) => update(i, { name })} />
          <Toggle label={`Date line for column ${i + 1}`} checked={col.date !== false} onChange={(date) => update(i, { date })} />
          {(!capabilities || capabilities.sealStamping || col.stamp === true) && (
            <Toggle label={`Stamp box for column ${i + 1}`} checked={col.stamp === true} onChange={(stamp) => update(i, { stamp })} />
          )}
          <RowTools
            noun={`column ${i + 1}`}
            index={i}
            count={cols.length}
            canRemove={cols.length > 1}
            onMove={(to) => set({ columns: move(cols, i, to) })}
            onRemove={() => set({ columns: cols.filter((_, idx) => idx !== i) })}
          />
        </Group>
      ))}
      <Button variant="secondary" onClick={() => set({ columns: [...cols, { label: "Signature", name: "", date: true }] })}>
        <Plus aria-hidden="true" />
        Add column
      </Button>
    </>
  );
}

export function ImageInspector({ block, set }: { block: ImageBlock; set: Patch<ImageBlock> }) {
  const capabilities = useOptionalWorkspaceCapabilities();
  const sources = IMAGE_BLOCK_SOURCES.filter(
    (source) =>
      source !== "stamp" ||
      !capabilities ||
      capabilities.sealStamping ||
      block.source === "stamp",
  );
  return (
    <>
      <FormField label="Picture" hint="Pictures you set in Settings, Branding.">
        <Select
          value={block.source}
          onChange={(event) => set({ source: event.target.value as ImageBlock["source"] })}
        >
          {sources.map((source) => (
            <option key={source} value={source}>
              {IMAGE_SOURCE_LABELS[source]}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField label="Size">
        <Select
          value={block.size ?? "medium"}
          onChange={(event) => set({ size: event.target.value as ImageBlock["size"] })}
        >
          {IMAGE_SIZES.map((size) => (
            <option key={size.value} value={size.value}>
              {size.label}
            </option>
          ))}
        </Select>
      </FormField>
      <AlignSelect value={block.align} onChange={(align) => set({ align })} />
      <TextField
        label="Description"
        value={block.alt ?? ""}
        onChange={(alt) => set({ alt: alt || undefined })}
      />
    </>
  );
}

export function DividerInspector({ block, set }: { block: DividerBlock; set: Patch<DividerBlock> }) {
  return (
    <>
      <NumberField
        label="Thickness"
        unit="pt"
        value={block.thickness ?? 0.5}
        min={0.25}
        max={6}
        step={0.25}
        onChange={(thickness) => set({ thickness })}
      />
      <NumberField
        label="Space above and below"
        unit="mm"
        value={block.spacingMm ?? 3}
        min={0}
        max={30}
        onChange={(spacingMm) => set({ spacingMm })}
      />
      <ColorSelect value={block.color} onChange={(color) => set({ color })} />
    </>
  );
}

export function SpacerInspector({ block, set }: { block: SpacerBlock; set: Patch<SpacerBlock> }) {
  return (
    <NumberField
      label="Height"
      unit="mm"
      value={block.heightMm}
      min={1}
      max={100}
      onChange={(heightMm) => set({ heightMm })}
    />
  );
}

export function PageBreakInspector({ block, set }: { block: PageBreakBlock; set: Patch<PageBreakBlock> }) {
  return (
    <NumberField
      label="Only if less than"
      unit="mm"
      value={block.minRemainingMm ?? 0}
      min={0}
      max={PAGE_BREAK_ROOM_MAX_MM}
      hint="Leave at 0 to always start a new page. Otherwise the break happens only when less than this much room is left on the page."
      onChange={(next) => set({ minRemainingMm: next > 0 ? next : undefined })}
    />
  );
}

function HeaderSources({
  block,
  brand,
  organization,
}: {
  block: CompanyHeaderBlock;
  brand: TemplateLayoutSchema["brandConfig"];
  organization: Organization | undefined;
}) {
  const header = resolveHeader({ organization, settings: block.settings, brand });
  const contact = (element: "address" | "email" | "phone") =>
    header.contactLines.includes(organizationText(organization, HEADER_FIELD_SOURCES[element].field));
  const printed: Record<HeaderElement, boolean> = {
    logo: header.logoUrl !== null,
    name: header.name !== "",
    arabicName: header.arabicName !== "",
    tagline: header.tagline !== "",
    address: contact("address"),
    email: contact("email"),
    phone: contact("phone"),
    taxId: header.taxLine !== "",
    registrationNumber: header.regLine !== "",
  };
  const elements = Object.keys(HEADER_FIELD_SOURCES) as HeaderElement[];
  return (
    <section className="tpl-sources" aria-label="Where this comes from">
      <p className="tpl-tab-subhead">Where this comes from</p>
      <p className="field-hint">These come from your organization profile, not from this template.</p>
      <ul className="tpl-source-list">
        {elements.map((element) => {
          const source = HEADER_FIELD_SOURCES[element];
          const stored = organizationText(organization, source.field);
          const value = element === "logo" ? (stored ? "Uploaded" : "") : stored;
          return (
            <li key={element} data-element={element}>
              <span className="tpl-source-label">{source.label}: </span>
              {value ? (
                <>
                  <span className="tpl-source-value">{value}</span>
                  {!printed[element] && " (not printed: switched off above)"}
                </>
              ) : (
                <>
                  <span className="tpl-source-empty">Not set</span>
                  {organization && (
                    <>
                      {" "}
                      <SettingsLink orgId={organization.id} section={HEADER_ELEMENT_SECTION[element]}>
                        Add it in Settings
                      </SettingsLink>
                    </>
                  )}
                </>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function HeaderInspector({
  block,
  brand,
  pageConfig,
  organization,
  set,
  onPageConfig,
  classic,
}: {
  block: CompanyHeaderBlock;
  brand: TemplateLayoutSchema["brandConfig"];
  pageConfig: PageConfig;
  organization: Organization | undefined;
  set: Patch<CompanyHeaderBlock>;
  onPageConfig: (patch: Partial<PageConfig>) => void;
  classic: boolean;
}) {
  const brandFlags = brand as unknown as Record<string, boolean | undefined>;
  const settings = block.settings ?? {};
  const layoutMode = settings.layoutMode ?? "standard";
  const change = (patch: Partial<NonNullable<CompanyHeaderBlock["settings"]>>) =>
    set({ settings: { ...block.settings, ...patch } });

  const handledByLetterhead =
    pageConfig.isPreprintedLetterhead &&
    pageConfig.headerOnLetterhead !== "print";

  if (handledByLetterhead) {
    const resolvedMargins = resolveMarginsMm(pageConfig.marginsMm, classic);
    const hasLetterhead =
      typeof organization?.letterhead_url === "string" &&
      organization.letterhead_url.trim() !== "";
    return (
      <Group title="Letterhead header">
        <p className="field-hint">
          Your letterhead background provides the company header on exported PDFs.
        </p>
        {!hasLetterhead && organization && (
          <p className="field-hint">
            No letterhead uploaded yet —{" "}
            <SettingsLink orgId={organization.id} section="branding" external>
              upload one in Settings ↗
            </SettingsLink>
          </p>
        )}
        <div className="tpl-margin-grid">
          <NumberField
            label="Top safe margin"
            unit="mm"
            min={15}
            max={120}
            value={marginLabelMm(resolvedMargins.top)}
            onChange={(top) =>
              onPageConfig({
                marginsMm: {
                  ...(pageConfig.marginsMm ?? { top: 15, right: 15, bottom: 15, left: 15 }),
                  top,
                },
              })
            }
          />
          <NumberField
            label="Bottom safe margin"
            unit="mm"
            min={15}
            max={90}
            value={marginLabelMm(resolvedMargins.bottom)}
            onChange={(bottom) =>
              onPageConfig({
                marginsMm: {
                  ...(pageConfig.marginsMm ?? { top: 15, right: 15, bottom: 15, left: 15 }),
                  bottom,
                },
              })
            }
          />
        </div>
        <Toggle
          label="Print company details over letterhead"
          checked={false}
          onChange={(checked) =>
            onPageConfig({ headerOnLetterhead: checked ? "print" : "hide" })
          }
        />
        <Button
          variant="secondary"
          size="sm"
          onClick={() =>
            onPageConfig({
              isPreprintedLetterhead: false,
              headerOnLetterhead: undefined,
            })
          }
        >
          Turn off letterhead background
        </Button>
      </Group>
    );
  }

  const currentSlots: HeaderSlots = settings.slots ?? seedHeaderSlots(settings, brand);
  const setSlotList = (slotKey: HeaderSlotKey, entries: HeaderSlotEntry[]) =>
    change({ slots: { ...currentSlots, [slotKey]: entries } });

  return (
    <>
      <FormField label="Header layout">
        <Select
          value={layoutMode}
          onChange={(e) => {
            const nextMode = e.target.value as "standard" | "slots";
            if (nextMode === "slots" && !settings.slots) {
              change({
                layoutMode: nextMode,
                slots: seedHeaderSlots(settings, brand),
              });
            } else {
              change({ layoutMode: nextMode });
            }
          }}
        >
          <option value="standard">Standard</option>
          <option value="slots">3-Slot (Start / Middle / End)</option>
        </Select>
      </FormField>
      {layoutMode === "slots" ? (
        (["start", "middle", "end"] as const).map((slotKey) => {
          const entries = currentSlots[slotKey] ?? [];
          return (
            <Group key={slotKey} title={SLOT_TITLES[slotKey]}>
              {entries.length === 0 && (
                <p className="field-hint">Empty (collapses when unused)</p>
              )}
              {entries.map((entry, idx) => (
                <div key={`${slotKey}-${idx}`} className="tpl-slot-entry">
                  <FormField label={`Item ${idx + 1}`}>
                    <Select
                      value={entry.kind}
                      onChange={(e) => {
                        const kind = e.target.value as HeaderSlotKind;
                        setSlotList(
                          slotKey,
                          entries.map((it, j) =>
                            j === idx
                              ? { kind, text: kind === "text" ? it.text ?? "" : undefined }
                              : it,
                          ),
                        );
                      }}
                    >
                      {HEADER_SLOT_KINDS.map((k) => (
                        <option key={k} value={k}>
                          {SLOT_KIND_LABELS[k]}
                        </option>
                      ))}
                    </Select>
                  </FormField>
                  {entry.kind === "text" && (
                    <>
                      <TextField
                        label="Custom text"
                        value={entry.text ?? ""}
                        onChange={(text) =>
                          setSlotList(
                            slotKey,
                            entries.map((it, j) => (j === idx ? { ...it, text } : it)),
                          )
                        }
                      />
                      <TextStyleSection
                        scope={`${SLOT_TITLES[slotKey]} item ${idx + 1}`}
                        value={entry.textStyle}
                        accent={brand.accentColor}
                        onChange={(textStyle) =>
                          setSlotList(
                            slotKey,
                            entries.map((it, j) => (j === idx ? { ...it, textStyle } : it)),
                          )
                        }
                      />
                    </>
                  )}
                  <RowTools
                    noun={`${SLOT_TITLES[slotKey]} item ${idx + 1}`}
                    index={idx}
                    count={entries.length}
                    onMove={(to) => setSlotList(slotKey, move(entries, idx, to))}
                    onRemove={() =>
                      setSlotList(
                        slotKey,
                        entries.filter((_, j) => j !== idx),
                      )
                    }
                  />
                </div>
              ))}
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  setSlotList(slotKey, [...entries, { kind: "text", text: "" }])
                }
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Add to{" "}
                {slotKey}
              </Button>
            </Group>
          );
        })
      ) : (
        <>
          {HEADER_TOGGLES.map(([key, label]) => (
            <Toggle
              key={key}
              label={label}
              checked={block.settings?.[key] ?? brandFlags[key] ?? true}
              onChange={(checked) => change({ [key]: checked })}
            />
          ))}
          {classic && (
            <ChoiceSelect
              label="Header look"
              value={settings.headerStyle ?? "classic"}
              options={HEADER_LOOK_OPTIONS}
              hint="Classic prints the logo beside the company name with a rule under it, on every page."
              onChange={(headerStyle) => change({ headerStyle })}
            />
          )}
        </>
      )}
      <AdvancedSection title="Header sizing, alignment & sources">
        {layoutMode !== "slots" && (
          <>
            <ChoiceSelect
              label="Alignment"
              value={settings.align ?? "left"}
              options={HEADER_ALIGN_OPTIONS}
              onChange={(align) => change({ align })}
            />
            <ChoiceSelect
              label="Logo position"
              value={settings.logoPosition ?? "above"}
              options={HEADER_LOGO_OPTIONS}
              onChange={(logoPosition) => change({ logoPosition })}
            />
          </>
        )}
        <ChoiceSelect
          label="Company name size"
          value={settings.nameSize ?? "medium"}
          options={HEADER_SIZE_OPTIONS}
          onChange={(nameSize) => change({ nameSize })}
        />
        <ChoiceSelect
          label="Details size"
          value={settings.detailSize ?? "medium"}
          options={HEADER_SIZE_OPTIONS}
          onChange={(detailSize) => change({ detailSize })}
        />
        <ChoiceSelect
          label="Text colour"
          value={settings.color ?? "accent"}
          options={HEADER_COLOR_OPTIONS}
          onChange={(color) => change({ color })}
        />
        <ChoiceSelect
          label="Logo size"
          value={settings.logoSize ?? "medium"}
          options={HEADER_SIZE_OPTIONS}
          onChange={(logoSize) => change({ logoSize })}
        />
        <NumberField
          label="Space above the header"
          unit="mm"
          min={0}
          max={HEADER_OFFSET_MAX_MM}
          value={settings.offsetTopMm ?? 0}
          onChange={(offsetTopMm) => change({ offsetTopMm })}
        />
        <HeaderSources block={block} brand={brand} organization={organization} />
      </AdvancedSection>
    </>
  );
}
