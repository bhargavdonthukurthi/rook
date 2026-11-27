/**
 * Units of measure shared by the price book and goods held. A unit is stored as short text; a person may also type a
 * unit of their own, so every unit list is the standard units plus the ones already in use.
 */

export type UnitOption = { value: string; label: string };

/** Stored short text and the label a person reads. */
export const STANDARD_UNITS: readonly UnitOption[] = [
  { value: "pcs", label: "Piece (pcs)" },
  { value: "nos", label: "Number (nos)" },
  { value: "each", label: "Each" },
  { value: "kg", label: "Kilogram (kg)" },
  { value: "gms", label: "Gram (gms)" },
  { value: "ltr", label: "Litre (ltr)" },
  { value: "ml", label: "Millilitre (ml)" },
  { value: "mtr", label: "Metre (mtr)" },
  { value: "box", label: "Box (box)" },
  { value: "pkt", label: "Packet (pkt)" },
  { value: "doz", label: "Dozen (doz)" },
  { value: "carton", label: "Carton (carton)" },
  { value: "bag", label: "Bag (bag)" },
  { value: "bottle", label: "Bottle (bottle)" },
];

export const DEFAULT_UNIT = "each";

/** Canonical Indian GST Unit Quantity Codes (UQC) plus legacy unit aliases. */
export const GST_UQC_BY_UNIT: Readonly<Record<string, string>> = {
  pcs: "PCS",
  nos: "NOS",
  gms: "GMS",
  kg: "KGS",
  ml: "MLT",
  ltr: "LTR",
  box: "BOX",
  bag: "BAG",
  pkt: "PAC",
  mtr: "MTR",
  doz: "DOZ",
  // Legacy aliases retained so existing items resolve a valid UQC.
  pc: "PCS",
  piece: "PCS",
  pieces: "PCS",
  no: "NOS",
  g: "GMS",
  gm: "GMS",
  gram: "GMS",
  grams: "GMS",
  kgs: "KGS",
  mlt: "MLT",
  l: "LTR",
  lt: "LTR",
  ltrs: "LTR",
  litre: "LTR",
  litres: "LTR",
  liter: "LTR",
  liters: "LTR",
  m: "MTR",
  metre: "MTR",
  metres: "MTR",
  meter: "MTR",
  meters: "MTR",
  boxes: "BOX",
  bags: "BAG",
  pac: "PAC",
  pack: "PAC",
  packs: "PAC",
  packet: "PAC",
  packets: "PAC",
  dozen: "DOZ",
  dz: "DOZ",
};

/** Resolve the Indian GST UQC for a stored or legacy unit string, or null when unmapped. */
export function gstUqcForUnit(unit: string | null | undefined): string | null {
  const key = unit?.trim().toLowerCase().replace(/[.\s]+/g, "");
  if (!key) return null;
  return Object.hasOwn(GST_UQC_BY_UNIT, key) ? GST_UQC_BY_UNIT[key]! : null;
}

const sameText = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * The standard units, then the other units already in use (shown as typed), then any `extra` value that must stay
 * selectable. A used unit that only differs from a standard one by case ("KG") is not listed twice.
 */
export function unitOptions(
  used: readonly string[],
  ...extra: (string | null | undefined)[]
): UnitOption[] {
  const options: UnitOption[] = STANDARD_UNITS.map((unit) => ({ ...unit }));
  const add = (value: string | null | undefined, exact: boolean) => {
    const text = value?.trim();
    if (!text) return;
    const known = options.some((option) =>
      exact ? option.value === text : sameText(option.value, text),
    );
    if (!known) options.push({ value: text, label: text });
  };
  [...used].sort((a, b) => a.localeCompare(b)).forEach((v) => add(v, false));
  for (const value of extra) add(value, true);
  return options;
}

/** Common spellings of the standard units; keys are lower case with dots and spaces removed. */
const UNIT_WORDS: Record<string, string> = {
  pcs: "pcs",
  pc: "pcs",
  piece: "pcs",
  pieces: "pcs",
  nos: "nos",
  no: "nos",
  each: "each",
  ea: "each",
  kg: "kg",
  kgs: "kg",
  kilo: "kg",
  kilos: "kg",
  kilogram: "kg",
  kilograms: "kg",
  gm: "gms",
  gms: "gms",
  gram: "gms",
  grams: "gms",
  lt: "ltr",
  ltr: "ltr",
  ltrs: "ltr",
  litre: "ltr",
  litres: "ltr",
  liter: "ltr",
  liters: "ltr",
  ml: "ml",
  millilitre: "ml",
  millilitres: "ml",
  milliliter: "ml",
  milliliters: "ml",
  mtr: "mtr",
  metre: "mtr",
  metres: "mtr",
  meter: "mtr",
  meters: "mtr",
  box: "box",
  boxes: "box",
  pack: "pkt",
  packs: "pkt",
  packet: "pkt",
  packets: "pkt",
  pkt: "pkt",
  dozen: "doz",
  doz: "doz",
  dz: "doz",
  carton: "carton",
  cartons: "carton",
  ctn: "carton",
  bag: "bag",
  bags: "bag",
  bottle: "bottle",
  bottles: "bottle",
  btl: "bottle",
};

/**
 * The stored unit for text typed by a person or read from a file: a common spelling of a standard unit becomes its stored
 * value ("Kg", "kilogram" -> "kg"; "Pcs", "piece" -> "pcs"; "gm", "gms" -> "gms"); anything else is kept as given (trimmed).
 */
export function normalizeUnit(text: string): string {
  const trimmed = text.trim();
  const key = trimmed.toLowerCase().replace(/[.\s]+/g, "");
  return UNIT_WORDS[key] ?? trimmed;
}
