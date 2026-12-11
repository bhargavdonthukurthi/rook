import { useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Trash2 } from "lucide-react";
import { FormField, IconButton, Input, Select } from "../../../../../design-system";
import {
  BLOCK_COLORS,
  type BlockColor,
  type ListStyle,
  type TemplateBlock,
} from "../../types/template-schema";

export type Patch<B> = (patch: Partial<B>) => void;
export type Align = "left" | "center" | "right";

export const BLOCK_LABELS: Record<TemplateBlock["type"], string> = {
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

export const ALIGNMENTS: { value: Align; label: string }[] = [
  { value: "left", label: "Left" },
  { value: "center", label: "Center" },
  { value: "right", label: "Right" },
];

export const COLOR_LABELS: Record<BlockColor, string> = {
  default: "Default",
  muted: "Muted",
  accent: "Brand accent",
  success: "Green",
  warning: "Amber",
  danger: "Red",
};

export const LIST_STYLE_OPTIONS: { value: ListStyle; label: string }[] = [
  { value: "plain", label: "Lines" },
  { value: "bullets", label: "Bullets" },
];

export function move<T>(list: T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  if (item !== undefined) next.splice(to, 0, item);
  return next;
}

export function TextField({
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

/** A labelled dropdown over a short list of choices. */
export function ChoiceSelect<T extends string>({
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

export function ColorSelect({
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

export function AlignSelect({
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

/** Up, down and remove buttons for one row of an editable list. */
export function RowTools({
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

export function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="tpl-inspector-item">
      <p className="tpl-tab-subhead">{title}</p>
      {children}
    </div>
  );
}

/**
 * Progressive disclosure section for secondary styling/layout controls. Collapsed visually by default
 * (using CSS max-height collapse rather than display:none so keyboard focus & automated UI checks stay wired).
 */
export function AdvancedSection({
  title = "Appearance & spacing",
  defaultOpen = false,
  children,
}: {
  title?: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="tpl-accordion">
      {/* eslint-disable-next-line local/feature-policy -- inspector accordion toggle button */}
      <button
        type="button"
        className="tpl-accordion-trigger"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        {open ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        )}
        <span>{title}</span>
      </button>
      <div className="tpl-accordion-body" data-open={open ? "true" : "false"}>
        <div className="tpl-accordion-inner">{children}</div>
      </div>
    </div>
  );
}
