import { useCallback, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, History as HistoryIcon } from "lucide-react";
import {
  Badge,
  Button,
  ConfirmDialog,
  DateText,
  Dialog,
  EmptyState,
  InlineAlert,
  LoadingState,
} from "../../../design-system";
import { useAuth } from "../../../auth/provider";
import { queryKey } from "../../../auth/session";
import { useWorkspace } from "../../../app/workspace-context";
import { formatFileSize } from "../../../domain/number-format";
import {
  TEMPLATES_RESOURCE,
  useDocumentTemplates,
  useRestoreTemplateVersion,
  useTemplateVersion,
  useTemplateVersions,
  type TemplateVersionSummary,
} from "../../../api/document-templates";
import { teamApi } from "../../../api/team";
import { safeMessage } from "../../../api/errors";
import {
  PdfPreviewFrame,
  useTemplatePreview,
} from "./pdf-preview-frame";
import { designSummary } from "./template-labels";
import {
  readTemplate,
  type TemplateItem,
  type TemplateKind,
} from "./template-model";
import { valueOfTemplate } from "./template-value";
import "./version-history.css";

export const HISTORY_LABEL = "History";
export const HISTORY_TITLE = "Version history";
export const HISTORY_DESCRIPTION =
  "Every save keeps a version. You can look at an older one and make it the current version again. Nothing is lost: restoring writes a new version.";
export const NO_VERSIONS_TEXT = "No earlier versions are kept for this template yet.";
const UNKNOWN_AUTHOR = "Someone";

/** The "History" button of the template editor and the panel it opens. */
export function VersionHistoryButton({
  item,
  dirty,
  onDiscardEdits,
}: {
  item: TemplateItem;
  /** The editor holds unsaved changes: restoring asks to discard them first. */
  dirty: boolean;
  /** Called after a successful restore so the editor drops its unsaved edits and follows the restored version. */
  onDiscardEdits: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        <HistoryIcon aria-hidden="true" />
        {HISTORY_LABEL}
      </Button>
      {open && (
        <VersionHistoryPanel
          item={item}
          dirty={dirty}
          onDiscardEdits={onDiscardEdits}
          onOpenChange={setOpen}
        />
      )}
    </>
  );
}

/** Member names for the "who" column, read from the team list (owners and admins can read it); others see "Someone". */
function useMemberNames(enabled: boolean): ReadonlyMap<number, string> {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const members = useQuery({
    queryKey: queryKey(context, "members"),
    queryFn: ({ signal }) => teamApi.list(store.api, context, signal),
    enabled,
    retry: false,
  });
  return useMemo(
    () =>
      new Map((members.data ?? []).map((m) => [m.user_id, m.display_name])),
    [members.data],
  );
}

export function VersionHistoryPanel({
  item,
  dirty,
  onDiscardEdits,
  onOpenChange,
}: {
  item: TemplateItem;
  dirty: boolean;
  onDiscardEdits: () => void;
  onOpenChange: (open: boolean) => void;
}) {
  const { context } = useWorkspace();
  const cache = useQueryClient();
  const { canEdit, versions: locks } = useDocumentTemplates();
  const currentVersion = locks.get(item.id);
  const list = useTemplateVersions(item.id, true);
  const names = useMemberNames(canEdit);
  const [previewing, setPreviewing] = useState<number | null>(null);
  const [restoring, setRestoring] = useState<number | null>(null);
  const failure = useRef("");
  const onError = useCallback(
    (error: unknown) => {
      const text = safeMessage(error);
      // A restore brings the old name back: say which name clash that is, not the generic "name exists".
      failure.current =
        text === "A template with this name already exists"
          ? "Another template of this type now uses the name this version had. Rename that template first, then restore this version."
          : text;
      // A stale lock means the template moved on: show what is really there.
      void cache
        .invalidateQueries({ queryKey: queryKey(context, TEMPLATES_RESOURCE) })
        .catch(() => undefined);
    },
    [cache, context],
  );
  const restorer = useRestoreTemplateVersion(onError);

  async function confirmRestore(version: number) {
    if (currentVersion === undefined) throw new Error("Reload the template and try again.");
    failure.current = "";
    const ok = await restorer.restore(item.id, version, currentVersion);
    if (!ok) throw new Error(failure.current || "The version could not be restored. Try again.");
    // Always reset: the edit steps survive a save, so even a "saved" editor would keep the pre-restore design on screen.
    onDiscardEdits();
    setPreviewing(null);
    onOpenChange(false);
  }

  return (
    <>
      <Dialog
        open
        onOpenChange={onOpenChange}
        title={HISTORY_TITLE}
        description={HISTORY_DESCRIPTION}
        size="lg"
      >
        <div className="tpl-history">
          {!canEdit && (
            <InlineAlert tone="info">
              You can look at the history. Only owners and admins can restore a
              version.
            </InlineAlert>
          )}
          {previewing !== null ? (
            <VersionDetail
              templateId={item.id}
              kind={item.kind}
              version={previewing}
              current={previewing === currentVersion}
              canRestore={canEdit && previewing !== currentVersion}
              onBack={() => setPreviewing(null)}
              onRestore={() => setRestoring(previewing)}
            />
          ) : list.isPending ? (
            <LoadingState label="Loading versions" rows={3} />
          ) : list.isError ? (
            <InlineAlert
              tone="error"
              title="The history could not be loaded"
              action={
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void list.refetch()}
                >
                  Try again
                </Button>
              }
            >
              {safeMessage(list.error)}
            </InlineAlert>
          ) : list.data.length === 0 ? (
            <EmptyState
              title="No versions yet"
              description={NO_VERSIONS_TEXT}
            />
          ) : (
            <ul className="tpl-versions" aria-label="Saved versions">
              {list.data.map((entry) => (
                <VersionRow
                  key={entry.version}
                  entry={entry}
                  current={entry.version === currentVersion}
                  currentName={item.name}
                  author={
                    entry.created_by_user_id === null
                      ? UNKNOWN_AUTHOR
                      : (names.get(entry.created_by_user_id) ?? UNKNOWN_AUTHOR)
                  }
                  canRestore={canEdit}
                  onPreview={() => setPreviewing(entry.version)}
                  onRestore={() => setRestoring(entry.version)}
                />
              ))}
            </ul>
          )}
        </div>
      </Dialog>
      {restoring !== null && (
        <ConfirmDialog
          open
          destructive={false}
          title={`Restore version ${restoring}?`}
          description={`This makes version ${restoring} the current version. Nothing is lost: it becomes a new version.${
            dirty
              ? " You have unsaved changes in the editor: restoring discards them."
              : ""
          }`}
          confirmLabel={dirty ? "Discard changes and restore" : "Restore this version"}
          onConfirm={() => confirmRestore(restoring)}
          onOpenChange={(open) => {
            if (!open) setRestoring(null);
          }}
        />
      )}
    </>
  );
}

