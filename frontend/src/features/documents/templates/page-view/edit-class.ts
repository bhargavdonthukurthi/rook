/**
 * How urgently an edit must reach the page view, from how the design changed.
 *
 * - `typing`: only free text changed (a title, a paragraph, a label, a table cell). The next keystroke is probably
 *   a few hundred milliseconds away, so the drawing waits for the typist to pause.
 * - `now`: anything else (a switch, a select, a colour, a number, a block or row added, deleted, moved or copied, an undo).
 *   Nothing more is coming, so the drawing starts almost at once.
 *
 * It looks at the design only (`layoutSchemaV2` and the page layout choice): both values go through the same walk, which
 * stops at the first discrete difference.
 */
export type EditUrgency = "now" | "typing";

/** Keys whose strings are typed by people (every other string is a choice, an id or a colour). */
const FREE_TEXT_KEYS: ReadonlySet<string> = new Set([
  "text",
  "html",
  "contentHtml",
  "title",
  "subtitle",
  "heading",
  "label",
  "header",
  "value",
  "name",
  "designation",
  "role",
  "email",
  "description",
  "footerText",
  "intro",
  "terms",
  "alt",
  "accountName",
  "accountNumber",
  "iban",
  "bankName",
  "branch",
  "swiftCode",
  "referenceLabel",
  "dateLabel",
  "trnLabel",
  "crnLabel",
  "customPartyName",
  "formula",
  "note",
  "notes",
  "caption",
]);

/**
 * `now` or `typing` for a change from `before` to `after`. A value with no earlier value, no change at all, or any
 * change that is not a free-text string is `now`.
 */
export function classifyEdit(before: unknown, after: unknown): EditUrgency {
  if (before === undefined || before === after) return "now";
  const state = { text: false };
  return same(before, after, "", state) && state.text ? "typing" : "now";
}

/**
 * True while `a` and `b` differ only in free-text strings (recorded in `state.text`); false at the first other
 * difference.
 */
function same(a: unknown, b: unknown, key: string, state: { text: boolean }): boolean {
  if (a === b) return true;
  if (typeof a === "string" && typeof b === "string") {
    if (!FREE_TEXT_KEYS.has(key)) return false;
    state.text = true;
    return true;
  }
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    // The strings of an array (a list of terms) are typed under the array's own key.
    for (let i = 0; i < a.length; i += 1) if (!same(a[i], b[i], key, state)) return false;
    return true;
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  for (const name of keys) {
    if (!(name in right)) return false;
    if (!same(left[name], right[name], name, state)) return false;
  }
  return true;
}
