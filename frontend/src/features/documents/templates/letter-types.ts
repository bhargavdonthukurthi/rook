/**
 * The letter types a letter template can be filed under: the HR letter types plus an offer letter and "other". The stored
 * template `category` is the id (it matches the backend rule `^[A-Za-z0-9_-]{1,40}$`); the label is only what a person reads.
 */
export const LETTER_TYPES = [
  { id: "experience", label: "Experience letter" },
  { id: "relieving", label: "Relieving letter" },
  { id: "recommendation", label: "Recommendation letter" },
  { id: "warning", label: "Warning letter" },
  { id: "termination", label: "Termination letter" },
  { id: "appreciation", label: "Appreciation letter" },
  { id: "promotion", label: "Promotion letter" },
  { id: "salary_revision", label: "Salary revision letter" },
  { id: "undertaking", label: "Undertaking" },
  { id: "offer", label: "Offer letter" },
  { id: "other", label: "Other" },
] as const;

export type LetterTypeId = (typeof LETTER_TYPES)[number]["id"];

/** The label of a letter type id; a category this app does not know (set by another tool) is shown as stored. */
export function letterTypeLabel(id: string): string {
  return LETTER_TYPES.find((type) => type.id === id)?.label ?? id;
}

/** The "Letter type" select: "Not set" (the empty value, no type) then every letter type. */
export const LETTER_TYPE_OPTIONS: readonly { value: string; label: string }[] = [
  { value: "", label: "Not set" },
  ...LETTER_TYPES.map((type) => ({ value: type.id, label: type.label })),
];
