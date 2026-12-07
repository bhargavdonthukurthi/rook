import { zlibSync } from "fflate";
import type { AccountEntry, AccountLine, TaxBreakdown } from "../../api/accounts";
import type { Organization } from "../../api/contracts";
import type {
  PdfBlock,
  PdfBranding,
  PdfCellBlock,
  PdfColumns,
  PdfImage,
} from "../../document-engine/types";
import { splitAddressLines } from "../../domain/address";
import { splitGstTax } from "../../domain/discount-math";
import {
  decimalMoney,
  exponentForCurrency,
  normalizeCurrency,
} from "../../domain/money";
import { parsePaymentConfig } from "../../domain/payment-modes";
import { INDIAN_GST_STATES, orgTaxJurisdiction } from "../../domain/sales-tax";

/** What a taxed entry's PDF header says about the tax: its name ("GST", "VAT", "Tax") and the registration number. */
export type PdfTax = { label: string; registrationNumber: string };

/**
 * Receipt page sizes in PDF points.
 * Thermal 80mm roll width is 226.77 pt; 58mm roll width is 164.41 pt.
 */
export const receiptPages = {
  thermal_58mm: { width: 164.41, height: 600, margin: 8 },
  thermal_80mm: { width: 226.77, height: 600, margin: 12 },
  a5: { width: 419.53, height: 595.28, margin: 28 },
  a4: { width: 595.28, height: 841.89, margin: 36 },
} as const;
export type ReceiptSize = keyof typeof receiptPages;

export type PdfCustomer = {
  name: string;
  phone?: string;
  tax_id?: string;
  gstin?: string;
  email?: string;
  address?: string;
  stateCode?: string;
};

export type PdfOrg = {
  id: number;
  name: string;
  currency: string;
  email?: unknown;
  phone?: unknown;
  address?: unknown;
  stateCode?: string;
  isComposition?: boolean;
  upiVpa?: string;
  bankDetails?: string;
  terms?: string;
  meta_json?: Record<string, unknown>;
  /** Only used by a PDF of an entry recorded with tax; every other PDF is the same with or without it. */
  tax?: PdfTax;
};

/**
 * Maps a 2-digit GST state code (e.g. `"29"`) or full 15-character GSTIN (e.g. `"29ABCDE1234F1Z5"`)
 * to `"State Name (Code)"` (e.g. `"Karnataka (29)"`). Returns `""` when invalid or unknown.
 */
export function formatGstState(gstinOrCode: string | null | undefined): string {
  const raw = gstinOrCode?.trim().toUpperCase() ?? "";
  if (!raw) return "";
  const isCode = /^\d{2}$/.test(raw);
  const isGstinPrefix =
    /^\d{2}[A-Z0-9]{13}$/.test(raw) || /^\d{2}[A-Z]{5}\d{4}/.test(raw);
  if (!isCode && !isGstinPrefix) return "";
  const code = raw.slice(0, 2);
  const name = INDIAN_GST_STATES[code];
  return name ? `${name} (${code})` : "";
}

/** True when the normalized currency code is Indian Rupee (`INR`). */
export function isIndianCurrency(currency: string | null | undefined): boolean {
  return normalizeCurrency(currency) === "INR";
}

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
] as const;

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
] as const;

function twoDigitWords(n: number): string {
  if (n === 0) return "";
  if (n < 20) return ONES[n]!;
  const ten = Math.floor(n / 10);
  const one = n % 10;
  return one > 0 ? `${TENS[ten]}-${ONES[one]}` : TENS[ten]!;
}

function threeDigitWords(n: number): string {
  const hundred = Math.floor(n / 100);
  const rest = n % 100;
  const parts: string[] = [];
  if (hundred > 0) parts.push(`${ONES[hundred]} Hundred`);
  if (rest > 0) parts.push(twoDigitWords(rest));
  return parts.join(" ");
}

