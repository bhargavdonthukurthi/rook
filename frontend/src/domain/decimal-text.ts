/**
 * What a person types into a money or quantity box, read without floating point and without guessing.
 *
 * "." is the decimal point; "," groups thousands (1,234,567 or the Indian 12,34,567). A single comma that cannot be a
 * thousands separator is a decimal comma ("12,50" is 12.50, "1,5" kg is 1.5). When both readings are possible ("1,500" kg)
 * the text is ambiguous: nothing is guessed, and the person is told how to type it unambiguously. Arabic-Indic and
 * Persian digits are read as ASCII digits. Anything else is rejected with a plain reason.
 */

const ARABIC_INDIC_ZERO = 0x0660;
const PERSIAN_ZERO = 0x06f0;

/** Digits of other scripts to ASCII, Arabic separators to "," and ".", the Unicode minus to "-", and no whitespace. */
export function normalizeNumberText(raw: string): string {
  let out = "";
  for (const char of raw) {
    const code = char.codePointAt(0) ?? 0;
    if (code >= ARABIC_INDIC_ZERO && code <= ARABIC_INDIC_ZERO + 9)
      out += String(code - ARABIC_INDIC_ZERO);
    else if (code >= PERSIAN_ZERO && code <= PERSIAN_ZERO + 9)
      out += String(code - PERSIAN_ZERO);
    else if (char === "٫") out += ".";
    else if (char === "٬" || char === "،") out += ",";
    else if (char === "−" || char === "‒" || char === "–") out += "-";
    else if (/\s/u.test(char)) continue;
    else out += char;
  }
  return out;
}

export type DecimalText =
  | { status: "empty"; negative: boolean }
  | {
      status: "ok";
      negative: boolean;
      /** Digits before the decimal separator (no grouping), possibly empty. */
      integer: string;
      /** Digits after the decimal separator, possibly empty. */
      fraction: string;
    }
  | { status: "ambiguous"; hint: string }
  | { status: "invalid"; hint: string };

export type DecimalTextOptions = {
  /** Most fraction digits the field takes (money: the currency exponent; quantities: 3). */
  maxDecimals: number;
  allowNegative: boolean;
};

const GROUPING_HINT =
  "Use a comma only to group thousands, like 1,234,567 or 12,34,567.";

const INCOMPLETE_HINT =
  "Each comma needs three digits after it, like 1,234,567 or 12,34,567.";

/**
 * "1,234,567" and the Indian "12,34,567" are valid groupings: returns the digits. A last group that is still short
 * ("1,234,5") is a number being typed: "incomplete". Anything else is null.
 */
function ungroup(text: string): string | "incomplete" | null {
  if (!text.includes(",")) return text;
  const groups = text.split(",");
  const first = groups[0] ?? "";
  const rest = groups.slice(1);
  if (!/^\d{1,3}$/.test(first)) return null;
  const last = rest[rest.length - 1] ?? "";
  if (
    last.length > 0 &&
    last.length < 3 &&
    /^\d+$/.test(last) &&
    rest.slice(0, -1).every((group) => /^\d{2,3}$/.test(group))
  )
    return "incomplete";
  const western = rest.every((group) => /^\d{3}$/.test(group));
  // Indian grouping: 12,34,567 (any number of two-digit groups, then one of three).
  const indian =
    first.length <= 2 &&
    rest.length >= 2 &&
    rest.slice(0, -1).every((group) => /^\d{2}$/.test(group)) &&
    /^\d{3}$/.test(last);
  return western || indian ? groups.join("") : null;
}

