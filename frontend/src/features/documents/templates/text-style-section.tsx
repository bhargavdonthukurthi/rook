import { useState } from "react";
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  Italic,
  Underline,
} from "lucide-react";
import {
  Button,
  ButtonGroup,
  FormField,
  Input,
  Select,
} from "../../../design-system";
import { normalizeHex } from "../../../domain/color";
import { rangeHint } from "./studio/number-field";
import { Toggle } from "./template-controls";
import {
  TEXT_STYLE_ALIGNS,
  TEXT_STYLE_COLOR_EXAMPLE,
  TEXT_STYLE_FONTS,
  TEXT_STYLE_LIMITS,
  TEXT_STYLE_PALETTE,
  type TemplateBlock,
  type TextStyle,
  type TextStyleAlign,
  type TextStyleFont,
} from "./types/template-schema";

/**
 * The "Text style" controls of a block: font, size, bold / italic / underline, colour, alignment, line height, spacing
 * and capitals. Every control writes only its own key of the block's `textStyle`; clearing a control removes that key and
 * "Reset to default" removes the whole style, so a block nobody styled keeps printing exactly as it always did. The PDF
 * is the source of truth: these are the settings the engine honours (see docs/document-engine-spec.md).
 */

const FONT_LABELS: Record<TextStyleFont, string> = {
  inter: "Inter (document font)",
  helvetica: "Helvetica",
  times: "Times (serif)",
  courier: "Courier (typewriter)",
};

const ALIGN_LABELS: Record<
  TextStyleAlign,
  { label: string; icon: typeof AlignLeft }
> = {
  left: { label: "Align left", icon: AlignLeft },
  center: { label: "Align centre", icon: AlignCenter },
  right: { label: "Align right", icon: AlignRight },
  justify: { label: "Justify", icon: AlignJustify },
};

/** The line heights offered (a multiple of the font size); a design may carry another, which then shows as it is. */
const LINE_HEIGHTS = [1, 1.15, 1.3, 1.5, 2];

type ColourChoice = "default" | "muted" | "accent" | "success" | "warning" | "danger" | "custom";
const COLOUR_LABELS: Record<ColourChoice, string> = {
  default: "Default",
  muted: "Muted",
  accent: "Brand accent",
  success: "Green",
  warning: "Amber",
  danger: "Red",
  custom: "Custom (hex code below)",
};

/** The palette choice a colour amounts to: none, a named colour (the brand accent included) or a custom one. */
function choiceOf(color: string | undefined, accent: string | undefined): ColourChoice {
  if (!color) return "default";
  const hex = normalizeHex(color);
  if (hex && accent && hex === accent) return "accent";
  for (const name of ["muted", "success", "warning", "danger"] as const)
    if (hex === TEXT_STYLE_PALETTE[name]) return name;
  return "custom";
}

/** Drops a key and returns the style, or undefined when nothing is left (the block then has no text style at all). */
function without(style: TextStyle, key: keyof TextStyle): TextStyle | undefined {
  const next: TextStyle = { ...style };
  delete next[key];
  return Object.keys(next).length ? next : undefined;
}

/** A number box that may be empty (the key is then absent): typing is held until it is a number inside the range. */
function OptionalNumber({
  label,
  value,
  onChange,
  min,
  max,
  unit,
  hint,
}: {
  label: string;
  value: number | undefined;
  onChange: (next: number | undefined) => void;
  min: number;
  max: number;
  unit?: string;
  hint?: string;
}) {
  const [draft, setDraft] = useState<{ text: string; base: number | undefined } | null>(null);
  const shown = draft && draft.base === value ? draft.text : value === undefined ? "" : String(value);
  const parse = (text: string) => Number(text.trim().replace(",", "."));
  const range = rangeHint(min, max, unit);
  return (
    <FormField label={label} hint={hint ? `${hint} ${range}.` : `${range}.`}>
      <Input
        type="text"
        inputMode="decimal"
        placeholder="Default"
        value={shown}
        onChange={(event) => {
          const text = event.target.value;
          setDraft({ text, base: value });
          if (text.trim() === "") return onChange(undefined);
          const parsed = parse(text);
          if (Number.isFinite(parsed) && parsed >= min && parsed <= max) onChange(parsed);
        }}
        onBlur={() => {
          const parsed = parse(shown);
          if (shown.trim() !== "" && Number.isFinite(parsed)) {
            const clamped = Math.min(max, Math.max(min, parsed));
            if (clamped !== value) onChange(clamped);
          }
          setDraft(null);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.preventDefault();
        }}
      />
    </FormField>
  );
}

