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

/** The Document tab's footer text field (its label is what the page footer region stands for). */
const FOOTER_LABEL = "Footer text on every page";

/**
 * A click or Enter on the page footer opens the Document tab; this brings its footer text into view and puts the keyboard
 * there. The tab's panel mounts after the tab changes, so it looks again for a few frames and then gives up quietly.
 */
export function focusDocumentFooter(root: ParentNode = document): void {
  if (typeof window === "undefined") return;
  let attempts = 0;
  const look = () => {
    const label = [
      ...root.querySelectorAll<HTMLLabelElement>(".studio-doc-panel label"),
    ].find((candidate) => candidate.textContent?.trim().startsWith(FOOTER_LABEL));
    const field =
      label?.control ??
      label?.closest(".studio-section")?.querySelector<HTMLElement>("input, textarea, [contenteditable]");
    if (field instanceof HTMLElement) {
      field.scrollIntoView?.({ block: "center" });
      field.focus();
      return;
    }
    attempts += 1;
    if (attempts < 10) window.setTimeout(look, 30);
  };
  window.setTimeout(look, 0);
}
