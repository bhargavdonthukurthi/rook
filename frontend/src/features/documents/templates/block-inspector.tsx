import { useContext, type ReactNode } from "react";
import { WorkspaceContext } from "../../../app/workspace-context";
import type { Organization } from "../../../api/contracts";
import { BlockTextStyles } from "./text-style-section";
import { variablesForTemplateStudio } from "./variables";
import type {
  TemplateBlock,
  TemplateLayoutSchema,
} from "./types/template-schema";
import { AdvancedSection, BLOCK_LABELS } from "./studio/inspectors/shared";
import {
  CalloutBoxInspector,
  FreeTextInspector,
  KeyValueInspector,
  PartyInspector,
  RichTextInspector,
  TitleInspector,
} from "./studio/inspectors/text-inspector";
import {
  CustomTableInspector,
  RosterTableInspector,
  TableInspector,
} from "./studio/inspectors/table-inspector";
import { WaterfallInspector } from "./studio/inspectors/totals-inspector";
import {
  BankInspector,
  DividerInspector,
  HeaderInspector,
  ImageInspector,
  PageBreakInspector,
  SignatureInspector,
  SpacerInspector,
  TermsInspector,
} from "./studio/inspectors/header-bank-inspector";

export function findBlock(
  schema: TemplateLayoutSchema | undefined,
  id: string | null | undefined,
): TemplateBlock | undefined {
  if (!schema || !id) return undefined;
  for (const row of schema.rows)
    for (const col of row.columns) if (col.block.id === id) return col.block;
  return undefined;
}

/** Returns the schema with the block `id` merged with `patch`. */
export function patchBlock(
  schema: TemplateLayoutSchema,
  id: string,
  patch: Partial<TemplateBlock>,
): TemplateLayoutSchema {
  return {
    ...schema,
    rows: schema.rows.map((row) => ({
      ...row,
      columns: row.columns.map((col) =>
        col.block.id === id
          ? { ...col, block: { ...col.block, ...patch } as TemplateBlock }
          : col,
      ),
    })),
  };
}

/**
 * Edits the one selected canvas block. Every control writes a field the block's schema already has;
 * secondary styling/typography/spacing controls sit under collapsible sections to keep the inspector calm.
 */
export function BlockInspector({
  schema,
  selectedBlockId,
  organization,
  onChange,
}: {
  schema: TemplateLayoutSchema | undefined;
  selectedBlockId: string | null | undefined;
  /** The organization the company details come from (shown under "Where this comes from"). */
  organization?: Organization;
  onChange: (next: TemplateLayoutSchema) => void;
}) {
  const workspace = useContext(WorkspaceContext);
  const block = findBlock(schema, selectedBlockId);
  if (!schema || !block)
    return (
      <p className="field-hint" data-testid="inspector-empty">
        Select a block on the canvas to edit it here.
      </p>
    );
  const capabilityContext = workspace
    ? {
        modules: workspace.modules,
        organization: workspace.organization,
        role: workspace.role,
      }
    : undefined;
  const studioVariables = variablesForTemplateStudio(schema, capabilityContext);
  const set = (patch: Partial<TemplateBlock>) => onChange(patchBlock(schema, block.id, patch));
  const classic = schema.pageConfig.chrome === "classic";
  let body: ReactNode;
  switch (block.type) {
    case "document_title":
      body = <TitleInspector block={block} set={set} variables={studioVariables} />;
      break;
    case "party_card":
      body = <PartyInspector block={block} set={set} variables={studioVariables} />;
      break;
    case "key_value_grid":
      body = <KeyValueInspector block={block} set={set} variables={studioVariables} />;
      break;
    case "rich_text_section":
      body = <RichTextInspector block={block} set={set} schema={schema} variables={studioVariables} />;
      break;
    case "callout_box":
      body = <CalloutBoxInspector block={block} set={set} schema={schema} variables={studioVariables} />;
      break;
    case "dynamic_table":
      body = <TableInspector block={block} set={set} />;
      break;
    case "custom_table":
      body = <CustomTableInspector block={block} set={set} />;
      break;
    case "roster_table":
      body = <RosterTableInspector block={block} set={set} variables={studioVariables} />;
      break;
    case "waterfall_totals":
      body = <WaterfallInspector block={block} set={set} />;
      break;
    case "signature_matrix":
      body = <SignatureInspector block={block} set={set} />;
      break;
    case "bank_details":
      body = <BankInspector block={block} set={set} organization={organization} />;
      break;
    case "payment_terms":
      body = <TermsInspector block={block} set={set} variables={studioVariables} />;
      break;
    case "text":
      body = <FreeTextInspector block={block} set={set} variables={studioVariables} />;
      break;
    case "image":
      body = <ImageInspector block={block} set={set} />;
      break;
    case "divider":
      body = <DividerInspector block={block} set={set} />;
      break;
    case "spacer":
      body = <SpacerInspector block={block} set={set} />;
      break;
    case "page_break":
      body = <PageBreakInspector block={block} set={set} />;
      break;
    case "company_header":
      body = (
        <HeaderInspector
          block={block}
          brand={schema.brandConfig}
          pageConfig={schema.pageConfig}
          organization={organization}
          set={set}
          onPageConfig={(patch) =>
            onChange({
              ...schema,
              pageConfig: { ...schema.pageConfig, ...patch },
            })
          }
          classic={classic}
        />
      );
      break;
  }
  const hasTypography =
    block.type !== "image" &&
    block.type !== "divider" &&
    block.type !== "spacer" &&
    block.type !== "page_break" &&
    block.type !== "company_header";

  return (
    <div className="tpl-inspector">
      <p className="tpl-tab-subhead">{BLOCK_LABELS[block.type]}</p>
      {body}
      {hasTypography && (
        <AdvancedSection title="Typography & text style">
          <BlockTextStyles block={block} accent={schema.brandConfig.accentColor} set={set} />
        </AdvancedSection>
      )}
    </div>
  );
}
