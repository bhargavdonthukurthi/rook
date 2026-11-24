/** Matches the renderer's scripts that require validated native shaping. */
export const requiresShaping = (value: string) =>
  /[\u0590-\u08ff\ufb1d-\ufeff]/u.test(value);

const RTL_CHAR = /[\u0590-\u08ff\ufb1d-\ufeff]/u;
const LETTER = /\p{L}/u;
const DIGIT = /\p{N}/u;

/** One stretch of a line that is drawn on its own: `rtl` runs go through the shaper, the rest keep reading order. */
export type BidiRun = { text: string; rtl: boolean };

/**
 * Splits a line into runs the way the Unicode bidi algorithm orders them for a LEFT-TO-RIGHT paragraph, so a bilingual
 * label such as "Date / التاريخ: ____" keeps its reading order: "Date / ", the Arabic word on its own, ": ____".
 *
 * Only a line whose first letter is not RTL is split. A line that starts with an RTL letter (a right-to-left
 * paragraph), a line with no RTL letter and a line with no letter at all stay ONE run, which is exactly how the engine
 * always drew them (the whole string through the RTL shaper), so those outputs do not change. An RTL run spans the
 * RTL letters and the spaces, punctuation and digits between them; Latin letters and edge neutrals belong to the
 * neighbouring left-to-right run.
 */
export function bidiRuns(value: string): BidiRun[] {
  const chars = [...value];
  const firstLetter = chars.find((ch) => LETTER.test(ch) || RTL_CHAR.test(ch));
  if (
    firstLetter === undefined ||
    RTL_CHAR.test(firstLetter) ||
    !chars.some((ch) => RTL_CHAR.test(ch))
  )
    return [{ text: value, rtl: true }];
  const runs: BidiRun[] = [];
  let i = 0;
  let ltr = "";
  while (i < chars.length) {
    if (!RTL_CHAR.test(chars[i]!)) {
      ltr += chars[i++];
      continue;
    }
    // Extend over neutrals and digits while another RTL letter follows them.
    let end = i + 1;
    let probe = end;
    while (probe < chars.length) {
      const ch = chars[probe]!;
      if (RTL_CHAR.test(ch)) end = ++probe;
      else if (LETTER.test(ch) && !RTL_CHAR.test(ch)) break;
      else if (DIGIT.test(ch) || /[\s\p{P}\p{S}]/u.test(ch)) probe++;
      else break;
    }
    if (ltr) runs.push({ text: ltr, rtl: false });
    ltr = "";
    runs.push({ text: chars.slice(i, end).join(""), rtl: true });
    i = end;
  }
  if (ltr) runs.push({ text: ltr, rtl: false });
  return runs;
}
