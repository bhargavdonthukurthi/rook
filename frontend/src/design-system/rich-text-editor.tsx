import { lazy, Suspense } from "react";
import { SkeletonText } from "./skeleton";
import type { RichTextEditorProps } from "./rich-text-model";

export {
  RICH_TEXT_DEFAULT_LIMIT,
  RICH_TEXT_DEFAULT_WARN_AT,
  unknownVariables,
  type RichTextEditorProps,
  type RichTextVariable,
} from "./rich-text-model";

/*
 * README: RichTextEditor
 *
 * A small word-processor style editor (Tiptap, MIT packages only) for the document template rich text block and for
 * letters. `value` and `onChange` are HTML within the rich text contract that the PDF engine parses:
 *   tags       p, br, strong, b, em, i, u, ul, ol, li (nested), h1-h4, span
 *   attribute  style="text-align:left|center|right|justify", only on p, h1-h4 and li
 * `onChange` always receives sanitised HTML (`sanitizeRichText`), "" for an empty editor. The editor itself can only
 * produce that structure (links, quotes, code, images and every style but alignment are not in its schema, so pasted
 * content keeps its text and allowed structure only). Nested lists put their text in `li > p`.
 *
 * Tiptap is loaded on demand: this component renders a skeleton until the editor chunk arrives (AGENTS.md rule 16).
 * Import it from here (or the design-system index), never import `rich-text-editor-impl` directly.
 *
 * Toolbar: Text style (Paragraph, Heading 1-3), Bold, Italic, Underline, Bullet list, Numbered list, alignment group,
 * Undo, Redo, and, when `variables` is given, a searchable "Insert variable" dropdown that inserts the plain text
 * `{{key}}` at the cursor. The buttons are one roving-tabindex toolbar (Tab enters it once; Left/Right/Home/End move).
 * Keyboard shortcuts are Tiptap's defaults: Mod-B, Mod-I, Mod-U, Mod-Z, Mod-Shift-Z, Mod-Shift-7 (numbered list),
 * Mod-Shift-8 (bullet list), Mod-Alt-1..4 (headings), Mod-Alt-0 (paragraph).
 *
 * Status line under the editor (polite): every `{{key}}` that is not in `variables` is listed as unknown (it prints as
 * written), and a warning appears when the HTML passes `warnAtChars` (default 15000; the server limit is 20000).
 *
 * ARABIC / RTL: UNVERIFIED. The editing surface and every text block carry `dir="auto"` (a decoration, never stored),
 * so each paragraph should follow the direction of its first strong character. Nothing in this repo has checked that in
 * a browser with real Arabic input, and the alignment values are physical (left/right), not start/end. Manual test list:
 *   1. Type Arabic into an empty editor: the caret and text run right to left; the placeholder is not mixed in.
 *   2. A paragraph that begins in Latin and one that begins in Arabic in the same editor each take their own direction.
 *   3. A bullet list of Arabic items: bullets sit on the right; indentation is on the right.
 *   4. Mixed text such as "Total {{totals.total}} درهم": the braces and key stay in order and are not scrambled.
 *   5. Insert variable inside Arabic text: `{{key}}` lands at the caret and reads correctly.
 *   6. Align left/right/centre/justify on an Arabic paragraph write the matching `text-align` and display as expected.
 *   7. Bold/italic/underline over an Arabic selection, then undo and redo.
 *   8. Paste Arabic text from Word or a web page: the text arrives, formatting outside the contract does not.
 *   9. Open the saved HTML in the PDF preview: Arabic direction and alignment match the editor (engine concern).
 */
const RichTextEditorImpl = lazy(() => import("./rich-text-editor-impl"));

/** Placeholder with the editor's rough footprint, so the page does not jump when the editor chunk arrives. */
function EditorSkeleton({ minHeight }: Pick<RichTextEditorProps, "minHeight">) {
  return (
    <div
      className="rte rte-loading"
      style={minHeight ? { minHeight } : undefined}
    >
      <SkeletonText lines={4} label="Loading text editor" />
    </div>
  );
}

export function RichTextEditor(props: RichTextEditorProps) {
  return (
    <Suspense fallback={<EditorSkeleton minHeight={props.minHeight} />}>
      <RichTextEditorImpl {...props} />
    </Suspense>
  );
}