function indianIntegerWords(n: number): string {
  if (n === 0) return "Zero";
  const parts: string[] = [];
  const crores = Math.floor(n / 10_000_000);
  if (crores > 0) parts.push(`${indianIntegerWords(crores)} Crore`);
  const lakhs = Math.floor((n % 10_000_000) / 100_000);
  if (lakhs > 0) parts.push(`${twoDigitWords(lakhs)} Lakh`);
  const thousands = Math.floor((n % 100_000) / 1_000);
  if (thousands > 0) parts.push(`${twoDigitWords(thousands)} Thousand`);
  const remainder = n % 1_000;
  if (remainder > 0) parts.push(threeDigitWords(remainder));
  return parts.join(" ");
}

/**
 * Converts integer minor units (paise for INR) into Indian numbering system words
 * (Crores, Lakhs, Thousands, Hundreds, Paise).
 */
export function amountToIndianWords(
  minor: number,
  currency = "INR",
): string {
  if (!Number.isFinite(minor)) return "";
  const neg = minor < 0;
  const abs = Math.abs(Math.trunc(minor));
  const code = normalizeCurrency(currency) ?? currency.toUpperCase();
  const exp = exponentForCurrency(code);
  const divisor = 10 ** exp;
  const whole = Math.floor(abs / divisor);
  const frac = abs % divisor;
  const prefix = neg ? "Minus " : "";
  if (code === "INR") {
    if (whole === 0 && frac === 0) return "Rupees Zero Only";
    if (whole === 0) return `${prefix}${twoDigitWords(frac)} Paise Only`;
    const wholePart = `Rupees ${indianIntegerWords(whole)}`;
    const fracPart = frac > 0 ? ` and ${twoDigitWords(frac)} Paise` : "";
    return `${prefix}${wholePart}${fracPart} Only`;
  }
  if (whole === 0 && frac === 0) return `${code} Zero Only`;
  const fracWords =
    frac > 0
      ? ` and ${frac < 100 ? twoDigitWords(frac) : threeDigitWords(frac)} Sub-units`
      : "";
  return `${prefix}${code} ${indianIntegerWords(whole)}${fracWords} Only`;
}

/**
 * Resolves the statutory document title for a retail sale:
 * - GST-registered & not composition & tax > 0 -> `TAX INVOICE`
 * - GST-registered & (composition or 0% / exempt) -> `BILL OF SUPPLY`
 * - No GSTIN -> `CASH MEMO` (when paid) or `INVOICE` (never `TAX INVOICE`).
 */
export function resolveSaleDocumentTitle({
  hasGstin,
  isComposition = false,
  totalTaxMinor = 0,
  isPaid = false,
  isUae = false,
  isSimplified = false,
}: {
  hasGstin: boolean;
  isComposition?: boolean;
  totalTaxMinor?: number | null;
  isPaid?: boolean;
  isUae?: boolean;
  isSimplified?: boolean;
}): "TAX INVOICE" | "SIMPLIFIED TAX INVOICE" | "BILL OF SUPPLY" | "CASH MEMO" | "INVOICE" {
  if (isUae) {
    if (hasGstin) {
      return isSimplified ? "SIMPLIFIED TAX INVOICE" : "TAX INVOICE";
    }
    return isPaid ? "CASH MEMO" : "INVOICE";
  }
  if (hasGstin) {
    if (isComposition) return "BILL OF SUPPLY";
    return (totalTaxMinor ?? 0) > 0 ? "TAX INVOICE" : "BILL OF SUPPLY";
  }
  return isPaid ? "CASH MEMO" : "INVOICE";
}

export type GstRateRow = {
  rate: number;
  taxableMinor: number;
  cgstMinor: number;
  sgstMinor: number;
  igstMinor: number;
  totalTaxMinor: number;
};

