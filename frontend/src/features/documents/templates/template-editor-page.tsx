import { useCallback, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { Eye } from "lucide-react";
import {
  Badge,
  Breadcrumbs,
  Button,
  ButtonGroup,
  ConfirmDialog,
  ErrorState,
  FormField,
  Input,
  InlineAlert,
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
import { KIND_LABEL } from "./template-labels";
import {
  customName,
  nameProblem,
  useOpenWhenListed,
} from "./template-names";
import {
  TEMPLATE_KINDS,
  TEMPLATE_TEXT_LIMITS,
  addTemplate,
  createTemplate,
  duplicateTemplate,
  setDefault,
  starterById,
  updateTemplate,
  type LibraryResult,
  type Starter,
  type TemplateItem,
  type TemplateKind,
} from "./template-model";
import { TemplateSettingsPanel } from "./template-settings-panel";
import { DocumentCanvas } from "./canvas/document-canvas";
import { DndCanvasContainer } from "./dnd/dnd-canvas";
import { PageThumbnailRail } from "./studio/page-thumbnail-rail";
import { StudioToolbar, type StudioTool } from "./studio/studio-toolbar";
import {
  SignersFieldDrawer,
  type SignerDef,
  type StudioFieldType,
} from "./studio/signers-field-drawer";
import type { LayoutGridRow } from "./types/template-schema";
import {
  valueOfStarter,
  valueOfTemplate,
  valuesEqual,
  type TemplateValue,
} from "./template-value";
import { MEDIUM_QUERY, WIDE_QUERY, useMediaQuery } from "./use-media-query";
import "./templates.css";
import "./studio/studio.css";

/**
 * `/org/:id/documents/templates/:templateId`: the template editor. `:templateId` is one of the organization's own
 * templates, or a starter id for a read-only view (`?kind=` picks the document type for a starter, quotes by default).
 */
export default function TemplateEditorPage() {
  const { templateId = "" } = useParams();
  const { library } = useDocumentTemplates();
  const [params] = useSearchParams();
  const { context } = useWorkspace();
  const item = library.items.find((candidate) => candidate.id === templateId);
  const starter = item ? undefined : starterById(templateId);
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

type Pane = "settings" | "preview";
type Edits = { value?: TemplateValue; name?: string };

function TemplateEditor({
  item,
  starter,
  kind,
}: {
  item: TemplateItem | null;
  starter: Starter | null;
  kind: TemplateKind;
}) {
  const { context, organization } = useWorkspace();
  const { library, orgMeta, canEdit } = useDocumentTemplates();
  const base = `/org/${context.orgId}/documents/templates`;
  const galleryHref = kind === "quote" ? base : `${base}?kind=${kind}`;
  const many = KIND_LABEL[kind].many;
  const readOnly = !canEdit || !item;

  const [problem, setProblem] = useState("");
  const [discarding, setDiscarding] = useState(false);
  const [pane, setPane] = useState<Pane>("settings");
  const [settingsCollapsed, setSettingsCollapsed] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewMode, setPreviewMode] = useState<"canvas" | "pdf">("pdf");
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null);
  const [scale, setScale] = useState<number>(1.0);
  const [activePage, setActivePage] = useState<number>(1);
  const [showSignersDrawer, setShowSignersDrawer] = useState<boolean>(false);
  const [selectedSignerId, setSelectedSignerId] = useState<string>("s1");
  const [activeTool, setActiveTool] = useState<StudioTool>("select");
  const [signers, setSigners] = useState<SignerDef[]>([
    { id: "s1", name: "Al Rook (Subcontractor)", role: "subcontractor" },
    { id: "s2", name: "Arabtec (Main Contractor)", role: "main_contractor" },
  ]);
  const failure = useRef("");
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
  const [edits, setEdits] = useState<Edits>({});
  const value =
    edits.value && !valuesEqual(edits.value, baseline) ? edits.value : baseline;
  const savedName = item?.name ?? starter?.name ?? "";
  const name =
    edits.name !== undefined && edits.name !== savedName ? edits.name : savedName;
  const dirty = value !== baseline || name !== savedName;
  const nameError =
    item && name !== savedName
      ? nameProblem(library, kind, name, item.id)
      : null;

  const wide = useMediaQuery(WIDE_QUERY);
  const medium = useMediaQuery(MEDIUM_QUERY);
  const showInlinePreview = wide || (!medium && pane === "preview");
  const showSettings = medium || pane === "settings";
  const preview = useTemplatePreview({
    org: organization,
    kind,
    value,
    active: showInlinePreview || (previewOpen && !wide),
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
        orgMeta,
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
      orgMeta,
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
      addTemplate(library, copy, orgMeta),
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
      addTemplate(library, created, orgMeta),
      "Template created.",
    );
    setProblem(error ?? "");
    if (!error) openEditor(created.id);
  }

  async function changeDefault(checked: boolean) {
    if (!item) return;
    const error = await commit(
      setDefault(library, kind, checked ? item.id : null),
      checked
        ? `${item.name} is now the default for new ${many}.`
        : `New ${many} start from the plain design again.`,
    );
    setProblem(error ?? "");
  }

  const pageCount = useMemo(() => {
    if (!value.layoutSchemaV2?.rows) return 1;
    const breakCount = value.layoutSchemaV2.rows.filter(
      (r) => r.visible !== false && r.pageBreakBefore,
    ).length;
    return Math.max(1, breakCount + 1);
  }, [value.layoutSchemaV2]);

  const effectiveActivePage = Math.min(activePage, pageCount);

  const handleAddPage = () => {
    if (readOnly) return;
    const current = edits.value ?? baseline;
    if (!current?.layoutSchemaV2) return;
    const ts = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const newRow: LayoutGridRow = {
      id: `row_page_${ts}`,
      visible: true,
      pageBreakBefore: true,
      columns: [
        {
          id: `col_page_${ts}`,
          widthPct: 100,
          block: {
            type: "rich_text_section",
            id: `sec_${ts}`,
            title: "New Page Section",
            contentHtml: "<p>Add content here...</p>",
          },
        },
      ],
    };
    setActivePage(pageCount + 1);
    setEdits((prev) => {
      const cur = prev.value ?? baseline;
      if (!cur?.layoutSchemaV2) return prev;
      return {
        ...prev,
        value: {
          ...cur,
          layoutSchemaV2: {
            ...cur.layoutSchemaV2,
            rows: [...cur.layoutSchemaV2.rows, newRow],
          },
        },
      };
    });
  };

  const handleAddField = (fieldType: StudioFieldType, signerId: string) => {
    if (readOnly) return;
    const current = edits.value ?? baseline;
    if (!current?.layoutSchemaV2) return;
    const signer = signers.find((s) => s.id === signerId);
    const ts = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const newRow: LayoutGridRow = {
      id: `row_${ts}`,
      visible: true,
      columns: [
        {
          id: `col_${ts}`,
          widthPct: 100,
          block: {
            type: "signature_matrix",
            id: `sig_${ts}`,
            columns: [
              {
                label: fieldType === "signature" ? "Signature" : fieldType,
                name: signer?.name || "Signer",
                date: fieldType === "date_signed",
                stamp: true,
              },
            ],
          },
        },
      ],
    };
    setEdits((prev) => {
      const cur = prev.value ?? baseline;
      if (!cur?.layoutSchemaV2) return prev;
      return {
        ...prev,
        value: {
          ...cur,
          layoutSchemaV2: {
            ...cur.layoutSchemaV2,
            rows: [...cur.layoutSchemaV2.rows, newRow],
          },
        },
      };
    });
  };

  const handleAddSigner = () => {
    if (readOnly) return;
    const nextNum = signers.length + 1;
    const nextId = `s${nextNum}`;
    const newSigner: SignerDef = {
      id: nextId,
      name: `Signer ${nextNum}`,
      role: "witness",
    };
    setSigners((prev) => [...prev, newSigner]);
    setSelectedSignerId(nextId);
  };

  const isDefault = !!item && library.defaultByKind[kind] === item.id;
  const status = dirty ? "Unsaved changes" : "All changes saved";

  const saveActions = readOnly ? (
    starter && canEdit ? (
      <Button onClick={() => void customise()} pending={busy}>
        Customise this starter
      </Button>
    ) : null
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
          <span>{`Use as default for ${many}`}</span>
        </label>
      </div>
      <Button
        variant="secondary"
        disabled={!dirty || busy}
        onClick={() => setDiscarding(true)}
      >
        Discard
      </Button>
      <Button variant="secondary" disabled={busy} onClick={() => void saveAsNew()}>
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
        <InlineAlert tone="info">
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
      {shownProblem && <InlineAlert tone="error">{shownProblem}</InlineAlert>}

      <div className="tpl-name-row">
        <FormField
          label="Template name"
          error={nameError ?? undefined}
          hint={starter ? "Starters cannot be renamed." : undefined}
        >
          <Input
            type="text"
            value={name}
            maxLength={TEMPLATE_TEXT_LIMITS.name}
            disabled={readOnly}
            autoComplete="off"
            onChange={(event) =>
              setEdits((previous) => ({ ...previous, name: event.target.value }))
            }
          />
        </FormField>
        {!medium && (
          <ButtonGroup label="Editor view" className="tpl-pane-switch">
            <Button
              variant="secondary"
              aria-pressed={pane === "settings"}
              onClick={() => setPane("settings")}
            >
              Settings
            </Button>
            <Button
              variant="secondary"
              aria-pressed={pane === "preview"}
              onClick={() => setPane("preview")}
            >
              Preview
            </Button>
          </ButtonGroup>
        )}
        {medium && !wide && (
          <Button variant="secondary" onClick={() => setPreviewOpen(true)}>
            <Eye aria-hidden="true" />
            Preview
          </Button>
        )}
      </div>

      <div
        className="tpl-editor-grid"
        data-wide={wide || undefined}
        data-settings-collapsed={settingsCollapsed || undefined}
      >
        {showSettings && !settingsCollapsed && (
          <div className="tpl-editor-settings">
            <TemplateSettingsPanel
              kind={kind}
              value={value}
              readOnly={readOnly}
              org={organization}
              hasLogo={hasLogo}
              onChange={(next) =>
                setEdits((previous) => ({ ...previous, value: next }))
              }
            />
          </div>
        )}
        {showInlinePreview && (
          <div className="tpl-editor-preview">
            <div className="tpl-preview-mode-bar">
              <div className="tpl-mode-left">
                {wide && (
                  <Button
                    variant="secondary"
                    onClick={() => setSettingsCollapsed((c) => !c)}
                    title={
                      settingsCollapsed
                        ? "Show template settings"
                        : "Hide settings (Focus mode)"
                    }
                  >
                    {settingsCollapsed ? "Show Settings" : "Focus / Expand Canvas"}
                  </Button>
                )}
                <ButtonGroup label="Preview Mode">
                  <Button
                    variant={previewMode === "canvas" ? "primary" : "secondary"}
                    onClick={() => setPreviewMode("canvas")}
                  >
                    Interactive Canvas
                  </Button>
                  <Button
                    variant={previewMode === "pdf" ? "primary" : "secondary"}
                    onClick={() => setPreviewMode("pdf")}
                  >
                    PDF Print Preview
                  </Button>
                </ButtonGroup>
              </div>
              {previewMode === "canvas" && (
                <Button
                  variant={showSignersDrawer ? "primary" : "secondary"}
                  onClick={() => setShowSignersDrawer((prev) => !prev)}
                >
                  Signers & Fields
                </Button>
              )}
            </div>

            {previewMode === "canvas" && value.layoutSchemaV2 ? (
              <div className="studio-container">
                <StudioToolbar
                  scale={scale}
                  onZoomChange={setScale}
                  activeTool={activeTool}
                  onToolSelect={setActiveTool}
                  currentPage={effectiveActivePage}
                  totalPages={pageCount}
                />
                <div className="studio-canvas-layout">
                  <PageThumbnailRail
                    pageCount={pageCount}
                    activePage={effectiveActivePage}
                    onSelectPage={setActivePage}
                    onAddPage={readOnly ? undefined : handleAddPage}
                  />
                  <div className="studio-canvas-center">
                    {readOnly ? (
                      <DocumentCanvas
                        schema={value.layoutSchemaV2}
                        sampleMode={true}
                        selectedBlockId={selectedBlockId}
                        onSelectBlock={setSelectedBlockId}
                        scale={scale}
                        organization={organization}
                      />
                    ) : (
                      <DndCanvasContainer
                        schema={value.layoutSchemaV2}
                        selectedBlockId={selectedBlockId}
                        onSelectBlock={setSelectedBlockId}
                        scale={scale}
                        organization={organization}
                        onChange={(nextSchema) => {
                          setEdits((prev) => ({
                            ...prev,
                            value: {
                              ...value,
                              layoutSchemaV2: nextSchema,
                            },
                          }));
                        }}
                      />
                    )}
                  </div>
                  {showSignersDrawer && (
                    <SignersFieldDrawer
                      signers={signers}
                      selectedSignerId={selectedSignerId}
                      onSelectSigner={setSelectedSignerId}
                      onAddField={handleAddField}
                      onAddSigner={handleAddSigner}
                      onClose={() => setShowSignersDrawer(false)}
                    />
                  )}
                </div>
              </div>
            ) : (
              <PdfPreviewFrame preview={preview} />
            )}
          </div>
        )}
      </div>

      {medium && !wide && (
        <PreviewDialog
          open={previewOpen}
          onOpenChange={setPreviewOpen}
          preview={preview}
        />
      )}
      <ConfirmDialog
        open={discarding}
        title="Discard changes?"
        description="Your unsaved changes to this template will be lost. The saved template stays as it is."
        confirmLabel="Discard changes"
        onConfirm={() => {
          setEdits({});
          setProblem("");
        }}
        onOpenChange={setDiscarding}
      />
    </FormPage>
  );
}
