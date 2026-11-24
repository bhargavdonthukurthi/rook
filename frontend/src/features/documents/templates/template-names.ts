import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  TEMPLATE_TEXT_LIMITS,
  type TemplateKind,
  type TemplateLibrary,
} from "./template-model";

/** Names are unique per kind, ignoring case and surrounding spaces (the model's own rule). */
export function nameTaken(
  library: TemplateLibrary,
  kind: TemplateKind,
  name: string,
  exceptId?: string,
): boolean {
  const key = name.trim().toLowerCase();
  return (
    library.items.some(
      (item) =>
        item.kind === kind &&
        item.id !== exceptId &&
        item.name.toLowerCase() === key,
    ) ||
    // A template that needs repair still holds its name until it is deleted.
    (library.broken ?? []).some(
      (item) =>
        item.kind === kind &&
        item.id !== exceptId &&
        item.name.toLowerCase() === key,
    )
  );
}

/** The message under a name field, or `null` when the name can be saved. Same wording as the model's refusals. */
export function nameProblem(
  library: TemplateLibrary,
  kind: TemplateKind,
  name: string,
  exceptId?: string,
): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "Give the template a name.";
  if (trimmed.length > TEMPLATE_TEXT_LIMITS.name)
    return `Use ${TEMPLATE_TEXT_LIMITS.name} characters or fewer.`;
  if (nameTaken(library, kind, trimmed, exceptId))
    return "A template with this name already exists.";
  return null;
}

/** The name itself when it is free, otherwise the first free "Name (custom)", "Name (custom 2)" ... */
export function freeName(
  base: string,
  kind: TemplateKind,
  library: TemplateLibrary,
): string {
  const name = base.slice(0, TEMPLATE_TEXT_LIMITS.name).trimEnd();
  return nameTaken(library, kind, name) ? customName(base, kind, library) : name;
}

/** "Name (custom)", "Name (custom 2)" ...: the first free name for a template made from a design or another template. */
export function customName(
  base: string,
  kind: TemplateKind,
  library: TemplateLibrary,
): string {
  const nameFor = (n: number) => {
    const tail = n === 1 ? " (custom)" : ` (custom ${n})`;
    return base.slice(0, TEMPLATE_TEXT_LIMITS.name - tail.length).trimEnd() + tail;
  };
  let n = 1;
  while (nameTaken(library, kind, nameFor(n)) && n < 100) n += 1;
  return nameFor(n);
}

/**
 * Opens a template once it is part of the library the page reads. A save resolves when the organization has been
 * refetched, but the screen can still hold the old organization for a moment; navigating before the new template is
 * listed would show "not found". `opening` is true from the call on; the page that calls this unmounts (or is re-keyed)
 * when the route changes, which resets it.
 */
export function useOpenWhenListed(
  listedIds: readonly string[],
  pathFor: (id: string) => string,
) {
  const navigate = useNavigate();
  const [target, setTarget] = useState<string | null>(null);
  const listed = target !== null && listedIds.includes(target);
  const path = target === null ? null : pathFor(target);
  useEffect(() => {
    if (!listed || path === null) return;
    void navigate(path);
  }, [listed, path, navigate]);
  return { open: setTarget, opening: target !== null };
}