/** Groups tax breakdown rows (or sale lines) by GST rate and splits into CGST+SGST or IGST. */
export function groupGstBreakdown(
  breakdown: readonly TaxBreakdown[] | null | undefined,
  lines: readonly AccountLine[],
  isInterstate: boolean,
  pricesIncludeTax = false,
): GstRateRow[] {
  const source: TaxBreakdown[] =
    breakdown && breakdown.length > 0
      ? breakdown.map((b) => ({ ...b }))
      : [];
  if (source.length === 0 && lines.length > 0) {
    const byRate = new Map<number, { taxable: number; tax: number }>();
    for (const line of lines) {
      if (typeof line.tax_rate !== "number") continue;
      const tax = line.tax_minor ?? 0;
      const taxable = pricesIncludeTax
        ? Math.max(0, line.amount_minor - tax)
        : line.amount_minor;
      const prev = byRate.get(line.tax_rate) ?? { taxable: 0, tax: 0 };
      prev.taxable += taxable;
      prev.tax += tax;
      byRate.set(line.tax_rate, prev);
    }
    for (const [rate, agg] of byRate.entries()) {
      source.push({ rate, taxable_minor: agg.taxable, tax_minor: agg.tax });
    }
  }
  return source
    .slice()
    .sort((a, b) => a.rate - b.rate)
    .map((row) => {
      const split = splitGstTax(row.tax_minor, isInterstate);
      return {
        rate: row.rate,
        taxableMinor: row.taxable_minor,
        cgstMinor: split.cgstMinor,
        sgstMinor: split.sgstMinor,
        igstMinor: split.igstMinor,
        totalTaxMinor: row.tax_minor,
      };
    });
}

export function extractNoteTag(
  note: string | null | undefined,
  tag: string,
): string | null {
  if (!note) return null;
  const match = note.match(new RegExp(`${tag}:\\s*([^·\\n]+)`));
  return match?.[1]?.trim() ?? null;
}

/** Normalizes a PDF org's tax label (ensuring UAE organizations never print `"GST"`). */
export function effectivePdfTax(
  org: Pick<PdfOrg, "meta_json" | "tax">,
): PdfTax | undefined {
  if (!org.tax) return undefined;
  if (
    orgTaxJurisdiction(org) === "uae" &&
    org.tax.label.trim().toUpperCase() === "GST"
  ) {
    return { ...org.tax, label: "VAT" };
  }
  return org.tax;
}

/** "GST No.: 29ABCDE1234F1Z5" for the header of a taxed PDF; null when the shop has no registration number. */
export function taxRegistrationLine(tax: PdfTax | undefined): string | null {
  return tax && tax.registrationNumber
    ? `${tax.label} No.: ${tax.registrationNumber}`
    : null;
}

/** Plain decimal with the currency code in front, as in the invoice statement PDF. */
export function pdfAmount(minor: number, currency: string): string {
  return `${currency} ${decimalMoney(minor, exponentForCurrency(currency))}`;
}

