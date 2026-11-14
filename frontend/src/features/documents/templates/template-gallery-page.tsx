import { useCallback, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Copy, Eye, Pencil, Plus, Star, StarOff, Trash2 } from "lucide-react";
import {
  Button,
  ConfirmDialog,
  EmptyState,
  InlineAlert,
  RowActions,
  TabLink,
  TabLinks,
  buttonVariants,
} from "../../../design-system";
import { ListPage } from "../../../layouts";
import { safeMessage } from "../../../api/errors";
import {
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
import { KIND_LABEL, traitLines } from "./template-labels";
import { customName, useOpenWhenListed } from "./template-names";
import {
  MAX_TEMPLATES,
  STARTERS,
  TEMPLATE_KINDS,
  addTemplate,
  createTemplate,
  deleteTemplate,
  duplicateTemplate,
  isPresetId,
  renameTemplate,
  setDefault,
  starterById,
  type LibraryResult,
  type TemplateItem,
  type TemplateKind,
} from "./template-model";
import { valueOfStarter, valueOfTemplate } from "./template-value";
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
 * `/org/:id/documents/templates`: the organization's own templates, then the five read-only starters, for one kind
 * (`?kind=`, quotes by default). Everyone who can open documents sees it; only owners and admins can change anything.
 */
export default function TemplateGalleryPage() {
  const { context, modules, role } = useWorkspace();
  const { library, orgMeta, usage, canEdit } = useDocumentTemplates();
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
  const [problem, setProblem] = useState("");
  const failure = useRef("");
  const onError = useCallback((error: unknown) => {
    failure.current = safeMessage(error);
  }, []);
  const saver = useSaveTemplateLibrary(onError);
  const { open: openEditor, opening } = useOpenWhenListed(
    library.items.map((item) => item.id),
    (id) => `${base}/${id}`,
  );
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
  async function run(result: LibraryResult, message: string) {
    setProblem((await commit(result, message)) ?? "");
  }

  const own = library.items.filter((item) => item.kind === kind);
  const defaultId = library.defaultByKind[kind] ?? null;

  function create(name: string, from: StartFrom) {
    if (from.type === "template") {
      const source = library.items.find(
        (item) => item.id === from.id && item.kind === kind,
      );
      if (!source) return Promise.reject(new Error("That template no longer exists."));
      return add(
        createTemplate(name, kind, source.basePreset, {
          overrides: source.overrides,
          pdfLayout: source.pdfLayout ?? null,
        }),
      );
    }
    if (!isPresetId(from.id))
      return Promise.reject(new Error("That starter does not exist."));
    return add(createTemplate(name, kind, from.id));
  }
  async function add(item: TemplateItem) {
    const error = await commit(
      addTemplate(library, item, orgMeta),
      "Template created.",
    );
    if (error) throw new Error(error);
    openEditor(item.id);
  }
  async function customise(starterId: string) {
    const starter = starterById(starterId);
    if (!starter || !isPresetId(starter.id)) return;
    const item = createTemplate(customName(starter.name, kind, library), kind, starter.id);
    const error = await commit(
      addTemplate(library, item, orgMeta),
      "Template created.",
    );
    if (error) setProblem(error);
    else {
      setProblem("");
      openEditor(item.id);
    }
  }

  const newButton = canEdit ? (
    <Button onClick={() => setDialog({ type: "new" })} disabled={busy}>
      <Plus aria-hidden="true" />
      New template
    </Button>
  ) : undefined;

  return (
    <ListPage
      title="Document templates"
      description="Choose how your quotes and invoices look. Using a template copies its design into the document, so changing a template later never changes documents you already made."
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
      <p className="text-secondary">
        {`${library.items.length} of ${MAX_TEMPLATES} templates`}
      </p>
      {usage.nearLimit && (
        <InlineAlert tone="warning" title="Your templates are close to the size limit">
          {`${Math.round((usage.used / usage.limit) * 100)}% of the space for template settings is used. Delete a template or shorten some text before adding more.`}
        </InlineAlert>
      )}

      <section aria-labelledby="tpl-own-heading" className="tpl-section">
        <h2 id="tpl-own-heading">Your templates</h2>
        {own.length === 0 ? (
          <EmptyState
            title={`No ${KIND_LABEL[kind].one} templates of your own yet`}
            description={
              canEdit
                ? `Customise a starter to make a template for your ${many}. You can change every detail and keep the starter as it is.`
                : `Owners and admins can make templates for your ${many}.`
            }
            action={
              canEdit ? (
                <Button
                  onClick={() =>
                    setDialog({
                      type: "new",
                      start: { type: "starter", id: STARTERS[0]!.id },
                    })
                  }
                  disabled={busy}
                >
                  Customise a starter
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="tpl-grid">
            {own.map((item) => {
              const value = valueOfTemplate(item);
              const isDefault = item.id === defaultId;
              const href = `${base}/${item.id}`;
              return (
                <TemplateCard
                  key={item.id}
                  name={item.name}
                  description={`Based on ${starterById(item.basePreset)?.name ?? "a starter"}.`}
                  traits={traitLines(value.config, value.pdfLayout, kind)}
                  accent={value.config.accentColor}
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
                                orgMeta,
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
                                        `New ${many} start from the plain design again.`,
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
          </div>
        )}
      </section>

      <section aria-labelledby="tpl-starters-heading" className="tpl-section">
        <h2 id="tpl-starters-heading">Starters</h2>
        <p className="text-secondary">
          Starters are built in and cannot be changed. Customise one to make a
          template of your own.
        </p>
        <div className="tpl-grid">
          {STARTERS.map((starter) => {
            const value = valueOfStarter(starter, kind);
            return (
              <TemplateCard
                key={starter.id}
                name={starter.name}
                description={starter.description}
                traits={traitLines(value.config, value.pdfLayout, kind)}
                accent={value.config.accentColor}
                starter
                actions={
                  <>
                    {canEdit && (
                      <Button
                        variant="secondary"
                        size="sm"
                        aria-label={`Customise ${starter.name}`}
                        disabled={busy}
                        onClick={() => void customise(starter.id)}
                      >
                        <Pencil aria-hidden="true" />
                        Customise
                      </Button>
                    )}
                    <Link
                      to={`${base}/${starter.id}?kind=${kind}`}
                      className={buttonVariants({
                        variant: "secondary",
                        size: "sm",
                      })}
                      aria-label={`View ${starter.name}`}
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
      {deleting && (
        <ConfirmDialog
          open
          title="Delete template"
          description={`Delete ${deleting.name}? Documents already using it keep their design.${
            deleting.id === library.defaultByKind[deleting.kind]
              ? ` It is the default for new ${KIND_LABEL[deleting.kind].many}, so they will start from the plain design again.`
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
