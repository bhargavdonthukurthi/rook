/**
 * Units of measure shared by the price book and goods held. A unit is stored as short text; a person may also type a
 * unit of their own, so every unit list is the standard units plus the ones already in use.
 */

export type UnitOption = { value: string; label: string };

/** Stored short text and the label a person reads. */
export const STANDARD_UNITS: readonly UnitOption[] = [
  { value: "pcs", label: "Piece (pcs)" },
  { value: "each", label: "Each" },
  { value: "kg", label: "Kilogram (kg)" },
  { value: "g", label: "Gram (g)" },
  { value: "l", label: "Litre (l)" },
  { value: "ml", label: "Millilitre (ml)" },
  { value: "m", label: "Metre (m)" },
  { value: "box", label: "Box (box)" },
  { value: "pack", label: "Pack (pack)" },
  { value: "dozen", label: "Dozen (dozen)" },
  { value: "carton", label: "Carton (carton)" },
  { value: "bag", label: "Bag (bag)" },
  { value: "bottle", label: "Bottle (bottle)" },
];

export const DEFAULT_UNIT = "each";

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
  nos: "pcs",
  each: "each",
  ea: "each",
  kg: "kg",
  kgs: "kg",
  kilo: "kg",
  kilos: "kg",
  kilogram: "kg",
  kilograms: "kg",
  g: "g",
  gm: "g",
  gms: "g",
  gram: "g",
  grams: "g",
  l: "l",
  lt: "l",
  ltr: "l",
  ltrs: "l",
  litre: "l",
  litres: "l",
  liter: "l",
  liters: "l",
  ml: "ml",
  millilitre: "ml",
  millilitres: "ml",
  milliliter: "ml",
  milliliters: "ml",
  m: "m",
  mtr: "m",
  metre: "m",
  metres: "m",
  meter: "m",
  meters: "m",
  box: "box",
  boxes: "box",
  pack: "pack",
  packs: "pack",
  packet: "pack",
  packets: "pack",
  pkt: "pack",
  dozen: "dozen",
  doz: "dozen",
  dz: "dozen",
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
 * value ("Kg", "kilogram" -> "kg"; "Pcs", "piece", "nos" -> "pcs"); anything else is kept as given (trimmed).
 */
export function normalizeUnit(text: string): string {
  const trimmed = text.trim();
  const key = trimmed.toLowerCase().replace(/[.\s]+/g, "");
  return UNIT_WORDS[key] ?? trimmed;
}