/** The hex field: only a complete six-digit colour is written; a half-typed one waits, with the reason shown. */
function HexField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string | undefined;
  onChange: (next: string | undefined) => void;
}) {
  const [draft, setDraft] = useState<{ text: string; base: string | undefined } | null>(null);
  const live = draft && draft.base === value ? draft.text : null;
  const shown = live ?? value ?? "";
  const invalid = live !== null && live.trim() !== "" && normalizeHex(live) === null;
  return (
    <FormField
      label={label}
      hint={`A six-digit colour such as ${TEXT_STYLE_COLOR_EXAMPLE}. Leave empty for the default.`}
      error={invalid ? `Enter a colour like ${TEXT_STYLE_COLOR_EXAMPLE}` : undefined}
    >
      <Input
        type="text"
        autoComplete="off"
        spellCheck={false}
        placeholder="Default"
        value={shown}
        onChange={(event) => {
          const text = event.target.value;
          setDraft({ text, base: value });
          if (text.trim() === "") return onChange(undefined);
          // Only a complete colour is stored; "#1A7" is usually the start of a longer one.
          const hex = normalizeHex(text);
          if (hex && /^#?[\da-f]{6}$/i.test(text.trim()) && hex !== value) onChange(hex);
        }}
        onBlur={() => {
          const hex = live === null ? null : normalizeHex(live);
          if (hex && hex !== value) onChange(hex);
          setDraft(null);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.preventDefault();
        }}
      />
    </FormField>
  );
}

/**
 * One text style. `scope` names it when a block has two ("Heading" and "Body"): it is appended to every control's name
 * so each stays unique. `boldDefault` is whether the text is bold when the style says nothing (headings, table headings).
 */
export function TextStyleSection({
  title = "Text style",
  scope,
  hint,
  value,
  onChange,
  accent,
  boldDefault = false,
}: {
  title?: string;
  scope?: string;
  hint?: string;
  value: TextStyle | undefined;
  onChange: (next: TextStyle | undefined) => void;
  /** The design's brand accent (`#RRGGBB`), the "Brand accent" choice. */
  accent?: string;
  boldDefault?: boolean;
}) {
  const style = value ?? {};
  const named = (label: string) => (scope ? `${label} (${scope.toLowerCase()})` : label);
  const accentHex = accent ? normalizeHex(accent) ?? undefined : undefined;
  const put = <K extends keyof TextStyle>(key: K, next: TextStyle[K] | undefined) =>
    onChange(next === undefined ? without(style, key) : ({ ...style, [key]: next } as TextStyle));
  const bold = style.bold ?? boldDefault;
  const choice = choiceOf(style.color, accentHex);
  const lineHeight = style.lineHeight;
  const lineHeights =
    lineHeight !== undefined && !LINE_HEIGHTS.includes(lineHeight)
      ? [...LINE_HEIGHTS, lineHeight].sort((a, b) => a - b)
      : LINE_HEIGHTS;
  return (
    <div className="tpl-inspector-item" role="group" aria-label={named(title)}>
      <p className="tpl-tab-subhead">{scope ? `${title}: ${scope}` : title}</p>
      {hint && <p className="field-hint">{hint}</p>}
      <FormField
        label={named("Font")}
        hint="Helvetica, Times and Courier print without extra font files. Text they cannot draw, such as the rupee sign or Arabic, prints in Inter."
      >
        <Select
          value={style.fontFamily ?? ""}
          onChange={(event) =>
            put("fontFamily", (event.target.value || undefined) as TextStyleFont | undefined)
          }
        >
          <option value="">Document default</option>
          {TEXT_STYLE_FONTS.map((font) => (
            <option key={font} value={font}>
              {FONT_LABELS[font]}
            </option>
          ))}
        </Select>
      </FormField>
      <OptionalNumber
        label={named("Size (pt)")}
        value={style.fontSize}
        onChange={(next) => put("fontSize", next)}
        min={TEXT_STYLE_LIMITS.fontSize.min}
        max={TEXT_STYLE_LIMITS.fontSize.max}
        unit="pt"
      />
      <ButtonGroup label={named("Text emphasis")}>
        <Button
          variant="secondary"
          aria-label={named("Bold text")}
          aria-pressed={bold}
          onClick={() => put("bold", bold === boldDefault ? !boldDefault : undefined)}
        >
          <Bold aria-hidden="true" />
        </Button>
        <Button
          variant="secondary"
          aria-label={named("Italic text")}
          aria-pressed={!!style.italic}
          onClick={() => put("italic", style.italic ? undefined : true)}
        >
          <Italic aria-hidden="true" />
        </Button>
        <Button
          variant="secondary"
          aria-label={named("Underline text")}
          aria-pressed={!!style.underline}
          onClick={() => put("underline", style.underline ? undefined : true)}
        >
          <Underline aria-hidden="true" />
        </Button>
      </ButtonGroup>
      <FormField label={named("Text colour")}>
        <Select
          value={choice}
          onChange={(event) => {
            const next = event.target.value as ColourChoice;
            if (next === "default") put("color", undefined);
            else if (next === "accent") {
              if (accentHex) put("color", accentHex);
            } else if (next !== "custom") put("color", TEXT_STYLE_PALETTE[next]);
          }}
        >
          {(Object.keys(COLOUR_LABELS) as ColourChoice[])
            .filter((name) => (name === "custom" ? choice === "custom" : name !== "accent" || !!accentHex))
            .map((name) => (
              <option key={name} value={name}>
                {COLOUR_LABELS[name]}
              </option>
            ))}
        </Select>
      </FormField>
      <HexField
        label={named("Hex colour")}
        value={style.color}
        onChange={(next) => put("color", next)}
      />
      <ButtonGroup label={named("Text alignment")}>
        {TEXT_STYLE_ALIGNS.map((align) => {
          const { label, icon: Icon } = ALIGN_LABELS[align];
          return (
            <Button
              key={align}
              variant="secondary"
              aria-label={named(label)}
              aria-pressed={style.align === align}
              onClick={() => put("align", style.align === align ? undefined : align)}
            >
              <Icon aria-hidden="true" />
            </Button>
          );
        })}
      </ButtonGroup>
      <FormField
        label={named("Line height")}
        hint="Space between lines, as a multiple of the font size."
      >
        <Select
          value={lineHeight === undefined ? "" : String(lineHeight)}
          onChange={(event) =>
            put("lineHeight", event.target.value ? Number(event.target.value) : undefined)
          }
        >
          <option value="">Default</option>
          {lineHeights.map((height) => (
            <option key={height} value={String(height)}>
              {String(height)}
            </option>
          ))}
        </Select>
      </FormField>
      <OptionalNumber
        label={named("Space before (pt)")}
        value={style.spaceBeforePt}
        onChange={(next) => put("spaceBeforePt", next)}
        min={TEXT_STYLE_LIMITS.spaceBeforePt.min}
        max={TEXT_STYLE_LIMITS.spaceBeforePt.max}
        unit="pt"
      />
      <OptionalNumber
        label={named("Space after (pt)")}
        value={style.spaceAfterPt}
        onChange={(next) => put("spaceAfterPt", next)}
        min={TEXT_STYLE_LIMITS.spaceAfterPt.min}
        max={TEXT_STYLE_LIMITS.spaceAfterPt.max}
        unit="pt"
      />
      <OptionalNumber
        label={named("Letter spacing (pt)")}
        value={style.letterSpacingPt}
        onChange={(next) => put("letterSpacingPt", next)}
        min={TEXT_STYLE_LIMITS.letterSpacingPt.min}
        max={TEXT_STYLE_LIMITS.letterSpacingPt.max}
        unit="pt"
      />
      <Toggle
        label={named("Uppercase")}
        checked={!!style.uppercase}
        onChange={(next) => put("uppercase", next ? true : undefined)}
        hint="Prints the text in capitals. Arabic text is left as it is."
      />
      <Button
        variant="secondary"
        aria-label={named("Reset to default")}
        disabled={value === undefined}
        onClick={() => onChange(undefined)}
      >
        Reset to default
      </Button>
    </div>
  );
}

/**
 * The text style controls a selected block gets, or nothing for a block with no text of its own (a picture, a divider,
 * a spacer, the company header, which has its own size and colour choices). A block that prints two kinds of text gets
 * two sections: the heading and the body of a rich text section, the heading row and the cells of a table.
 */
export function BlockTextStyles({
  block,
  accent,
  set,
}: {
  block: TemplateBlock;
  accent: string | undefined;
  set: (patch: Partial<TemplateBlock>) => void;
}) {
  switch (block.type) {
    case "rich_text_section":
    case "callout_box":
      return (
        <>
          <TextStyleSection
            scope="Heading"
            value={block.headingStyle}
            accent={accent}
            boldDefault
            onChange={(headingStyle) => set({ headingStyle })}
          />
          <TextStyleSection
            scope="Body"
            value={block.bodyStyle}
            accent={accent}
            onChange={(bodyStyle) => set({ bodyStyle })}
          />
        </>
      );
    case "dynamic_table":
    case "custom_table":
    case "roster_table":
      return (
        <>
          <TextStyleSection
            scope="Header"
            hint="The heading row of the table."
            value={block.headerTextStyle}
            accent={accent}
            boldDefault
            onChange={(headerTextStyle) => set({ headerTextStyle })}
          />
          <TextStyleSection
            scope="Cells"
            hint="Alignment here is the default for every column; a column's own alignment still wins. Spacing does not apply to a table."
            value={block.bodyTextStyle}
            accent={accent}
            onChange={(bodyTextStyle) => set({ bodyTextStyle })}
          />
        </>
      );
    case "document_title":
      return (
        <TextStyleSection
          hint="Applies to the subtitle and the date line under the title."
          value={block.textStyle}
          accent={accent}
          onChange={(textStyle) => set({ textStyle })}
        />
      );
    case "waterfall_totals":
      return (
        <TextStyleSection
          hint="Alignment, line height and spacing do not apply to the totals box."
          value={block.textStyle}
          accent={accent}
          onChange={(textStyle) => set({ textStyle })}
        />
      );
    case "text":
      return (
        <TextStyleSection
          hint="These settings win over the options above."
          boldDefault={(block.level ?? "paragraph") !== "paragraph"}
          value={block.textStyle}
          accent={accent}
          onChange={(textStyle) => set({ textStyle })}
        />
      );
    case "party_card":
    case "key_value_grid":
    case "signature_matrix":
    case "bank_details":
    case "payment_terms":
      return (
        <TextStyleSection
          value={block.textStyle}
          accent={accent}
          onChange={(textStyle) => set({ textStyle })}
        />
      );
    default:
      return null;
  }
}
