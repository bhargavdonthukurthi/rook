import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button, IconButton } from "../../../../design-system";

/** A block of the selected row, as a chip of the touch bar. */
export interface BlockChip {
  blockId: string;
  name: string;
  selected: boolean;
}

/**
 * The chip names of a row, one per column. Blocks of different types keep their plain name; blocks of the SAME type in
 * one row (two party cards side by side) get their position added so no two chips read alike: "Party card (left)" and
 * "Party card (right)" (a middle one is "(middle)"; beyond three columns, "(column 2)").
 */
export function chipNames(names: readonly string[]): string[] {
  const position = (index: number): string => {
    if (names.length === 2) return index === 0 ? "left" : "right";
    if (names.length === 3) return ["left", "middle", "right"][index]!;
    return `column ${index + 1}`;
  };
  return names.map((name, index) =>
    names.filter((other) => other === name).length > 1
      ? `${name} (${position(index)})`
      : name,
  );
}

/**
 * "Blocks in this row": a horizontally scrolling line of 44px chips with the blocks' names. On a phone the page is shown
 * small, so a tap often lands on the row; this picks a block of it without a precise tap. The chip of the block that is
 * selected is `aria-pressed`.
 */
export function BlockChips({
  chips,
  onPick,
}: {
  chips: readonly BlockChip[];
  onPick: (chip: BlockChip) => void;
}) {
  if (chips.length === 0) return null;
  return (
    <div
      className="page-block-chips"
      role="group"
      aria-label="Blocks in this row"
      data-testid="page-block-chips"
    >
      {chips.map((chip) => (
        <Button
          key={chip.blockId}
          variant="secondary"
          size="sm"
          className="page-block-chip"
          aria-pressed={chip.selected}
          data-block-id={chip.blockId}
          onClick={() => onPick(chip)}
        >
          {chip.name}
        </Button>
      ))}
    </div>
  );
}

/** "Previous block" and "Next block": a walk through the blocks in reading order, so any block can be reached. */
export function WalkButton({
  direction,
  disabled,
  onClick,
}: {
  direction: "previous" | "next";
  disabled: boolean;
  onClick: () => void;
}) {
  const previous = direction === "previous";
  return (
    <IconButton
      label={previous ? "Previous block" : "Next block"}
      variant="secondary"
      size="icon-sm"
      className="page-walk-button"
      disabled={disabled}
      onClick={onClick}
    >
      {previous ? (
        <ChevronLeft aria-hidden="true" />
      ) : (
        <ChevronRight aria-hidden="true" />
      )}
    </IconButton>
  );
}
