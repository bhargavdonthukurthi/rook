import { useState } from "react";
import { AlignCenter, AlignLeft, AlignRight, Bold, Italic } from "lucide-react";
import { Button, ButtonGroup, FormField, Select } from "../../../design-system";
import { normalizeHex } from "../../../domain/color";
import {
  columnStyleOf,
  styleAt,
  withColumnStyle,
  withStyle,
  type CellScope,
} from "./cell-style-maps";
import { NumberField } from "./studio/number-field";
import { HexField } from "./text-style-section";
import {
  CELL_FILL_PALETTE,
  CELL_STYLE_ALIGNS,
  CELL_STYLE_LIMITS,
  CELL_STYLE_VALIGNS,
  TEXT_STYLE_PALETTE,
  type CellStyle,
  type CellStyleAlign,
  type CellStyleVAlign,
  type CustomTableBlock,
  type DynamicTableBlock,
} from "./types/template-schema";

/**
 * The "Cell formatting" group of a table block's inspector: pick where the formatting goes (the whole table, one column,
 * one row or one cell), then set a fill, bold, italic, text colour, alignment, vertical alignment and a merge across
 * columns. Every control writes only its own key of that scope's style and clearing a control removes the key; "Reset"
 * removes the scope's whole style, so a table nobody formatted keeps none of the keys. The PDF honours them as written in
 * docs/document-engine-spec.md (A4).
 */

type PaletteChoice = "default" | "custom" | string;

const FILL_LABELS: Record<keyof typeof CELL_FILL_PALETTE, string> = {
  grey: "Light grey",
  blue: "Light blue",
  green: "Light green",
  amber: "Light amber",
  red: "Light red",
};
const INK_LABELS: Record<keyof typeof TEXT_STYLE_PALETTE | "accent", string> = {
  muted: "Muted",
  success: "Green",
  warning: "Amber",
  danger: "Red",
  accent: "Brand accent",
};
const ALIGN_LABELS: Record<CellStyleAlign, { label: string; icon: typeof AlignLeft }> = {
  left: { label: "Align left", icon: AlignLeft },
  center: { label: "Align centre", icon: AlignCenter },
  right: { label: "Align right", icon: AlignRight },
};
const VALIGN_LABELS: Record<CellStyleVAlign, string> = {
  top: "Top",
  middle: "Middle",
  bottom: "Bottom",
};

/** The palette name a colour amounts to (`default` when none, `custom` when it is in no palette). */
function choiceOf(
  color: string | undefined,
  palette: Record<string, string>,
): PaletteChoice {
  if (!color) return "default";
  const hex = normalizeHex(color);
  for (const [name, value] of Object.entries(palette)) if (hex === value) return name;
  return "custom";
}

function PaletteSelect({
  label,
  none,
  value,
  palette,
  names,
  onChange,
}: {
  label: string;
  none: string;
  value: string | undefined;
  palette: Record<string, string>;
  names: Record<string, string>;
  onChange: (next: string | undefined) => void;
}) {
  const choice = choiceOf(value, palette);
  return (
    <FormField label={label}>
      <Select
        value={choice}
        onChange={(event) => {
          const next = event.target.value;
          if (next === "default") onChange(undefined);
          else if (next !== "custom") onChange(palette[next]);
        }}
      >
        <option value="default">{none}</option>
        {Object.keys(palette).map((name) => (
          <option key={name} value={name}>
            {names[name]}
          </option>
        ))}
        {choice === "custom" && <option value="custom">Custom (hex code below)</option>}
      </Select>
    </FormField>
  );
}

interface ControlsProps {
  style: CellStyle | undefined;
  onChange: (next: CellStyle | undefined) => void;
  /** The design's brand accent (`#RRGGBB`), offered as a text colour. */
  accent?: string;
  /** Vertical alignment applies to a row of a table, not to a column of data rows. */
  vertical: boolean;
  /** Offers the merge across columns, up to this many (1 or less hides it). */
  mergeMax: number;
}

