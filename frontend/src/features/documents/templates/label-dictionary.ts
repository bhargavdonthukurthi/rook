/**
 * The fixed labels a canvas document prints that the user cannot edit ("Date:", "Account name", "Retention release:",
 * the sentences of a rates-only quote, ...), in English and Arabic, and the one function that picks the wording for a
 * document's `pageConfig.labelLanguage`.
 *
 * REVIEW NOTE: the Arabic wording below is standard business Arabic written without a native-speaker review. Have a
 * native speaker check every entry before it is relied on in customer-facing paperwork.
 *
 * Only fixed labels live here. Text the user types (titles, column headings, notes, terms, the label of a totals line)
 * is printed as written and is never translated. A label is stored without its colon; the caller adds ": " so the
 * English output stays exactly as it always was. `{name}` placeholders are filled by the caller (for example `{currency}`).
 */

export const LABEL_LANGUAGES = ["en", "ar", "both"] as const;
export type LabelLanguage = (typeof LABEL_LANGUAGES)[number];

export interface LabelEntry {
  en: string;
  ar: string;
}

export const LABELS = {
  date: { en: "Date", ar: "التاريخ" },
  retention_release: { en: "Retention release", ar: "استرداد المحتجزات" },
  // The ruled totals box (the Flutter summary).
  release: { en: "Release", ar: "الاسترداد" },
  gross_total: { en: "Gross Total", ar: "الإجمالي الكلي" },
  balance_due_now: { en: "Balance Due Now", ar: "الرصيد المستحق الآن" },
  payable_now: { en: "Payable Now", ar: "المبلغ المستحق الآن" },
  additional_details: { en: "Additional details", ar: "تفاصيل إضافية" },
  // Bank details block.
  bank_details: { en: "Bank Details", ar: "التفاصيل المصرفية" },
  account_name: { en: "Account name", ar: "اسم الحساب" },
  account_number: { en: "Account number", ar: "رقم الحساب" },
  iban: { en: "IBAN", ar: "رقم الآيبان" },
  bank: { en: "Bank", ar: "اسم البنك" },
  branch: { en: "Branch", ar: "الفرع" },
  swift: { en: "SWIFT", ar: "رمز السويفت" },
  // Rates-only quote introduction.
  rates_only: { en: "Rates only", ar: "الأسعار فقط" },
  rates_final_value: {
    en: "Final value depends on measured quantities.",
    ar: "تعتمد القيمة النهائية على الكميات المقاسة.",
  },
  rates_unit: { en: "Unit rates in {currency}.", ar: "أسعار الوحدة بعملة {currency}." },
  rates_exclude_tax: {
    en: "Rates exclude tax ({percent}%).",
    ar: "الأسعار لا تشمل الضريبة ({percent}%).",
  },
  rates_no_tax: { en: "No tax applied to rates.", ar: "لا تُطبَّق ضريبة على الأسعار." },
  // Shared document words (also for the tax paperwork: amount in words, tax lines).
  subtotal: { en: "Subtotal", ar: "المجموع الفرعي" },
  total: { en: "Total", ar: "الإجمالي" },
  tax: { en: "Tax", ar: "الضريبة" },
  amount_in_words: { en: "Amount in words", ar: "المبلغ بالحروف" },
  notes: { en: "Notes", ar: "ملاحظات" },
  terms: { en: "Terms and conditions", ar: "الشروط والأحكام" },
  signature: { en: "Signature", ar: "التوقيع" },
  name: { en: "Name", ar: "الاسم" },
  job_title: { en: "Job title", ar: "المسمى الوظيفي" },
} as const satisfies Record<string, LabelEntry>;

export type LabelKey = keyof typeof LABELS;
export type LabelVars = Readonly<Record<string, string | number>>;
export type LabelPart = readonly [key: LabelKey, vars?: LabelVars];

/** The language a document prints its fixed labels in: absent (every older design) means English. */
export function labelLanguageOf(page: {
  labelLanguage?: LabelLanguage;
}): LabelLanguage {
  return page.labelLanguage ?? "en";
}

const fill = (template: string, vars?: LabelVars): string =>
  vars
    ? template.replace(/\{(\w+)\}/g, (whole, name: string) =>
        Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : whole,
      )
    : template;

/**
 * One or more labels as one printed string. English joins its parts with a space (exactly the old wording), Arabic does
 * the same, and "both" prints the whole English text, " / " and the whole Arabic text: "Date / التاريخ".
 */
export function fixedTexts(
  language: LabelLanguage,
  parts: readonly LabelPart[],
): string {
  const side = (lang: "en" | "ar") =>
    parts.map(([key, vars]) => fill(LABELS[key][lang], vars)).join(" ");
  if (language === "ar") return side("ar");
  if (language === "both") return `${side("en")} / ${side("ar")}`;
  return side("en");
}

/** One label in the document's language. */
export function fixedText(
  language: LabelLanguage,
  key: LabelKey,
  vars?: LabelVars,
): string {
  return fixedTexts(language, [[key, vars]]);
}
