import { useCallback, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  Copy,
  Download,
  Eye,
  FilePlus,
  Pencil,
  Plus,
  Star,
  StarOff,
  Trash2,
  Upload,
} from "lucide-react";
import {
  Button,
  ConfirmDialog,
  EmptyState,
  FilterField,
  InlineAlert,
  LoadingState,
  RowActions,
  SearchBar,
  Select,
  TabLink,
  TabLinks,
  buttonVariants,
} from "../../../design-system";
import { ListPage } from "../../../layouts";
import { safeMessage } from "../../../api/errors";
import {
  useDeleteStoredTemplate,
  useDocumentTemplates,
  useSaveTemplateLibrary,
  useTemplateUsage,
} from "../../../api/document-templates";
import { saveBlob } from "../../../api/exports";
import { useWorkspace } from "../../../app/workspace-context";
import { moduleVisible } from "../../../app/module-registry";
import {
  ImportTemplateDialog,
  NewTemplateDialog,
  RenameTemplateDialog,
  applyNewTemplateSetup,
  type NewTemplateSetup,
  type StartFrom,
} from "./template-dialogs";
import { orgHas } from "./studio/document-panel";
import { TemplateCard } from "./template-card";
import {
  KIND_LABEL,
  KIND_TYPE_LABEL,
  designSummary,
} from "./template-labels";
import {
  importedName,
  templateFileBlob,
  templateFileName,
  type ParsedTemplateFile,
} from "./template-import-export";
import { LETTER_TYPES, letterTypeLabel } from "./letter-types";
import { freeName, useOpenWhenListed } from "./template-names";
import {
  MAX_TEMPLATES,
  TEMPLATE_KINDS,
  addTemplate,
  blankDesignForKind,
  categoryOf,
  createTemplate,
  deleteTemplate,
  designById,
  designSchema,
  designsForKind,
  duplicateTemplate,
  isDefaultTemplate,
  isTemplateKind,
  letterStartersForWorkspace,
  renameTemplate,
  setDefault,
  templateCount,
  type BrokenTemplate,
  type Design,
  type LibraryResult,
  type TemplateItem,
  type TemplateKind,
} from "./template-model";
import "./templates.css";

const MODULE_OF: Record<TemplateKind, string> = {
  quote: "quotes",
  invoice: "invoices",
  receipt: "sales",
  letter: "quotes",
};
const TAB_LABEL: Record<TemplateKind, string> = {
  quote: "Quotes",
  invoice: "Invoices",
  receipt: "Receipts",
  letter: "Letters & Agreements",
};

/** How the organization's own templates are ordered. "Default first" is the starting order: the default, then as created. */
type SortKey = "default" | "name" | "recent";
const SORT_LABEL: Record<SortKey, string> = {
  default: "Default first",
  name: "Name A to Z",
  recent: "Recently changed",
};
const SORT_KEYS = Object.keys(SORT_LABEL) as SortKey[];
const isSortKey = (value: string): value is SortKey =>
  (SORT_KEYS as string[]).includes(value);

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });
const changedAt = (item: TemplateItem) => Date.parse(item.updatedAt) || 0;

/** A sorted copy. Every order keeps the library's own order for templates it treats as equal. */
function sortTemplates(
  items: readonly TemplateItem[],
  sort: SortKey,
  isDefault: (item: TemplateItem) => boolean,
): TemplateItem[] {
  const list = [...items];
  if (sort === "name") return list.sort(byName);
  if (sort === "recent")
    return list.sort((a, b) => changedAt(b) - changedAt(a) || byName(a, b));
  return list.sort(
    (a, b) => Number(isDefault(b)) - Number(isDefault(a)),
  );
}

/** What happens to documents made from a template that is deleted; the count is said only when it is known and not zero. */
function deletedDocuments(count: number | undefined): string {
  if (!count) return "Documents already using it keep their design.";
  return count === 1
    ? "1 document was created from it; it keeps its design."
    : `${count} documents were created from it; they keep their design.`;
}

/** "Used by 3 documents": shown only when the server told the count. */
const usageText = (count: number) =>
  `Used by ${count} document${count === 1 ? "" : "s"}`;

type DialogState =
  | { type: "import" }
  | { type: "new"; start?: StartFrom; suggestedName?: string }
  | { type: "rename"; item: TemplateItem }
  | null;

