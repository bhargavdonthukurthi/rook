import { useState } from "react";
import { Button, FormField, Select } from "../../../design-system";
import { normalizeHex } from "../../../domain/color";
import { HexField, OptionalNumber } from "./text-style-section";
import { Toggle } from "./template-controls";
import {
  BOX_STYLE_BORDER_PALETTE,
  BOX_STYLE_BORDER_STYLES,
  BOX_STYLE_BORDER_WIDTHS,
  BOX_STYLE_FILL_PALETTE,
  BOX_STYLE_LIMITS,
  BOX_STYLE_SIDES,
  type BoxBorderStyle,
  type BoxPadding,
  type BoxSide,
  type BoxStyle,
  type TemplateBlock,
} from "./types/template-schema";

/**
 * The "Box" controls of a block: padding, border (thickness, colour, line style, sides), background and the space around
 * it. Every control writes only its own key of the block's `boxStyle`; clearing a control removes that key and "Reset
 * box" removes the whole style, so a block nobody boxed keeps printing exactly as it always did. The PDF is the source of
 * truth: these are the settings the engine honours (see docs/document-engine-spec.md, A3).
 */

type BorderWidthChoice = "none" | "thin" | "medium" | "thick" | "custom";
const WIDTH_LABELS: Record<BorderWidthChoice, string> = {
  none: "None",
  thin: "Thin (0.5 pt)",
  medium: "Medium (1 pt)",
  thick: "Thick (2 pt)",
  custom: "Custom (width below)",
};
const BORDER_STYLE_LABELS: Record<BoxBorderStyle, string> = {
  solid: "Solid",
  dashed: "Dashed",
};
const SIDE_LABELS: Record<BoxSide, string> = {
  top: "Border top",
  right: "Border right",
  bottom: "Border bottom",
  left: "Border left",
};
const BORDER_COLOUR_LABELS: Record<keyof typeof BOX_STYLE_BORDER_PALETTE, string> = {
  black: "Black",
  dark_grey: "Dark grey",
  light_grey: "Light grey",
  blue: "Blue",
  green: "Green",
  red: "Red",
};
const FILL_COLOUR_LABELS: Record<keyof typeof BOX_STYLE_FILL_PALETTE, string> = {
  light_grey: "Light grey",
  light_blue: "Light blue",
  light_green: "Light green",
  light_yellow: "Light yellow",
  light_red: "Light red",
};
const PADDING_SIDES = ["top", "right", "bottom", "left"] as const;

const widthChoice = (width: number | undefined): BorderWidthChoice => {
  if (!width) return "none";
  for (const name of ["thin", "medium", "thick"] as const)
    if (BOX_STYLE_BORDER_WIDTHS[name] === width) return name;
  return "custom";
};

/** The palette entry a colour amounts to, "" for none and "custom" for any other. */
function paletteChoice(color: string | undefined, palette: Record<string, string>): string {
  if (!color) return "";
  const hex = normalizeHex(color);
  for (const [name, value] of Object.entries(palette)) if (hex === value) return name;
  return "custom";
}

/** Drops a key and returns the style, or undefined when nothing is left (the block then has no box at all). */
function without(style: BoxStyle, key: keyof BoxStyle): BoxStyle | undefined {
  const next: BoxStyle = { ...style };
  delete next[key];
  return Object.keys(next).length ? next : undefined;
}

/** A colour choice: the named palette, "Custom" while the colour is none of them, and a hex field under it. */
function ColourControl({
  label,
  hexLabel,
  emptyLabel,
  palette,
  names,
  value,
  onChange,
}: {
  label: string;
  hexLabel: string;
  emptyLabel: string;
  palette: Record<string, string>;
  names: Record<string, string>;
  value: string | undefined;
  onChange: (next: string | undefined) => void;
}) {
  const choice = paletteChoice(value, palette);
  return (
    <>
      <FormField label={label}>
        <Select
          value={choice}
          onChange={(event) => {
            const next = event.target.value;
            if (next === "") onChange(undefined);
            else if (next !== "custom") onChange(palette[next]);
          }}
        >
          <option value="">{emptyLabel}</option>
          {Object.keys(palette).map((name) => (
            <option key={name} value={name}>
              {names[name]}
            </option>
          ))}
          {choice === "custom" && <option value="custom">Custom (hex code below)</option>}
        </Select>
      </FormField>
      <HexField label={hexLabel} value={value} onChange={onChange} />
    </>
  );
}