/** Builds a rich `PdfOrg` from an `Organization` record (reading profile, bank, UPI VPA, composition, and terms). */
export function pdfOrgFromOrganization(
  organization: Organization,
  currencyOverride?: string,
  taxOverride?: PdfTax,
): PdfOrg {
  const meta =
    organization.meta_json && typeof organization.meta_json === "object"
      ? (organization.meta_json as Record<string, unknown>)
      : {};
  const isUae = orgTaxJurisdiction(organization) === "uae";
  const paymentConfig = parsePaymentConfig(meta);
  const upiVpa = isUae
    ? ""
    : (typeof meta.upi_vpa === "string" && meta.upi_vpa.trim()) ||
      paymentConfig.upi_id.trim() ||
      "";
  const addressComponents =
    meta.address_components && typeof meta.address_components === "object"
      ? (meta.address_components as Record<string, unknown>)
      : null;
  const stateCode = isUae
    ? ""
    : (typeof meta.state_code === "string" && meta.state_code.trim()) ||
      (typeof addressComponents?.state_code === "string" &&
        addressComponents.state_code.trim()) ||
      "";
  const isComposition =
    !isUae &&
    (meta.is_composition === true || meta.gst_composition === true);
  const bankDetails =
    (typeof organization.bank_details === "string" &&
      organization.bank_details.trim()) ||
    (typeof meta.bank_details === "string" && meta.bank_details.trim()) ||
    "";
  const terms =
    (typeof meta.terms_conditions === "string" && meta.terms_conditions.trim()) ||
    (typeof organization.default_payment_terms === "string" &&
      organization.default_payment_terms.trim()) ||
    "";
  const rawLabel =
    typeof organization.account_sales_tax_label === "string" &&
    organization.account_sales_tax_label.trim()
      ? organization.account_sales_tax_label.trim()
      : isUae
        ? "VAT"
        : "GST";
  const defaultTax: PdfTax = {
    label: isUae && rawLabel.toUpperCase() === "GST" ? "VAT" : rawLabel,
    registrationNumber:
      typeof organization.tax_id === "string" ? organization.tax_id.trim() : "",
  };
  return {
    id: organization.id,
    name: organization.name,
    currency: currencyOverride || organization.currency,
    email: organization.email,
    phone: organization.phone,
    address: organization.address,
    stateCode: stateCode || undefined,
    isComposition,
    upiVpa: upiVpa || undefined,
    bankDetails: bankDetails || undefined,
    terms: terms || undefined,
    meta_json: meta,
    tax: taxOverride ?? defaultTax,
  };
}

/** Shared A4/A5/Thermal org branding block. */
export function buildOrgBranding(
  org: PdfOrg,
  fallbackName: string,
  includeTaxRegistration: boolean,
  qrImage?: PdfImage,
): PdfBranding {
  const isUae = orgTaxJurisdiction(org) === "uae";
  const reg = includeTaxRegistration
    ? taxRegistrationLine(effectivePdfTax(org))
    : null;
  const state = isUae
    ? ""
    : formatGstState(org.stateCode || org.tax?.registrationNumber);
  const addressLines = splitAddressLines(org.address);
  const contact = [org.phone, org.email]
    .filter((v): v is string => typeof v === "string" && !!v.trim())
    .map((v) => v.trim())
    .join(" · ");
  const details = [
    ...addressLines,
    ...(contact ? [contact] : []),
    ...(reg ? [state ? `${reg} (${state})` : reg] : []),
  ];
  return {
    orgId: org.id,
    name: org.name.toUpperCase() || fallbackName,
    details,
    ...(qrImage ? { stamp: qrImage } : {}),
  };
}

/** Shared 2-column A4/A5 Party + Bill-Meta grid. */
export function buildA4A5PartyMetaColumns(
  leftBlocks: PdfCellBlock[],
  rightBlocks: PdfCellBlock[],
): PdfColumns {
  return {
    type: "columns",
    cells: [
      { widthPct: 50, blocks: leftBlocks },
      { widthPct: 50, blocks: rightBlocks },
    ],
  };
}

export type UpiQrParams = {
  vpa: string | null | undefined;
  payeeName: string;
  amountMinor: number;
  currency?: string;
  referenceNo?: string;
  note?: string;
  allowZeroAmount?: boolean;
};

/** Builds an NPCI `upi://pay` URI, or `null` when VPA is missing or amount is non-positive (unless allowed). */
export function buildUpiUri(params: UpiQrParams): string | null {
  const vpa = params.vpa?.trim() ?? "";
  if (!vpa || !vpa.includes("@")) return null;
  const currency = normalizeCurrency(params.currency ?? "INR") ?? "INR";
  if (!params.allowZeroAmount && params.amountMinor <= 0) return null;
  const query = new URLSearchParams({
    pa: vpa,
    pn: params.payeeName.trim() || "Merchant",
    cu: currency,
  });
  if (params.amountMinor > 0) {
    query.set(
      "am",
      decimalMoney(params.amountMinor, exponentForCurrency(currency)),
    );
  }
  if (params.referenceNo?.trim()) query.set("tr", params.referenceNo.trim());
  if (params.note?.trim()) query.set("tn", params.note.trim());
  return `upi://pay?${query.toString()}`;
}

