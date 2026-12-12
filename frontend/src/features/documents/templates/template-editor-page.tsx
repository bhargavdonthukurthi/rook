import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { ChevronDown, Ellipsis, Eye, Redo2, Undo2 } from "lucide-react";
import {
  Badge,
  Breadcrumbs,
  Button,
  ButtonGroup,
  ConfirmDialog,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  ErrorState,
  FormField,
  IconButton,
  LoadingState,
  Input,
  InlineAlert,
  Select,
  buttonVariants,
} from "../../../design-system";
import { FormPage, ListPage } from "../../../layouts";
import { safeMessage } from "../../../api/errors";
import {
  useDocumentTemplates,
  useSaveTemplateLibrary,
} from "../../../api/document-templates";
import { useWorkspace } from "../../../app/workspace-context";
import {
  PdfPreviewFrame,
  PreviewDialog,
  useTemplatePreview,
} from "./pdf-preview-frame";
import { LETTER_TYPE_OPTIONS, letterTypeLabel } from "./letter-types";
import { KIND_LABEL } from "./template-labels";
import { effectivePreviewLayout, type PreviewDataPreset } from "./sample";
import { TemplateProblemAlert } from "./template-problem-alert";
import { TemplateSizeMeter } from "./template-size-meter";
import { VersionHistoryButton } from "./version-history-panel";
import { customName, nameProblem, useOpenWhenListed } from "./template-names";
import {
  TEMPLATE_KINDS,
  TEMPLATE_TEXT_LIMITS,
  addTemplate,
  categoryOf,
  createTemplate,
  duplicateTemplate,
  isDefaultTemplate,
  setDefault,
  starterById,
  updateTemplate,
  type LibraryResult,
  type Starter,
  type TemplateItem,
  type TemplateKind,
} from "./template-model";
import { DocumentCanvas } from "./canvas/document-canvas";
import { fitScale, sheetSizeMm } from "./canvas/sheet-metrics";
import { useElementSize } from "./canvas/use-element-size";
import { DndCanvasContainer } from "./dnd/dnd-canvas";
import { moveRow, setPageBreak, setRowVisible } from "./layout-ops";
import { InspectorPane } from "./studio/inspector-pane";
import { useRowCommands } from "./studio/row-commands";
import { StudioLeftRail, type LeftTab } from "./studio/left-rail";
import { blockLabel, rowLabel } from "./studio/block-catalog";
import type { EditSchema } from "./studio/row-inspector";
import {
  NO_SELECTION,
  addBlockAt,
  addPageAt,
  addTwoColumnRowAt,
  insertionIndex,
  liveSelection,
  pageCountOf,
  pageOfRow,
  type StudioSelection,
} from "./studio/studio-actions";
import { StudioDndProvider, type PaletteItem } from "./studio/studio-dnd";
import { canvasShortcut, studioEnterKey } from "./studio/studio-keyboard";
import { StudioToolbar } from "./studio/studio-toolbar";
import {
  SignersFieldDrawer,
  type FieldPlacement,
  type StudioFieldType,
} from "./studio/signers-field-drawer";
import {
  addField,
  addSigner,
  getSigners,
  removeSigner,
  updateSigner,
} from "./studio/signers";
import type {
  BrandConfig,
  PageConfig,
  TemplateBlock,
  TemplateLayoutSchema,
  TemplateSigner,
} from "./types/template-schema";
import {
  valueOfSchema,
  valueOfStarter,
  valueOfTemplate,
  valuesEqual,
  type TemplateValue,
} from "./template-value";
import { useEditHistory, useUndoRedoShortcuts } from "./use-edit-history";
import { useLivePreviewPreference } from "./use-live-preview";
import { WIDE_QUERY, useMediaQuery } from "./use-media-query";
import {
  clampPageScale,
  fitPageScale,
  pageOfSelection,
  stepZoom,
  zoomOf,
} from "./page-view/geometry";
import {
  focusDocumentFooter,
  focusInspector,
  focusInspectorEditor,
} from "./page-view/focus-inspector";
import { PageView } from "./page-view/page-view";
import { PageViewToolbar } from "./page-view/page-view-toolbar";
import { usePageViewPreference } from "./page-view/use-page-view-preference";
import { usePanelVisibility } from "./page-view/use-panel-visibility";
import { scrollToPage } from "./page-view/scroll-to-page";
import { usePageView, type PageViewModel } from "./page-view/use-page-view";
import "./templates.css";
import "./studio/studio.css";
import "./studio/studio-shell.css";

/** Under this width the save bar is one compact row: the status, a "More actions" menu and Save (design standard: sm 640). */
const PHONE_QUERY = "(max-width: 639px)";

/**
 * `/org/:id/documents/templates/:templateId`: the template editor. `:templateId` is one of the organization's own
 * templates, or a starter id for a read-only view (`?kind=` picks the document type for a starter, quotes by default).
 */
