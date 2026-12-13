/**
 * Safe formula engine and financial calculations for 2D Document Templates.
 * Never uses eval() or Function(). Implements a deterministic arithmetic parser.
 */
import { sumMinor, toMinor } from "../../../domain/money";

export type Scope = Record<string, unknown>;

type TokenType = "NUMBER" | "IDENT" | "OP" | "LPAREN" | "RPAREN";

interface Token {
  type: TokenType;
  value: string;
}

function tokenize(expr: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const s = expr.trim();

  while (i < s.length) {
    const ch = s[i];
    if (!ch) break;

    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(s[i + 1] ?? ""))) {
      let numStr = "";
      while (i < s.length && s[i] && (/[0-9]/.test(s[i]!) || s[i] === ".")) {
        numStr += s[i];
        i++;
      }
      tokens.push({ type: "NUMBER", value: numStr });
      continue;
    }

    if (/[a-zA-Z_]/.test(ch)) {
      let ident = "";
      while (i < s.length && s[i] && /[a-zA-Z0-9_]/.test(s[i]!)) {
        ident += s[i];
        i++;
      }
      tokens.push({ type: "IDENT", value: ident });
      continue;
    }

    if (ch === "+" || ch === "-" || ch === "*" || ch === "/") {
      tokens.push({ type: "OP", value: ch });
      i++;
      continue;
    }

    if (ch === "(") {
      tokens.push({ type: "LPAREN", value: "(" });
      i++;
      continue;
    }

    if (ch === ")") {
      tokens.push({ type: "RPAREN", value: ")" });
      i++;
      continue;
    }

    // Ignore unrecognized characters safely
    i++;
  }

  return tokens;
}

/**
 * Recursive descent parser for safe arithmetic:
 * Expression -> Term ( ('+' | '-') Term )*
 * Term       -> Factor ( ('*' | '/') Factor )*
 * Factor     -> NUMBER | IDENT | '(' Expression ')'
 */
class SafeArithmeticParser {
  private tokens: Token[];
  private pos = 0;
  private scope: Scope;

  constructor(tokens: Token[], scope: Scope) {
    this.tokens = tokens;
    this.scope = scope;
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }

  private consume(): Token | undefined {
    return this.tokens[this.pos++];
  }

  parse(): number {
    if (this.tokens.length === 0) return 0;
    try {
      const result = this.parseExpression();
      if (!isFinite(result) || isNaN(result)) return 0;
      return Math.round(result * 10000) / 10000;
    } catch {
      return 0;
    }
  }

  private parseExpression(): number {
    let value = this.parseTerm();

    while (this.peek()?.type === "OP" && (this.peek()?.value === "+" || this.peek()?.value === "-")) {
      const op = this.consume()!.value;
      const right = this.parseTerm();
      if (op === "+") {
        value += right;
      } else {
        value -= right;
      }
    }

    return value;
  }

  private parseTerm(): number {
    let value = this.parseFactor();

    while (this.peek()?.type === "OP" && (this.peek()?.value === "*" || this.peek()?.value === "/")) {
      const op = this.consume()!.value;
      const right = this.parseFactor();
      if (op === "*") {
        value *= right;
      } else {
        if (right === 0) {
          value = 0; // Guard against division by zero
        } else {
          value /= right;
        }
      }
    }

    return value;
  }

  private parseFactor(): number {
    const token = this.peek();
    if (!token) return 0;

    if (token.type === "NUMBER") {
      this.consume();
      const n = parseFloat(token.value);
      return isNaN(n) ? 0 : n;
    }

    if (token.type === "IDENT") {
      this.consume();
      const raw = this.scope[token.value];
      if (typeof raw === "number") return isFinite(raw) ? raw : 0;
      if (typeof raw === "string") {
        const parsed = parseFloat(raw);
        return isNaN(parsed) ? 0 : parsed;
      }
      return 0;
    }

    if (token.type === "LPAREN") {
      this.consume(); // '('
      const exprVal = this.parseExpression();
      if (this.peek()?.type === "RPAREN") {
        this.consume(); // ')'
      }
      return exprVal;
    }

    if (token.type === "OP" && token.value === "-") {
      this.consume();
      return -this.parseFactor();
    }

    this.consume();
    return 0;
  }
}