// ============================================================================
// Pure TypeScript ISO 18004 QR Encoder (Byte Mode, ECC Level M, Versions 1..10)
// + Deterministic PNG Encoder using fflate.zlibSync
// ============================================================================

type QrVersionSpec = {
  version: number;
  totalCodewords: number;
  dataCodewords: number;
  ecPerBlock: number;
  g1Blocks: number;
  g1Data: number;
  g2Blocks: number;
  g2Data: number;
  align: readonly number[];
};

const QR_M_SPECS: readonly QrVersionSpec[] = [
  { version: 1, totalCodewords: 26, dataCodewords: 16, ecPerBlock: 10, g1Blocks: 1, g1Data: 16, g2Blocks: 0, g2Data: 0, align: [] },
  { version: 2, totalCodewords: 44, dataCodewords: 28, ecPerBlock: 16, g1Blocks: 1, g1Data: 28, g2Blocks: 0, g2Data: 0, align: [6, 18] },
  { version: 3, totalCodewords: 70, dataCodewords: 44, ecPerBlock: 26, g1Blocks: 1, g1Data: 44, g2Blocks: 0, g2Data: 0, align: [6, 22] },
  { version: 4, totalCodewords: 100, dataCodewords: 64, ecPerBlock: 18, g1Blocks: 2, g1Data: 32, g2Blocks: 0, g2Data: 0, align: [6, 26] },
  { version: 5, totalCodewords: 134, dataCodewords: 86, ecPerBlock: 24, g1Blocks: 2, g1Data: 43, g2Blocks: 0, g2Data: 0, align: [6, 30] },
  { version: 6, totalCodewords: 172, dataCodewords: 108, ecPerBlock: 16, g1Blocks: 4, g1Data: 27, g2Blocks: 0, g2Data: 0, align: [6, 34] },
  { version: 7, totalCodewords: 196, dataCodewords: 124, ecPerBlock: 18, g1Blocks: 4, g1Data: 31, g2Blocks: 0, g2Data: 0, align: [6, 22, 38] },
  { version: 8, totalCodewords: 242, dataCodewords: 154, ecPerBlock: 22, g1Blocks: 2, g1Data: 38, g2Blocks: 2, g2Data: 39, align: [6, 24, 42] },
  { version: 9, totalCodewords: 292, dataCodewords: 182, ecPerBlock: 22, g1Blocks: 3, g1Data: 36, g2Blocks: 2, g2Data: 37, align: [6, 26, 46] },
  { version: 10, totalCodewords: 346, dataCodewords: 216, ecPerBlock: 26, g1Blocks: 4, g1Data: 43, g2Blocks: 1, g2Data: 44, align: [6, 28, 50] },
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]!;
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j++) {
      next[j]! ^= poly[j]!;
      next[j + 1]! ^= gfMul(poly[j]!, factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const res = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i]! ^ res[0]!;
    res.copyWithin(0, 1);
    res[ecCount - 1] = 0;
    for (let j = 0; j < ecCount; j++) {
      res[j]! ^= gfMul(gen[j + 1]!, factor);
    }
  }
  return res;
}

