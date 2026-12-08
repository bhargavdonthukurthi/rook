import { useContext, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import {
  Button,
  ColorField,
  Dialog,
  DialogClose,
  FormField,
  IconButton,
  Input,
  RichTextEditor,
  Select,
} from "../../../design-system";
import { useOptionalWorkspaceCapabilities } from "../../../app/capabilities";
import { WorkspaceContext } from "../../../app/workspace-context";
import type { Organization } from "../../../api/contracts";
import { sanitizeHtml } from "./canvas/atomic-blocks";
import { TableColumnManager } from "./dnd/table-column-manager";
import {
  DENSITY_OPTIONS,
  GRID_STYLE_OPTIONS,
  HEADER_STYLE_OPTIONS,
} from "./template-labels";
import {
  HEADER_FIELD_SOURCES,
  resolveHeader,
  seedHeaderSlots,
  type HeaderElement,
  type HeaderSlotKey,
} from "./header-model";
import { sectionOfBlock } from "./section-order";
import { NumberField } from "./studio/number-field";
import {
  DEFAULT_CALLOUT_BG,
  DEFAULT_CALLOUT_BORDER,
  DEFAULT_CLASSIC_GRID_COLOR,
  marginLabelMm,
  resolveMarginsMm,
} from "./page-settings";
import { BlockTextStyles, TextStyleSection } from "./text-style-section";
import {
  Revealed,
  SettingsLink,
  Toggle,
  type SettingsSection,
} from "./template-controls";
import { VariableField } from "./variable-field";
import {
  knownVariablesForTemplate,
  variablesForTemplateStudio,
  type TemplateVariable,
} from "./variables";
import {
  BLOCK_COLORS,
  CUSTOM_TABLE_FILL_MODES,
  DEFAULT_BANK_INTRO,
  HEADER_ALIGNS,
  HEADER_COLORS,
  HEADER_LOGO_POSITIONS,
  HEADER_OFFSET_MAX_MM,
  HEADER_SIZE_NAMES,
  HEADER_SLOT_KINDS,
  IMAGE_BLOCK_SOURCES,
  ROSTER_ROW_NUMBER_FORMATS,
  ROSTER_WORKER_COLUMN_KEYS,
  type BankDetailsBlock,
  type BankDetailsStyle,
  type BlockColor,
  type CalloutBoxBlock,
  type ListStyle,
  type CompanyHeaderBlock,
  type CustomTableBlock,
  type CustomTableColumn,
  type CustomTableFillMode,
  type CustomTableRow,
  type DividerBlock,
  type DocumentTitleBlock,
  type DynamicTableBlock,
  type HeaderSlotEntry,
  type HeaderSlotKind,
  type HeaderSlots,
  type ImageBlock,
  type KeyValueGridBlock,
  type PartyCardBlock,
  type PaymentTermsBlock,
  type RichTextSectionBlock,
  type RosterRowNumberFormat,
  type RosterTableBlock,
  type RosterTableColumn,
  type RosterWorkerColumnKey,
  type SignatureColumn,
  type SignatureMatrixBlock,
  type SpacerBlock,
  type PageBreakBlock,
  PAGE_BREAK_ROOM_MAX_MM,
  type PageConfig,
  type TaxDisplay,
  type TemplateBlock,
  type TemplateLayoutSchema,
  type TextBlock,
  type TotalsAlign,
  type TitleDateFormat,
  type TitleLayoutStyle,
  type HeaderStyleLook,
  type WaterfallItem,
  type WaterfallItemKind,
  type WaterfallTotalsBlock,
} from "./types/template-schema";

export function findBlock(
  schema: TemplateLayoutSchema | undefined,
  id: string | null | undefined,
): TemplateBlock | undefined {
  if (!schema || !id) return undefined;
  for (const row of schema.rows)
    for (const col of row.columns) if (col.block.id === id) return col.block;
  return undefined;
}

/** Returns the schema with the block `id` merged with `patch`. */
export function patchBlock(
  schema: TemplateLayoutSchema,
  id: string,
  patch: Partial<TemplateBlock>,
): TemplateLayoutSchema {
  return {
    ...schema,
    rows: schema.rows.map((row) => ({
      ...row,
      columns: row.columns.map((col) =>
        col.block.id === id
          ? { ...col, block: { ...col.block, ...patch } as TemplateBlock }
          : col,
      ),
    })),
  };
}

const BLOCK_LABELS: Record<TemplateBlock["type"], string> = {
  company_header: "Company header",
  document_title: "Document title",
  party_card: "Party card",
  key_value_grid: "Key-value grid",
  rich_text_section: "Rich text section",
  callout_box: "Callout box",
  dynamic_table: "Table",
  custom_table: "Custom table",
  roster_table: "Worker roster table",
  waterfall_totals: "Totals",
  signature_matrix: "Signatures",
  bank_details: "Bank details",
  payment_terms: "Payment terms",
  text: "Text",
  image: "Image",
  divider: "Divider",
  spacer: "Spacer",
  page_break: "Page break",
};

const TEXT_LEVELS: { value: NonNullable<TextBlock["level"]>; label: string }[] = [
  { value: "h1", label: "Heading 1" },
  { value: "h2", label: "Heading 2" },
  { value: "h3", label: "Heading 3" },
  { value: "paragraph", label: "Paragraph" },
];

const ALIGNMENTS: { value: "left" | "center" | "right"; label: string }[] = [
  { value: "left", label: "Left" },
  { value: "center", label: "Center" },
  { value: "right", label: "Right" },
];

const COLOR_LABELS: Record<BlockColor, string> = {
  default: "Default",
  muted: "Muted",
  accent: "Brand accent",
  success: "Green",
  warning: "Amber",
  danger: "Red",
};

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

const PARTY_TYPES: { value: PartyCardBlock["partyType"]; label: string }[] = [
  { value: "client", label: "Client" },
  { value: "contractor", label: "Contractor" },
  { value: "vendor", label: "Vendor" },
  { value: "custom", label: "Custom" },
];

function TextField({
  label,
  value,
  onChange,
  max,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
  max?: number;
}) {
  return (
    <FormField label={label}>
      <Input
        type="text"
        value={value}
        maxLength={max}
        onChange={(event) => onChange(event.target.value)}
      />
    </FormField>
  );
}

function move<T>(list: T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  if (item !== undefined) next.splice(to, 0, item);
  return next;
}

/** Up, down and remove buttons for one row of an editable list. */
function RowTools({
  noun,
  index,
  count,
  onMove,
  onRemove,
  canRemove = true,
}: {
  noun: string;
  index: number;
  count: number;
  onMove: (to: number) => void;
  onRemove: () => void;
  canRemove?: boolean;
}) {
  return (
    <div className="tpl-row-tools">
      <IconButton
        label={`Move ${noun} up`}
        disabled={index === 0}
        onClick={() => onMove(index - 1)}
      >
        <ArrowUp size={14} aria-hidden="true" />
      </IconButton>
      <IconButton
        label={`Move ${noun} down`}
        disabled={index === count - 1}
        onClick={() => onMove(index + 1)}
      >
        <ArrowDown size={14} aria-hidden="true" />
      </IconButton>
      <IconButton
        label={`Remove ${noun}`}
        disabled={!canRemove}
        onClick={onRemove}
      >
        <Trash2 size={14} aria-hidden="true" />
      </IconButton>
    </div>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="tpl-inspector-item">
      <p className="tpl-tab-subhead">{title}</p>
      {children}
    </div>
  );
}

/* ----------------------------------------------------------------- blocks */

type Patch<B> = (patch: Partial<B>) => void;

/**
 * The title layout, underline and date format are offered on every page style. The first page prints the title strip
 * (reference, title, date) for the two centred layouts on the standard page and for every layout on the classic page;
 * on the standard page the two left layouts keep the single title line with the reference beside it.
 */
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

function TitleInspector({
  block,
  set,
  variables,
}: {
  block: DocumentTitleBlock;
  set: Patch<DocumentTitleBlock>;
  variables: readonly TemplateVariable[];
}) {
  const layout = block.layoutStyle ?? "left_title_badge_right";
  // The three-part layout underlines the title unless told not to; every other layout only when asked.
  const underlined =
    layout === "center_title_ref_left_date_right"
      ? block.underline !== false
      : block.underline === true;
  return (
    <>
      <VariableField label="Title" value={block.title} variables={variables} onChange={(title) => set({ title })} />
      <VariableField
        label="Subtitle"
        value={block.subtitle ?? ""}
        variables={variables}
        onChange={(subtitle) => set({ subtitle: subtitle || undefined })}
      />
      <TextField
        label="Reference label"
        value={block.referenceLabel ?? ""}
        onChange={(referenceLabel) => set({ referenceLabel })}
      />
      <Toggle
        label="Show reference badge"
        checked={block.showReferenceBadge !== false}
        onChange={(showReferenceBadge) => set({ showReferenceBadge })}
      />
      <Toggle
        label="Show date"
        // The PDF and the canvas print a date only for `showDate: true`: a block with no flag prints none.
        checked={block.showDate === true}
        onChange={(showDate) => set({ showDate })}
      />
      {block.showDate === true && (
        <Revealed>
          <TextField
            label="Date label"
            value={block.dateLabel ?? ""}
            onChange={(dateLabel) => set({ dateLabel })}
          />
          <ChoiceSelect
            label="Date format"
            value={block.dateFormat ?? "iso"}
            options={DATE_FORMAT_OPTIONS}
            hint="How the date prints, for example 2026-11-24 or November 24, 2026."
            onChange={(dateFormat) => set({ dateFormat })}
          />
        </Revealed>
      )}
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
    </>
  );
}

function PartyInspector({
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
      <Toggle label="Show address" checked={block.showAddress !== false} onChange={(showAddress) => set({ showAddress })} />
      <Toggle label="Show email" checked={block.showEmail !== false} onChange={(showEmail) => set({ showEmail })} />
      <Toggle label="Show phone" checked={block.showPhone !== false} onChange={(showPhone) => set({ showPhone })} />
      <Toggle label="Show TRN" checked={block.showTrn !== false} onChange={(showTrn) => set({ showTrn })} />
      {block.partyType === "client" && (
        <Toggle label="Show client tax number" checked={block.showTaxId !== false} onChange={(showTaxId) => set({ showTaxId })} />
      )}
    </>
  );
}

function KeyValueInspector({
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

function RichTextInspector({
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
      <p className="tpl-tab-subhead">Preview</p>
      <div
        className="rich-text-container"
        data-testid="rich-text-preview"
        dangerouslySetInnerHTML={{ __html: sanitizeHtml(block.contentHtml) }}
      />
    </>
  );
}

function CalloutBoxInspector({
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
    </>
  );
}

const BANNER_SHADE_OPTIONS: { value: NonNullable<DynamicTableBlock["bannerFill"]>; label: string }[] = [
  { value: "grey100", label: "Light" },
  { value: "grey200", label: "Medium" },
];

/** What the totals block can print as: the two original looks, or the classic ruled box (`totalsStyle: "ruled"`). */
type TotalsLook = "boxed" | "clean_ruled" | "ruled";
const TOTALS_LOOK_OPTIONS: { value: TotalsLook; label: string }[] = [
  { value: "boxed", label: "Boxed" },
  // Prints the lines as plain, unboxed rows (no rules): the name says what the PDF does. The ruled look is "Ruled (classic)".
  { value: "clean_ruled", label: "Plain rows" },
  { value: "ruled", label: "Ruled (classic)" },
];

function TableInspector({ block, set }: { block: DynamicTableBlock; set: Patch<DynamicTableBlock> }) {
  return (
    <>
      <FormField label="Row density">
        <Select value={block.density} onChange={(e) => set({ density: e.target.value as DynamicTableBlock["density"] })}>
          {DENSITY_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </Select>
      </FormField>
      <FormField label="Grid style">
        <Select value={block.gridStyle} onChange={(e) => set({ gridStyle: e.target.value as DynamicTableBlock["gridStyle"] })}>
          {GRID_STYLE_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </Select>
      </FormField>
      <FormField
        label="Header style"
        hint={HEADER_STYLE_OPTIONS.find((o) => o.value === block.headerStyle)?.hint}
      >
        <Select value={block.headerStyle} onChange={(e) => set({ headerStyle: e.target.value as DynamicTableBlock["headerStyle"] })}>
          {HEADER_STYLE_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </Select>
      </FormField>
      <Toggle label="Show subtotal" checked={block.showSubtotal === true} onChange={(showSubtotal) => set({ showSubtotal })} />
      <Toggle
        label="Bold banner rows"
        checked={block.bannerRows === true}
        onChange={(bannerRows) => set({ bannerRows })}
        hint="A row whose first cell spans the whole table prints bold on a grey band."
      />
      {block.bannerRows === true && (
        <Revealed>
          <ChoiceSelect
            label="Banner shade"
            value={block.bannerFill ?? "grey100"}
            options={BANNER_SHADE_OPTIONS}
            onChange={(bannerFill) => set({ bannerFill })}
          />
        </Revealed>
      )}
      <Toggle
        label="Subtotal after each table"
        checked={block.showSubtotals === true}
        onChange={(showSubtotals) => set({ showSubtotals })}
        hint="With several tables, every table but the last ends with a Subtotal row."
      />
      <Toggle
        label="Hide subtotal & total from table"
        checked={
          block.showSubtotal !== true &&
          block.showSubtotals !== true &&
          !block.columns.some(
            (c) =>
              c.visible &&
              (/^(amount|total|certified_current_amount)$/i.test(c.key) ||
                Boolean(c.formula)),
          )
        }
        onChange={(hide) =>
          set({
            showSubtotal: !hide,
            ...(hide ? { showSubtotals: false } : {}),
            columns: block.columns.map((c) =>
              /^(amount|total|certified_current_amount)$/i.test(c.key) ||
              Boolean(c.formula)
                ? { ...c, visible: !hide }
                : c,
            ),
          })
        }
        hint="Hides the subtotal row(s) and total column on this table so you can show them in a custom table."
      />
      <TableColumnManager block={block} onChange={set} />
    </>
  );
}

const CUSTOM_TABLE_FILL_LABELS: Record<CustomTableFillMode, string> = {
  static: "Fixed rows in template",
  per_document: "Fill rows per document",
};

const ROSTER_COLUMN_KEY_LABELS: Record<RosterWorkerColumnKey, string> = {
  row_number: "Row number (S/N)",
  name: "Worker name",
  designation: "Designation / role",
  department: "Department",
  document_id: "Passport / Emirates ID",
  eid_expiry: "ID / EID expiry",
  joining_date: "Joining date",
  nationality: "Nationality",
  company_code: "Company code / name",
  notes: "Notes",
};

const ROSTER_NUMBER_FORMAT_LABELS: Record<RosterRowNumberFormat, string> = {
  plain: "1, 2, 3",
  dot: "1., 2., 3.",
  padded: "01, 02, 03",
};

function RosterTableInspector({
  block,
  set,
  variables,
}: {
  block: RosterTableBlock;
  set: Patch<RosterTableBlock>;
  variables: readonly TemplateVariable[];
}) {
  const cols = block.columns;
  const updateCol = (i: number, patch: Partial<RosterTableColumn>) =>
    set({ columns: cols.map((c, idx) => (idx === i ? { ...c, ...patch } : c)) });
  const addCol = () => {
    const nextId = `w${Date.now().toString(36)}_${cols.length + 1}`;
    const newCol: RosterTableColumn = {
      id: nextId,
      key: "notes",
      label: "Notes",
      widthPct: 15,
      align: "left",
      visible: true,
    };
    set({ columns: [...cols, newCol] });
  };
  const removeCol = (i: number) => {
    if (cols.length <= 1) return;
    set({ columns: cols.filter((_, idx) => idx !== i) });
  };

  return (
    <>
      <VariableField
        label="Table title"
        value={block.title ?? ""}
        variables={variables}
        onChange={(title) => set({ title: title || undefined })}
      />
      <FormField label="Row density">
        <Select
          value={block.density ?? "compact"}
          onChange={(e) =>
            set({ density: e.target.value as RosterTableBlock["density"] })
          }
        >
          {DENSITY_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField label="Grid style">
        <Select
          value={block.gridStyle ?? "bordered"}
          onChange={(e) =>
            set({ gridStyle: e.target.value as RosterTableBlock["gridStyle"] })
          }
        >
          {GRID_STYLE_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </FormField>
      {block.gridStyle === "classic" && (
        <ColorField
          label="Grid line colour"
          value={block.gridColor ?? DEFAULT_CLASSIC_GRID_COLOR}
          onChange={(gridColor) => set({ gridColor })}
        />
      )}
      <FormField
        label="Header style"
        hint={
          HEADER_STYLE_OPTIONS.find((o) => o.value === block.headerStyle)?.hint
        }
      >
        <Select
          value={block.headerStyle ?? "subtle"}
          onChange={(e) =>
            set({
              headerStyle: e.target.value as RosterTableBlock["headerStyle"],
            })
          }
        >
          {HEADER_STYLE_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </FormField>
      <TextField
        label="Empty roster message"
        value={block.emptyMessage ?? ""}
        onChange={(emptyMessage) => set({ emptyMessage: emptyMessage || undefined })}
      />
      <Group title="Worker columns">
        {cols.map((col, i) => (
          <div key={col.id} className="tpl-col-row">
            <FormField label={`Column ${i + 1} field`}>
              <Select
                value={col.key}
                onChange={(e) =>
                  updateCol(i, {
                    key: e.target.value as RosterWorkerColumnKey,
                  })
                }
              >
                {ROSTER_WORKER_COLUMN_KEYS.map((k) => (
                  <option key={k} value={k}>
                    {ROSTER_COLUMN_KEY_LABELS[k]}
                  </option>
                ))}
              </Select>
            </FormField>
            <VariableField
              label={`Column ${i + 1} label`}
              value={col.label}
              variables={variables}
              onChange={(label) => updateCol(i, { label })}
            />
            <FormField label={`Column ${i + 1} align`}>
              <Select
                value={col.align}
                onChange={(e) =>
                  updateCol(i, {
                    align: e.target.value as RosterTableColumn["align"],
                  })
                }
              >
                {ALIGNMENTS.map((a) => (
                  <option key={a.value} value={a.value}>
                    {a.label}
                  </option>
                ))}
              </Select>
            </FormField>
            <NumberField
              label={`Column ${i + 1} width`}
              unit="%"
              min={5}
              max={100}
              value={col.widthPct}
              onChange={(widthPct) => updateCol(i, { widthPct })}
            />
            {col.key === "row_number" && (
              <FormField label={`Column ${i + 1} numbering`}>
                <Select
                  value={col.numberFormat ?? "plain"}
                  onChange={(e) =>
                    updateCol(i, {
                      numberFormat: e.target.value as RosterRowNumberFormat,
                    })
                  }
                >
                  {ROSTER_ROW_NUMBER_FORMATS.map((fmt) => (
                    <option key={fmt} value={fmt}>
                      {ROSTER_NUMBER_FORMAT_LABELS[fmt]}
                    </option>
                  ))}
                </Select>
              </FormField>
            )}
            <Toggle
              label={`Show column ${i + 1}`}
              checked={col.visible !== false}
              onChange={(visible) => updateCol(i, { visible })}
            />
            <Toggle
              label={`Uppercase column ${i + 1}`}
              checked={col.uppercase === true}
              onChange={(uppercase) => updateCol(i, { uppercase })}
            />
            <RowTools
              noun={`column ${i + 1}`}
              index={i}
              count={cols.length}
              canRemove={cols.length > 1}
              onMove={(to) => set({ columns: move(cols, i, to) })}
              onRemove={() => removeCol(i)}
            />
          </div>
        ))}
        <Button variant="outline" size="sm" onClick={addCol}>
          <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Add column
        </Button>
      </Group>
    </>
  );
}

function CustomTableInspector({
  block,
  set,
}: {
  block: CustomTableBlock;
  set: Patch<CustomTableBlock>;
}) {
  const [rowsOpen, setRowsOpen] = useState(false);
  const cols = block.columns;
  const rows = block.rows;

  const updateCol = (i: number, patch: Partial<CustomTableColumn>) =>
    set({ columns: cols.map((c, idx) => (idx === i ? { ...c, ...patch } : c)) });

  const addCol = () => {
    const nextId = `c${Date.now().toString(36)}_${cols.length + 1}`;
    const newCol: CustomTableColumn = {
      id: nextId,
      label: `Column ${cols.length + 1}`,
      widthPct: 20,
      align: "left",
    };
    set({
      columns: [...cols, newCol],
      rows: rows.map((r) => ({ ...r, cells: { ...r.cells, [nextId]: "" } })),
    });
  };

  const removeCol = (colId: string) => {
    if (cols.length <= 1) return;
    const prunedRows = rows.map((r) => {
      const nextCells = { ...r.cells };
      delete nextCells[colId];
      return { ...r, cells: nextCells };
    });
    set({
      columns: cols.filter((c) => c.id !== colId),
      rows: prunedRows,
      amountColumnId:
        block.amountColumnId === colId ? undefined : block.amountColumnId,
    });
  };

  const updateRowCell = (rowIndex: number, colId: string, value: string) => {
    set({
      rows: rows.map((r, idx) =>
        idx === rowIndex ? { ...r, cells: { ...r.cells, [colId]: value } } : r,
      ),
    });
  };

  const addRow = () => {
    const emptyCells: Record<string, string> = {};
    for (const col of cols) emptyCells[col.id] = "";
    const nextRow: CustomTableRow = {
      id: `r${Date.now().toString(36)}_${rows.length + 1}`,
      cells: emptyCells,
    };
    set({ rows: [...rows, nextRow] });
  };

  return (
    <>
      <TextField
        label="Table title"
        value={block.title ?? ""}
        onChange={(title) => set({ title })}
      />
      <FormField
        label="Row source"
        hint="Per-document tables prompt the composer to fill rows when issuing a document."
      >
        <Select
          value={block.fillMode ?? "static"}
          onChange={(e) =>
            set({ fillMode: e.target.value as CustomTableFillMode })
          }
        >
          {CUSTOM_TABLE_FILL_MODES.map((mode) => (
            <option key={mode} value={mode}>
              {CUSTOM_TABLE_FILL_LABELS[mode]}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField label="Density">
        <Select
          value={block.density ?? "standard"}
          onChange={(e) =>
            set({ density: e.target.value as CustomTableBlock["density"] })
          }
        >
          {DENSITY_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField label="Grid style">
        <Select
          value={block.gridStyle ?? "bordered"}
          onChange={(e) =>
            set({ gridStyle: e.target.value as CustomTableBlock["gridStyle"] })
          }
        >
          {GRID_STYLE_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField label="Header style">
        <Select
          value={block.headerStyle ?? "solid"}
          onChange={(e) =>
            set({
              headerStyle: e.target.value as CustomTableBlock["headerStyle"],
            })
          }
        >
          {HEADER_STYLE_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </FormField>

      <Group title="Subtotal">
        <Toggle
          label="Show table subtotal"
          checked={block.showSubtotal === true}
          onChange={(showSubtotal) => set({ showSubtotal })}
        />
        {block.showSubtotal && (
          <>
            <FormField label="Amount column">
              <Select
                value={block.amountColumnId ?? ""}
                onChange={(e) =>
                  set({ amountColumnId: e.target.value || undefined })
                }
              >
                <option value="">Select column…</option>
                {cols.map((col) => (
                  <option key={col.id} value={col.id}>
                    {col.label}
                  </option>
                ))}
              </Select>
            </FormField>
            <TextField
              label="Subtotal label"
              value={block.subtotalLabel ?? "Subtotal"}
              onChange={(subtotalLabel) => set({ subtotalLabel })}
            />
            <TextField
              label="Currency"
              value={block.currency ?? "AED"}
              onChange={(currency) => set({ currency })}
            />
          </>
        )}
      </Group>

      <Group title="Columns">
        {cols.map((col, i) => (
          <div key={col.id} className="tpl-col-row">
            <TextField
              label={`Column ${i + 1} label`}
              value={col.label}
              onChange={(label) => updateCol(i, { label })}
            />
            <FormField label={`Column ${i + 1} align`}>
              <Select
                value={col.align}
                onChange={(e) =>
                  updateCol(i, {
                    align: e.target.value as CustomTableColumn["align"],
                  })
                }
              >
                {ALIGNMENTS.map((a) => (
                  <option key={a.value} value={a.value}>
                    {a.label}
                  </option>
                ))}
              </Select>
            </FormField>
            <NumberField
              label={`Column ${i + 1} width`}
              unit="%"
              min={5}
              max={100}
              value={col.widthPct}
              onChange={(widthPct) => updateCol(i, { widthPct })}
            />
            <RowTools
              noun={`column ${i + 1}`}
              index={i}
              count={cols.length}
              canRemove={cols.length > 1}
              onMove={(to) => set({ columns: move(cols, i, to) })}
              onRemove={() => removeCol(col.id)}
            />
          </div>
        ))}
        <Button variant="outline" size="sm" onClick={addCol}>
          <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Add column
        </Button>
      </Group>

      <Button
        variant="outline"
        size="sm"
        onClick={() => setRowsOpen(true)}
        data-testid="edit-custom-table-rows"
      >
        Edit rows &amp; cells ({rows.length})
      </Button>

      <Dialog
        open={rowsOpen}
        onOpenChange={setRowsOpen}
        size="lg"
        title={block.title?.trim() ? `Edit "${block.title}"` : "Edit table rows"}
        description="Edit cell values or insert {{variables}}. Numeric values in the chosen amount column are summed into the subtotal."
        footer={
          <DialogClose>
            <Button variant="primary" size="sm">
              Done
            </Button>
          </DialogClose>
        }
      >
        <div className="space-y-3 overflow-x-auto">
          <div
            className="grid gap-2 border-b border-border pb-2 text-xs font-medium text-muted-foreground"
            style={{
              gridTemplateColumns: `repeat(${cols.length}, minmax(140px, 1fr)) 96px`,
            }}
          >
            {cols.map((col) => (
              <div key={col.id} className="px-1">
                {col.label}
              </div>
            ))}
            <div className="px-1 text-right">Actions</div>
          </div>
          {rows.map((row, rIdx) => (
            <div
              key={row.id}
              className="grid items-start gap-2 border-b border-border pb-2"
              style={{
                gridTemplateColumns: `repeat(${cols.length}, minmax(140px, 1fr)) 96px`,
              }}
            >
              {cols.map((col) => (
                <div key={col.id}>
                  <VariableField
                    label={`${col.label} row ${rIdx + 1}`}
                    value={row.cells[col.id] ?? ""}
                    onChange={(val) => updateRowCell(rIdx, col.id, val)}
                  />
                </div>
              ))}
              <div className="flex items-center justify-end gap-1 pt-5">
                <IconButton
                  label={`Move row ${rIdx + 1} up`}
                  size="sm"
                  disabled={rIdx === 0}
                  onClick={() => set({ rows: move(rows, rIdx, rIdx - 1) })}
                >
                  <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                </IconButton>
                <IconButton
                  label={`Move row ${rIdx + 1} down`}
                  size="sm"
                  disabled={rIdx === rows.length - 1}
                  onClick={() => set({ rows: move(rows, rIdx, rIdx + 1) })}
                >
                  <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                </IconButton>
                <IconButton
                  label={`Remove row ${rIdx + 1}`}
                  size="sm"
                  onClick={() =>
                    set({ rows: rows.filter((_, idx) => idx !== rIdx) })
                  }
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </IconButton>
              </div>
            </div>
          ))}
          <Button variant="outline" size="sm" onClick={addRow}>
            <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Add row
          </Button>
        </div>
      </Dialog>
    </>
  );
}

const STANDARD_WATERFALL_SECTIONS: ReadonlyArray<{
  kind: WaterfallItemKind;
  matchKinds: readonly WaterfallItemKind[];
  defaultLabel: string;
}> = [
  { kind: "subtotal", matchKinds: ["subtotal"], defaultLabel: "Subtotal" },
  { kind: "discount", matchKinds: ["discount"], defaultLabel: "Discount" },
  { kind: "tax", matchKinds: ["tax", "vat"], defaultLabel: "Tax" },
  { kind: "shipping", matchKinds: ["shipping"], defaultLabel: "Shipping Charges" },
  { kind: "adjustment", matchKinds: ["adjustment"], defaultLabel: "Adjustment" },
  { kind: "round_off", matchKinds: ["round_off"], defaultLabel: "Round Off" },
  { kind: "gross_total", matchKinds: ["gross_total"], defaultLabel: "Gross Total" },
  { kind: "retention", matchKinds: ["retention"], defaultLabel: "Retention" },
  { kind: "balance_due", matchKinds: ["balance_due", "grand_total"], defaultLabel: "Balance Due" },
];

function WaterfallInspector({ block, set }: { block: WaterfallTotalsBlock; set: Patch<WaterfallTotalsBlock> }) {
  const items = block.items;
  const update = (i: number, patch: Partial<WaterfallItem>) =>
    set({ items: items.map((it, idx) => (idx === i ? { ...it, ...patch } : it)) });

  const toggleSection = (section: (typeof STANDARD_WATERFALL_SECTIONS)[number], enabled: boolean) => {
    const hasMatch = items.some((it) => section.matchKinds.includes(it.kind));
    if (hasMatch) {
      set({
        items: items.map((it) =>
          section.matchKinds.includes(it.kind) ? { ...it, visible: enabled } : it,
        ),
      });
      return;
    }
    if (!enabled) return;
    const sectionOrder = STANDARD_WATERFALL_SECTIONS.findIndex((s) => s.kind === section.kind);
    const insertAt = items.findIndex((it) => {
      const idx = STANDARD_WATERFALL_SECTIONS.findIndex((s) => s.matchKinds.includes(it.kind));
      return idx > sectionOrder;
    });
    const nextItem: WaterfallItem = {
      id: section.kind,
      label: section.defaultLabel,
      kind: section.kind,
      visible: true,
    };
    const next = [...items];
    if (insertAt === -1) next.push(nextItem);
    else next.splice(insertAt, 0, nextItem);
    set({ items: next });
  };

  const visibleEntries = items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => item.visible);

  return (
    <>
      <ChoiceSelect
        label="Totals style"
        value={block.totalsStyle === "ruled" ? "ruled" : (block.layoutStyle ?? "boxed")}
        options={TOTALS_LOOK_OPTIONS}
        hint={
          block.totalsStyle === "ruled"
            ? "A box at the right edge: plain grey lines, the final line bold between two black rules."
            : undefined
        }
        onChange={(look) =>
          set(
            look === "ruled"
              ? { totalsStyle: "ruled" }
              : { layoutStyle: look, totalsStyle: undefined },
          )
        }
      />
      {block.totalsStyle !== "ruled" && (
        <FormField label="Totals alignment">
          <Select
            value={block.totalsAlign ?? "right_compact"}
            onChange={(e) => set({ totalsAlign: e.target.value as TotalsAlign })}
          >
            <option value="right_compact">Right compact (summary card)</option>
            <option value="full_width">Full width</option>
          </Select>
        </FormField>
      )}
      <Toggle label="Show amount in words" checked={block.showAmountInWords === true} onChange={(showAmountInWords) => set({ showAmountInWords })} />
      <FormField label="Tax display">
        <Select value={block.taxDisplay ?? "single"} onChange={(e) => set({ taxDisplay: e.target.value as TaxDisplay })}>
          <option value="single">One line</option>
          <option value="cgst_sgst">CGST and SGST</option>
        </Select>
      </FormField>
      <Group title="Totals sections">
        {STANDARD_WATERFALL_SECTIONS.map((section) => {
          const checked = items.some((it) => section.matchKinds.includes(it.kind) && it.visible);
          return (
            <Toggle
              key={section.kind}
              label={section.defaultLabel}
              checked={checked}
              onChange={(on) => toggleSection(section, on)}
            />
          );
        })}
        <p className="text-xs text-muted-foreground">
          Only selected sections appear. Optional document lines (Discount, Tax, Shipping, Adjustment, Round Off, Retention) are hidden on PDFs when zero.
        </p>
      </Group>
      {visibleEntries.map(({ item, index: i }, visiblePos) => (
        <Group key={item.id} title={item.label || `Line ${visiblePos + 1}`}>
          <TextField label={`Line ${visiblePos + 1} label`} value={item.label} onChange={(label) => update(i, { label })} />
          {item.percent !== undefined && (
            <NumberField
              label={`Line ${visiblePos + 1} percent`}
              min={0}
              max={100}
              step={0.5}
              value={item.percent}
              onChange={(percent) => update(i, { percent })}
            />
          )}
          {item.kind === "custom" && (
            <NumberField
              label={`Line ${visiblePos + 1} amount`}
              min={-1_000_000}
              max={1_000_000}
              step={0.01}
              value={item.customValue ?? 0}
              onChange={(customValue) => update(i, { customValue })}
            />
          )}
          <Toggle label={`Show ${item.label || `line ${visiblePos + 1}`}`} checked={item.visible} onChange={(visible) => update(i, { visible })} />
          <RowTools
            noun={`line ${visiblePos + 1}`}
            index={i}
            count={items.length}
            onMove={(to) => set({ items: move(items, i, to) })}
            onRemove={() => set({ items: items.filter((_, idx) => idx !== i) })}
          />
        </Group>
      ))}
      <Button
        variant="secondary"
        onClick={() =>
          set({
            items: [
              ...items,
              {
                id: `custom_${items.length + 1}`,
                label: "Custom Charge",
                kind: "custom",
                visible: true,
                customValue: 0,
              },
            ],
          })
        }
      >
        <Plus aria-hidden="true" />
        Add custom line
      </Button>
    </>
  );
}

function SignatureInspector({ block, set }: { block: SignatureMatrixBlock; set: Patch<SignatureMatrixBlock> }) {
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

const BANK_STYLE_OPTIONS: { value: BankDetailsStyle; label: string }[] = [
  { value: "plain", label: "Plain lines" },
  { value: "box", label: "Framed box" },
];

const LIST_STYLE_OPTIONS: { value: ListStyle; label: string }[] = [
  { value: "plain", label: "Plain lines" },
  { value: "bullets", label: "Bullets" },
];

function BankInspector({ block, set }: { block: BankDetailsBlock; set: Patch<BankDetailsBlock> }) {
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
      <TextField label="Account name" value={block.accountName} onChange={(accountName) => set({ accountName })} />
      <TextField label="Account number" value={block.accountNumber} onChange={(accountNumber) => set({ accountNumber })} />
      <TextField label="IBAN" value={block.iban} onChange={(iban) => set({ iban })} />
      <TextField label="Bank name" value={block.bankName} onChange={(bankName) => set({ bankName })} />
      <TextField label="Branch" value={block.branch ?? ""} onChange={(branch) => set({ branch })} />
      <TextField label="SWIFT code" value={block.swiftCode ?? ""} onChange={(swiftCode) => set({ swiftCode })} />
    </>
  );
}

function TermsInspector({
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

type Align = "left" | "center" | "right";

function ColorSelect({
  value,
  onChange,
}: {
  value: BlockColor | undefined;
  onChange: (next: BlockColor) => void;
}) {
  return (
    <FormField label="Colour">
      <Select
        value={value ?? "default"}
        onChange={(event) => onChange(event.target.value as BlockColor)}
      >
        {BLOCK_COLORS.map((c) => (
          <option key={c} value={c}>
            {COLOR_LABELS[c]}
          </option>
        ))}
      </Select>
    </FormField>
  );
}

function AlignSelect({
  value,
  onChange,
}: {
  value: Align | undefined;
  onChange: (next: Align) => void;
}) {
  return (
    <FormField label="Alignment">
      <Select
        value={value ?? "left"}
        onChange={(event) => onChange(event.target.value as Align)}
      >
        {ALIGNMENTS.map((a) => (
          <option key={a.value} value={a.value}>
            {a.label}
          </option>
        ))}
      </Select>
    </FormField>
  );
}

function FreeTextInspector({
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
    </>
  );
}

function ImageInspector({ block, set }: { block: ImageBlock; set: Patch<ImageBlock> }) {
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

function DividerInspector({ block, set }: { block: DividerBlock; set: Patch<DividerBlock> }) {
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

function SpacerInspector({ block, set }: { block: SpacerBlock; set: Patch<SpacerBlock> }) {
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

/** A page break has one setting: the room below which it breaks (0 always breaks). */
function PageBreakInspector({ block, set }: { block: PageBreakBlock; set: Patch<PageBreakBlock> }) {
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

/** A labelled dropdown over a short list of choices. */
function ChoiceSelect<T extends string>({
  label,
  value,
  options,
  onChange,
  hint,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (next: T) => void;
  hint?: string;
}) {
  return (
    <FormField label={label} hint={hint}>
      <Select value={value} onChange={(event) => onChange(event.target.value as T)}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </Select>
    </FormField>
  );
}

/** The settings page that holds each header element's company detail. */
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

const organizationText = (organization: Organization | undefined, field: string): string => {
  const value = (organization as Record<string, unknown> | undefined)?.[field];
  return typeof value === "string" ? value.trim() : "";
};

/**
 * Where each header element comes from: the organization's own field, its current value (or "Not set" with a link to
 * the page that holds it), and whether this header prints it. The header is built by `resolveHeader`, the function the
 * PDF uses, so "printed" here is what the PDF prints.
 */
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

function HeaderInspector({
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
  /** The page style is classic: the header look applies (the standard page ignores it). */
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
      <>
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
                    ...(pageConfig.marginsMm ?? {
                      top: 15,
                      right: 15,
                      bottom: 15,
                      left: 15,
                    }),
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
                    ...(pageConfig.marginsMm ?? {
                      top: 15,
                      right: 15,
                      bottom: 15,
                      left: 15,
                    }),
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
      </>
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
    </>
  );
}

/**
 * Edits the one selected canvas block. Every control writes a field the block's schema already has; nothing is
 * selected, nothing is shown but a hint.
 */
export function BlockInspector({
  schema,
  selectedBlockId,
  organization,
  onChange,
}: {
  schema: TemplateLayoutSchema | undefined;
  selectedBlockId: string | null | undefined;
  /** The organization the company details come from (shown under "Where this comes from"). */
  organization?: Organization;
  onChange: (next: TemplateLayoutSchema) => void;
}) {
  const workspace = useContext(WorkspaceContext);
  const block = findBlock(schema, selectedBlockId);
  if (!schema || !block)
    return (
      <p className="field-hint" data-testid="inspector-empty">
        Select a block on the canvas to edit it here.
      </p>
    );
  const capabilityContext = workspace
    ? {
        modules: workspace.modules,
        organization: workspace.organization,
        role: workspace.role,
      }
    : undefined;
  const studioVariables = variablesForTemplateStudio(schema, capabilityContext);
  const set = (patch: Partial<TemplateBlock>) => onChange(patchBlock(schema, block.id, patch));
  const classic = schema.pageConfig.chrome === "classic";
  let body: ReactNode;
  switch (block.type) {
    case "document_title":
      body = <TitleInspector block={block} set={set} variables={studioVariables} />;
      break;
    case "party_card":
      body = <PartyInspector block={block} set={set} variables={studioVariables} />;
      break;
    case "key_value_grid":
      body = <KeyValueInspector block={block} set={set} variables={studioVariables} />;
      break;
    case "rich_text_section":
      body = <RichTextInspector block={block} set={set} schema={schema} variables={studioVariables} />;
      break;
    case "callout_box":
      body = <CalloutBoxInspector block={block} set={set} schema={schema} variables={studioVariables} />;
      break;
    case "dynamic_table":
      body = <TableInspector block={block} set={set} />;
      break;
    case "custom_table":
      body = <CustomTableInspector block={block} set={set} />;
      break;
    case "roster_table":
      body = <RosterTableInspector block={block} set={set} variables={studioVariables} />;
      break;
    case "waterfall_totals":
      body = <WaterfallInspector block={block} set={set} />;
      break;
    case "signature_matrix":
      body = <SignatureInspector block={block} set={set} />;
      break;
    case "bank_details":
      body = <BankInspector block={block} set={set} />;
      break;
    case "payment_terms":
      body = <TermsInspector block={block} set={set} variables={studioVariables} />;
      break;
    case "text":
      body = <FreeTextInspector block={block} set={set} variables={studioVariables} />;
      break;
    case "image":
      body = <ImageInspector block={block} set={set} />;
      break;
    case "divider":
      body = <DividerInspector block={block} set={set} />;
      break;
    case "spacer":
      body = <SpacerInspector block={block} set={set} />;
      break;
    case "page_break":
      body = <PageBreakInspector block={block} set={set} />;
      break;
    case "company_header":
      body = (
        <HeaderInspector
          block={block}
          brand={schema.brandConfig}
          pageConfig={schema.pageConfig}
          organization={organization}
          set={set}
          onPageConfig={(patch) =>
            onChange({
              ...schema,
              pageConfig: { ...schema.pageConfig, ...patch },
            })
          }
          classic={classic}
        />
      );
      break;
  }
  return (
    <div className="tpl-inspector">
      <p className="tpl-tab-subhead">{BLOCK_LABELS[block.type]}</p>
      {body}
      <BlockTextStyles block={block} accent={schema.brandConfig.accentColor} set={set} />
    </div>
  );
}
