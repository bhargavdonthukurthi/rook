import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

export type ListingSearchRegistration = {
  /** Accessible label & placeholder (e.g. "Search invoices"). */
  label: string;
  /** Current search query owned by the listing (single source of truth). */
  value: string;
  /** Updates the listing search query; never disables typing during fetches. */
  onChange: (next: string) => void;
};

type ActiveEntry = {
  id: string;
  scopeKey: string;
  label: string;
  value: string;
  onChangeRef: React.RefObject<(next: string) => void>;
};

type ListingSearchContextValue = {
  scopeKey: string;
  active: ActiveEntry | null;
  claim: (
    id: string,
    label: string,
    value: string,
    onChangeRef: React.RefObject<(next: string) => void>,
  ) => boolean;
  update: (id: string, label: string, value: string) => void;
  release: (id: string) => void;
};

const ListingSearchContext = createContext<ListingSearchContextValue | null>(
  null,
);
const ListingSearchBlockedContext = createContext(false);

/**
 * Prevents nested surfaces (dialogs, sheets, embedded sections) from claiming
 * the global header search slot even if they render an operational DataTable.
 */
export function ListingSearchBarrier({ children }: { children: ReactNode }) {
  return (
    <ListingSearchBlockedContext.Provider value={true}>
      {children}
    </ListingSearchBlockedContext.Provider>
  );
}

/**
 * Owns the single primary operational listing search slot inside `AppShell`.
 * `scopeKey` (typically `orgId:pathname`) clears any stale registration immediately
 * on route or organization changes.
 */
export function ListingSearchProvider({
  scopeKey,
  children,
}: {
  scopeKey: string;
  children: ReactNode;
}) {
  const [active, setActive] = useState<ActiveEntry | null>(null);
  const ownerRef = useRef<{ id: string; scopeKey: string } | null>(null);
  const scopeKeyRef = useRef(scopeKey);
  useEffect(() => {
    scopeKeyRef.current = scopeKey;
  }, [scopeKey]);

  // Hide any previous route/org entry synchronously during render.
  const currentActive = active && active.scopeKey === scopeKey ? active : null;

  const claim = useCallback(
    (
      id: string,
      label: string,
      value: string,
      onChangeRef: React.RefObject<(next: string) => void>,
    ) => {
      const scope = scopeKeyRef.current;
      // Only the primary (first active) operational listing for this scope may claim the header slot.
      if (
        ownerRef.current !== null &&
        ownerRef.current.scopeKey === scope &&
        ownerRef.current.id !== id
      ) {
        return false;
      }
      ownerRef.current = { id, scopeKey: scope };
      setActive((prev) =>
        prev &&
        prev.id === id &&
        prev.scopeKey === scope &&
        prev.label === label &&
        prev.value === value &&
        prev.onChangeRef === onChangeRef
          ? prev
          : { id, scopeKey: scope, label, value, onChangeRef },
      );
      return true;
    },
    [],
  );

  const update = useCallback((id: string, label: string, value: string) => {
    const scope = scopeKeyRef.current;
    if (
      ownerRef.current === null ||
      ownerRef.current.id !== id ||
      ownerRef.current.scopeKey !== scope
    ) {
      return;
    }
    setActive((prev) => {
      if (!prev || prev.id !== id || prev.scopeKey !== scope) return prev;
      if (prev.label === label && prev.value === value) return prev;
      return { ...prev, label, value };
    });
  }, []);

  const release = useCallback((id: string) => {
    if (ownerRef.current?.id !== id) return;
    ownerRef.current = null;
    setActive((prev) => (prev?.id === id ? null : prev));
  }, []);

  const contextValue = useMemo<ListingSearchContextValue>(
    () => ({
      scopeKey,
      active: currentActive,
      claim,
      update,
      release,
    }),
    [scopeKey, currentActive, claim, update, release],
  );

  return (
    <ListingSearchContext.Provider value={contextValue}>
      {children}
    </ListingSearchContext.Provider>
  );
}

/** Reads the currently registered primary listing search controller, if any. */
export function useListingSearch(): ListingSearchRegistration | null {
  const ctx = useContext(ListingSearchContext);
  const active = ctx?.active ?? null;
  return useMemo<ListingSearchRegistration | null>(() => {
    if (!active) return null;
    return {
      label: active.label,
      value: active.value,
      onChange: (next: string) => active.onChangeRef.current(next),
    };
  }, [active]);
}

/**
 * Registers the primary operational listing search with the global header.
 * Returns `true` ONLY when this caller owns the active header search slot;
 * callers must keep their inline `<SearchBar>` visible whenever `false`.
 */
export function useRegisterListingSearch(
  registration: ListingSearchRegistration,
  enabled: boolean,
): boolean {
  const ctx = useContext(ListingSearchContext);
  const blocked = useContext(ListingSearchBlockedContext);
  const id = useId();
  const onChangeRef = useRef(registration.onChange);
  useEffect(() => {
    onChangeRef.current = registration.onChange;
  }, [registration.onChange]);

  const active = enabled && !blocked && ctx !== null;
  const scopeKey = ctx?.scopeKey;
  const claim = ctx?.claim;
  const update = ctx?.update;
  const release = ctx?.release;

  const labelRef = useRef(registration.label);
  const valueRef = useRef(registration.value);
  useEffect(() => {
    labelRef.current = registration.label;
    valueRef.current = registration.value;
  }, [registration.label, registration.value]);

  useEffect(() => {
    if (!active || !claim || !release) return;
    claim(id, labelRef.current, valueRef.current, onChangeRef);
    return () => release(id);
  }, [active, scopeKey, id, claim, release]);

  useEffect(() => {
    if (!active || !update) return;
    update(id, registration.label, registration.value);
  }, [active, scopeKey, id, update, registration.label, registration.value]);

  return Boolean(active && ctx?.active?.id === id && ctx?.active?.scopeKey === scopeKey);
}