export default function TemplateEditorPage() {
  const { templateId = "" } = useParams();
  const { library, loading, loadError } = useDocumentTemplates();
  const [params] = useSearchParams();
  const { context } = useWorkspace();
  const item = library.items.find((candidate) => candidate.id === templateId);
  const starter = item ? undefined : starterById(templateId);
  if (!item && !starter && loading)
    return (
      <ListPage title="Document templates">
        <LoadingState label="Loading template" />
      </ListPage>
    );
  if (!item && !starter && loadError)
    return (
      <ListPage title="Document templates">
        <ErrorState
          title="Templates could not be loaded"
          description={safeMessage(loadError)}
        />
      </ListPage>
    );
  if (!item && !starter)
    return (
      <ListPage title="Document templates">
        <ErrorState
          title="Template not found"
          description="This template does not exist or has been deleted."
          action={
            <Link
              to={`/org/${context.orgId}/documents/templates`}
              className={buttonVariants({ variant: "secondary" })}
            >
              Back to document templates
            </Link>
          }
        />
      </ListPage>
    );
  const requested = params.get("kind");
  const kind: TemplateKind =
    item?.kind ??
    TEMPLATE_KINDS.find((candidate) => candidate === requested) ??
    "quote";
  // Keyed, so opening another template (Save as new) starts from its own saved design.
  return (
    <TemplateEditor
      key={`${templateId}:${kind}`}
      item={item ?? null}
      starter={starter ?? null}
      kind={kind}
    />
  );
}

/** Narrow screens show one pane at a time. */
type Pane = "tools" | "canvas" | "inspector";
type Edits = { value?: TemplateValue; name?: string };
type Zoom = number | "fit";
/** Gap kept around a fitted sheet (pixels), so its shadow is not cut off. */
const FIT_GUTTER_PX = 8;

const sameSelection = (a: StudioSelection, b: StudioSelection) =>
  a.rowId === b.rowId && a.blockId === b.blockId;

