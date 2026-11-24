import { ArrowDown, ArrowUp, Copy, Trash2 } from "lucide-react";
import { Button } from "../../../../design-system";
import type { LayoutGridRow } from "../types/template-schema";
import type { RowCommands } from "./row-commands";

/**
 * Move up, Move down, Duplicate and Delete for the selected block or row, at the top of the inspector. Touch and
 * keyboard users do not need the hover toolbar: everything it does is here. Delete asks nothing; Undo (Ctrl+Z, the
 * Undo button, or the toast) brings it back.
 */
export function BlockActions({
  mode,
  row,
  blockId,
  commands,
  readOnly,
}: {
  /** "block": the actions of the selected block. "row": the actions of its whole row. */
  mode: "block" | "row";
  row: LayoutGridRow;
  blockId: string | null;
  commands: RowCommands;
  readOnly: boolean;
}) {
  const block = mode === "block" && blockId !== null;
  const shared = block && row.columns.length > 1;
  const title = block ? "Block actions" : "Row actions";
  return (
    <section className="studio-section">
      <h3 className="studio-section-title">{title}</h3>
      <div className="studio-block-actions" role="group" aria-label={title}>
        <Button
          variant="secondary"
          size="sm"
          disabled={readOnly || !commands.canMove(row.id, -1)}
          onClick={() => commands.moveRow(row.id, -1)}
        >
          <ArrowUp aria-hidden="true" />
          Move up
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={readOnly || !commands.canMove(row.id, 1)}
          onClick={() => commands.moveRow(row.id, 1)}
        >
          <ArrowDown aria-hidden="true" />
          Move down
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={readOnly}
          onClick={() =>
            block
              ? commands.duplicateBlock(blockId)
              : commands.duplicateRow(row.id)
          }
        >
          <Copy aria-hidden="true" />
          Duplicate
        </Button>
        <Button
          variant="destructive"
          size="sm"
          disabled={readOnly}
          onClick={() =>
            block ? commands.removeBlock(blockId) : commands.removeRow(row.id)
          }
        >
          <Trash2 aria-hidden="true" />
          Delete
        </Button>
      </div>
      {shared && (
        <p className="field-hint">
          Move up and down move the whole row. Duplicate puts a copy of this
          block in a new row below, and Delete removes only this block.
        </p>
      )}
    </section>
  );
}