/**
 * Safely evaluates a mathematical formula against row variables.
 */
export function evaluateTableFormula(expression: string, rowScope: Scope): number {
  if (!expression || typeof expression !== "string") return 0;
  const tokens = tokenize(expression);
  const parser = new SafeArithmeticParser(tokens, rowScope);
  return parser.parse();
}

/* ---------------------------------------------------- Waterfall Calculations */

export interface WaterfallCalculationOptions {
  subtotal: number;
  discountPercent?: number;
  discountAmount?: number;
  taxPercent?: number;
  taxAmount?: number;
  shippingCharges?: number;
  adjustment?: number;
  roundOff?: number;
  previouslyCertified?: number;
  advanceRecoveryPercent?: number;
  retentionPercent?: number;
  retentionAmount?: number;
  vatPercent?: number;
  isProgressiveValuation?: boolean;
}

export interface WaterfallCalculationResult {
  subtotal: number;
  discountAmount: number;
  taxAmount: number;
  shippingCharges: number;
  adjustment: number;
  roundOff: number;
  grossTotal: number;
  previouslyCertified: number;
  currentClaim: number;
  advanceRecoveryAmount: number;
  retentionAmount: number;
  netTaxableAmount: number;
  vatAmount: number;
  balanceDue: number;
  grandTotal: number;
}

function round2(num: number): number {
  return Math.round(num * 100) / 100;
}

export function calculateWaterfallTotals(
  options: WaterfallCalculationOptions,
): WaterfallCalculationResult {
  const subtotal = round2(options.subtotal || 0);
  const previouslyCertified = round2(options.previouslyCertified || 0);
  const isProgressive =
    !!options.isProgressiveValuation ||
    previouslyCertified > 0 ||
    (options.advanceRecoveryPercent ?? 0) > 0;

  const discountAmount = round2(
    options.discountAmount ??
      (options.discountPercent ? subtotal * (options.discountPercent / 100) : 0),
  );

  const taxableBase = Math.max(0, subtotal - discountAmount);
  const taxPct = options.taxPercent ?? (options.vatPercent ?? 5);
  const taxAmount = round2(
    options.taxAmount ?? (taxPct > 0 ? taxableBase * (taxPct / 100) : 0),
  );

  const shippingCharges = round2(options.shippingCharges ?? 0);
  const adjustment = round2(options.adjustment ?? 0);
  const roundOff = round2(options.roundOff ?? 0);

  const grossTotal = round2(
    subtotal - discountAmount + taxAmount + shippingCharges + adjustment + roundOff,
  );

  const currentClaim = isProgressive
    ? Math.max(0, round2(subtotal - previouslyCertified))
    : subtotal;

  const advPct = options.advanceRecoveryPercent ?? 0;
  const advanceRecoveryAmount = round2(currentClaim * (advPct / 100));

  const retPct = options.retentionPercent ?? 0;
  const retentionAmount = round2(
    options.retentionAmount ??
      (isProgressive
        ? currentClaim * (retPct / 100)
        : retPct > 0
          ? grossTotal * (retPct / 100)
          : 0),
  );

  const netTaxableAmount = round2(
    Math.max(0, currentClaim - advanceRecoveryAmount - retentionAmount),
  );

  const vatPct = options.vatPercent ?? (options.taxPercent ?? 5);
  const vatAmount = round2(
    isProgressive ? netTaxableAmount * (vatPct / 100) : taxAmount,
  );

  const progressiveGrand = round2(netTaxableAmount + vatAmount);
  const balanceDue = round2(grossTotal - retentionAmount);
  const grandTotal = isProgressive
    ? progressiveGrand
    : retentionAmount > 0
      ? balanceDue
      : grossTotal;

  return {
    subtotal,
    discountAmount,
    taxAmount,
    shippingCharges,
    adjustment,
    roundOff,
    grossTotal,
    previouslyCertified,
    currentClaim,
    advanceRecoveryAmount,
    retentionAmount,
    netTaxableAmount,
    vatAmount,
    balanceDue,
    grandTotal,
  };
}

