export { AllocatePaymentDialog } from "./allocate-payment-dialog";
export { SharePortalDialog } from "./document-communications";
export { DocumentEditor } from "./document-editor";
export { useBrandedStyledSpec, useDocumentStyle } from "./document-style";
export { useAnyDocuments, useDocument, useDocuments, useInvalidateDocuments } from "./hooks";
export {
  addDays,
  calendarToday,
  documentPayload,
  documentRowSchema,
  effectiveCurrency,
  financialSummary,
  currencyConflict,
  newDocument,
  savedMinor,
  toDraft,
  type DocumentRow,
} from "./model";
export { documentPdfSpec } from "./pdf";
export { DocumentPageLayout } from "./document-page-layout";
export { getTemplateConfig } from "./template-customization";
export { headerLeftOutOnCanvas } from "./templates/canvas/letterhead-in-effect";
export { LAYOUT_SNAPSHOT_KEY, minimalLayout } from "./templates/document-design";
export {
  LETTER_STARTERS,
  ALL_LETTER_STARTERS,
  letterStarterById,
  letterStarterFor,
  type LetterStarter,
} from "./templates/letter-starters";
export { LETTER_TYPES, letterTypeLabel } from "./templates/letter-types";
export {
  LETTER_VARIABLES,
  resolveLetterVariables,
  type LetterValues,
} from "./templates/letter-variables";
export { classicContactLine, formatLongDate } from "./templates/page-chrome";
export { availablePdfLayoutLabels, pdfLayoutLabels } from "./templates/pdf-layouts";
export { effectivePreviewLayout } from "./templates/sample";
export type { RosterWorkerData } from "./templates/sample-data";
export {
  schemaToPdfBlocks,
  type TemplateRuntimeData,
} from "./templates/schema-to-pdf";
export {
  introspectTemplateInputs,
  type TemplateInputRequirements,
} from "./templates/template-introspection";
export {
  defaultIdFor,
  addTemplate,
  createTemplate,
  templateBody,
  designSchema,
  emptyLibrary,
  isDesignAllowed,
  orgDefaultLayout,
  type TemplateCapabilityContext,
  type TemplateItem,
  type TemplateKind,
  type TemplateLibrary,
} from "./templates/template-model";
export { LETTER_TYPE_CAPABILITIES } from "./templates/letter-starters";
export { templateLayoutSchemaValidator } from "./templates/types/template-schema";
export type {
  CustomTableBlock,
  CustomFieldDef,
  PageConfig,
  RosterTableBlock,
  ImageBlock,
  DividerBlock,
  CustomTableRow,
  DocumentTitleBlock,
  DynamicTableBlock,
  LayoutGridRow,
  RichTextSectionBlock,
  TemplateBlock,
  TemplateLayoutSchema,
} from "./templates/types/template-schema";
export { useMediaQuery } from "./templates/use-media-query";
export {
  buildVariableContext,
  knownVariablesForTemplate,
  resolveVariables,
  templateRequiresWorkerPii,
  variablesForSchemaKind,
  type TemplateVariable,
} from "./templates/variables";