export function parseDecimalText(
  raw: string,
  { maxDecimals, allowNegative }: DecimalTextOptions,
): DecimalText {
  let text = normalizeNumberText(raw);
  let negative = false;
  if (text.startsWith("-")) {
    if (!allowNegative)
      return {
        status: "invalid",
        hint: "A negative number cannot be entered here.",
      };
    negative = true;
    text = text.slice(1);
  }
  if (/[^\d.,]/.test(text))
    return {
      status: "invalid",
      hint: "Only digits, a comma and a decimal point can be typed here.",
    };
  if (text === "" || text === "." || text === ",")
    return { status: "empty", negative };
  const points = text.split(".").length - 1;
  if (points > 1)
    return { status: "invalid", hint: "Use only one decimal point." };

  if (points === 1) {
    const [left = "", right = ""] = text.split(".");
    if (right.includes(","))
      return {
        status: "ambiguous",
        hint: "Type thousands with commas before the decimal point and decimals after it, like 1,234.50.",
      };
    const integer = ungroup(left);
    if (integer === null) return { status: "invalid", hint: GROUPING_HINT };
    if (integer === "incomplete")
      return { status: "ambiguous", hint: INCOMPLETE_HINT };
    if (maxDecimals === 0)
      return {
        status: "invalid",
        hint: "Enter a whole number, without decimals.",
      };
    if (right.length > maxDecimals)
      return {
        status: "invalid",
        hint:
          maxDecimals === 0
            ? "Enter a whole number, without decimals."
            : `At most ${maxDecimals} ${maxDecimals === 1 ? "decimal" : "decimals"} can be typed here.`,
      };
    return { status: "ok", negative, integer, fraction: right };
  }

  const commas = text.split(",").length - 1;
  if (commas === 0)
    return { status: "ok", negative, integer: text, fraction: "" };

  if (commas === 1) {
    const [left = "", right = ""] = text.split(",");
    // "12," while typing: the comma is not a decision yet.
    if (right === "")
      return { status: "ok", negative, integer: left, fraction: "" };
    if (!/^\d{1,3}$/.test(left) && left !== "") {
      // Too long to be a thousands group: only a decimal comma remains.
      return decimalComma(negative, left, right, maxDecimals);
    }
    if (right.length === 3) {
      // "1,234": a thousands separator unless the field permits at least three decimals, where it could be 1.234.
      if (left === "") return decimalComma(negative, left, right, maxDecimals);
      if (maxDecimals >= 3) {
        const decimal = `${left}.${right.replace(/0+$/, "") || "0"}`;
        return {
          status: "ambiguous",
          hint: `${text} could be ${decimal} or ${left + right}. Type ${decimal} or ${left + right} without the comma.`,
        };
      }
      return {
        status: "ok",
        negative,
        integer: left + right,
        fraction: "",
      };
    }
    return decimalComma(negative, left, right, maxDecimals);
  }

  // Several commas: they can only be thousands separators. A trailing comma is a group still being typed.
  const trailing = text.endsWith(",");
  const grouped = ungroup(trailing ? text.slice(0, -1) : text);
  if (grouped === null) return { status: "invalid", hint: GROUPING_HINT };
  if (grouped === "incomplete")
    return { status: "ambiguous", hint: INCOMPLETE_HINT };
  return { status: "ok", negative, integer: grouped, fraction: "" };
}

function decimalComma(
  negative: boolean,
  left: string,
  right: string,
  maxDecimals: number,
): DecimalText {
  if (!/^\d+$/.test(right) || right.length > Math.max(3, maxDecimals))
    return { status: "invalid", hint: GROUPING_HINT };
  // A whole-number field has no decimal comma: "1,5" is the start of "1,500".
  if (maxDecimals === 0 && right.length < 3)
    return { status: "ambiguous", hint: INCOMPLETE_HINT };
  if (right.length > maxDecimals)
    return {
      status: "invalid",
      hint:
        maxDecimals === 0
          ? "Enter a whole number, without decimals."
          : right.length === 3
            ? GROUPING_HINT
            : `At most ${maxDecimals} ${maxDecimals === 1 ? "decimal" : "decimals"} can be typed here.`,
    };
  return { status: "ok", negative, integer: left, fraction: right };
}

export type MoneyTextResult =
  | { ok: true; minor: number | null; text: string; hint?: undefined }
  | { ok: true; minor: null; text: string; ambiguous: true; hint: string }
  | { ok: false; hint: string };

const MAX_MINOR = BigInt(Number.MAX_SAFE_INTEGER);

/** Money text to minor units, exactly. See the module comment for how commas and other scripts are read. */
export function parseMoneyInput(
  raw: string,
  exponent: number,
  allowNegative: boolean,
): MoneyTextResult {
  const read = parseDecimalText(raw, { maxDecimals: exponent, allowNegative });
  if (read.status === "invalid") return { ok: false, hint: read.hint };
  if (read.status === "ambiguous")
    return {
      ok: true,
      minor: null,
      text: normalizeNumberText(raw),
      ambiguous: true,
      hint: read.hint,
    };
  if (read.status === "empty")
    return { ok: true, minor: null, text: normalizeNumberText(raw) };
  const magnitude =
    BigInt(read.integer || "0") * 10n ** BigInt(exponent) +
    BigInt(read.fraction.padEnd(exponent, "0") || "0");
  if (magnitude > MAX_MINOR)
    return { ok: false, hint: "That amount is too large." };
  const minor = Number(magnitude);
  const text = `${read.negative ? "-" : ""}${read.integer}${read.fraction ? `.${read.fraction}` : ""}`;
  return {
    ok: true,
    minor: read.negative && minor !== 0 ? -minor : minor,
    text,
  };
}