function encodeQrMatrix(payload: string): boolean[][] | null {
  const bytes = new TextEncoder().encode(payload);
  const spec = QR_M_SPECS.find((s) => {
    const countBits = s.version >= 10 ? 16 : 8;
    return 4 + countBits + bytes.length * 8 <= s.dataCodewords * 8;
  });
  if (!spec) return null;

  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, spec.version >= 10 ? 16 : 8);
  for (const b of bytes) pushBits(b, 8);

  const maxBits = spec.dataCodewords * 8;
  const term = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < term; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const data = new Uint8Array(spec.dataCodewords);
  for (let i = 0; i < bits.length / 8; i++) {
    let v = 0;
    for (let b = 0; b < 8; b++) v = (v << 1) | bits[i * 8 + b]!;
    data[i] = v;
  }
  const padBytes = [0xec, 0x11];
  for (let i = bits.length / 8, p = 0; i < spec.dataCodewords; i++, p++) {
    data[i] = padBytes[p % 2]!;
  }

  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let i = 0; i < spec.g1Blocks; i++) {
    const block = data.slice(offset, offset + spec.g1Data);
    offset += spec.g1Data;
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, spec.ecPerBlock));
  }
  for (let i = 0; i < spec.g2Blocks; i++) {
    const block = data.slice(offset, offset + spec.g2Data);
    offset += spec.g2Data;
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, spec.ecPerBlock));
  }

  const codewords: number[] = [];
  const maxDataLen = Math.max(spec.g1Data, spec.g2Data);
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) if (i < blk.length) codewords.push(blk[i]!);
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const ec of ecBlocks) codewords.push(ec[i]!);
  }

  const size = 17 + 4 * spec.version;
  const modules: boolean[][] = Array.from({ length: size }, () =>
    Array<boolean>(size).fill(false),
  );
  const reserved: boolean[][] = Array.from({ length: size }, () =>
    Array<boolean>(size).fill(false),
  );

  const setFn = (r: number, c: number, val: boolean) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      modules[r]![c] = val;
      reserved[r]![c] = true;
    }
  };

  const drawFinder = (r0: number, c0: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = r0 + dr;
        const c = c0 + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const on =
          dr >= 0 &&
          dr <= 6 &&
          dc >= 0 &&
          dc <= 6 &&
          (dr === 0 ||
            dr === 6 ||
            dc === 0 ||
            dc === 6 ||
            (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFn(r, c, on);
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i++) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  for (const r0 of spec.align) {
    for (const c0 of spec.align) {
      if (reserved[r0]?.[c0]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const on =
            Math.max(Math.abs(dr), Math.abs(dc)) === 2 || (dr === 0 && dc === 0);
          setFn(r0 + dr, c0 + dc, on);
        }
      }
    }
  }

  // Reserve format info & dark module
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      reserved[8]![i] = true;
      reserved[i]![8] = true;
    }
  }
  for (let i = 0; i < 8; i++) {
    reserved[8]![size - 1 - i] = true;
    reserved[size - 1 - i]![8] = true;
  }
  setFn(size - 8, 8, true);

  // Version info for V7+
  if (spec.version >= 7) {
    let vBits = spec.version << 12;
    for (let i = 17; i >= 12; i--) {
      if ((vBits >>> i) & 1) vBits ^= 0x1f25 << (i - 12);
    }
    const val = (spec.version << 12) | vBits;
    for (let i = 0; i < 18; i++) {
      const bit = ((val >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFn(a, b, bit);
      setFn(b, a, bit);
    }
  }

  // Place data bits in zig-zag
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const upward = ((right + 1) & 2) === 0;
      const r = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (reserved[r]![c]) continue;
        let bit = false;
        if (bitIdx < totalBits) {
          const cw = codewords[bitIdx >>> 3]!;
          bit = ((cw >>> (7 - (bitIdx & 7))) & 1) === 1;
          bitIdx++;
        }
        modules[r]![c] = bit;
      }
    }
  }

  const maskFn = (mask: number, r: number, c: number): boolean => {
    switch (mask) {
      case 0: return (r + c) % 2 === 0;
      case 1: return r % 2 === 0;
      case 2: return c % 3 === 0;
      case 3: return (r + c) % 3 === 0;
      case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
      case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
      default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    }
  };

  const applyFormat = (grid: boolean[][], mask: number) => {
    // EC Level M = 00
    const data5 = (0b00 << 3) | mask;
    let rem = data5 << 10;
    for (let i = 14; i >= 10; i--) {
      if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10);
    }
    const fmt = ((data5 << 10) | rem) ^ 0x5412;
    for (let i = 0; i <= 5; i++) grid[8]![i] = ((fmt >>> i) & 1) === 1;
    grid[8]![7] = ((fmt >>> 6) & 1) === 1;
    grid[8]![8] = ((fmt >>> 7) & 1) === 1;
    grid[7]![8] = ((fmt >>> 8) & 1) === 1;
    for (let i = 9; i < 15; i++) grid[14 - i]![8] = ((fmt >>> i) & 1) === 1;

    for (let i = 0; i < 8; i++) grid[size - 1 - i]![8] = ((fmt >>> i) & 1) === 1;
    for (let i = 8; i < 15; i++) grid[8]![size - 15 + i] = ((fmt >>> i) & 1) === 1;
  };

  const penalty = (grid: boolean[][]): number => {
    let score = 0;
    for (let r = 0; r < size; r++) {
      let run = 1;
      for (let c = 1; c < size; c++) {
        if (grid[r]![c] === grid[r]![c - 1]) run++;
        else {
          if (run >= 5) score += run - 2;
          run = 1;
        }
      }
      if (run >= 5) score += run - 2;
    }
    for (let c = 0; c < size; c++) {
      let run = 1;
      for (let r = 1; r < size; r++) {
        if (grid[r]![c] === grid[r - 1]![c]) run++;
        else {
          if (run >= 5) score += run - 2;
          run = 1;
        }
      }
      if (run >= 5) score += run - 2;
    }
    for (let r = 0; r < size - 1; r++) {
      for (let c = 0; c < size - 1; c++) {
        const v = grid[r]![c];
        if (v === grid[r]![c + 1] && v === grid[r + 1]![c] && v === grid[r + 1]![c + 1]) {
          score += 3;
        }
      }
    }
    let dark = 0;
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) if (grid[r]![c]) dark++;
    }
    const pct = (dark * 100) / (size * size);
    score += Math.floor(Math.abs(pct - 50) / 5) * 10;
    return score;
  };

  let bestGrid: boolean[][] | null = null;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = modules.map((row, r) =>
      row.map((val, c) => (reserved[r]![c] ? val : val !== maskFn(mask, r, c))),
    );
    applyFormat(candidate, mask);
    const sc = penalty(candidate);
    if (sc < bestScore) {
      bestScore = sc;
      bestGrid = candidate;
    }
  }
  return bestGrid;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc, false);
  return out;
}

