import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button, InlineAlert } from "../../../design-system";
import { queryKey } from "../../../auth/session";
import { useWorkspace } from "../../../app/workspace-context";
import {
  TEMPLATES_RESOURCE,
  useDocumentTemplates,
} from "../../../api/document-templates";
import { TEMPLATE_CHANGED_MESSAGE } from "../../../api/errors";
import { sameLayout } from "./document-design";
import {
  libraryFromRows,
  type TemplateItem,
  type TemplateRow,
} from "./template-model";
import type { TemplateLayoutSchema } from "./types/template-schema";

export const RELOAD_LATEST_LABEL = "Reload latest";
export const SAVE_MY_COPY_LABEL = "Save my copy";

/** What the latest saved template differs in from what the person has on screen, in words ("" when nothing shows). */
export function describeDifference(
  onScreen: { name: string; schema: TemplateLayoutSchema | undefined },
  latest: TemplateItem,
): string {
  const parts: string[] = [];
  if (onScreen.name !== latest.name) parts.push(`is named "${latest.name}"`);
  const rows = latest.layoutSchemaV2.rows.length;
  const before = onScreen.schema?.rows.length;
  if (before !== undefined && before !== rows)
    parts.push(`has ${rows} row${rows === 1 ? "" : "s"} where your copy had ${before}`);
  else if (onScreen.schema && !sameLayout(onScreen.schema, latest.layoutSchemaV2))
    parts.push("has different settings");
  return parts.join(" and ");
}

/**
 * The editor's error line. Most failures are only shown. A template that someone else changed after it was opened (the
 * server's 409) must not cost the person their work, so it offers two ways out: "Reload latest" (fetch what is saved,
 * discard the screen's edits and say what differs) and "Save my copy" (store what is on screen as a new template).
 */
export function TemplateProblemAlert({
  problem,
  item,
  name,
  schema,
  busy,
  onDiscardEdits,
  onSaveCopy,
}: {
  problem: string;
  /** The template being edited; absent for a read-only starter. */
  item: TemplateItem | null;
  /** The name and design as they are on screen, edits included. */
  name: string;
  schema: TemplateLayoutSchema | undefined;
  busy: boolean;
  /** Drops the unsaved edits and the shown error. */
  onDiscardEdits: () => void;
  /** Saves what is on screen as a new template ("Save as new"). */
  onSaveCopy: () => void | Promise<void>;
}) {
  const { context } = useWorkspace();
  const cache = useQueryClient();
  const { versions } = useDocumentTemplates();
  const [note, setNote] = useState("");
  const [reloading, setReloading] = useState(false);
  // The error text outlives the choice; a new save attempt clears it, which re-arms the choices.
  const [seen, setSeen] = useState(problem);
  if (seen !== problem) {
    setSeen(problem);
    if (!problem) setNote("");
  }

  if (!problem) return null;
  if (problem !== TEMPLATE_CHANGED_MESSAGE || !item)
    return <InlineAlert tone="error">{problem}</InlineAlert>;
  if (note) return <InlineAlert tone="info">{note}</InlineAlert>;

  async function reload() {
    if (!item) return;
    setReloading(true);
    try {
      const key = queryKey(context, TEMPLATES_RESOURCE);
      await cache.refetchQueries({ queryKey: key, exact: true });
      const rows = cache.getQueryData<TemplateRow[]>(key) ?? [];
      const row = rows.find((candidate) => candidate.id === item.id);
      const latest = row
        ? libraryFromRows([row]).items.find((candidate) => candidate.id === item.id)
        : undefined;
      if (!row || !latest) {
        setNote(
          row
            ? "The latest version could not be opened. Save your copy to keep your work."
            : "This template no longer exists. Save your copy to keep your work.",
        );
        return;
      }
      const difference = describeDifference({ name, schema }, latest);
      setNote(
        `Reloaded the latest version (version ${row.version}). Your unsaved changes were discarded${
          difference ? `; the latest version ${difference}` : ""
        }.`,
      );
      onDiscardEdits();
    } finally {
      setReloading(false);
    }
  }

  const version = versions.get(item.id);
  return (
    <InlineAlert
      tone="error"
      title={TEMPLATE_CHANGED_MESSAGE}
      action={
        <>
          <Button
            variant="secondary"
            size="sm"
            pending={reloading}
            disabled={busy}
            onClick={() => void reload()}
          >
            {RELOAD_LATEST_LABEL}
          </Button>
          <Button
            size="sm"
            disabled={busy || reloading}
            onClick={() => void onSaveCopy()}
          >
            {SAVE_MY_COPY_LABEL}
          </Button>
        </>
      }
    >
      {`Your changes are still on screen and nothing was overwritten. Save my copy keeps them as a new template. Reload latest discards them and shows what is saved${
        version === undefined ? "" : ` (version ${version})`
      }.`}
    </InlineAlert>
  );
}
