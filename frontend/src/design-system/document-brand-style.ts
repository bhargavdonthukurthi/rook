import type { CSSProperties } from "react";
import { contrastRatio } from "./theme";

/** Document branding is user data, isolated from the application's semantic palette. */
export const defaultDocumentBrand = "#0F3284";
export function documentBrandColor(seed: string): string {
  const candidate = seed.startsWith("#") ? seed : `#${seed}`;
  return /^#[0-9a-f]{6}$/i.test(candidate) ? candidate : defaultDocumentBrand;
}
export function documentBrandStyle(
  seed: string,
  mode: "swatch" | "badge" | "text" = "swatch",
): CSSProperties {
  const color = documentBrandColor(seed);
  if (mode === "text") return { color };
  return {
    backgroundColor: color,
    ...(mode === "badge"
      ? {
          color: contrastRatio(color, "#FFFFFF") >= 4.5 ? "#FFFFFF" : "#000000",
        }
      : {}),
  };
}
