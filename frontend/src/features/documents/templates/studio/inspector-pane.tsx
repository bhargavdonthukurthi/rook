import { useState } from "react";
import { Button, ButtonGroup } from "../../../../design-system";
import type { Organization } from "../../../../api/contracts";
import { BlockInspector } from "../block-inspector";
import type {
  BrandConfig,
  CustomFieldDef,
  PageConfig,
  TemplateLayoutSchema,
} from "../types/template-schema";
import { BlockActions } from "./block-actions";
import { DocumentPanel } from "./document-panel";
import type { RowCommands } from "./row-commands";
import { RowInspector, type EditSchema } from "./row-inspector";
import { findRow, NO_SELECTION, type StudioSelection } from "./studio-actions";

type View = "block" | "row";

/**
 * The right pane. Nothing selected: Document & Letterhead settings (when document handlers are provided), else a hint.
 * A block selected: its sticky action strip, Block/Row switcher, and inspector controls.
 */
export function InspectorPane({
  schema,
  selection,
  readOnly,
  onEdit,
  organization,
  hasLogo,
  onPageConfig,
  onBrandConfig,
  onCustomFields,
  onBlockChange,
  onSelect,
  commands,
}: {
  schema: TemplateLayoutSchema;
  selection: StudioSelection;
  readOnly: boolean;
  onEdit: EditSchema;
  organization?: Organization;
  hasLogo?: boolean;
  onPageConfig?: (patch: Partial<PageConfig>, source?: string) => void;
  onBrandConfig?: (patch: Partial<BrandConfig>, source?: string) => void;
  onCustomFields?: (fields: CustomFieldDef[]) => void;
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
    if (organization && onPageConfig && onBrandConfig) {
      return (
        <div className="studio-panel" data-testid="inspector-document">
          <DocumentPanel
            schema={schema}
            readOnly={readOnly}
            organization={organization}
            hasLogo={hasLogo ?? false}
            onPageConfig={onPageConfig}
            onBrandConfig={onBrandConfig}
            onCustomFields={onCustomFields}
          />
        </div>
      );
    }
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
      <div className="studio-inspector-crumbs">
        {organization && onPageConfig && (
          <Button
            variant="ghost"
            size="xs"
            onClick={() => onSelect(NO_SELECTION)}
          >
            &larr; Document &amp; Letterhead
          </Button>
        )}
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
      </div>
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
