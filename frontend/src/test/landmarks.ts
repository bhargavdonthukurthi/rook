import { screen } from "@testing-library/react";

/** The roles axe's `landmark-unique` rule compares: two of one role must not share an accessible name. */
const LANDMARK_ROLES = [
  "banner",
  "complementary",
  "contentinfo",
  "form",
  "main",
  "navigation",
  "region",
  "search",
] as const;

const nameOf = (element: HTMLElement): string => {
  const label = element.getAttribute("aria-label");
  if (label) return label.trim();
  const ids = element.getAttribute("aria-labelledby");
  if (!ids) return "";
  return ids
    .split(/\s+/)
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ")
    .trim();
};

/**
 * Landmarks on screen that share a role and an accessible name, as `role: name` strings (empty when every landmark is
 * distinguishable). Mirrors axe-core's `landmark-unique` for the screens the retail a11y spec scans.
 */
export function duplicateLandmarks(): string[] {
  const seen = new Map<string, number>();
  for (const role of LANDMARK_ROLES)
    for (const element of screen.queryAllByRole(role)) {
      const key = `${role}: ${nameOf(element).toLowerCase()}`;
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
  return [...seen].filter(([, count]) => count > 1).map(([key]) => key);
}