function VersionRow({
  entry,
  current,
  currentName,
  author,
  canRestore,
  onPreview,
  onRestore,
}: {
  entry: TemplateVersionSummary;
  current: boolean;
  currentName: string;
  author: string;
  canRestore: boolean;
  onPreview: () => void;
  onRestore: () => void;
}) {
  return (
    <li className="tpl-version" data-current={current || undefined}>
      <div className="tpl-version-title">
        <span>{`Version ${entry.version}`}</span>
        {current && <Badge tone="brand">Current</Badge>}
      </div>
      <p className="tpl-version-meta text-secondary">
        <DateText kind="timestamp" value={entry.created_at} missing="Date unknown" />
        {`, by ${author}`}
        {entry.size_bytes !== null && `, ${formatFileSize(entry.size_bytes)}`}
        {entry.name && entry.name !== currentName && `, named ${entry.name}`}
      </p>
      <div className="tpl-version-actions">
        <Button
          variant="secondary"
          size="sm"
          aria-label={`Preview version ${entry.version}`}
          onClick={onPreview}
        >
          Preview
        </Button>
        {canRestore && !current && (
          <Button
            size="sm"
            aria-label={`Restore version ${entry.version}`}
            onClick={onRestore}
          >
            Restore this version
          </Button>
        )}
      </div>
    </li>
  );
}

/** One version read-only: a plain summary and the PDF the real engine draws for it. */
function VersionDetail({
  templateId,
  kind,
  version,
  current,
  canRestore,
  onBack,
  onRestore,
}: {
  templateId: string;
  kind: TemplateKind;
  version: number;
  current: boolean;
  canRestore: boolean;
  onBack: () => void;
  onRestore: () => void;
}) {
  const detail = useTemplateVersion(templateId, version);
  const opened = useMemo(() => {
    const data = detail.data;
    if (!data) return null;
    const schema =
      data.schema && typeof data.schema === "object" && !Array.isArray(data.schema)
        ? data.schema
        : undefined;
    return readTemplate({
      id: templateId,
      name: data.name,
      kind,
      layoutSchemaV2: schema && Object.keys(schema).length ? schema : undefined,
      pdfLayout: data.pdf_layout ?? undefined,
      updatedAt: "",
    });
  }, [detail.data, templateId, kind]);
  return (
    <div className="tpl-history">
      <div className="tpl-history-toolbar">
        <Button variant="secondary" size="sm" onClick={onBack}>
          <ArrowLeft aria-hidden="true" />
          Back to versions
        </Button>
        <h3>{`Version ${version}`}</h3>
        {current && <Badge tone="brand">Current</Badge>}
        {canRestore && (
          <Button size="sm" onClick={onRestore}>
            Restore this version
          </Button>
        )}
      </div>
      {detail.isPending ? (
        <LoadingState label="Loading version" rows={3} />
      ) : detail.isError ? (
        <InlineAlert
          tone="error"
          title="This version could not be loaded"
          action={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void detail.refetch()}
            >
              Try again
            </Button>
          }
        >
          {safeMessage(detail.error)}
        </InlineAlert>
      ) : opened ? (
        <VersionPreview item={opened} kind={kind} />
      ) : (
        <InlineAlert tone="warning">
          This version can&apos;t be shown: its design could not be read.
        </InlineAlert>
      )}
    </div>
  );
}

function VersionPreview({
  item,
  kind,
}: {
  item: TemplateItem;
  kind: TemplateKind;
}) {
  const { organization } = useWorkspace();
  const value = useMemo(() => valueOfTemplate(item), [item]);
  const preview = useTemplatePreview({
    org: organization,
    kind,
    value,
    active: true,
  });
  return (
    <>
      <p className="text-secondary">{`${item.name}. Contains: ${designSummary(item.layoutSchemaV2).join(", ")}.`}</p>
      <PdfPreviewFrame preview={preview} />
    </>
  );
}