/**
 * `/org/:id/documents/templates`: the organization's own templates, then the built-in designs, for one kind
 * (`?kind=`, quotes by default). Everyone who can open documents sees it; only owners and admins can change anything.
 */
export default function TemplateGalleryPage() {
  const { context, organization, modules, role } = useWorkspace();
  const capabilityContext = { modules, organization, role };
  const { library, loading, loadError, canEdit, versions } =
    useDocumentTemplates();
  // How many documents each template made; null when unknown (older server, failed request): nothing is said then.
  const usage = useTemplateUsage();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("default");
  const [params, setParams] = useSearchParams();
  // The Letters tab can be narrowed to one letter type (a template category); "" is all of them. It lives in the URL
  // (`letterType`) so a reload or a shared link keeps it.
  const letterType = params.get("letterType") ?? "";
  const setLetterType = (id: string) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (id) next.set("letterType", id);
        else next.delete("letterType");
        return next;
      },
      { replace: true },
    );
  const base = `/org/${context.orgId}/documents/templates`;

  // A kind is offered only while its document module is on (the route needs at least one of them).
  const kinds = TEMPLATE_KINDS.filter((kind) => {
    if (kind === "receipt") {
      return (
        moduleVisible("sales", modules, role) ||
        moduleVisible("customer_accounts", modules, role) ||
        moduleVisible("payments", modules, role)
      );
    }
    if (kind === "letter") {
      return (
        moduleVisible("letters", modules, role) ||
        moduleVisible("quotes", modules, role) ||
        moduleVisible("invoices", modules, role)
      );
    }
    return moduleVisible(MODULE_OF[kind], modules, role);
  });
  const requested = params.get("kind");
  const kind: TemplateKind =
    kinds.find((candidate) => candidate === requested) ?? kinds[0] ?? "quote";
  const many = KIND_LABEL[kind].many;

  const [dialog, setDialog] = useState<DialogState>(null);
  const [deleting, setDeleting] = useState<TemplateItem | null>(null);
  const [deletingBroken, setDeletingBroken] = useState<BrokenTemplate | null>(null);
  const [problem, setProblem] = useState("");
  const [brandingWarning, setBrandingWarning] = useState("");
  const failure = useRef("");
  const onError = useCallback((error: unknown) => {
    failure.current = safeMessage(error);
  }, []);
  const saver = useSaveTemplateLibrary(onError);
  const remover = useDeleteStoredTemplate(onError);
  const { open: openEditor, opening } = useOpenWhenListed(
    library.items.map((item) => item.id),
    (id) => `${base}/${id}`,
  );
  // Reading the failure here marks it as shown inline, so it is not also toasted.
  const shownProblem = problem || saver.error || remover.error;
  const busy = saver.pending || remover.pending || opening;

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
  async function run(result: LibraryResult, message: string) {
    setProblem((await commit(result, message)) ?? "");
  }

  if (loading)
    return (
      <ListPage title="Document templates">
        <LoadingState label="Loading templates" />
      </ListPage>
    );

  const isDefault = (item: TemplateItem) => isDefaultTemplate(library, item);
  // Search by name, ignoring case; it filters the templates and the starters, the sort only the templates.
  const needle = query.trim().toLowerCase();
  const matches = (name: string) =>
    needle === "" || name.toLowerCase().includes(needle);
  const allOwn = library.items.filter((item) => item.kind === kind);
  // The built-in starters of each letter type (the Letters tab only), filed under the type they are for.
  const typedStarterDesigns: readonly Design[] =
    kind === "letter" ? letterStartersForWorkspace(capabilityContext) : [];
  // The letter types to filter by: those in use and those a built-in starter exists for; a chosen type that is no longer
  // listed reads as "all".
  const presentTypes = [
    ...new Set([
      ...allOwn.flatMap((item) => (categoryOf(item) ? [categoryOf(item)!] : [])),
      ...typedStarterDesigns.flatMap((design) =>
        design.category ? [design.category] : [],
      ),
    ]),
  ].sort((a, b) => letterTypeLabel(a).localeCompare(letterTypeLabel(b)));
  const activeType =
    kind === "letter" && presentTypes.includes(letterType) ? letterType : "";
  const own = sortTemplates(
    allOwn.filter(
      (item) =>
        matches(item.name) && (activeType === "" || categoryOf(item) === activeType),
    ),
    sort,
    isDefault,
  );
  // Templates the app cannot open sit under their own type; one with an unknown type is shown on the first tab.
  const allBroken = (library.broken ?? []).filter((row) =>
    isTemplateKind(row.kind) ? row.kind === kind : kind === kinds[0],
  );
  const broken = allBroken.filter((row) => matches(row.name || "Untitled template"));
  // The canvas designs (letters: "Other designs", they have no letter type) hide while a letter type is chosen.
  const allStarters = designsForKind(kind, capabilityContext);
  const starters = allStarters.filter(
    (design) => matches(design.name) && activeType === "",
  );
  const typedStarters = typedStarterDesigns.filter(
    (design) =>
      matches(design.name) && (activeType === "" || design.category === activeType),
  );
  const searching = needle !== "";
  const nothingFound =
    searching &&
    own.length + broken.length + starters.length + typedStarters.length === 0;
  const clearSearch = (
    <Button variant="secondary" onClick={() => setQuery("")}>
      Clear search
    </Button>
  );

  function create(
    name: string,
    from: StartFrom,
    category: string | null,
    setup: NewTemplateSetup,
  ) {
    if (from.type === "template") {
      const source = library.items.find(
        (item) => item.id === from.id && item.kind === kind,
      );
      if (!source) return Promise.reject(new Error("That template no longer exists."));
      return add(
        createTemplate(name, kind, "", {
          layoutSchemaV2: applyNewTemplateSetup(source.layoutSchemaV2, setup),
          pdfLayout: source.pdfLayout ?? null,
          category: kind === "letter" ? category : null,
        }),
      );
    }
    const starter = designById(from.id);
    if (!starter)
      return Promise.reject(new Error("That starter does not exist."));
    return add(
      createTemplate(name, kind, from.id, {
        layoutSchemaV2: applyNewTemplateSetup(designSchema(starter), setup),
        category: kind === "letter" ? category : null,
      }),
    );
  }
  async function add(item: TemplateItem, message = "Template created.") {
    const error = await commit(addTemplate(library, item), message);
    if (error) throw new Error(error);
    openEditor(item.id);
  }
  /** A template file: always a NEW template (new id, a free name) of the kind the file says, opened for editing. */
  function importFile(file: Extract<ParsedTemplateFile, { ok: true }>) {
    if (!kinds.includes(file.kind))
      return Promise.reject(
        new Error(
          `This template is for ${KIND_LABEL[file.kind].many}, which are turned off for this organization.`,
        ),
      );
    return add(
      createTemplate(importedName(file.name, file.kind, library), file.kind, "", {
        layoutSchemaV2: file.layoutSchemaV2,
        pdfLayout: file.pdfLayout,
        // Only letters are filed under a type; the category of any other file is not kept.
        category: file.kind === "letter" ? file.category : null,
      }),
      "Template imported.",
    );
  }
  /** Saves the design as `<name>.rook-template.json`. */
  function exportTemplate(item: TemplateItem) {
    try {
      saveBlob(templateFileBlob(item), templateFileName(item.name));
      setProblem("");
    } catch {
      setProblem("The template file could not be saved. Try again.");
    }
  }
  /** Opens the Letterhead & Page Setup modal pre-filled from the chosen starter or blank design. */
  function openSetupFromDesign(design: Design) {
    setProblem("");
    setDialog({
      type: "new",
      start: { type: "design", id: design.id },
      suggestedName: freeName(
        design.blank ? "Blank template" : design.name,
        kind,
        library,
      ),
    });
  }

  /** One built-in starter: its picture, what it holds, "Use this starter" (the new template keeps its letter type) and "View". */
  const starterCard = (design: Design) => {
    const schema = designSchema(design);
    return (
      <TemplateCard
        key={design.id}
        name={design.name}
        description={design.description}
        traits={[
          `Document type: ${KIND_TYPE_LABEL[design.kind]}`,
          ...(design.category
            ? [`Letter type: ${letterTypeLabel(design.category)}`]
            : []),
          `Contains: ${designSummary(schema).join(", ")}`,
        ]}
        accent={schema.brandConfig.accentColor}
        thumbnail={{ source: { type: "starter", design }, version: "starter" }}
        builtIn
        onBrandingWarning={setBrandingWarning}
        actions={
          <>
            {canEdit && (
              <Button
                variant="secondary"
                size="sm"
                aria-label={`Use this starter: ${design.name}`}
                disabled={busy}
                onClick={() => openSetupFromDesign(design)}
              >
                <Pencil aria-hidden="true" />
                Use this starter
              </Button>
            )}
            <Link
              to={`${base}/${design.id}?kind=${kind}`}
              className={buttonVariants({
                variant: "secondary",
                size: "sm",
              })}
              aria-label={`View ${design.name}`}
            >
              <Eye aria-hidden="true" />
              View
            </Link>
          </>
        }
      />
    );
  };

  const newButton = canEdit ? (
    <>
      <Button
        variant="secondary"
        onClick={() => setDialog({ type: "import" })}
        disabled={busy}
      >
        <Upload aria-hidden="true" />
        Import template
      </Button>
      <Button
        variant="secondary"
        onClick={() => openSetupFromDesign(blankDesignForKind(kind))}
        disabled={busy}
      >
        <FilePlus aria-hidden="true" />
        Start from blank
      </Button>
      <Button onClick={() => setDialog({ type: "new" })} disabled={busy}>
        <Plus aria-hidden="true" />
        New template
      </Button>
    </>
  ) : undefined;

  return (
    <ListPage
      title="Document templates"
      description="Choose how your quotes, invoices and letters look. Using a template or starter copies it into the document, so changing a template later never changes documents you already made."
      actions={newButton}
      filters={
        <div className="tpl-toolbar">
          <SearchBar
            label="Search templates by name"
            value={query}
            onValueChange={setQuery}
          />
          <FilterField label="Sort by">
            <Select
              value={sort}
              onChange={(event) => {
                if (isSortKey(event.target.value)) setSort(event.target.value);
              }}
            >
              {SORT_KEYS.map((key) => (
                <option key={key} value={key}>
                  {SORT_LABEL[key]}
                </option>
              ))}
            </Select>
          </FilterField>
          {kind === "letter" && presentTypes.length > 0 && (
            <FilterField label="Letter type">
              <Select
                value={activeType}
                onChange={(event) => setLetterType(event.target.value)}
              >
                <option value="">All letter types</option>
                {presentTypes.map((id) => (
                  <option key={id} value={id}>
                    {letterTypeLabel(id)}
                  </option>
                ))}
              </Select>
            </FilterField>
          )}
        </div>
      }
      metrics={
        <TabLinks label="Document types">
          {kinds.map((candidate) => (
            <TabLink
              key={candidate}
              to={candidate === "quote" ? base : `${base}?kind=${candidate}`}
              current={candidate === kind}
            >
              {TAB_LABEL[candidate]}
            </TabLink>
          ))}
        </TabLinks>
      }
    >
      {!canEdit && (
        <InlineAlert tone="info">
          You can look at templates here. Only owners and admins can create or
          change them.
        </InlineAlert>
      )}
      {shownProblem && <InlineAlert tone="error">{shownProblem}</InlineAlert>}
      {brandingWarning && (
        <InlineAlert
          tone="warning"
          title="Company logo skipped"
          action={
            <Link
              to={`/org/${context.orgId}/settings/branding`}
              className={buttonVariants({ variant: "secondary", size: "sm" })}
            >
              Branding settings
            </Link>
          }
        >
          {brandingWarning}
        </InlineAlert>
      )}
      {!!loadError && (
        <InlineAlert tone="error">{safeMessage(loadError)}</InlineAlert>
      )}
      <p className="text-secondary">
        {`${templateCount(library)} of ${MAX_TEMPLATES} templates`}
      </p>

      {nothingFound && (
        <EmptyState
          title={`No templates match "${query.trim()}"`}
          description="Check the spelling or try a shorter name. Search looks at template and starter names."
          action={clearSearch}
        />
      )}
      {!nothingFound && (
      <section aria-labelledby="tpl-own-heading" className="tpl-section">
        <h2 id="tpl-own-heading">Your templates</h2>
        {searching && allOwn.length + allBroken.length > 0 && own.length === 0 && broken.length === 0 ? (
          <p className="text-secondary">No templates of yours match this search.</p>
        ) : own.length === 0 && broken.length === 0 ? (
          <EmptyState
            title={`No ${KIND_LABEL[kind].one} templates of your own yet`}
            description={
              canEdit
                ? `Use a starter below or start from blank to make a template for your ${many}. You can change every detail and the starter stays as it is.`
                : `Owners and admins can make templates for your ${many}.`
            }
            action={
              canEdit ? (
                <Button
                  onClick={() => openSetupFromDesign(blankDesignForKind(kind))}
                  disabled={busy}
                >
                  Start from blank
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="tpl-grid">
            {own.map((item) => {
              const schema = item.layoutSchemaV2;
              const isDefaultCard = isDefault(item);
              const category = categoryOf(item);
              const typeName = category ? letterTypeLabel(category) : "";
              const href = `${base}/${item.id}`;
              return (
                <TemplateCard
                  key={item.id}
                  name={item.name}
                  description={`${KIND_TYPE_LABEL[item.kind]} template.`}
                  traits={[
                    ...(typeName ? [`Letter type: ${typeName}`] : []),
                    `Contains: ${designSummary(schema).join(", ")}`,
                  ]}
                  accent={schema.brandConfig.accentColor}
                  isDefault={isDefaultCard}
                  defaultLabel={typeName ? `Default for ${typeName}` : "Default"}
                  usage={
                    usage ? usageText(usage.get(item.id) ?? 0) : undefined
                  }
                  thumbnail={{
                    source: { type: "template", item },
                    version: versions.get(item.id) ?? item.updatedAt,
                  }}
                  onBrandingWarning={setBrandingWarning}
                  actions={
                    canEdit ? (
                      <>
                        {!isDefaultCard && (
                          <Button
                            variant="secondary"
                            size="sm"
                            aria-label={
                              typeName
                                ? `Use as default: ${item.name} for ${typeName}`
                                : `Use as default: ${item.name}`
                            }
                            disabled={busy}
                            onClick={() =>
                              void run(
                                setDefault(library, kind, item.id),
                                typeName
                                  ? `${item.name} is now the default for ${typeName}.`
                                  : `${item.name} is now the default for new ${many}.`,
                              )
                            }
                          >
                            <Star aria-hidden="true" />
                            Use as default
                          </Button>
                        )}
                        <Button
                          variant="secondary"
                          size="sm"
                          aria-label={`Duplicate ${item.name}`}
                          disabled={busy}
                          onClick={() =>
                            void run(
                              addTemplate(
                                library,
                                duplicateTemplate(item, library),
                              ),
                              "Template duplicated.",
                            )
                          }
                        >
                          <Copy aria-hidden="true" />
                          Duplicate
                        </Button>
                        <RowActions
                          subject={item.name}
                          primary={{
                            label: "Edit",
                            icon: <Pencil />,
                            href,
                          }}
                          items={[
                            {
                              label: "Rename",
                              icon: <Pencil />,
                              // Open after the modal kebab menu has fully closed (Radix leaves pointer-events: none on the body).
                              onSelect: () =>
                                window.setTimeout(
                                  () => setDialog({ type: "rename", item }),
                                  0,
                                ),
                            },
                            {
                              label: "Export",
                              icon: <Download />,
                              onSelect: () => exportTemplate(item),
                            },
                            ...(isDefaultCard
                              ? [
                                  {
                                    label: "Stop using as default",
                                    icon: <StarOff />,
                                    onSelect: () =>
                                      void run(
                                        setDefault(library, kind, null, category),
                                        typeName
                                          ? `${typeName} no longer has a default template.`
                                          : `New ${many} start from the built-in starter again.`,
                                      ),
                                  },
                                ]
                              : []),
                            {
                              label: "Archive",
                              icon: <Trash2 />,
                              destructive: true,
                              onSelect: () =>
                                window.setTimeout(() => setDeleting(item), 0),
                            },
                          ]}
                        />
                      </>
                    ) : (
                      <Link
                        to={href}
                        className={buttonVariants({ variant: "secondary", size: "sm" })}
                        aria-label={`View ${item.name}`}
                      >
                        <Eye aria-hidden="true" />
                        View
                      </Link>
                    )
                  }
                />
              );
            })}
            {broken.map((row) => (
              <TemplateCard
                key={row.id}
                name={row.name || "Untitled template"}
                description="This template can't be opened. You can archive it."
                traits={[]}
                accent=""
                needsRepair
                actions={
                  canEdit ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      aria-label={`Archive ${row.name || "Untitled template"}`}
                      disabled={busy}
                      onClick={() => setDeletingBroken(row)}
                    >
                      <Trash2 aria-hidden="true" />
                      Archive
                    </Button>
                  ) : undefined
                }
              />
            ))}
          </div>
        )}
      </section>
      )}

      {!nothingFound && (
      <section aria-labelledby="tpl-designs-heading" className="tpl-section">
        <h2 id="tpl-designs-heading">Starters</h2>
        <p className="text-secondary">
          Starters are built in and cannot be changed. Use one to make a
          template of your own.
        </p>
        {starters.length + typedStarters.length === 0 && (
          <p className="text-secondary">No starters match this search.</p>
        )}
        {/* Letters: one group per letter type (its built-in starter), then the other canvas designs. */}
        {LETTER_TYPES.map((type) => {
          const inType = typedStarters.filter(
            (design) => design.category === type.id,
          );
          return inType.length === 0 ? null : (
            <div
              key={type.id}
              role="group"
              aria-label={type.label}
              className="tpl-group"
            >
              <p className="tpl-group-title">{type.label}</p>
              <div className="tpl-grid">{inType.map(starterCard)}</div>
            </div>
          );
        })}
        {starters.length > 0 && (
          <div
            role={typedStarters.length > 0 ? "group" : undefined}
            aria-label={typedStarters.length > 0 ? "Other designs" : undefined}
            className="tpl-group"
          >
            {typedStarters.length > 0 && (
              <p className="tpl-group-title">Other designs</p>
            )}
            <div className="tpl-grid">{starters.map(starterCard)}</div>
          </div>
        )}
      </section>
      )}

      {dialog?.type === "import" && (
        <ImportTemplateDialog
          onImport={importFile}
          close={() => setDialog(null)}
        />
      )}
      {dialog?.type === "new" && (
        <NewTemplateDialog
          kind={kind}
          library={library}
          capabilityContext={capabilityContext}
          initialStart={dialog.start}
          suggestedName={dialog.suggestedName}
          orgId={organization.id}
          hasLetterhead={orgHas(organization, "letterhead_url")}
          onCreate={create}
          close={() => setDialog(null)}
        />
      )}
      {dialog?.type === "rename" && (
        <RenameTemplateDialog
          kind={dialog.item.kind}
          library={library}
          templateId={dialog.item.id}
          currentName={dialog.item.name}
          onRename={async (name) => {
            const error = await commit(
              renameTemplate(library, dialog.item.id, name),
              "Template renamed.",
            );
            if (error) throw new Error(error);
          }}
          close={() => setDialog(null)}
        />
      )}
      {deletingBroken && (
        <ConfirmDialog
          open
          title="Archive template"
          description={`Archive ${deletingBroken.name || "this template"}? You can restore it in Cleanup. Documents already made from it keep their design.`}
          confirmLabel="Confirm archive"
          onConfirm={async () => {
            failure.current = "";
            const ok = await remover.remove(deletingBroken.id, deletingBroken.version);
            if (!ok) throw new Error(failure.current || "The template could not be archived. Try again.");
          }}
          onOpenChange={(open) => {
            if (!open) setDeletingBroken(null);
          }}
        />
      )}
      {deleting && (
        <ConfirmDialog
          open
          title="Archive template"
          description={`Archive ${deleting.name}? ${deletedDocuments(usage?.get(deleting.id))} You can restore it in Cleanup. Client defaults must be changed before archiving.${
            isDefaultTemplate(library, deleting)
              ? categoryOf(deleting)
                ? ` It is the default for ${letterTypeLabel(categoryOf(deleting)!)}, so that letter type will start from the built-in starter again.`
                : ` It is the default for new ${KIND_LABEL[deleting.kind].many}, so they will start from the built-in starter again.`
              : ""
          }`}
          confirmLabel="Confirm archive"
          onConfirm={async () => {
            const error = await commit(
              { ok: true, library: deleteTemplate(library, deleting.id) },
              "Template archived.",
            );
            if (error) throw new Error(error);
          }}
          onOpenChange={(open) => {
            if (!open) setDeleting(null);
          }}
        />
      )}
    </ListPage>
  );
}
