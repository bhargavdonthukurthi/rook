import type { KeyboardEvent } from "react";
import { isEditableTarget } from "../use-edit-history";

/** Input types where Enter does something of its own (presses a button, ticks a box), so it is left alone. */
const OWN_ENTER_TYPES = new Set([
  "button",
  "submit",
  "reset",
  "checkbox",
  "radio",
  "file",
  "color",
  "image",
]);

/**
 * The whole studio sits inside the template form, and a browser saves a form when Enter is pressed in a text box.
 * Here that would save half-typed settings (or the "Search blocks" box!), so Enter in any text input of the studio
 * only does what the box itself does. Ctrl/Cmd+Enter is the keyboard way to save; the Save button stays as it is.
 * Buttons, text areas (new line) and menus are not touched.
 */
export function studioEnterKey(event: KeyboardEvent<HTMLElement>): void {
  if (event.key !== "Enter" || event.defaultPrevented) return;
  const target = event.target;
  if (!(target instanceof HTMLInputElement)) return;
  if (OWN_ENTER_TYPES.has(target.type)) return;
  event.preventDefault();
  if (event.ctrlKey || event.metaKey) target.form?.requestSubmit();
}

/** What the canvas shortcuts do to a row. */
export interface RowShortcutActions {
  remove: (rowId: string) => void;
  duplicate: (rowId: string) => void;
  move: (rowId: string, delta: -1 | 1) => void;
}

/** The row a key press on the canvas is about: the row holding the focused element, otherwise the selected row. */
function rowOfEvent(
  event: KeyboardEvent<HTMLElement>,
  selectedRowId: string | null,
): string | null {
  const target = event.target;
  if (target instanceof Element) {
    const row = target.closest<HTMLElement>("[data-row-id]");
    if (row?.dataset.rowId) return row.dataset.rowId;
  }
  return selectedRowId;
}

/**
 * Canvas shortcuts, active when focus is on the sheet or its row tools but not in a text field:
 * Delete or Backspace removes the row, Ctrl/Cmd+D duplicates it, Alt+ArrowUp / Alt+ArrowDown moves it. Everything is one
 * undo step (and Undo is offered in a toast), so none of it asks first. Returns whether the key was used.
 */
export function canvasShortcut(
  event: KeyboardEvent<HTMLElement>,
  selectedRowId: string | null,
  actions: RowShortcutActions,
): boolean {
  if (event.defaultPrevented || isEditableTarget(event.target)) return false;
  const rowId = rowOfEvent(event, selectedRowId);
  if (!rowId) return false;
  const plain = !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
  if (plain && (event.key === "Delete" || event.key === "Backspace")) {
    event.preventDefault();
    actions.remove(rowId);
    return true;
  }
  if (
    (event.ctrlKey || event.metaKey) &&
    !event.altKey &&
    !event.shiftKey &&
    event.key.toLowerCase() === "d"
  ) {
    // Ctrl+D is "bookmark this page" in a browser.
    event.preventDefault();
    actions.duplicate(rowId);
    return true;
  }
  if (
    event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    (event.key === "ArrowUp" || event.key === "ArrowDown")
  ) {
    event.preventDefault();
    actions.move(rowId, event.key === "ArrowUp" ? -1 : 1);
    return true;
  }
  return false;
}
