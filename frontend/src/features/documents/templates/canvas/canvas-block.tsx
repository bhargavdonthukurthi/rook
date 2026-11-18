import type { FC } from "react";
import { Button } from "../../../../design-system";
import type { TemplateBlock } from "../types/template-schema";
import { blockLabel } from "../studio/block-catalog";
import { AtomicBlockRenderer, type BlockRenderContext } from "./atomic-blocks";

/**
 * One block on the sheet. The wrapper is a plain element (a click anywhere selects the block); keyboard users reach the
 * same selection through the small named button in its corner, so no interactive role wraps the block's own content.
 */
export const CanvasBlock: FC<{
  block: TemplateBlock;
  context: BlockRenderContext;
  selected: boolean;
  /** Row number (from 1), used in the selection button's name. */
  rowNumber: number;
  onSelect?: (blockId: string) => void;
}> = ({ block, context, selected, rowNumber, onSelect }) => (
  // A click anywhere on the block selects it; the named button inside is the keyboard way to the same selection.
  // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
  <div
    className={`doc-block-wrapper ${selected ? "is-selected" : ""}`}
    data-block-id={block.id}
    data-block-type={block.type}
    onClick={onSelect ? () => onSelect(block.id) : undefined}
  >
    {onSelect && (
      <Button
        variant="secondary"
        size="xs"
        className="studio-block-chip"
        aria-pressed={selected}
        aria-label={`Edit ${blockLabel(block.type)}, row ${rowNumber}`}
        onClick={(event) => {
          event.stopPropagation();
          onSelect(block.id);
        }}
      >
        {blockLabel(block.type)}
      </Button>
    )}
    <AtomicBlockRenderer block={block} context={context} />
  </div>
);
