import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "../../../../design-system";
import type { TemplateCapabilityContext } from "../template-model";
import type { TemplateLayoutSchema } from "../types/template-schema";
import { AddPanel } from "./add-panel";
import { OutlinePanel, type OutlineActions } from "./outline-panel";
import type { StudioSelection } from "./studio-actions";
import type { PaletteItem } from "./studio-dnd";

export type LeftTab = "add" | "outline";

/** The left pane: Add (insert blocks) and Outline (layers in order). Page & Letterhead settings live in the right inspector on empty selection. */
export function StudioLeftRail({
  tab,
  onTabChange,
  schema,
  selection,
  readOnly,
  insertAt,
  outline,
  capabilityContext,
  onAdd,
  onPageBreak,
  onCancelInsert,
}: {
  tab: LeftTab;
  onTabChange: (tab: LeftTab) => void;
  schema: TemplateLayoutSchema;
  selection: StudioSelection;
  readOnly: boolean;
  insertAt: number | null;
  outline: OutlineActions;
  capabilityContext?: TemplateCapabilityContext;
  onAdd: (item: PaletteItem) => void;
  onPageBreak: () => void;
  onCancelInsert: () => void;
}) {
  return (
    <Tabs
      value={tab}
      onValueChange={(next) => onTabChange(next as LeftTab)}
      className="studio-rail"
    >
      <TabsList label="Studio tools" className="studio-rail-tabs">
        <TabsTrigger value="add">Add</TabsTrigger>
        <TabsTrigger value="outline">Outline</TabsTrigger>
      </TabsList>
      <TabsContent value="add" className="studio-rail-body">
        <AddPanel
          readOnly={readOnly}
          insertAt={insertAt}
          rowCount={schema.rows.length}
          hasSelectedRow={selection.rowId !== null}
          schemaKind={schema.kind}
          capabilityContext={capabilityContext}
          onAdd={onAdd}
          onPageBreak={onPageBreak}
          onCancelInsert={onCancelInsert}
        />
      </TabsContent>
      <TabsContent value="outline" className="studio-rail-body">
        <OutlinePanel
          schema={schema}
          selection={selection}
          readOnly={readOnly}
          actions={outline}
        />
      </TabsContent>
    </Tabs>
  );
}
