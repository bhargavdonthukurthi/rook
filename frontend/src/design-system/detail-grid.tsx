import type { ReactNode } from "react";
import { Button } from "./controls";
import { cn } from "./utils";

type DetailGridBase = { label: string };
export type DetailGridTextItem = DetailGridBase & {
  kind?: "text";
  value?: ReactNode;
  /** Monospace + tabular figures (codes, references). */
  mono?: boolean;
  /** Forces the empty presentation regardless of `value`. */
  empty?: boolean;
};
/** PII shown as a mask until the caller supplies the revealed value. */
export type DetailGridMaskedItem = DetailGridBase & {
  kind: "masked";
  /** Masked display, e.g. "••••1234". */
  mask: string;
  /** Set by the caller after an audited reveal; replaces the mask. */
  revealedValue?: ReactNode;
  /** When provided, a reveal button is shown. Reveal logic lives with the caller. */
  onReveal?: () => void;
  revealPending?: boolean;
};
export type DetailGridItem = DetailGridTextItem | DetailGridMaskedItem;
export type DetailGridProps = {
  items: DetailGridItem[];
  columns?: 1 | 2;
  className?: string;
  "aria-label"?: string;
};

const isBlank = (value: ReactNode) =>
  value === null || value === undefined || value === "" || value === false;

function EmptyValue() {
  return (
    <>
      <span aria-hidden="true">{"—"}</span>
      <span className="sr-only">Not set</span>
    </>
  );
}

function Value({ item }: { item: DetailGridItem }) {
  if (item.kind === "masked") {
    if (!isBlank(item.revealedValue)) return <>{item.revealedValue}</>;
    return (
      <span className="detail-field-masked">
        <span className="detail-field-mono">{item.mask}</span>
        {" "}
        <span className="sr-only">(masked)</span>
        {item.onReveal && (
          <Button
            variant="ghost"
            size="sm"
            pending={item.revealPending}
            onClick={item.onReveal}
          >
            Reveal{" "}
            <span className="sr-only">{item.label}</span>
          </Button>
        )}
      </span>
    );
  }
  if (item.empty || isBlank(item.value)) return <EmptyValue />;
  return item.mono ? (
    <span className="detail-field-mono">{item.value}</span>
  ) : (
    <>{item.value}</>
  );
}

export function DetailGrid({
  items,
  columns = 2,
  className,
  "aria-label": ariaLabel,
}: DetailGridProps) {
  return (
    <dl
      className={cn("detail-fields", columns === 1 && "is-single", className)}
      aria-label={ariaLabel}
    >
      {items.map((item, index) => (
        <div key={`${item.label}-${index}`} className="detail-field">
          <dt>{item.label}</dt>
          <dd>
            <Value item={item} />
          </dd>
        </div>
      ))}
    </dl>
  );
}
