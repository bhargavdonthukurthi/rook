import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
export type ThemePreference = "system" | "light" | "dark";
export function contrastRatio(a: string, b: string): number {
  const luminance = (color: string) => {
    const channels = [1, 3, 5]
      .map((index) => parseInt(color.slice(index, index + 2), 16) / 255)
      .map((value) =>
        value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
      );
    return (
      (channels[0] ?? 0) * 0.2126 +
      (channels[1] ?? 0) * 0.7152 +
      (channels[2] ?? 0) * 0.0722
    );
  };
  const first = luminance(a);
  const second = luminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}
export function brandTokens(seed?: string) {
  const valid =
    seed && /^#[0-9a-f]{6}$/i.test(seed) ? seed.toUpperCase() : "#12467F";
  // Use a safe UI pair for pale branding; original seed remains owned by document assets.
  const brand = contrastRatio(valid, "#FFFFFF") >= 4.5 ? valid : "#12467F";
  const darker =
    "#" +
    [1, 3, 5]
      .map((index) =>
        Math.floor(parseInt(brand.slice(index, index + 2), 16) * 0.8)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
      .toUpperCase();
  return {
    brand,
    onBrand: "#FFFFFF",
    hover: darker === brand ? "#172033" : darker,
    subtle: "var(--surface-subtle)",
    focus: "#2563EB",
  };
}
const ThemeContext = createContext<{
  preference: ThemePreference;
  setPreference: (value: ThemePreference) => void;
}>({ preference: "system", setPreference: () => {} });
export function ThemeProvider({
  children,
  brandSeed,
}: {
  children: ReactNode;
  brandSeed?: string;
}) {
  const [preference, setPreference] = useState<ThemePreference>(() => {
    try {
      const saved = localStorage.getItem("solohq-theme");
      return saved === "light" || saved === "dark" ? saved : "system";
    } catch {
      return "system";
    }
  });
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    function apply() {
      document.documentElement.dataset.theme =
        preference === "system"
          ? media.matches
            ? "dark"
            : "light"
          : preference;
    }
    apply();
    media.addEventListener("change", apply);
    try {
      localStorage.setItem("solohq-theme", preference);
    } catch {
      /* Storage is optional. */
    }
    return () => media.removeEventListener("change", apply);
  }, [preference]);
  useEffect(() => {
    const tokens = brandTokens(brandSeed);
    const root = document.documentElement;
    root.style.setProperty("--brand", tokens.brand);
    root.style.setProperty("--on-brand", tokens.onBrand);
    root.style.setProperty("--brand-hover", tokens.hover);
    return () => {
      for (const token of ["--brand", "--on-brand", "--brand-hover"])
        root.style.removeProperty(token);
    };
  }, [brandSeed]);
  return (
    <ThemeContext.Provider value={{ preference, setPreference }}>
      {children}
    </ThemeContext.Provider>
  );
}
export const useTheme = () => useContext(ThemeContext);
