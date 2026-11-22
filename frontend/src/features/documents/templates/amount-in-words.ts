import { exponentForCurrency, normalizeCurrency } from "../../../domain/money";

/**
 * A document total in English words, the way commercial documents print it: "UAE Dirhams One Thousand Two Hundred and
 * Fifty Only". Pure and exact: the input is the total in integer MINOR units (never a float), so what is spelled out is
 * the very amount the totals block prints. The engine's old float helper (`numberToWords` in formula-engine.ts) is not
 * used for documents.
 *
 * Rules:
 * - Wording: `<currency> <major words> [and <minor words> <minor unit>] Only`; a total with no major part reads
 *   "<minor words> <minor unit> Only" ("Fifty Fils Only"); zero reads "<currency> Zero Only".
 * - "and": inside a group after the hundreds ("Two Hundred and Fifty"), and before a last group of 1 to 99 that follows
 *   a larger one ("One Thousand and One", "One Million and Fifty").
 * - Grouping: Indian (thousand, lakh, crore) for INR, Western (thousand, million, billion, trillion) otherwise. A crore
 *   count of 100 or more is itself spelled with Indian grouping ("One Hundred Crore", "Ten Lakh Crore").
 * - Currencies the app knows get their major and minor unit names; any other three-letter code is used as the unit name
 *   and its minor part prints as a fraction ("and 25/100"), because its minor unit's name is not known (the same goes for
 *   a currency with no minor unit that is given decimal places).
 * - Nothing is printed (empty string) for a negative amount, a value that is not an integer (or not a safe integer, unless
 *   given as a bigint), an amount of 1,000 trillion or more, or a missing or malformed currency.
 */

interface CurrencyNames {
  /** The major unit as it prints before the words ("UAE Dirhams"). */
  major: string;
  /** The minor unit ("Fils"); empty when the currency has none. */
  minor: string;
}

const CURRENCY_NAMES: Readonly<Record<string, CurrencyNames>> = {
  AED: { major: "UAE Dirhams", minor: "Fils" },
  SAR: { major: "Saudi Riyals", minor: "Halalas" },
  QAR: { major: "Qatari Riyals", minor: "Dirhams" },
  KWD: { major: "Kuwaiti Dinars", minor: "Fils" },
  BHD: { major: "Bahraini Dinars", minor: "Fils" },
  OMR: { major: "Omani Rials", minor: "Baisa" },
  JOD: { major: "Jordanian Dinars", minor: "Fils" },
  INR: { major: "Indian Rupees", minor: "Paise" },
  USD: { major: "US Dollars", minor: "Cents" },
  EUR: { major: "Euros", minor: "Cents" },
  GBP: { major: "British Pounds", minor: "Pence" },
  CAD: { major: "Canadian Dollars", minor: "Cents" },
  AUD: { major: "Australian Dollars", minor: "Cents" },
  SGD: { major: "Singapore Dollars", minor: "Cents" },
  CHF: { major: "Swiss Francs", minor: "Rappen" },
  ZAR: { major: "South African Rand", minor: "Cents" },
  EGP: { major: "Egyptian Pounds", minor: "Piastres" },
  PKR: { major: "Pakistani Rupees", minor: "Paisa" },
  BDT: { major: "Bangladeshi Taka", minor: "Poisha" },
  LKR: { major: "Sri Lankan Rupees", minor: "Cents" },
  NPR: { major: "Nepalese Rupees", minor: "Paisa" },
  JPY: { major: "Japanese Yen", minor: "" },
  KRW: { major: "South Korean Won", minor: "" },
  VND: { major: "Vietnamese Dong", minor: "" },
};

/** The largest total spelled: 999 trillion in major units (the amounts a document can hold are far below this). */
const MAJOR_LIMIT = 1_000_000_000_000_000n;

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
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
const WESTERN_SCALES = ["", "Thousand", "Million", "Billion", "Trillion"];

/** 1 to 99. */
function belowHundred(n: number): string {
  if (n < 20) return ONES[n]!;
  const ones = n % 10;
  return TENS[Math.floor(n / 10)]! + (ones ? ` ${ONES[ones]}` : "");
}

/** 1 to 999: "Two Hundred and Fifty". */
function belowThousand(n: number): string {
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  const head = hundreds ? `${ONES[hundreds]} Hundred` : "";
  if (!rest) return head;
  return head ? `${head} and ${belowHundred(rest)}` : belowHundred(rest);
}

/** Joins the spelled higher groups (high to low) with the last group, adding "and" before a last group of 1 to 99. */
function compose(higher: string[], last: number): string {
  const parts = higher.filter(Boolean);
  if (last > 0) parts.push(last < 100 && parts.length ? `and ${belowThousand(last)}` : belowThousand(last));
  return parts.join(" ");
}

function westernWords(n: bigint): string {
  const groups: number[] = [];
  for (let rest = n; rest > 0n; rest /= 1000n) groups.push(Number(rest % 1000n));
  const higher: string[] = [];
  for (let i = groups.length - 1; i >= 1; i--) {
    if (groups[i]) higher.push(`${belowThousand(groups[i]!)} ${WESTERN_SCALES[i]}`);
  }
  return compose(higher, groups[0] ?? 0);
}

function indianWords(n: bigint): string {
  const crore = n / 10_000_000n;
  const rest = Number(n % 10_000_000n);
  const lakh = Math.floor(rest / 100_000);
  const thousand = Math.floor((rest % 100_000) / 1000);
  const higher = [
    crore > 0n ? `${indianWords(crore)} Crore` : "",
    lakh ? `${belowHundred(lakh)} Lakh` : "",
    thousand ? `${belowHundred(thousand)} Thousand` : "",
  ];
  return compose(higher, rest % 1000);
}

/**
 * The total in words, or "" when nothing should be printed (see the rules above). `exponent` is the number of decimal
 * places the money is printed with; pass the one the totals use (default: the currency's, as `exponentForCurrency`).
 */
export function amountInWords(
  minor: number | bigint,
  currency: string,
  exponent?: number,
): string {
  const code = normalizeCurrency(currency);
  if (!code) return "";
  let total: bigint;
  if (typeof minor === "bigint") total = minor;
  else if (Number.isSafeInteger(minor)) total = BigInt(minor);
  else return "";
  if (total < 0n) return "";
  const places = exponent ?? exponentForCurrency(code);
  if (!Number.isInteger(places) || places < 0 || places > 6) return "";
  const scale = 10n ** BigInt(places);
  const major = total / scale;
  const fraction = total % scale;
  if (major >= MAJOR_LIMIT) return "";

  const known = Object.hasOwn(CURRENCY_NAMES, code) ? CURRENCY_NAMES[code]! : null;
  const majorName = known ? known.major : code;
  const words = (n: bigint) => (code === "INR" ? indianWords(n) : westernWords(n));

  // A fraction is spelled with the minor unit's name when it is known, else as "25/100" (never dropped).
  let tail = "";
  let spelledTail = false;
  if (fraction > 0n) {
    spelledTail = Boolean(known?.minor);
    tail = spelledTail
      ? `${westernWords(fraction)} ${known!.minor}`
      : `${fraction.toString().padStart(places, "0")}/${scale}`;
  }
  if (major === 0n) {
    if (!tail) return `${majorName} Zero Only`;
    return spelledTail ? `${tail} Only` : `${majorName} Zero and ${tail} Only`;
  }
  return `${majorName} ${words(major)}${tail ? ` and ${tail}` : ""} Only`;
}