function encodeQrPng(matrix: boolean[][], scale = 4, quiet = 4): Uint8Array {
  const count = matrix.length;
  const dim = (count + quiet * 2) * scale;
  const raw = new Uint8Array(dim * (dim + 1));
  raw.fill(255);
  for (let y = 0; y < dim; y++) {
    const rowStart = y * (dim + 1);
    raw[rowStart] = 0; // PNG filter type 0
    const mr = Math.floor(y / scale) - quiet;
    if (mr < 0 || mr >= count) continue;
    const row = matrix[mr]!;
    for (let x = 0; x < dim; x++) {
      const mc = Math.floor(x / scale) - quiet;
      if (mc >= 0 && mc < count && row[mc]) {
        raw[rowStart + 1 + x] = 0;
      }
    }
  }
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, dim, false);
  ihdrView.setUint32(4, dim, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // grayscale
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlibSync(raw);
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const c1 = pngChunk("IHDR", ihdr);
  const c2 = pngChunk("IDAT", idat);
  const c3 = pngChunk("IEND", new Uint8Array(0));
  const png = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
  let pos = 0;
  for (const part of [sig, c1, c2, c3]) {
    png.set(part, pos);
    pos += part.length;
  }
  return png;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin);
}

/**
 * Generates a scannable `upi://pay` QR image (`dataUrl` + PNG `PdfImage`) when org UPI VPA is configured
 * and amount > 0 (or `allowZeroAmount` is true). Returns `null` when unavailable.
 */