function CellStyleControls({ style: value, onChange, accent, vertical, mergeMax }: ControlsProps) {
  const style = value ?? {};
  const accentHex = accent ? (normalizeHex(accent) ?? undefined) : undefined;
  const inkPalette: Record<string, string> = {
    ...TEXT_STYLE_PALETTE,
    ...(accentHex ? { accent: accentHex } : {}),
  };
  const put = <K extends keyof CellStyle>(key: K, next: CellStyle[K] | undefined) => {
    const rest: CellStyle = { ...style };
    delete rest[key];
    onChange(next === undefined ? rest : { ...rest, [key]: next });
  };
  return (
    <>
      <PaletteSelect
        label="Fill colour"
        none="No fill"
        value={style.fill}
        palette={CELL_FILL_PALETTE}
        names={FILL_LABELS}
        onChange={(next) => put("fill", next)}
      />
      <HexField label="Fill hex colour" value={style.fill} onChange={(next) => put("fill", next)} />
      <ButtonGroup label="Text emphasis">
        <Button
          variant="secondary"
          aria-label="Bold cell text"
          aria-pressed={style.bold === true}
          onClick={() => put("bold", style.bold ? undefined : true)}
        >
          <Bold aria-hidden="true" />
        </Button>
        <Button
          variant="secondary"
          aria-label="Italic cell text"
          aria-pressed={style.italic === true}
          onClick={() => put("italic", style.italic ? undefined : true)}
        >
          <Italic aria-hidden="true" />
        </Button>
      </ButtonGroup>
      <PaletteSelect
        label="Cell text colour"
        none="Default"
        value={style.color}
        palette={inkPalette}
        names={INK_LABELS}
        onChange={(next) => put("color", next)}
      />
      <HexField label="Cell text hex colour" value={style.color} onChange={(next) => put("color", next)} />
      <ButtonGroup label="Cell text alignment">
        <Button
          variant="secondary"
          aria-label="Default alignment"
          aria-pressed={style.align === undefined}
          onClick={() => put("align", undefined)}
        >
          Auto
        </Button>
        {CELL_STYLE_ALIGNS.map((align) => {
          const { label, icon: Icon } = ALIGN_LABELS[align];
          return (
            <Button
              key={align}
              variant="secondary"
              aria-label={label}
              aria-pressed={style.align === align}
              onClick={() => put("align", style.align === align ? undefined : align)}
            >
              <Icon aria-hidden="true" />
            </Button>
          );
        })}
      </ButtonGroup>
      {vertical && (
        <FormField
          label="Vertical alignment"
          hint="Where the text sits when the row is taller than it."
        >
          <Select
            value={style.valign ?? ""}
            onChange={(event) =>
              put("valign", (event.target.value || undefined) as CellStyleVAlign | undefined)
            }
          >
            <option value="">Default (middle)</option>
            {CELL_STYLE_VALIGNS.map((valign) => (
              <option key={valign} value={valign}>
                {VALIGN_LABELS[valign]}
              </option>
            ))}
          </Select>
        </FormField>
      )}
      {mergeMax > 1 && (
        <NumberField
          label="Merge across columns"
          min={CELL_STYLE_LIMITS.colSpan.min}
          max={Math.min(CELL_STYLE_LIMITS.colSpan.max, mergeMax)}
          value={Math.min(style.colSpan ?? 1, mergeMax)}
          hint="Joins this cell with the ones to its right; their text is hidden. 1 is no merge."
          onChange={(next) => put("colSpan", next > 1 ? next : undefined)}
        />
      )}
    </>
  );
}

/** "Column 2: Details": the number tells columns with the same heading apart. */
const columnName = (label: string, index: number) =>
  label.trim() ? `Column ${index + 1}: ${label.trim()}` : `Column ${index + 1}`;

const SCOPES: { value: CellScope["kind"]; label: string }[] = [
  { value: "table", label: "Whole table" },
  { value: "column", label: "One column" },
  { value: "row", label: "One row" },
  { value: "cell", label: "One cell" },
];
const SCOPE_HINTS: Record<CellScope["kind"], string> = {
  table: "Applies to every cell of the table body.",
  column: "Applies to every cell of one column.",
  row: "Applies to every cell of one row.",
  cell: "Applies to one cell. It wins over its row, column and the whole table.",
};