function TemplateEditor({
  item,
  starter,
  kind,
}: {
  item: TemplateItem | null;
  starter: Starter | null;
  kind: TemplateKind;
}) {
  const { context, organization, modules, role } = useWorkspace();
  const { library, canEdit } = useDocumentTemplates();
  const capabilityContext = useMemo(
    () => ({ modules, organization, role }),
    [modules, organization, role],
  );
  const base = `/org/${context.orgId}/documents/templates`;
  const galleryHref = kind === "quote" ? base : `${base}?kind=${kind}`;
  const many = KIND_LABEL[kind].many;
  const readOnly = !canEdit || !item;

  const [problem, setProblem] = useState("");
  const [discarding, setDiscarding] = useState(false);
  const [pane, setPane] = useState<Pane>("canvas");
  const [leftTab, setLeftTab] = useState<LeftTab>("add");
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewPreset, setPreviewPreset] = useState<PreviewDataPreset>("sample");
  const [studioMode, setStudioMode] = useState<"edit" | "preview">("edit");
  const [selection, setSelection] = useState<StudioSelection>(NO_SELECTION);
  const [insertAt, setInsertAt] = useState<number | null>(null);
  const [zoom, setZoom] = useState<Zoom>("fit");
  const [showSignersDrawer, setShowSignersDrawer] = useState<boolean>(false);
  const [selectedSignerId, setSelectedSignerId] = useState<string>("s1");
  const [fieldPlacement, setFieldPlacement] = useState<FieldPlacement>("end");
  const [livePreview, setLivePreview] = useLivePreviewPreference(context.userId);
  const [pageViewChoice, setPageViewChoice] = usePageViewPreference(context.userId);
  // Page view on a wide screen: the Tools and Inspector panels can be hidden, so the pages get the room (Focus hides both).
  const sidePanels = usePanelVisibility(context.userId);
  const [announcement, setAnnouncement] = useState({ text: "", count: 0 });
  const failure = useRef("");
  const stage = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const scrollToSelection = useRef(false);
  // Page view: the page in view while scrolling, a token that asks it to focus a restored selection, and the row a
  // palette block would drop at (read from the last pointer position).
  const [visiblePage, setVisiblePage] = useState<number | null>(null);
  const [focusToken, setFocusToken] = useState(0);
  const pageDropIndex = useRef<number | null>(null);
  const onError = useCallback((error: unknown) => {
    failure.current = safeMessage(error);
  }, []);
  const saver = useSaveTemplateLibrary(onError);
  const { open: openEditor, opening } = useOpenWhenListed(
    library.items.map((candidate) => candidate.id),
    (id) => `${base}/${id}`,
  );

  // What is saved, and what the user changed on top of it. An edit equal to what is saved is no edit at all, so the
  // page goes back to showing the organization's copy (also after a save, once the organization has refreshed).
  const baseline = useMemo(
    () => (item ? valueOfTemplate(item) : valueOfStarter(starter!, kind)),
    [item, starter, kind],
  );
  // Undo/redo covers every design edit; saving keeps the steps, Discard clears them.
  const history = useEditHistory<Edits>({});
  const edits = history.state;
  const setEdits = history.set;
  useUndoRedoShortcuts(history, !readOnly);
  const value =
    edits.value && !valuesEqual(edits.value, baseline) ? edits.value : baseline;
  const savedName = item?.name ?? starter?.name ?? "";
  const name =
    edits.name !== undefined && edits.name !== savedName
      ? edits.name
      : savedName;
  const dirty = value !== baseline || name !== savedName;
  const nameError =
    item && name !== savedName
      ? nameProblem(library, kind, name, item.id)
      : null;

  const schema = value.layoutSchemaV2;
  const effectivePdfLayout = useMemo(
    () => effectivePreviewLayout(organization, value),
    [organization, value],
  );
  // A row or block that was deleted (or undone away) is no longer selected.
  const live = liveSelection(schema, selection);

  const wide = useMediaQuery(WIDE_QUERY);
  const phone = useMediaQuery(PHONE_QUERY);
  // The live preview pane sits beside the sheet on wide screens; narrow ones keep the PDF Preview dialog.
  // The page view IS the real PDF, so the pane beside the sheet would draw the same thing twice.
  const pageViewOn = pageViewChoice && !!schema;
  const showLive = wide && !!schema && livePreview && !pageViewOn && studioMode === "edit";
  const preview = useTemplatePreview({
    org: organization,
    kind,
    value,
    active: previewOpen || !schema || showLive || studioMode === "preview",
    previewPreset,
  });
  const hasLogo =
    typeof organization.logo_url === "string" && organization.logo_url !== "";
  // Reading the failure here marks it as shown inline, so it is not also toasted.
  const shownProblem = problem || saver.error;
  const busy = saver.pending || opening;

  /** Saves a library the model accepted. Resolves `null` on success, otherwise the reason in plain words. */
  async function commit(
    result: LibraryResult,
    message: string,
  ): Promise<string | null> {
    if (!result.ok) return result.message;
    failure.current = "";
    if (await saver.save(result.library, message)) return null;
    return failure.current || "The template could not be saved. Try again.";
  }

  async function save() {
    if (!item || readOnly || !dirty || nameError) return;
    const error = await commit(
      updateTemplate(
        library,
        item.id,
        {
          name: name !== savedName ? name : undefined,
          config: value.config,
          pdfLayout: value.pdfLayout,
          layoutSchemaV2: value.layoutSchemaV2,
        },
      ),
      "Template saved.",
    );
    setProblem(error ?? "");
  }

  async function saveAsNew() {
    if (!item || readOnly) return;
    // The copy carries what is on screen; the template it came from keeps its saved design.
    const drafted = updateTemplate(
      library,
      item.id,
      {
        config: value.config,
        pdfLayout: value.pdfLayout,
        layoutSchemaV2: value.layoutSchemaV2,
      },
    );
    if (!drafted.ok) {
      setProblem(drafted.message);
      return;
    }
    const current = drafted.library.items.find(
      (candidate) => candidate.id === item.id,
    );
    if (!current) return;
    const copy = duplicateTemplate(
      { ...current, name: nameError ? savedName : name.trim() || savedName },
      library,
    );
    const error = await commit(
      addTemplate(library, copy),
      "Template saved as a new template.",
    );
    setProblem(error ?? "");
    if (!error) openEditor(copy.id);
  }

  async function customise() {
    if (!starter || !canEdit) return;
    const created = createTemplate(
      customName(starter.name, kind, library),
      kind,
      starter.id,
    );
    const error = await commit(
      addTemplate(library, created),
      "Template created.",
    );
    setProblem(error ?? "");
    if (!error) openEditor(created.id);
  }

  async function changeDefault(checked: boolean) {
    if (!item) return;
    const category = categoryOf(item);
    const typeName = category ? letterTypeLabel(category) : "";
    const error = await commit(
      setDefault(library, kind, checked ? item.id : null, category),
      checked
        ? typeName
          ? `${item.name} is now the default for ${typeName}.`
          : `${item.name} is now the default for new ${many}.`
        : typeName
          ? `${typeName} no longer has a default template.`
          : `New ${many} start from the plain design again.`,
    );
    setProblem(error ?? "");
  }

  /** Files a letter template under a letter type (empty: none). It saves on its own, like the default switch; the design draft is untouched. */
  async function changeLetterType(next: string) {
    if (!item) return;
    const error = await commit(
      updateTemplate(library, item.id, { category: next || null }),
      next
        ? `${item.name} is now a ${letterTypeLabel(next).toLowerCase()} template.`
        : `${item.name} no longer has a letter type.`,
    );
    setProblem(error ?? "");
  }

  /* ----------------------------------------------------------- the design */

  const announce = useCallback((text: string) => {
    setAnnouncement((previous) => ({ text, count: previous.count + 1 }));
  }, []);

  /** Applies a change to the canvas design as one edit (or merges it into the last one with the same `source`). */
  const editSchema: EditSchema = (change, options) => {
    if (readOnly) return;
    setEdits((prev) => {
      const cur = prev.value ?? baseline;
      if (!cur.layoutSchemaV2) return prev;
      const next = change(cur.layoutSchemaV2);
      if (next === cur.layoutSchemaV2) return prev;
      return { ...prev, value: valueOfSchema(next, kind, cur.pdfLayout) };
    }, options?.source);
    if (options?.announce) announce(options.announce);
  };

  const select = (next: StudioSelection, scroll = false) => {
    scrollToSelection.current = scroll;
    setSelection(next);
    // Picking something on the sheet means the inspector is wanted, not the signers drawer.
    setShowSignersDrawer(false);
  };

  // Selecting from the outline brings the row or block into view on the sheet.
  useEffect(() => {
    if (!scrollToSelection.current) return;
    scrollToSelection.current = false;
    const selector = live.blockId
      ? `[data-block-id="${live.blockId}"]`
      : live.rowId
        ? `[data-row-id="${live.rowId}"]`
        : null;
    const target = selector ? stage.current?.querySelector(selector) : null;
    target?.scrollIntoView?.({ block: "nearest" });
  }, [live.rowId, live.blockId]);

  const addItem = (item: PaletteItem, at?: number) => {
    if (readOnly || !schema) return;
    const index = at ?? insertionIndex(schema, live, insertAt);
    const added =
      item.kind === "block"
        ? addBlockAt(schema, index, item.type as TemplateBlock["type"])
        : addTwoColumnRowAt(schema, index);
    const label =
      item.kind === "block" ? blockLabel(item.type) : "2-column row";
    const position = added.schema.rows.findIndex(
      (row) => row.id === added.rowId,
    );
    editSchema(() => added.schema, {
      announce: `${label} added as row ${position + 1}.`,
    });
    select({ rowId: added.rowId, blockId: added.blockId }, true);
    setInsertAt(null);
    if (!wide) setPane("canvas");
  };

  const togglePageBreakOf = (rowId: string) => {
    const row = schema?.rows.find((candidate) => candidate.id === rowId);
    if (!row) return;
    const number = (schema?.rows.indexOf(row) ?? 0) + 1;
    editSchema(
      (current) => setPageBreak(current, rowId, !row.pageBreakBefore),
      {
        announce: row.pageBreakBefore
          ? `Page break removed from row ${number}.`
          : `Page break added before row ${number}.`,
      },
    );
  };

  const moveRowTo = (from: number, to: number) => {
    if (!schema) return;
    const row = schema.rows[from];
    editSchema((current) => moveRow(current, from, to), {
      announce: row
        ? `${rowLabel(row)} moved from position ${from + 1} to ${to + 1}.`
        : undefined,
    });
  };

  // What a delete took away from the selection (`before`): when Undo brings it back, the
  // selection (and, in the page view, the focus) goes back to it. `armed` once the render without it has happened;
  // a delete that did not take the selection with it (`before` is still there) is forgotten at once.
  const removedSelection = useRef<{
    before: StudioSelection;
    /** The design the command ran on: an effect still holding it has not seen the command's result yet. */
    from: TemplateLayoutSchema | undefined;
    armed: boolean;
  } | null>(null);
  const selectForCommand = (next: StudioSelection, scroll?: boolean) => {
    removedSelection.current = { before: live, from: schema, armed: false };
    select(next, scroll);
  };
  useEffect(() => {
    const saved = removedSelection.current;
    if (!saved) return;
    const back = liveSelection(schema, saved.before);
    const present = sameSelection(back, saved.before);
    if (!saved.armed) {
      if (schema === saved.from) return;
      if (present) removedSelection.current = null;
      else saved.armed = true;
      return;
    }
    if (!present || !saved.before.rowId) return;
    removedSelection.current = null;
    setSelection(saved.before);
    setFocusToken((token) => token + 1);
  }, [schema]);

  // Move, duplicate and delete for rows and blocks: the inspector, the canvas shortcuts, the toolbar and the Outline.
  const commands = useRowCommands({
    schema,
    readOnly,
    edit: editSchema,
    select: selectForCommand,
    undo: history.undo,
    scrollerRef: scroller,
  });

  const openInsertAt = (index: number) => {
    setInsertAt(index);
    setLeftTab("add");
    if (!wide) setPane("tools");
  };

  const outlineActions = {
    onSelect: (next: StudioSelection) => {
      select(next, true);
      if (!wide) setPane("inspector");
    },
    onMoveRow: moveRowTo,
    onToggleVisible: (rowId: string) => {
      const row = schema?.rows.find((candidate) => candidate.id === rowId);
      if (!row || !schema) return;
      const visible = row.visible === false;
      editSchema((current) => setRowVisible(current, rowId, visible), {
        announce: `Row ${schema.rows.indexOf(row) + 1} ${visible ? "shown" : "hidden"}.`,
      });
    },
    onDuplicate: (rowId: string) => commands.duplicateRow(rowId),
    onDelete: (rowId: string) => commands.removeRow(rowId),
    onTogglePageBreak: togglePageBreakOf,
    onAddPage: () => {
      if (!schema) return;
      const added = addPageAt(schema);
      editSchema(() => added.schema, {
        announce: `Page ${pageCountOf(added.schema)} added.`,
      });
      select({ rowId: added.rowId, blockId: added.blockId }, true);
    },
    onInsertAt: openInsertAt,
  };

  const editPageConfig = (patch: Partial<PageConfig>, source?: string) =>
    editSchema(
      (current) => ({
        ...current,
        pageConfig: { ...current.pageConfig, ...patch },
      }),
      { source: source ? `page:${source}` : undefined },
    );
  const editBrandConfig = (patch: Partial<BrandConfig>, source?: string) =>
    editSchema(
      (current) => ({
        ...current,
        brandConfig: { ...current.brandConfig, ...patch },
      }),
      { source: source ? `brand:${source}` : undefined },
    );

  /* ------------------------------------------------------- signers, fields */

  // Signers and fields live in the layout, so they save, undo and compare like every other edit.
  const signers: TemplateSigner[] = getSigners(schema);
  const activeSignerId = signers.some((s) => s.id === selectedSignerId)
    ? selectedSignerId
    : (signers[0]?.id ?? "");

  // "After the selected row" needs a selected row; without one the field goes to the end.
  const selectedRow = schema?.rows.find((row) => row.id === live.rowId);
  const selectedRowNumber = selectedRow ? (schema?.rows.indexOf(selectedRow) ?? 0) + 1 : 0;
  const handleAddField = (fieldType: StudioFieldType, signerId: string) => {
    const after = fieldPlacement === "after" && selectedRow;
    editSchema(
      (current) =>
        addField(
          current,
          fieldType,
          signerId,
          after ? selectedRowNumber : undefined,
        ),
      {
        announce: after
          ? `Field added after row ${selectedRowNumber}.`
          : "Field added at the end of the page.",
      },
    );
  };

  const handleAddSigner = () => {
    if (readOnly || !schema) return;
    const added = addSigner(schema);
    editSchema(() => added.schema);
    setSelectedSignerId(added.signerId);
  };

  const handleUpdateSigner = (
    signerId: string,
    patch: Partial<Omit<TemplateSigner, "id">>,
  ) =>
    editSchema((current) => updateSigner(current, signerId, patch), {
      source: "signers",
    });

  const handleRemoveSigner = (signerId: string) =>
    editSchema((current) => removeSigner(current, signerId));

  /* ------------------------------------------------------------ zoom, page */

  const { width: stageWidth } = useElementSize(stage);
  const sheetWidthMm = schema ? sheetSizeMm(schema.pageConfig).width : 210;
  const scale =
    zoom === "fit" ? fitScale(sheetWidthMm, stageWidth - FIT_GUTTER_PX) : zoom;
  const pageCount = schema ? pageCountOf(schema) : 1;
  const currentPage = schema ? pageOfRow(schema, live.rowId) : 1;

  // The page view draws the real PDF (with the engine's layout report) at the zoom on screen.
  // Fit is not held to the manual minimum (a narrow phone pane must still show the whole page width).
  const pageScale =
    zoom === "fit"
      ? fitPageScale(sheetWidthMm, stageWidth - FIT_GUTTER_PX)
      : clampPageScale(zoom);
  const pageModel = usePageView({
    org: organization,
    kind,
    value,
    scale: pageScale,
    active: pageViewOn,
  });
  const shownLayout = pageModel.shown?.layout ?? null;
  const pageViewPages =
    shownLayout?.pages.length || pageModel.shown?.pages.length || pageCount;
  // The toolbar's page number follows the scroll (the page most in view); before the pages report, the selection's page.
  const pageInView = Math.min(
    pageViewPages,
    visiblePage ?? pageOfSelection(shownLayout, live),
  );
  const pageStale = (pageModel as PageViewModel & { stale?: boolean }).stale === true;
  const goToNextPage = () => {
    const next = pageInView >= pageViewPages ? 1 : pageInView + 1;
    scrollToPage(
      scroller.current,
      stage.current
        ?.querySelector(`.page-view-frame[data-page="${next - 1}"]`)
        ?.closest(".page-view-page") ?? null,
    );
  };
  // A click or Enter on the page footer clears selection so the right inspector opens Document & Letterhead settings.
  const openDocumentSettings = () => {
    setStudioMode("edit");
    setSelection(NO_SELECTION);
    if (!wide) setPane("inspector");
    else if (!sidePanels.panels.inspector) sidePanels.setInspector(true);
    focusDocumentFooter();
  };

  const isDefault = !!item && isDefaultTemplate(library, item);
  const itemType = item ? categoryOf(item) : null;
  const status = dirty ? "Unsaved changes" : "All changes saved";

  const saveActions = readOnly ? null : phone ? (
    // One compact row under 640px: status, a "More actions" menu (nothing is dropped) and Save.
    <div className="tpl-save-compact">
      <span role="status" className="tpl-status">
        {status}
      </span>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <IconButton type="button" variant="secondary" label="More save actions">
            <Ellipsis aria-hidden="true" />
          </IconButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" side="top">
          <DropdownMenuItem
            disabled={busy}
            description={isDefault ? "On. Select to turn it off." : "Off. Select to turn it on."}
            onSelect={() => void changeDefault(!isDefault)}
          >
            {itemType
              ? `Use as default for ${letterTypeLabel(itemType)}`
              : `Use as default for ${many}`}
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!dirty || busy}
            onSelect={() => setDiscarding(true)}
          >
            Discard
          </DropdownMenuItem>
          <DropdownMenuItem disabled={busy} onSelect={() => void saveAsNew()}>
            Save as new
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Button
        type="submit"
        pending={saver.pending}
        disabled={!dirty || !!nameError || opening}
      >
        Save
      </Button>
    </div>
  ) : (
    <>
      <span role="status" className="tpl-status">
        {status}
      </span>
      <div className="tpl-default-toggle">
        <label htmlFor="tpl-default" className="tpl-check-label">
          <Input
            id="tpl-default"
            type="checkbox"
            className="tpl-checkbox"
            checked={isDefault}
            disabled={busy}
            onChange={(event) => void changeDefault(event.target.checked)}
          />
          <span>
            {itemType
              ? `Use as default for ${letterTypeLabel(itemType)}`
              : `Use as default for ${many}`}
          </span>
        </label>
      </div>
      <Button
        variant="secondary"
        disabled={!dirty || busy}
        onClick={() => setDiscarding(true)}
      >
        Discard
      </Button>
      <Button
        variant="secondary"
        disabled={busy}
        onClick={() => void saveAsNew()}
      >
        Save as new
      </Button>
      <Button
        type="submit"
        pending={saver.pending}
        disabled={!dirty || !!nameError || opening}
      >
        Save
      </Button>
    </>
  );

  return (
    <FormPage
      title={readOnly ? "View template" : "Edit template"}
      breadcrumbs={
        <Breadcrumbs
          bare
          items={[
            { label: "Document templates", href: galleryHref },
            { label: savedName },
          ]}
        />
      }
      actions={
        <span className="tpl-header-badges">
          <Badge tone="info">{`${
            kind === "quote"
              ? "Quote"
              : kind === "invoice"
                ? "Invoice"
                : kind === "receipt"
                  ? "Receipt"
                  : "Letter"
          } template`}</Badge>
          {starter && <Badge tone="neutral">Starter</Badge>}
        </span>
      }
      wide
      unsaved={dirty && !opening}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      saveActions={saveActions}
    >
      {starter && (
        <InlineAlert
          tone="info"
          action={
            canEdit ? (
              <Button size="sm" onClick={() => void customise()} pending={busy}>
                Customise this starter
              </Button>
            ) : undefined
          }
        >
          {canEdit
            ? "This is a starter. Starters are built in and cannot be changed. Customise it to make a template of your own."
            : "This is a starter. Starters are built in and cannot be changed."}
        </InlineAlert>
      )}
      {item && !canEdit && (
        <InlineAlert tone="info">
          You can look at this template. Only owners and admins can change it.
        </InlineAlert>
      )}
      <TemplateProblemAlert
        problem={shownProblem}
        item={item}
        name={name}
        schema={schema}
        busy={busy}
        onDiscardEdits={() => {
          history.reset({});
          setProblem("");
          setSelection(NO_SELECTION);
        }}
        onSaveCopy={saveAsNew}
      />
      <TemplateSizeMeter schema={schema} />

      {/* Enter in a text box must not save the whole template; display: contents keeps the layout as it was. */}
      <div className="studio-keys" role="presentation" onKeyDown={studioEnterKey}>
      <div className="studio-topbar">
        <div className="tpl-name-row">
          <div className="flex flex-col gap-1 min-w-0">
            <Input
              type="text"
              aria-label="Template name"
              placeholder="Template name"
              title={starter ? "Starters cannot be renamed." : undefined}
              value={name}
              maxLength={TEMPLATE_TEXT_LIMITS.name}
              disabled={readOnly}
              autoComplete="off"
              aria-invalid={nameError ? true : undefined}
              aria-describedby={nameError ? "tpl-name-error" : undefined}
              onChange={(event) =>
                setEdits(
                  (previous) => ({ ...previous, name: event.target.value }),
                  "name",
                )
              }
            />
            {nameError && (
              <p id="tpl-name-error" className="text-xs text-destructive m-0" role="alert">
                {nameError}
              </p>
            )}
          </div>
          {kind === "letter" && item && (
            <FormField
              label="Letter type"
              hint="Each letter type can have its own default template."
            >
              <Select
                value={itemType ?? ""}
                disabled={readOnly || busy}
                onChange={(event) => void changeLetterType(event.target.value)}
              >
                {LETTER_TYPE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
                {itemType &&
                  !LETTER_TYPE_OPTIONS.some((option) => option.value === itemType) && (
                    <option value={itemType}>{itemType}</option>
                  )}
              </Select>
            </FormField>
          )}
        </div>
        <div className="studio-topbar-actions">
          {!readOnly && (
            <>
              <Button
                variant="secondary"
                size="sm"
                disabled={!history.canUndo}
                onClick={history.undo}
                title="Undo (Ctrl+Z)"
              >
                <Undo2 aria-hidden="true" />
                Undo
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={!history.canRedo}
                onClick={history.redo}
                title="Redo (Ctrl+Shift+Z)"
              >
                <Redo2 aria-hidden="true" />
                Redo
              </Button>
            </>
          )}
          {schema ? (
            <>
              <ButtonGroup label="Studio mode" className="studio-mode-switch">
                <Button
                  size="sm"
                  variant={studioMode === "edit" ? "primary" : "secondary"}
                  aria-pressed={studioMode === "edit"}
                  onClick={() => setStudioMode("edit")}
                >
                  Edit
                </Button>
                <Button
                  size="sm"
                  variant={studioMode === "preview" ? "primary" : "secondary"}
                  aria-pressed={studioMode === "preview"}
                  onClick={() => {
                    setStudioMode("preview");
                    if (!wide) setPane("canvas");
                  }}
                >
                  <Eye aria-hidden="true" />
                  Preview
                </Button>
              </ButtonGroup>
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button variant="secondary" size="sm">
                    View
                    <ChevronDown aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    description={!pageViewOn ? "Active. Interactive block editor." : "Switch to interactive block editor."}
                    onSelect={() => {
                      setPageViewChoice(false);
                      setStudioMode("edit");
                    }}
                  >
                    Interactive canvas
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    description={pageViewOn ? "Active. Edit regions on real PDF pages." : "Edit directly on rendered PDF pages."}
                    onSelect={() => {
                      setPageViewChoice(true);
                      setStudioMode("edit");
                    }}
                  >
                    Page view
                  </DropdownMenuItem>
                  {wide && !pageViewOn && (
                    <DropdownMenuItem
                      description={livePreview ? "Showing PDF beside sheet." : "Show PDF beside the sheet."}
                      onSelect={() => {
                        setStudioMode("edit");
                        setLivePreview(!livePreview);
                      }}
                    >
                      {livePreview ? "Hide side-by-side Live preview" : "Show side-by-side Live preview"}
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onSelect={() => setPreviewOpen(true)}>
                    Open PDF Preview dialog
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={openDocumentSettings}>
                    Page &amp; Letterhead settings
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    description={
                      previewPreset === "sample"
                        ? "Active. Standard sample invoice/quote."
                        : "Switch preview record to standard sample."
                    }
                    onSelect={() => setPreviewPreset("sample")}
                  >
                    Preview data: Standard sample
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    description={
                      previewPreset === "full_charges"
                        ? "Active. Sample with discount, tax, shipping & round off."
                        : "Test totals with discount, shipping & round off."
                    }
                    onSelect={() => setPreviewPreset("full_charges")}
                  >
                    Preview data: Full charges
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    description={
                      previewPreset === "sparse"
                        ? "Active. Tests empty optional fields collapse cleanly."
                        : "Test sparse record with empty optional fields."
                    }
                    onSelect={() => setPreviewPreset("sparse")}
                  >
                    Preview data: Sparse record
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          ) : (
            <Button variant="secondary" size="sm" onClick={() => setPreviewOpen(true)}>
              <Eye aria-hidden="true" />
              PDF Preview
            </Button>
          )}
          {item && (
            <VersionHistoryButton
              item={item}
              dirty={dirty}
              onDiscardEdits={() => {
                history.reset({});
                setProblem("");
                setSelection(NO_SELECTION);
              }}
            />
          )}
          {schema && (
            <Button
              size="sm"
              variant={showSignersDrawer ? "primary" : "secondary"}
              aria-pressed={showSignersDrawer}
              onClick={() => setShowSignersDrawer((prev) => !prev)}
            >
              Signers &amp; Fields
            </Button>
          )}
        </div>
        {!wide && schema && (
          <ButtonGroup label="Editor view" className="tpl-pane-switch">
            <Button
              variant="secondary"
              aria-pressed={pane === "tools"}
              onClick={() => setPane("tools")}
            >
              Tools
            </Button>
            <Button
              variant="secondary"
              aria-pressed={pane === "canvas"}
              onClick={() => setPane("canvas")}
            >
              Canvas
            </Button>
            <Button
              variant="secondary"
              aria-pressed={pane === "inspector"}
              onClick={() => setPane("inspector")}
            >
              Inspector
            </Button>
          </ButtonGroup>
        )}
      </div>

      {schema ? (
        <StudioDndProvider
          schema={schema}
          readOnly={readOnly}
          onMoveRow={moveRowTo}
          // In the page view the row comes from the last pointer position (dnd-kit's collision lags a fast jump).
          onPaletteDrop={(dropped, index) =>
            addItem(
              dropped,
              (pageViewOn ? pageDropIndex.current : null) ?? index,
            )
          }
        >
          <div
            className="studio-shell"
            data-wide={wide || undefined}
            data-preview={showLive || undefined}
            data-tools-hidden={(pageViewOn && wide && !sidePanels.panels.tools) || undefined}
            data-inspector-hidden={(pageViewOn && wide && !sidePanels.panels.inspector) || undefined}
            data-pane={wide ? undefined : pane}
          >
            <div className="studio-pane studio-pane-tools">
              <StudioLeftRail
                tab={leftTab}
                onTabChange={setLeftTab}
                schema={schema}
                selection={live}
                readOnly={readOnly}
                insertAt={insertAt}
                outline={outlineActions}
                capabilityContext={capabilityContext}
                onAdd={(picked) => addItem(picked)}
                onPageBreak={() => live.rowId && togglePageBreakOf(live.rowId)}
                onCancelInsert={() => setInsertAt(null)}
              />
            </div>
            <div className="studio-pane studio-pane-canvas">
              {studioMode === "preview" ? (
                <div className="studio-stage-preview-wrap" data-testid="studio-stage-preview">
                  <PdfPreviewFrame preview={preview} className="studio-stage-preview" />
                </div>
              ) : pageViewOn ? (
                <PageViewToolbar
                  scale={pageScale}
                  fitting={zoom === "fit"}
                  onZoomChange={setZoom}
                  onFit={() => setZoom("fit")}
                  currentPage={pageInView}
                  totalPages={pageViewPages}
                  updating={!pageModel.error && (pageModel.updating || pageStale)}
                  failed={!!pageModel.error}
                  onNextPage={goToNextPage}
                  panels={
                    wide
                      ? {
                          tools: sidePanels.panels.tools,
                          inspector: sidePanels.panels.inspector,
                          onToolsChange: sidePanels.setTools,
                          onInspectorChange: sidePanels.setInspector,
                          onFocusChange: (focus) => {
                            sidePanels.setFocus(focus);
                            if (focus) setZoom("fit");
                          },
                        }
                      : undefined
                  }
                />
              ) : (
                <StudioToolbar
                  scale={scale}
                  fitting={zoom === "fit"}
                  onZoomChange={setZoom}
                  onFit={() => setZoom("fit")}
                  currentPage={currentPage}
                  totalPages={pageCount}
                />
              )}
              {/* Focusable so a click on the sheet puts the keyboard here: Delete, Ctrl+D and Alt+Arrows act on the row. */}
              {studioMode === "edit" && (
              /* eslint-disable-next-line jsx-a11y/no-static-element-interactions */
              <div
                ref={scroller}
                className="studio-canvas-scroll"
                tabIndex={readOnly ? undefined : -1}
                onKeyDown={(event) => {
                  if (readOnly) return;
                  canvasShortcut(event, live.rowId, {
                    remove: (rowId) => commands.removeRow(rowId, { focus: true }),
                    duplicate: (rowId) => commands.duplicateRow(rowId, { focus: true }),
                    move: (rowId, delta) => commands.moveRow(rowId, delta, { focus: true }),
                  });
                }}
              >
                <div ref={stage} className="studio-canvas-stage">
                  {pageViewOn ? (
                    <PageView
                      schema={schema}
                      model={pageModel}
                      selection={live}
                      onSelect={(next, via) => {
                        select(next);
                        if (via === "pointer" && !wide) setPane("inspector");
                      }}
                      readOnly={readOnly}
                      commands={commands}
                      onMoveRow={moveRowTo}
                      zoom={zoomOf(pageScale)}
                      onZoomStep={(steps) =>
                        setZoom((previous) =>
                          stepZoom(
                            previous === "fit" ? pageScale : previous,
                            steps,
                          ),
                        )
                      }
                      onEditBlock={() => {
                        if (!wide) setPane("inspector");
                        else if (!sidePanels.panels.inspector) sidePanels.setInspector(true);
                        focusInspectorEditor();
                      }}
                      onOpenInspector={() => {
                        if (!wide) setPane("inspector");
                        else if (!sidePanels.panels.inspector) sidePanels.setInspector(true);
                        focusInspector();
                      }}
                      onInsertAt={openInsertAt}
                      announce={announce}
                      onOpenDocument={openDocumentSettings}
                      onVisiblePageChange={setVisiblePage}
                      focusToken={focusToken}
                      paletteDropRef={pageDropIndex}
                    />
                  ) : readOnly ? (
                    <DocumentCanvas
                      schema={schema}
                      sampleMode={true}
                      selectedBlockId={live.blockId}
                      onSelectBlock={(blockId) => {
                        const row = schema.rows.find((candidate) =>
                          candidate.columns.some(
                            (column) => column.block.id === blockId,
                          ),
                        );
                        select({ rowId: row?.id ?? null, blockId });
                      }}
                      scale={scale}
                      organization={organization}
                      pdfLayout={effectivePdfLayout}
                    />
                  ) : (
                    <DndCanvasContainer
                      schema={schema}
                      selection={live}
                      onSelect={(next) => {
                        select(next);
                        if (!wide) setPane("inspector");
                      }}
                      onEdit={editSchema}
                      onInsertAt={openInsertAt}
                      rowCommands={commands}
                      scale={scale}
                      organization={organization}
                      pdfLayout={effectivePdfLayout}
                    />
                  )}
                </div>
              </div>
              )}
            </div>
            {showLive && (
              <div className="studio-pane studio-pane-preview">
                <h2 className="studio-preview-title">Live preview</h2>
                <div className="studio-preview-body">
                  <PdfPreviewFrame preview={preview} />
                </div>
              </div>
            )}
            <div className="studio-pane studio-pane-inspector">
              {showSignersDrawer ? (
                <SignersFieldDrawer
                  signers={signers}
                  selectedSignerId={activeSignerId}
                  onSelectSigner={setSelectedSignerId}
                  onAddField={handleAddField}
                  onAddSigner={handleAddSigner}
                  onUpdateSigner={handleUpdateSigner}
                  onRemoveSigner={handleRemoveSigner}
                  onClose={() => setShowSignersDrawer(false)}
                  readOnly={readOnly}
                  placement={fieldPlacement}
                  onPlacementChange={setFieldPlacement}
                  selectedRowLabel={
                    selectedRow
                      ? `row ${selectedRowNumber}: ${rowLabel(selectedRow)}`
                      : null
                  }
                />
              ) : (
                <section className="studio-inspector" aria-label="Inspector">
                  <InspectorPane
                    schema={schema}
                    selection={live}
                    readOnly={readOnly}
                    onEdit={editSchema}
                    organization={organization}
                    hasLogo={hasLogo}
                    onPageConfig={editPageConfig}
                    onBrandConfig={editBrandConfig}
                    onCustomFields={(customFields) =>
                      editSchema(
                        (current) => ({
                          ...current,
                          customFields: customFields.length
                            ? customFields
                            : undefined,
                        }),
                        { source: "custom-fields" },
                      )
                    }
                    onBlockChange={(next: TemplateLayoutSchema) =>
                      editSchema(() => next, {
                        source: `block:${live.blockId ?? ""}`,
                      })
                    }
                    onSelect={(next) => select(next, true)}
                    commands={commands}
                  />
                </section>
              )}
            </div>
          </div>
        </StudioDndProvider>
      ) : (
        <PdfPreviewFrame preview={preview} />
      )}
      </div>
      <p className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement.text}
        {announcement.count % 2 === 0 ? "" : "​"}
      </p>

      <PreviewDialog
        open={previewOpen}
        onOpenChange={setPreviewOpen}
        preview={preview}
      />
      <ConfirmDialog
        open={discarding}
        title="Discard changes?"
        description="Your unsaved changes to this template will be lost. The saved template stays as it is."
        confirmLabel="Discard changes"
        onConfirm={() => {
          history.reset({});
          setProblem("");
          setSelection(NO_SELECTION);
        }}
        onOpenChange={setDiscarding}
      />
    </FormPage>
  );
}