/** One box style (`value`); `onChange(undefined)` removes it. */
export function BoxStyleSection({
  value,
  onChange,
}: {
  value: BoxStyle | undefined;
  onChange: (next: BoxStyle | undefined) => void;
}) {
  const style = value ?? {};
  const [perSide, setPerSide] = useState(false);
  const put = <K extends keyof BoxStyle>(key: K, next: BoxStyle[K] | undefined) =>
    onChange(next === undefined ? without(style, key) : ({ ...style, [key]: next } as BoxStyle));
  const padding = style.paddingMm;
  const separate = perSide || typeof padding === "object";
  const sides: BoxPadding =
    typeof padding === "object"
      ? padding
      : { top: padding ?? 0, right: padding ?? 0, bottom: padding ?? 0, left: padding ?? 0 };
  const chosenSides = style.borderSides?.length ? style.borderSides : [...BOX_STYLE_SIDES];
  const width = style.borderWidthPt;
  const choice = widthChoice(width);
  return (
    <div className="tpl-inspector-item" role="group" aria-label="Box">
      <p className="tpl-tab-subhead">Box</p>
      <p className="field-hint">Padding, border and background around this block.</p>
      {separate ? (
        <>
          {PADDING_SIDES.map((side) => (
            <OptionalNumber
              key={side}
              label={`Padding ${side} (mm)`}
              value={sides[side]}
              onChange={(next) => put("paddingMm", { ...sides, [side]: next ?? 0 })}
              min={BOX_STYLE_LIMITS.paddingMm.min}
              max={BOX_STYLE_LIMITS.paddingMm.max}
              unit="mm"
            />
          ))}
        </>
      ) : (
        <OptionalNumber
          label="Padding, all sides (mm)"
          value={typeof padding === "number" ? padding : undefined}
          onChange={(next) => put("paddingMm", next)}
          min={BOX_STYLE_LIMITS.paddingMm.min}
          max={BOX_STYLE_LIMITS.paddingMm.max}
          unit="mm"
          hint="Space between the border and the content."
        />
      )}
      <Toggle
        label="Different padding per side"
        checked={separate}
        onChange={(next) => {
          setPerSide(next);
          if (!next && typeof padding === "object") put("paddingMm", padding.top);
        }}
        hint="Switching it off gives every side the top padding."
      />
      <FormField label="Border">
        <Select
          value={choice}
          onChange={(event) => {
            const next = event.target.value as BorderWidthChoice;
            if (next === "none") put("borderWidthPt", 0);
            else if (next !== "custom") put("borderWidthPt", BOX_STYLE_BORDER_WIDTHS[next]);
          }}
        >
          {(Object.keys(WIDTH_LABELS) as BorderWidthChoice[])
            .filter((name) => name !== "custom" || choice === "custom")
            .map((name) => (
              <option key={name} value={name}>
                {WIDTH_LABELS[name]}
              </option>
            ))}
        </Select>
      </FormField>
      <OptionalNumber
        label="Border custom width (pt)"
        value={width}
        onChange={(next) => put("borderWidthPt", next)}
        min={BOX_STYLE_LIMITS.borderWidthPt.min}
        max={BOX_STYLE_LIMITS.borderWidthPt.max}
        unit="pt"
      />
      <ColourControl
        label="Border colour"
        hexLabel="Border hex colour"
        emptyLabel="Default (black)"
        palette={BOX_STYLE_BORDER_PALETTE}
        names={BORDER_COLOUR_LABELS}
        value={style.borderColor}
        onChange={(next) => put("borderColor", next)}
      />
      <FormField label="Border style">
        <Select
          value={style.borderStyle ?? "solid"}
          onChange={(event) => put("borderStyle", event.target.value as BoxBorderStyle)}
        >
          {BOX_STYLE_BORDER_STYLES.map((name) => (
            <option key={name} value={name}>
              {BORDER_STYLE_LABELS[name]}
            </option>
          ))}
        </Select>
      </FormField>
      <div role="group" aria-label="Border sides">
        {BOX_STYLE_SIDES.map((side) => {
          const checked = chosenSides.includes(side);
          return (
            <Toggle
              key={side}
              label={SIDE_LABELS[side]}
              checked={checked}
              // The last side stays on: a border with no side would be no border (choose None instead).
              disabled={checked && chosenSides.length === 1}
              onChange={(on) => {
                const next = BOX_STYLE_SIDES.filter((name) =>
                  name === side ? on : chosenSides.includes(name),
                );
                put("borderSides", next.length === BOX_STYLE_SIDES.length ? undefined : next);
              }}
            />
          );
        })}
      </div>
      <ColourControl
        label="Background"
        hexLabel="Background hex colour"
        emptyLabel="None"
        palette={BOX_STYLE_FILL_PALETTE}
        names={FILL_COLOUR_LABELS}
        value={style.backgroundColor}
        onChange={(next) => put("backgroundColor", next)}
      />
      <OptionalNumber
        label="Space above box (mm)"
        value={style.marginBeforeMm}
        onChange={(next) => put("marginBeforeMm", next)}
        min={BOX_STYLE_LIMITS.marginBeforeMm.min}
        max={BOX_STYLE_LIMITS.marginBeforeMm.max}
        unit="mm"
        hint="Dropped at the top of a page."
      />
      <OptionalNumber
        label="Space below box (mm)"
        value={style.marginAfterMm}
        onChange={(next) => put("marginAfterMm", next)}
        min={BOX_STYLE_LIMITS.marginAfterMm.min}
        max={BOX_STYLE_LIMITS.marginAfterMm.max}
        unit="mm"
      />
      <Button
        variant="secondary"
        aria-label="Reset box"
        disabled={value === undefined}
        onClick={() => onChange(undefined)}
      >
        Reset box
      </Button>
    </div>
  );
}

/** The blocks whose box the PDF draws (the header is page chrome; a divider and a spacer are a rule and a gap). */
const BOXED: ReadonlySet<TemplateBlock["type"]> = new Set([
  "document_title",
  "party_card",
  "key_value_grid",
  "rich_text_section",
  "dynamic_table",
  "custom_table",
  "waterfall_totals",
  "signature_matrix",
  "bank_details",
  "payment_terms",
  "text",
  "image",
]);

/** The box controls a selected block gets, or nothing for a block the PDF draws no box around. */
export function BlockBoxStyle({
  block,
  set,
}: {
  block: TemplateBlock;
  set: (patch: Partial<TemplateBlock>) => void;
}) {
  if (!BOXED.has(block.type)) return null;
  const value = (block as { boxStyle?: BoxStyle }).boxStyle;
  return (
    <BoxStyleSection
      value={value}
      onChange={(boxStyle) => set({ boxStyle } as Partial<TemplateBlock>)}
    />
  );
}
