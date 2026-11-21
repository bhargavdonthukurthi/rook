import { useCallback, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Copy, Eye, FilePlus, Pencil, Plus, Star, StarOff, Trash2 } from "lucide-react";
import {
  Button,
  ConfirmDialog,
  EmptyState,
  InlineAlert,
  LoadingState,
  RowActions,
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
} from "../../../api/document-templates";
import { useWorkspace } from "../../../app/workspace-context";
import { moduleVisible } from "../../../app/module-registry";
import {
  NewTemplateDialog,
  RenameTemplateDialog,
  type StartFrom,
} from "./template-dialogs";
import { TemplateCard } from "./template-card";
import {
  KIND_LABEL,
  KIND_TYPE_LABEL,
  designSummary,
} from "./template-labels";
import { freeName, useOpenWhenListed } from "./template-names";
import {
  MAX_TEMPLATES,
  TEMPLATE_KINDS,
  addTemplate,
  blankDesignForKind,
  createTemplate,
  deleteTemplate,
  designById,
  designSchema,
  designsForKind,
  duplicateTemplate,
  isTemplateKind,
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
  letter: "quotes",
};
const TAB_LABEL: Record<TemplateKind, string> = {
  quote: "Quotes",
  invoice: "Invoices",
  letter: "Letters & Agreements",
};

type DialogState =
  | { type: "new"; start?: StartFrom }
  | { type: "rename"; item: TemplateItem }
  | null;

/**
 * `/org/:id/documents/templates`: the organization's own templates, then the built-in designs, for one kind
 * (`?kind=`, quotes by default). Everyone who can open documents sees it; only owners and admins can change anything.
 */
