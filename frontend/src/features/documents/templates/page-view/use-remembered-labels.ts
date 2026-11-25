import { useState } from "react";

/** One thing to name: `current` is its name now; `keep` says whether that name is the one to remember (false once it is gone). */
export interface LabelItem {
  key: string;
  current: string;
  keep: boolean;
}

/**
 * The last name each item had while it still `keep`s one. A block that has been removed from the design but is still drawn
 * on the pages has lost its name in the design (it would read "Block"), so its old name is what a screen reader keeps
 * hearing until the pages are drawn again. Items that are not in the list any more are forgotten. Derived while rendering
 * (not in an effect), so the first render after the change already has the old name.
 */
export function useRememberedLabels(
  items: readonly LabelItem[],
): ReadonlyMap<string, string> {
  const [memory, setMemory] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  const next = new Map<string, string>();
  for (const item of items) {
    const label = item.keep ? item.current : memory.get(item.key);
    if (label !== undefined) next.set(item.key, label);
  }
  const same =
    next.size === memory.size &&
    [...next].every(([key, label]) => memory.get(key) === label);
  if (!same) setMemory(next);
  return same ? memory : next;
}
