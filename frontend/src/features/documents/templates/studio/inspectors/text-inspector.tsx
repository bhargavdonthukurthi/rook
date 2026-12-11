import { Plus } from "lucide-react";
import {
  Button,
  ColorField,
  FormField,
  RichTextEditor,
  Select,
} from "../../../../../design-system";
import { sanitizeHtml } from "../../canvas/atomic-blocks";
import { NumberField } from "../number-field";
import { DEFAULT_CALLOUT_BG, DEFAULT_CALLOUT_BORDER } from "../../page-settings";
import { sectionOfBlock } from "../../section-order";
import { Revealed, Toggle } from "../../template-controls";
import {
  knownVariablesForTemplate,
  type TemplateVariable,
} from "../../variables";
import { VariableField } from "../../variable-field";
import type {
  CalloutBoxBlock,
  DocumentTitleBlock,
  KeyValueGridBlock,
  PartyCardBlock,
  RichTextSectionBlock,
  TemplateLayoutSchema,
  TextBlock,
  TitleDateFormat,
  TitleLayoutStyle,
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

const TEXT_LEVELS: { value: NonNullable<TextBlock["level"]>; label: string }[] = [
  { value: "h1", label: "Heading 1" },
  { value: "h2", label: "Heading 2" },
  { value: "h3", label: "Heading 3" },
  { value: "paragraph", label: "Paragraph" },
];

const PARTY_TYPES: { value: PartyCardBlock["partyType"]; label: string }[] = [
  { value: "client", label: "Client" },
  { value: "contractor", label: "Contractor" },
  { value: "vendor", label: "Vendor" },
  { value: "custom", label: "Custom" },
];

const TITLE_LAYOUT_OPTIONS: { value: TitleLayoutStyle; label: string }[] = [
  { value: "left_title_badge_right", label: "Title left, reference right" },
  { value: "center_title_ref_left_date_right", label: "Reference left, title centred, date right" },
  { value: "center_title_only", label: "Title centred" },
  { value: "left_title_only", label: "Title left" },
];

const DATE_FORMAT_OPTIONS: { value: TitleDateFormat; label: string }[] = [
  { value: "iso", label: "2026-11-24" },
  { value: "long", label: "November 24, 2026" },
];

const QUICK_FACT_PRESETS = [
  { label: "Project", value: "{{project.name}}" },
  { label: "Subject", value: "{{project.subject}}" },
  { label: "Issue date", value: "{{doc.issue_date}}" },
  { label: "Due date", value: "{{doc.due_date}}" },
  { label: "Contract #", value: "{{doc.contract_ref}}" },
] as const;

export function TitleInspector({
  block,
  set,
  variables,
}: {
  block: DocumentTitleBlock;
  set: Patch<DocumentTitleBlock>;
  variables: readonly TemplateVariable[];
}) {
  const layout = block.layoutStyle ?? "left_title_badge_right";
  const underlined = block.underline ?? layout === "center_title_ref_left_date_right";
  return (
    <>
      <VariableField label="Title" value={block.title} variables={variables} onChange={(title) => set({ title })} />
      <VariableField
        label="Subtitle"
        value={block.subtitle ?? ""}
        variables={variables}
        onChange={(subtitle) => set({ subtitle })}
      />
      <Toggle
        label="Show reference badge"
        checked={block.showReferenceBadge !== false}
        onChange={(showReferenceBadge) => set({ showReferenceBadge })}
      />
      {block.showReferenceBadge !== false && (
        <Revealed>
          <TextField label="Reference label" value={block.referenceLabel ?? ""} onChange={(referenceLabel) => set({ referenceLabel })} />
        </Revealed>
      )}
      <Toggle label="Show date" checked={block.showDate === true} onChange={(showDate) => set({ showDate })} />
      {block.showDate === true && (
        <Revealed>
          <TextField label="Date label" value={block.dateLabel ?? ""} onChange={(dateLabel) => set({ dateLabel })} />
          <ChoiceSelect
            label="Date format"
            value={block.dateFormat ?? "iso"}
            options={DATE_FORMAT_OPTIONS}
            hint="How the date prints, for example 2026-11-24 or November 24, 2026."
            onChange={(dateFormat) => set({ dateFormat })}
          />
        </Revealed>
      )}
      <AdvancedSection title="Title layout & display">
        <ChoiceSelect
          label="Title layout"
          value={layout}
          options={TITLE_LAYOUT_OPTIONS}
          hint="Where the title, reference and date sit in the line at the top of the first page. Both left layouts print the title with the reference beside it, unless the page style is classic."
          onChange={(layoutStyle) => set({ layoutStyle })}
        />
        <Toggle
          label="Underline"
          checked={underlined}
          onChange={(underline) => set({ underline })}
          hint="A short rule under the centred title. It also applies to the left title on the classic page style."
        />
        <Toggle
          label="First page only"
          checked={block.firstPageOnly === true}
          onChange={(firstPageOnly) => set({ firstPageOnly: firstPageOnly || undefined })}
          hint="Omit repeating the title header on continuation pages (Page 2+)."
        />
      </AdvancedSection>
    </>
  );
}

export function PartyInspector({
  block,
  set,
  variables,
}: {
  block: PartyCardBlock;
  set: Patch<PartyCardBlock>;
  variables: readonly TemplateVariable[];
}) {
  return (
    <>
      <VariableField label="Title" value={block.title ?? ""} variables={variables} onChange={(title) => set({ title })} />
      <FormField label="Party type">
        <Select
          value={block.partyType}
          onChange={(event) => set({ partyType: event.target.value as PartyCardBlock["partyType"] })}
        >
          {PARTY_TYPES.map((p) => (
            <option key={p.value} value={p.value}>
              {p.label}
            </option>
          ))}
        </Select>
      </FormField>
      <VariableField
        label="Custom party name"
        value={block.customPartyName ?? ""}
        variables={variables}
        onChange={(customPartyName) => set({ customPartyName })}
      />
      <Group title="Visible fields">
        <Toggle label="Show address" checked={block.showAddress !== false} onChange={(showAddress) => set({ showAddress })} />
        <Toggle label="Show email" checked={block.showEmail !== false} onChange={(showEmail) => set({ showEmail })} />
        <Toggle label="Show phone" checked={block.showPhone !== false} onChange={(showPhone) => set({ showPhone })} />
        <Toggle label="Show TRN" checked={block.showTrn !== false} onChange={(showTrn) => set({ showTrn })} />
        {block.partyType === "client" && (
          <Toggle label="Show client tax number" checked={block.showTaxId !== false} onChange={(showTaxId) => set({ showTaxId })} />
        )}
      </Group>
    </>
  );
}

export function KeyValueInspector({
  block,
  set,
  variables,
}: {
  block: KeyValueGridBlock;
  set: Patch<KeyValueGridBlock>;
  variables: readonly TemplateVariable[];
}) {
  const pairs = block.pairs;
  const update = (i: number, patch: Partial<KeyValueGridBlock["pairs"][number]>) =>
    set({ pairs: pairs.map((p, idx) => (idx === i ? { ...p, ...patch } : p)) });
  return (
    <>
      <Group title="Quick add common field">
        <div className="flex flex-wrap gap-1.5">
          {QUICK_FACT_PRESETS.map((preset) => (
            <Button
              key={preset.value}
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                set({ pairs: [...pairs, { label: preset.label, value: preset.value }] })
              }
            >
              <Plus className="h-3 w-3" aria-hidden="true" />
              {preset.label}
            </Button>
          ))}
        </div>
      </Group>
      {pairs.map((pair, i) => (
        <Group key={i} title={`Pair ${i + 1}`}>
          <TextField label={`Label ${i + 1}`} value={pair.label} onChange={(label) => update(i, { label })} />
          <VariableField label={`Value ${i + 1}`} value={pair.value} variables={variables} onChange={(value) => update(i, { value })} />
          <RowTools
            noun={`pair ${i + 1}`}
            index={i}
            count={pairs.length}
            onMove={(to) => set({ pairs: move(pairs, i, to) })}
            onRemove={() => set({ pairs: pairs.filter((_, idx) => idx !== i) })}
          />
        </Group>
      ))}
      <Button variant="secondary" onClick={() => set({ pairs: [...pairs, { label: "Label", value: "" }] })}>
        <Plus aria-hidden="true" />
        Add pair
      </Button>
    </>
  );
}

