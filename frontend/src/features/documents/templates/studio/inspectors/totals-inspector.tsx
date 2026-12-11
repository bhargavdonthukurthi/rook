import { Plus } from "lucide-react";
import { Button, FormField, Select } from "../../../../../design-system";
import { NumberField } from "../number-field";
import { Toggle } from "../../template-controls";
import type {
  TaxDisplay,
  TotalsAlign,
  WaterfallItem,
  WaterfallItemKind,
  WaterfallTotalsBlock,
} from "../../types/template-schema";
import {
  AdvancedSection,
  ChoiceSelect,
  Group,
  RowTools,
  TextField,
  move,
  type Patch,
} from "./shared";

/** What the totals block can print as: the two original looks, or the classic ruled box (`totalsStyle: "ruled"`). */
type TotalsLook = "boxed" | "clean_ruled" | "ruled";
const TOTALS_LOOK_OPTIONS: { value: TotalsLook; label: string }[] = [
  { value: "boxed", label: "Boxed" },
  { value: "clean_ruled", label: "Plain rows" },
  { value: "ruled", label: "Ruled (classic)" },
];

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

export function WaterfallInspector({
  block,
  set,
}: {
  block: WaterfallTotalsBlock;
  set: Patch<WaterfallTotalsBlock>;
}) {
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
      <AdvancedSection title="Line labels, words & alignment">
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
      </AdvancedSection>
    </>
  );
}
