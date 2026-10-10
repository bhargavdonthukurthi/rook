import { z } from "zod";
declare const dateOnlyBrand: unique symbol;
export type DateOnly = string & { readonly [dateOnlyBrand]: true };
export function dateOnly(value: string): DateOnly {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) throw new RangeError("Enter a valid YYYY-MM-DD date");
  const year = Number(match[1]),
    month = Number(match[2]),
    day = Number(match[3]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0),
    days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > days[month - 1]!)
    throw new RangeError("Enter a valid calendar date");
  return value as DateOnly;
}
export const dateOnlySchema = z
  .string()
  .refine((value) => {
    try {
      dateOnly(value);
      return true;
    } catch {
      return false;
    }
  }, "Enter a valid YYYY-MM-DD date")
  .transform((value) => dateOnly(value));
