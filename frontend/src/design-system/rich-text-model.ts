/** Shared by the rich text editor shell and its lazily loaded implementation (no Tiptap import, so it stays in the main bundle). */

/** One merge field the "Insert variable" dropdown offers; `group` becomes the dropdown's group heading. */
export type RichTextVariable = { key: string; label: string; group: string };

export type RichTextEditorProps = {
  /** HTML within the rich text contract (see `rich-text-sanitize.ts`). Pass back what `onChange` gave. */
  value: string;
  /** Called with sanitised HTML after every edit; "" when the editor is empty. */
  onChange: (html: string) => void;
  /** The merge fields to offer and to check `{{key}}` against. Without it there is no picker and no unknown-variable check. */
  variables?: readonly RichTextVariable[];
  /** Extra keys the unknown-variable check accepts without offering them in the picker (older text may still use them). */
  knownVariables?: readonly RichTextVariable[];
  /** Label for the optional field insertion control. */
  variablePickerLabel?: string;
  readOnly?: boolean;
  placeholder?: string;
  /** The accessible name of the editing surface (there is no visible label of its own). */
  ariaLabel: string;
  /** CSS length of the smallest editing area, for example "10rem". */
  minHeight?: string;
  id?: string;
  /** Warn once the stored HTML is longer than this many characters. Default 15000. */
  warnAtChars?: number;
  /** The hard limit named in the warning (the server's). Default 20000, the template `contentHtml` limit. */
  maxChars?: number;
};

export const RICH_TEXT_DEFAULT_WARN_AT = 15000;
export const RICH_TEXT_DEFAULT_LIMIT = 20000;

/** Same pattern the template engine resolves: whitespace inside the braces is fine. */
const VARIABLE = /\{\{\s*([\w.]+)\s*\}\}/g;

/** The `{{key}}` keys in `text` that are not in `variables`, once each, in order of appearance. */
export function unknownVariables(
  text: string,
  variables: readonly RichTextVariable[],
): string[] {
  const known = new Set(variables.map((variable) => variable.key));
  const found: string[] = [];
  for (const match of text.matchAll(VARIABLE)) {
    const key = match[1];
    if (key && !known.has(key) && !found.includes(key)) found.push(key);
  }
  return found;
}
