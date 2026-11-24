import { useEffect, useRef, type RefObject } from "react";
import { useOptionalToast } from "../../../../design-system";
import {
  deleteRow,
  duplicateBlock,
  duplicateRow,
  moveRow,
  removeColumn,
} from "../layout-ops";
import type { TemplateLayoutSchema } from "../types/template-schema";
import { blockLabel, rowLabel } from "./block-catalog";
import type { EditSchema } from "./row-inspector";
import {
  NO_SELECTION,
  rowOfBlock,
  type StudioSelection,
} from "./studio-actions";

/** Where keyboard focus goes after an action, so it is never lost to the page body. */
export interface CommandOptions {
  /** Move focus to the affected (or neighbouring) row's tag button; used by keyboard shortcuts. */
  focus?: boolean;
}

/**
 * The commands every place that edits a row or block shares: the inspector's "Block actions", the canvas shortcuts,
 * the row toolbar and the Outline. Each is one undo step, announces itself, keeps a sensible selection and (for
 * deletes) offers Undo in a toast. A deleted row is never asked about first: Undo brings it back.
 */
export interface RowCommands {
  canMove: (rowId: string, delta: -1 | 1) => boolean;
  moveRow: (rowId: string, delta: -1 | 1, options?: CommandOptions) => void;
  duplicateRow: (rowId: string, options?: CommandOptions) => void;
  removeRow: (rowId: string, options?: CommandOptions) => void;
  duplicateBlock: (blockId: string, options?: CommandOptions) => void;
  removeBlock: (blockId: string, options?: CommandOptions) => void;
}

export function useRowCommands({
  schema,
  readOnly,
  edit,
  select,
  undo,
  scrollerRef,
}: {
  schema: TemplateLayoutSchema | undefined;
  readOnly: boolean;
  edit: EditSchema;
  select: (selection: StudioSelection, scroll?: boolean) => void;
  undo: () => void;
  /** The canvas scroll area: row tools are looked up inside it, and it takes focus when no row is left. */
  scrollerRef: RefObject<HTMLElement | null>;
}): RowCommands {
  const toast = useOptionalToast();
  const focusAfter = useRef<string | "canvas" | null>(null);

  // Runs after every render: the DOM of the changed canvas exists by then.
  useEffect(() => {
    const target = focusAfter.current;
    if (!target) return;
    focusAfter.current = null;
    const scroller = scrollerRef.current;
    if (!scroller) return;
    if (target !== "canvas") {
      const row = [...scroller.querySelectorAll<HTMLElement>("[data-row-id]")].find(
        (element) => element.dataset.rowId === target,
      );
      const tag = row?.querySelector<HTMLElement>(".studio-row-tag");
      if (tag) {
        tag.focus();
        return;
      }
    }
    scroller.focus();
  });

  const rows = schema?.rows ?? [];

  const offerUndo = (title: string) =>
    toast?.notify({
      tone: "info",
      title,
      action: { label: "Undo", onSelect: undo },
    });

  const removeRowCommand = (rowId: string, options?: CommandOptions) => {
    if (readOnly) return;
    const at = rows.findIndex((row) => row.id === rowId);
    const row = rows[at];
    if (!row) return;
    // The row that takes its place (or the one before it, for the last row) becomes the selection.
    const neighbour = rows[at + 1] ?? rows[at - 1];
    const text = `${rowLabel(row)} (row ${at + 1}) deleted.`;
    edit((current) => deleteRow(current, rowId), { announce: text });
    select(neighbour ? { rowId: neighbour.id, blockId: null } : NO_SELECTION, true);
    offerUndo(text);
    if (options?.focus) focusAfter.current = neighbour?.id ?? "canvas";
  };

  return {
    canMove: (rowId, delta) => {
      const at = rows.findIndex((row) => row.id === rowId);
      return at >= 0 && at + delta >= 0 && at + delta < rows.length;
    },
    moveRow: (rowId, delta, options) => {
      if (readOnly) return;
      const at = rows.findIndex((row) => row.id === rowId);
      const to = at + delta;
      const row = rows[at];
      if (!row || to < 0 || to >= rows.length) return;
      edit((current) => moveRow(current, at, to), {
        announce: `${rowLabel(row)} moved from position ${at + 1} to ${to + 1}.`,
      });
      if (options?.focus) focusAfter.current = rowId;
    },
    duplicateRow: (rowId, options) => {
      if (readOnly) return;
      const at = rows.findIndex((row) => row.id === rowId);
      const row = rows[at];
      if (!row || !schema) return;
      const next = duplicateRow(schema, rowId);
      edit(() => next, { announce: `${rowLabel(row)} (row ${at + 1}) duplicated.` });
      const copy = next.rows[at + 1];
      if (copy) {
        select({ rowId: copy.id, blockId: null }, true);
        if (options?.focus) focusAfter.current = copy.id;
      }
    },
    removeRow: removeRowCommand,
    duplicateBlock: (blockId, options) => {
      if (readOnly || !schema) return;
      const copy = duplicateBlock(schema, blockId);
      const row = rowOfBlock(schema, blockId);
      const column = row?.columns.find((candidate) => candidate.block.id === blockId);
      if (!copy || !column) return;
      edit(() => copy.schema, {
        announce: `${blockLabel(column.block.type)} duplicated.`,
      });
      select({ rowId: copy.rowId, blockId: copy.blockId }, true);
      if (options?.focus) focusAfter.current = copy.rowId;
    },
    removeBlock: (blockId, options) => {
      if (readOnly || !schema) return;
      const row = rowOfBlock(schema, blockId);
      const index = row?.columns.findIndex((column) => column.block.id === blockId) ?? -1;
      const column = row?.columns[index];
      if (!row || !column) return;
      // A block that is alone in its row takes the row with it.
      if (row.columns.length === 1) {
        removeRowCommand(row.id, options);
        return;
      }
      const remaining = row.columns.filter((candidate) => candidate.id !== column.id);
      const keep = remaining[Math.min(index, remaining.length - 1)]!;
      const text = `${blockLabel(column.block.type)} removed.`;
      edit((current) => removeColumn(current, row.id, column.id), { announce: text });
      select({ rowId: row.id, blockId: keep.block.id }, true);
      offerUndo(text);
      if (options?.focus) focusAfter.current = row.id;
    },
  };
}