export default function TemplateGalleryPage() {
  const { context, modules, role } = useWorkspace();
  const { library, loading, loadError, canEdit } = useDocumentTemplates();
  const [params] = useSearchParams();
  const base = `/org/${context.orgId}/documents/templates`;

  // A kind is offered only while its document module is on (the route needs at least one of them).
  const kinds = TEMPLATE_KINDS.filter((kind) => {
    if (kind === "letter") {
      return (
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

  const own = library.items.filter((item) => item.kind === kind);
  // Templates the app cannot open sit under their own type; one with an unknown type is shown on the first tab.
  const broken = (library.broken ?? []).filter((row) =>
    isTemplateKind(row.kind) ? row.kind === kind : kind === kinds[0],
  );
  const defaultId = library.defaultByKind[kind] ?? null;

  function create(name: string, from: StartFrom) {
    if (from.type === "template") {
      const source = library.items.find(
        (item) => item.id === from.id && item.kind === kind,
      );
      if (!source) return Promise.reject(new Error("That template no longer exists."));
      return add(
        createTemplate(name, kind, "", {
          layoutSchemaV2: source.layoutSchemaV2,
          pdfLayout: source.pdfLayout ?? null,
        }),
      );
    }
    if (!designById(from.id))
      return Promise.reject(new Error("That starter does not exist."));
    return add(createTemplate(name, kind, from.id));
  }
  async function add(item: TemplateItem) {
    const error = await commit(
      addTemplate(library, item),
      "Template created.",
    );
    if (error) throw new Error(error);
    openEditor(item.id);
  }
  /** "Use this design" and "Start from blank": a template of its own from the design, opened for editing. */
  async function createFromDesign(design: Design) {
    const item = createTemplate(
      freeName(design.blank ? "Blank template" : design.name, kind, library),
      kind,
      design.id,
    );
    const error = await commit(
      addTemplate(library, item),
      "Template created.",
    );
    if (error) setProblem(error);
    else {
      setProblem("");
      openEditor(item.id);
    }
  }

  const newButton = canEdit ? (
    <>
      <Button
        variant="secondary"
        onClick={() => void createFromDesign(blankDesignForKind(kind))}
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
      {!!loadError && (
        <InlineAlert tone="error">{safeMessage(loadError)}</InlineAlert>
      )}
      <p className="text-secondary">
        {`${templateCount(library)} of ${MAX_TEMPLATES} templates`}
      </p>

      <section aria-labelledby="tpl-own-heading" className="tpl-section">
        <h2 id="tpl-own-heading">Your templates</h2>
        {own.length === 0 && broken.length === 0 ? (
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
                  onClick={() => void createFromDesign(blankDesignForKind(kind))}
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
              const isDefault = item.id === defaultId;
              const href = `${base}/${item.id}`;
              return (
                <TemplateCard
                  key={item.id}
                  name={item.name}
                  description={`${KIND_TYPE_LABEL[item.kind]} template.`}
                  traits={[`Contains: ${designSummary(schema).join(", ")}`]}
                  accent={schema.brandConfig.accentColor}
                  isDefault={isDefault}
                  actions={
                    canEdit ? (
                      <>
                        {!isDefault && (
                          <Button
                            variant="secondary"
                            size="sm"
                            aria-label={`Use ${item.name} as default`}
                            disabled={busy}
                            onClick={() =>
                              void run(
                                setDefault(library, kind, item.id),
                                `${item.name} is now the default for new ${many}.`,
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
                            ...(isDefault
                              ? [
                                  {
                                    label: "Stop using as default",
                                    icon: <StarOff />,
                                    onSelect: () =>
                                      void run(
                                        setDefault(library, kind, null),
                                        `New ${many} start from the built-in starter again.`,
                                      ),
                                  },
                                ]
                              : []),
                            {
                              label: "Delete",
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
                description="This template can't be opened. You can delete it."
                traits={[]}
                accent=""
                needsRepair
                actions={
                  canEdit ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      aria-label={`Delete ${row.name || "Untitled template"}`}
                      disabled={busy}
                      onClick={() => setDeletingBroken(row)}
                    >
                      <Trash2 aria-hidden="true" />
                      Delete
                    </Button>
                  ) : undefined
                }
              />
            ))}
          </div>
        )}
      </section>

      <section aria-labelledby="tpl-designs-heading" className="tpl-section">
        <h2 id="tpl-designs-heading">Starters</h2>
        <p className="text-secondary">
          Starters are built in and cannot be changed. Use one to make a
          template of your own.
        </p>
        <div className="tpl-grid">
          {designsForKind(kind).map((design) => {
            const schema = designSchema(design);
            return (
              <TemplateCard
                key={design.id}
                name={design.name}
                description={design.description}
                traits={[
                  `Document type: ${KIND_TYPE_LABEL[design.kind]}`,
                  `Contains: ${designSummary(schema).join(", ")}`,
                ]}
                accent={schema.brandConfig.accentColor}
                builtIn
                actions={
                  <>
                    {canEdit && (
                      <Button
                        variant="secondary"
                        size="sm"
                        aria-label={`Use the ${design.name} starter`}
                        disabled={busy}
                        onClick={() => void createFromDesign(design)}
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
          })}
        </div>
      </section>

      {dialog?.type === "new" && (
        <NewTemplateDialog
          kind={kind}
          library={library}
          initialStart={dialog.start}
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
          title="Delete template"
          description={`Delete ${deletingBroken.name || "this template"}? It can't be opened, so there is nothing to recover from it. Documents already made from it keep their design.`}
          confirmLabel="Delete template"
          onConfirm={async () => {
            failure.current = "";
            const ok = await remover.remove(deletingBroken.id, deletingBroken.version);
            if (!ok) throw new Error(failure.current || "The template could not be deleted. Try again.");
          }}
          onOpenChange={(open) => {
            if (!open) setDeletingBroken(null);
          }}
        />
      )}
      {deleting && (
        <ConfirmDialog
          open
          title="Delete template"
          description={`Delete ${deleting.name}? Documents already using it keep their design.${
            deleting.id === library.defaultByKind[deleting.kind]
              ? ` It is the default for new ${KIND_LABEL[deleting.kind].many}, so they will start from the built-in starter again.`
              : ""
          }`}
          confirmLabel="Delete template"
          onConfirm={async () => {
            const error = await commit(
              { ok: true, library: deleteTemplate(library, deleting.id) },
              "Template deleted.",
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