/* ----------------------------------------------------------- Number to Words */

const ONES = [
  "",
  "One",
  "Two",
  "Three",
  "Four",
  "Five",
  "Six",
  "Seven",
  "Eight",
  "Nine",
  "Ten",
  "Eleven",
  "Twelve",
  "Thirteen",
  "Fourteen",
  "Fifteen",
  "Sixteen",
  "Seventeen",
  "Eighteen",
  "Nineteen",
];

const TENS = [
  "",
  "",
  "Twenty",
  "Thirty",
  "Forty",
  "Fifty",
  "Sixty",
  "Seventy",
  "Eighty",
  "Ninety",
];

function convertGroup(n: number): string {
  let s = "";
  if (n >= 100) {
    s += ONES[Math.floor(n / 100)] + " Hundred ";
    n %= 100;
  }
  if (n >= 20) {
    s += TENS[Math.floor(n / 10)] + (n % 10 !== 0 ? " " + ONES[n % 10] : "");
  } else if (n > 0) {
    s += ONES[n];
  }
  return s.trim();
}

/**
 * Converts a numeric amount to English words with currency unit and decimal sub-units.
 */
export function numberToWords(amount: number, currency: string = "AED"): string {
  if (amount === 0) {
    const curName = currency === "AED" ? "UAE Dirhams" : currency;
    return `Zero ${curName} Only`;
  }

  const rounded = round2(Math.abs(amount));
  let integerPart = Math.floor(rounded);
  const decimalPart = Math.round((rounded - integerPart) * 100);

  const units = ["", "Thousand", "Million", "Billion"];
  const parts: string[] = [];
  let unitIdx = 0;

  while (integerPart > 0 && unitIdx < units.length) {
    const chunk = integerPart % 1000;
    if (chunk > 0) {
      const chunkStr = convertGroup(chunk);
      const unitStr = units[unitIdx] ? " " + units[unitIdx] : "";
      parts.unshift(chunkStr + unitStr);
    }
    integerPart = Math.floor(integerPart / 1000);
    unitIdx++;
  }

  const integerWords = parts.length > 0 ? parts.join(" ").trim() : "Zero";
  const curName = currency === "AED" ? "UAE Dirhams" : currency;
  const subName = currency === "AED" ? "Fils" : "Cents";

  if (decimalPart > 0) {
    const decimalWords = convertGroup(decimalPart);
    return `${integerWords} ${curName} and ${decimalWords} ${subName} Only`;
  }

  return `${integerWords} ${curName} Only`;
}

/**
 * Parses a numeric table cell (after variable interpolation), stripping currency prefixes/symbols
 * and thousand separators while preserving a leading minus sign. Returns `null` for non-numeric text.
 */
export function parseNumericCellValue(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = trimmed.match(
    /^(-?)\s*(?:[A-Za-z]{1,4}\s*)?([$€£₹¥]?)\s*(-?)\s*([\d,]+(?:\.\d+)?)$/,
  );
  if (!match) return null;
  const isNeg = match[1] === "-" || match[3] === "-";
  const num = Number((match[4] ?? "").replace(/,/g, ""));
  if (!Number.isFinite(num)) return null;
  return isNeg ? -num : num;
}

/**
 * Sums a `custom_table` column in integer minor units after interpolating `{{variables}}`.
 */
export function computeCustomTableSubtotalMinor(
  rows: ReadonlyArray<{ cells: Record<string, string> }>,
  amountColumnId: string | undefined,
  exponent: number,
  resolveText?: (raw: string) => string,
): { totalMinor: number; count: number } {
  if (!amountColumnId) return { totalMinor: 0, count: 0 };
  const amounts: number[] = [];
  let count = 0;
  for (const row of rows) {
    const raw = row.cells[amountColumnId] ?? "";
    const resolved = resolveText ? resolveText(raw) : raw;
    const parsed = parseNumericCellValue(resolved);
    if (parsed !== null) {
      amounts.push(toMinor(parsed, exponent));
      count += 1;
    }
  }
  return { totalMinor: sumMinor(amounts), count };
}
