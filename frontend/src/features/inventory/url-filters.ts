import { useEffect, useRef } from "react";
import { useSearchParams } from "react-router-dom";
import { writeTableState, type DataTableState } from "../../design-system";

/**
 * Filters kept in the URL next to the shared `table.*` state. DataTable's "Clear filters" resets the filters and its own
 * search in one click and both write the URL from the same render's params, so the newest filters are kept in a ref and
 * re-applied to every write (same approach as the documents list).
 */
export function useUrlFilters<K extends string>(keys: readonly K[]) {
  const [params, setParams] = useSearchParams();
  const values = Object.fromEntries(
    keys.map((key) => [key, params.get(key) ?? ""]),
  ) as Record<K, string>;
  const latest = useRef(values);
  const signature = JSON.stringify(values);
  useEffect(() => {
    latest.current = JSON.parse(signature) as Record<K, string>;
  }, [signature]);

  function apply(target: URLSearchParams, next: Record<K, string>) {
    for (const key of keys) {
      if (next[key]) target.set(key, next[key]);
      else target.delete(key);
    }
    return target;
  }
  function change(patch: Partial<Record<K, string>>) {
    latest.current = { ...latest.current, ...patch };
    const updated = apply(new URLSearchParams(params), latest.current);
    // A different filter starts on the first page.
    if (updated.has("table.page")) updated.set("table.page", "0");
    setParams(updated, { replace: true });
  }
  function clear() {
    change(
      Object.fromEntries(keys.map((key) => [key, ""])) as Record<K, string>,
    );
  }
  function writeState(state: DataTableState) {
    setParams(apply(writeTableState(params, state), latest.current), {
      replace: true,
    });
  }
  return { params, values, change, clear, writeState };
}
