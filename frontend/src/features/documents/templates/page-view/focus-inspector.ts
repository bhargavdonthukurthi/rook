/** What a double-click on text should land in: the rich text editor of the inspector, otherwise its first text box. */
const EDITOR_SELECTOR = [
  '[contenteditable="true"]',
  "textarea",
  'input[type="text"]',
].map((selector) => `.studio-inspector ${selector}`).join(", ");

/**
 * Puts the keyboard in the inspector's text editor for the selected block. The inspector renders after the selection
 * changes, so this waits one frame (and gives up quietly when there is no editor, e.g. the block has no text).
 * Returns whether it will try.
 */
export function focusInspectorEditor(root: ParentNode = document): boolean {
  if (typeof window === "undefined") return false;
  window.setTimeout(() => {
    root.querySelector<HTMLElement>(EDITOR_SELECTOR)?.focus();
  }, 0);
  return true;
}

/** Enter on a region: puts the keyboard in the inspector (its first focusable control). */
export function focusInspector(root: ParentNode = document): void {
  if (typeof window === "undefined") return;
  window.setTimeout(() => {
    root
      .querySelector<HTMLElement>(
        '.studio-inspector button:not([disabled]), .studio-inspector [href], .studio-inspector input:not([disabled]), .studio-inspector textarea, .studio-inspector [contenteditable="true"]',
      )
      ?.focus();
  }, 0);
}
