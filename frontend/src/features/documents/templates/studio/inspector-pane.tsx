import { useState } from "react";
import { Button, ButtonGroup } from "../../../../design-system";
import type { Organization } from "../../../../api/contracts";
import { BlockInspector } from "../block-inspector";
import type { TemplateLayoutSchema } from "../types/template-schema";
import { BlockActions } from "./block-actions";
import type { RowCommands } from "./row-commands";
import { RowInspector, type EditSchema } from "./row-inspector";
import { findRow, type StudioSelection } from "./studio-actions";

type View = "block" | "row";

/**
 * The right pane. Nothing selected: a hint. A block selected: its inspector (the block's own settings) and, one switch
 * away, the row that holds it. A row selected on its own: the row inspector. Both start with the Block (or Row)
 * actions: Move up, Move down, Duplicate and Delete.
 */
export function InspectorPane({
  schema,
  selection,
  readOnly,
  onEdit,
  organization,
  onBlockChange,
  onSelect,
  commands,
}: {
  schema: TemplateLayoutSchema;
  selection: StudioSelection;
  readOnly: boolean;
  onEdit: EditSchema;
  organization?: Organization;
  onBlockChange: (next: TemplateLayoutSchema) => void;
  onSelect: (selection: StudioSelection) => void;
  /** The shared row and block commands; without them the actions group is left out. */
  commands?: RowCommands;
}) {
  const key = `${selection.rowId ?? ""}:${selection.blockId ?? ""}`;
  const [seen, setSeen] = useState(key);
  const [view, setView] = useState<View>(selection.blockId ? "block" : "row");
  // A new selection starts on the view that fits it.
  if (key !== seen) {
    setSeen(key);
    setView(selection.blockId ? "block" : "row");
  }
  const row = findRow(schema, selection.rowId);
  if (!row) {
    return (
      <div className="studio-panel" data-testid="inspector-empty">
        <p className="field-hint">
          Select a row or a block on the page to edit it here.
        </p>
      </div>
    );
  }
  const effective: View = selection.blockId ? view : "row";
  return (
    <div className="studio-panel">
      {selection.blockId && (
        <ButtonGroup label="Inspector view" className="studio-view-switch">
          <Button
            variant="secondary"
            aria-pressed={effective === "block"}
            onClick={() => setView("block")}
          >
            Block
          </Button>
          <Button
            variant="secondary"
            aria-pressed={effective === "row"}
            onClick={() => setView("row")}
          >
            Row
          </Button>
        </ButtonGroup>
      )}
      {commands && (
        <BlockActions
          mode={effective}
          row={row}
          blockId={selection.blockId}
          commands={commands}
          readOnly={readOnly}
        />
      )}
      {effective === "block" ? (
        <fieldset className="studio-fieldset" disabled={readOnly}>
          <legend className="sr-only">Block settings</legend>
          <BlockInspector
            schema={schema}
            selectedBlockId={selection.blockId}
            organization={organization}
            onChange={onBlockChange}
          />
        </fieldset>
      ) : (
        <RowInspector
          schema={schema}
          row={row}
          rowNumber={schema.rows.indexOf(row) + 1}
          readOnly={readOnly}
          onEdit={onEdit}
          onSelectBlock={(blockId) => onSelect({ rowId: row.id, blockId })}
        />
      )}
    </div>
  );
}
