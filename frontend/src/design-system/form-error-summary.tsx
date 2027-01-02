import type { FieldErrors, FieldValues } from "react-hook-form";
import { TriangleAlert } from "lucide-react";
import { cn } from "./utils";

export type FormErrorEntry = { path: string; message: string };
export type FormErrorSummaryProps<T extends FieldValues> = {
  errors: FieldErrors<T>;
  /** Maps a field path (e.g. "client.email") to its human label. */
  getLabel: (path: string) => string;
  /** Maps a field path to the DOM id to focus. Defaults to the path (then `[name]` lookup). */
  getFieldId?: (path: string) => string;
  className?: string;
};

/** Flattens a react-hook-form error tree (nested objects/arrays) into path + message pairs. */
export function collectFormErrors(
  node: unknown,
  path = "",
  out: FormErrorEntry[] = [],
): FormErrorEntry[] {
  if (!node || typeof node !== "object") return out;
  const record = node as Record<string, unknown>;
  if (path && typeof record.message === "string" && record.message) {
    out.push({ path, message: record.message });
    return out;
  }
  for (const [key, child] of Object.entries(record)) {
    if (key === "ref" || key === "types" || key === "message" || key === "type")
      continue;
    collectFormErrors(child, path ? `${path}.${key}` : key, out);
  }
  return out;
}

function focusField(path: string, id: string) {
  const target =
    document.getElementById(id) ??
    document.getElementsByName(path)[0] ??
    undefined;
  if (target instanceof HTMLElement) {
    // Invalid fields may be inside a collapsed optional section. Reveal every
    // enclosing details element before moving keyboard focus to the field.
    for (let parent = target.parentElement; parent; parent = parent.parentElement) {
      if (parent instanceof HTMLDetailsElement) parent.open = true;
    }
    target.focus();
  }
}

export function FormErrorSummary<T extends FieldValues>({
  errors,
  getLabel,
  getFieldId,
  className,
}: FormErrorSummaryProps<T>) {
  const entries = collectFormErrors(errors);
  if (entries.length === 0) return null;
  const count = entries.length;
  return (
    <div role="alert" className={cn("form-error-summary", className)}>
      <h2 className="form-error-summary-title">
        <TriangleAlert aria-hidden="true" />
        {count === 1
          ? "There is 1 problem to fix"
          : `There are ${count} problems to fix`}
      </h2>
      <ul>
        {entries.map(({ path, message }) => {
          const id = getFieldId?.(path) ?? path;
          return (
            <li key={path}>
              <a
                href={`#${id}`}
                onClick={(event) => {
                  event.preventDefault();
                  focusField(path, id);
                }}
              >
                {getLabel(path)}
              </a>
              <span>: {message}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
