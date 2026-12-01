import type { CSSProperties } from "react";
import { ArrowDown, ArrowUp, Copy, Trash2 } from "lucide-react";
import { IconButton } from "../../../../design-system";
import type { RowCommands } from "../studio/row-commands";

/**
 * Move up, Move down, Duplicate and Delete for the selected region, anchored next to it on the page. It calls the same
 * `RowCommands` as the inspector's "Block actions" (`studio/block-actions.tsx`), the canvas shortcuts and the Outline, so
 * each is one undo step, announces itself and offers Undo after a delete. Move always moves the whole row; with a block
 * selected Duplicate and Delete act on the block, otherwise on the row (the same split as the inspector).
 */
export function RegionActions({
  rowId,
  blockId,
  commands,
  className,
  style,
}: {
  rowId: string;
  /** The selected block; `null` when the whole row is selected. */
  blockId: string | null;
  commands: RowCommands;
  className?: string;
  style?: CSSProperties;
}) {
  const noun = blockId ? "block" : "row";
  return (
    <div
      className={className}
      style={style}
      role="toolbar"
      aria-label={`${noun === "block" ? "Block" : "Row"} actions`}
      data-row-id={rowId}
    >
      <IconButton
        label="Move row up"
        variant="secondary"
        size="icon-sm"
        disabled={!commands.canMove(rowId, -1)}
        onClick={() => commands.moveRow(rowId, -1)}
      >
        <ArrowUp aria-hidden="true" />
      </IconButton>
      <IconButton
        label="Move row down"
        variant="secondary"
        size="icon-sm"
        disabled={!commands.canMove(rowId, 1)}
        onClick={() => commands.moveRow(rowId, 1)}
      >
        <ArrowDown aria-hidden="true" />
      </IconButton>
      <IconButton
        label={`Duplicate ${noun}`}
        variant="secondary"
        size="icon-sm"
        onClick={() =>
          blockId
            ? commands.duplicateBlock(blockId)
            : commands.duplicateRow(rowId)
        }
      >
        <Copy aria-hidden="true" />
      </IconButton>
      <IconButton
        label={`Delete ${noun}`}
        variant="destructive"
        size="icon-sm"
        onClick={() =>
          blockId ? commands.removeBlock(blockId) : commands.removeRow(rowId)
        }
      >
        <Trash2 aria-hidden="true" />
      </IconButton>
    </div>
  );
}
