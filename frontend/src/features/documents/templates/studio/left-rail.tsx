import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "../../../../design-system";
import type { Organization } from "../../../../api/contracts";
import type {
  BrandConfig,
  PageConfig,
  TemplateLayoutSchema,
} from "../types/template-schema";
import { AddPanel } from "./add-panel";
import { DocumentPanel } from "./document-panel";
import { OutlinePanel, type OutlineActions } from "./outline-panel";
import type { StudioSelection } from "./studio-actions";
import type { PaletteItem } from "./studio-dnd";

export type LeftTab = "add" | "outline" | "document";

/** The left pane: Add (every block type), Outline (rows and blocks in order) and Document (page and brand settings). */
export function StudioLeftRail({
  tab,
  onTabChange,
  schema,
  selection,
  readOnly,
  insertAt,
  organization,
  hasLogo,
  outline,
  onAdd,
  onPageBreak,
  onCancelInsert,
  onPageConfig,
  onBrandConfig,
}: {
  tab: LeftTab;
  onTabChange: (tab: LeftTab) => void;
  schema: TemplateLayoutSchema;
  selection: StudioSelection;
  readOnly: boolean;
  insertAt: number | null;
  organization: Organization;
  hasLogo: boolean;
  outline: OutlineActions;
  onAdd: (item: PaletteItem) => void;
  onPageBreak: () => void;
  onCancelInsert: () => void;
  onPageConfig: (patch: Partial<PageConfig>, source?: string) => void;
  onBrandConfig: (patch: Partial<BrandConfig>, source?: string) => void;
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
        <TabsTrigger value="document">Document</TabsTrigger>
      </TabsList>
      <TabsContent value="add" className="studio-rail-body">
        <AddPanel
          readOnly={readOnly}
          insertAt={insertAt}
          rowCount={schema.rows.length}
          hasSelectedRow={selection.rowId !== null}
          schemaKind={schema.kind}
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
      <TabsContent value="document" className="studio-rail-body">
        <DocumentPanel
          schema={schema}
          readOnly={readOnly}
          organization={organization}
          hasLogo={hasLogo}
          onPageConfig={onPageConfig}
          onBrandConfig={onBrandConfig}
        />
      </TabsContent>
    </Tabs>
  );
}
