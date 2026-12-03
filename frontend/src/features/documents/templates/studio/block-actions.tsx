import { ArrowDown, ArrowUp, Copy, Trash2 } from "lucide-react";
import { IconButton } from "../../../../design-system";
import type { LayoutGridRow } from "../types/template-schema";
import type { RowCommands } from "./row-commands";

/**
 * Sticky compact 1-row action bar for Move up, Move down, Duplicate and Delete on the selected block or row.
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
    <section className="studio-actions-sticky">
      <div className="studio-actions-row">
        <h3 className="studio-section-title">{title}</h3>
        <div className="studio-block-actions" role="group" aria-label={title}>
          <IconButton
            variant="secondary"
            size="sm"
            label="Move up"
            disabled={readOnly || !commands.canMove(row.id, -1)}
            onClick={() => commands.moveRow(row.id, -1)}
          >
            <ArrowUp aria-hidden="true" />
          </IconButton>
          <IconButton
            variant="secondary"
            size="sm"
            label="Move down"
            disabled={readOnly || !commands.canMove(row.id, 1)}
            onClick={() => commands.moveRow(row.id, 1)}
          >
            <ArrowDown aria-hidden="true" />
          </IconButton>
          <IconButton
            variant="secondary"
            size="sm"
            label="Duplicate"
            disabled={readOnly}
            onClick={() =>
              block
                ? commands.duplicateBlock(blockId)
                : commands.duplicateRow(row.id)
            }
          >
            <Copy aria-hidden="true" />
          </IconButton>
          <IconButton
            variant="destructive"
            size="sm"
            label="Delete"
            disabled={readOnly}
            onClick={() =>
              block ? commands.removeBlock(blockId) : commands.removeRow(row.id)
            }
          >
            <Trash2 aria-hidden="true" />
          </IconButton>
        </div>
      </div>
      {shared && (
        <p className="field-hint">
          Move up/down move the whole row; Duplicate copies this block below; Delete removes only this block.
        </p>
      )}
    </section>
  );
}