/** Cell formatting of a `custom_table`: choose the scope, then the look. */
export function CellFormattingSection({
  block,
  set,
  accent,
}: {
  block: CustomTableBlock;
  set: (patch: Partial<CustomTableBlock>) => void;
  accent?: string;
}) {
  const [kind, setKind] = useState<CellScope["kind"]>("table");
  const [columnPick, setColumnPick] = useState<string>("");
  const [rowPick, setRowPick] = useState<string>("");
  // A column or row that was removed falls back to the first one that is left.
  const columnId = block.columns.some((c) => c.id === columnPick) ? columnPick : (block.columns[0]?.id ?? "");
  const rowId = block.rows.some((r) => r.id === rowPick) ? rowPick : (block.rows[0]?.id ?? "");
  const needsRow = (kind === "row" || kind === "cell") && rowId === "";
  const scope: CellScope | null = needsRow
    ? null
    : kind === "table"
      ? { kind }
      : kind === "column"
        ? { kind, columnId }
        : kind === "row"
          ? { kind, rowId }
          : { kind, rowId, columnId };
  const style = scope ? styleAt(block, scope) : undefined;
  const columnIndex = block.columns.findIndex((c) => c.id === columnId);
  return (
    <div className="tpl-inspector-item" role="group" aria-label="Cell formatting">
      <p className="tpl-tab-subhead">Cell formatting</p>
      <p className="field-hint">
        Colours, bold and alignment for the body of the table; the heading row has its own style. A cell beats its row, a row
        beats its column, a column beats the whole table.
      </p>
      <FormField label="Format" hint={SCOPE_HINTS[kind]}>
        <Select value={kind} onChange={(event) => setKind(event.target.value as CellScope["kind"])}>
          {SCOPES.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
      </FormField>
      {(kind === "column" || kind === "cell") && (
        <FormField label="Column to format">
          <Select value={columnId} onChange={(event) => setColumnPick(event.target.value)}>
            {block.columns.map((column, i) => (
              <option key={column.id} value={column.id}>
                {columnName(column.label, i)}
              </option>
            ))}
          </Select>
        </FormField>
      )}
      {(kind === "row" || kind === "cell") && (
        <FormField label="Row to format">
          <Select value={rowId} onChange={(event) => setRowPick(event.target.value)} disabled={block.rows.length === 0}>
            {block.rows.map((row, i) => (
              <option key={row.id} value={row.id}>
                {`Row ${i + 1}`}
              </option>
            ))}
          </Select>
        </FormField>
      )}
      {scope ? (
        <>
          <CellStyleControls
            style={style}
            accent={accent}
            vertical
            mergeMax={kind === "cell" ? block.columns.length - Math.max(columnIndex, 0) : 0}
            onChange={(next) => set(withStyle(block, scope, next))}
          />
          <Button
            variant="secondary"
            aria-label="Reset formatting for this selection"
            disabled={style === undefined}
            onClick={() => set(withStyle(block, scope, undefined))}
          >
            Reset to default
          </Button>
        </>
      ) : (
        <p className="field-hint">Add a row first.</p>
      )}
    </div>
  );
}

/** Column formatting of a `dynamic_table`: its rows are data, so a style belongs to a column only. */
export function ColumnFormattingSection({
  block,
  set,
  accent,
}: {
  block: DynamicTableBlock;
  set: (patch: Partial<DynamicTableBlock>) => void;
  accent?: string;
}) {
  const [pick, setPick] = useState<string>("");
  const columnId = block.columns.some((c) => c.id === pick) ? pick : (block.columns[0]?.id ?? "");
  if (!columnId) return null;
  const style = columnStyleOf(block, columnId);
  return (
    <div className="tpl-inspector-item" role="group" aria-label="Column formatting">
      <p className="tpl-tab-subhead">Column formatting</p>
      <p className="field-hint">
        Colours, bold and alignment for every row of one column. The heading row has its own style. A column hidden from the
        table prints nothing.
      </p>
      <FormField label="Column to format">
        <Select value={columnId} onChange={(event) => setPick(event.target.value)}>
          {block.columns.map((column, i) => (
            <option key={column.id} value={column.id}>
              {columnName(column.header?.trim() || column.label, i)}
            </option>
          ))}
        </Select>
      </FormField>
      <CellStyleControls
        style={style}
        accent={accent}
        vertical={false}
        mergeMax={0}
        onChange={(next) => set(withColumnStyle(block, columnId, next))}
      />
      <Button
        variant="secondary"
        aria-label="Reset formatting for this column"
        disabled={style === undefined}
        onClick={() => set(withColumnStyle(block, columnId, undefined))}
      >
        Reset to default
      </Button>
    </div>
  );
}