export function buildUpiQrImage(
  params: UpiQrParams,
): { dataUrl: string; uri: string; image: PdfImage } | null {
  const uri = buildUpiUri(params);
  if (!uri) return null;
  const matrix = encodeQrMatrix(uri);
  if (!matrix) return null;
  const bytes = encodeQrPng(matrix);
  const dataUrl = `data:image/png;base64,${bytesToBase64(bytes)}`;
  return { dataUrl, uri, image: { bytes, format: "png" } };
}

/** Generates a scannable `data:image/png;base64,...` UPI QR image URL, or `null` when unavailable. */
export function buildUpiQrDataUrl(params: UpiQrParams): string | null {
  return buildUpiQrImage(params)?.dataUrl ?? null;
}

/** Shared Bank + UPI QR + Terms + Signatory footer blocks for A4/A5 retail PDFs. */
export function buildBankAndUpiFooterBlocks(
  org: PdfOrg,
  options: {
    qrAmountMinor: number;
    currency: string;
    referenceNo?: string;
    showUpiQr: boolean;
    compact?: boolean;
  },
): { blocks: PdfBlock[]; qrImage?: PdfImage } {
  const blocks: PdfBlock[] = [];
  const qr =
    options.showUpiQr && org.upiVpa
      ? buildUpiQrImage({
          vpa: org.upiVpa,
          payeeName: org.name,
          amountMinor: options.qrAmountMinor,
          currency: options.currency,
          referenceNo: options.referenceNo,
        })
      : null;

  const bankLines = org.bankDetails
    ? org.bankDetails
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

  if (bankLines.length > 0 || qr) {
    blocks.push({ type: "rule", spacing: options.compact ? 4 : 6 });
    if (!options.compact && (bankLines.length > 0 || org.upiVpa)) {
      const left: PdfCellBlock[] = [
        ...(bankLines.length > 0
          ? [
              { type: "text" as const, text: "BANK DETAILS", bold: true, size: 8 },
              ...bankLines.map((line) => ({
                type: "text" as const,
                text: line,
                size: 8,
              })),
            ]
          : []),
        ...(org.upiVpa
          ? [
              {
                type: "text" as const,
                text: `UPI ID: ${org.upiVpa}`,
                bold: true,
                size: 8,
              },
            ]
          : []),
      ];
      const right: PdfCellBlock[] = qr
        ? [
            {
              type: "text",
              text: "SCAN TO PAY VIA UPI",
              bold: true,
              size: 8,
              align: "right",
            },
            {
              type: "text",
              text: pdfAmount(options.qrAmountMinor, options.currency),
              size: 8,
              align: "right",
            },
          ]
        : [];
      if (right.length > 0) {
        blocks.push(buildA4A5PartyMetaColumns(left, right));
      } else {
        blocks.push(...left);
      }
    } else if (org.upiVpa) {
      blocks.push({
        type: "text",
        text: `Pay via UPI: ${org.upiVpa}`,
        bold: true,
        size: 8,
        align: "center",
      });
    }
    if (qr) {
      blocks.push({
        type: "image",
        source: "stamp",
        size: options.compact ? "medium" : "large",
        align: options.compact ? "center" : "right",
      });
    }
  }

  if (org.terms?.trim() && !options.compact) {
    blocks.push({
      type: "text",
      text: `Terms & Conditions: ${org.terms.trim()}`,
      size: 7.5,
      color: "muted",
    });
  }
  if (!options.compact) {
    blocks.push({
      type: "text",
      text: `For ${org.name.toUpperCase() || "AUTHORIZED SIGNATORY"} — Authorized Signatory`,
      size: 8,
      bold: true,
      align: "right",
    });
  }
  return { blocks, qrImage: qr?.image };
}

export function isChequePayment(entry: Pick<AccountEntry, "method" | "payment_reference" | "note">): boolean {
  const method = entry.method?.trim().toLowerCase() ?? "";
  if (method === "cheque" || method === "check") return true;
  const ref = entry.payment_reference?.trim() ?? "";
  const note = entry.note?.trim() ?? "";
  return /\b(?:cheque|chq)\b/i.test(ref) || /\b(?:cheque|chq)\b/i.test(note);
}