export function RichTextInspector({
  block,
  set,
  schema,
  variables,
}: {
  block: RichTextSectionBlock;
  set: Patch<RichTextSectionBlock>;
  schema: TemplateLayoutSchema;
  variables: readonly TemplateVariable[];
}) {
  return (
    <>
      <VariableField label="Section title" value={block.title ?? ""} variables={variables} onChange={(title) => set({ title })} />
      {(sectionOfBlock(block) === "notes" || sectionOfBlock(block) === "terms") && (
        <ChoiceSelect
          label="List style"
          value={block.listStyle ?? "plain"}
          options={LIST_STYLE_OPTIONS}
          hint="Bullets print each line of the document's own notes or terms with a bullet, when this section has no text of its own."
          onChange={(listStyle) => set({ listStyle })}
        />
      )}
      <div className="form-field">
        <p className="field-label">Content</p>
        {/* One editor per block, so undo never reaches into another block's text. */}
        <RichTextEditor
          key={block.id}
          ariaLabel="Content"
          value={block.contentHtml}
          onChange={(contentHtml) => set({ contentHtml })}
          variables={variables}
          knownVariables={knownVariablesForTemplate(schema)}
          minHeight="10rem"
        />
        <p className="field-hint">
          Use the buttons for bold, lists and alignment. Insert variable adds a field that is filled in when the document is made.
        </p>
      </div>
      <AdvancedSection title="Rendered HTML preview">
        <div
          className="rich-text-container"
          data-testid="rich-text-preview"
          dangerouslySetInnerHTML={{ __html: sanitizeHtml(block.contentHtml) }}
        />
      </AdvancedSection>
    </>
  );
}

export function CalloutBoxInspector({
  block,
  set,
  schema,
  variables,
}: {
  block: CalloutBoxBlock;
  set: Patch<CalloutBoxBlock>;
  schema: TemplateLayoutSchema;
  variables: readonly TemplateVariable[];
}) {
  return (
    <>
      <VariableField
        label="Title"
        value={block.title ?? ""}
        variables={variables}
        onChange={(title) => set({ title: title || undefined })}
      />
      <div className="form-field">
        <p className="field-label">Content</p>
        <RichTextEditor
          key={block.id}
          ariaLabel="Callout content"
          value={block.contentHtml}
          onChange={(contentHtml) => set({ contentHtml })}
          variables={variables}
          knownVariables={knownVariablesForTemplate(schema)}
          minHeight="8rem"
        />
      </div>
      <AdvancedSection title="Box colours & padding">
        <ColorField
          label="Border colour"
          value={block.borderColor ?? DEFAULT_CALLOUT_BORDER}
          onChange={(borderColor) => set({ borderColor })}
        />
        <ColorField
          label="Background fill"
          value={block.backgroundColor ?? DEFAULT_CALLOUT_BG}
          onChange={(backgroundColor) => set({ backgroundColor })}
        />
        <NumberField
          label="Border thickness"
          unit="pt"
          min={0}
          max={6}
          step={0.5}
          value={block.borderWidthPt ?? 1}
          onChange={(borderWidthPt) => set({ borderWidthPt })}
        />
        <NumberField
          label="Inner padding"
          unit="pt"
          min={2}
          max={36}
          value={block.paddingPt ?? 10}
          onChange={(paddingPt) => set({ paddingPt })}
        />
        <Toggle
          label="Keep box on one page"
          checked={block.keepTogether !== false}
          onChange={(keepTogether) => set({ keepTogether })}
        />
      </AdvancedSection>
    </>
  );
}

export function FreeTextInspector({
  block,
  set,
  variables,
}: {
  block: TextBlock;
  set: Patch<TextBlock>;
  variables: readonly TemplateVariable[];
}) {
  const level = block.level ?? "paragraph";
  const heading = level !== "paragraph";
  return (
    <>
      <VariableField
        label="Text"
        multiline
        rows={4}
        value={block.text}
        variables={variables}
        onChange={(text) => set({ text })}
      />
      <FormField label="Style">
        <Select
          value={level}
          onChange={(event) => set({ level: event.target.value as TextBlock["level"] })}
        >
          {TEXT_LEVELS.map((l) => (
            <option key={l.value} value={l.value}>
              {l.label}
            </option>
          ))}
        </Select>
      </FormField>
      <AdvancedSection title="Alignment, colour & emphasis">
        <AlignSelect value={block.align} onChange={(align) => set({ align })} />
        <ColorSelect value={block.color} onChange={(color) => set({ color })} />
        <Toggle
          label="Bold"
          checked={heading ? block.bold !== false : !!block.bold}
          onChange={(bold) => set({ bold })}
        />
        <Toggle
          label="Italic"
          checked={!!block.italic}
          onChange={(italic) => set({ italic })}
          hint="Shown on the canvas; the PDF prints upright text."
        />
      </AdvancedSection>
    </>
  );
}
