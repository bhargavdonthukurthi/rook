import { useEffect, useId, useMemo, useReducer, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Dialog } from "../design-system";
import type { NavigationItem } from "./app-shell";

/** One searchable destination. `id` must be unique and tenant-scoped by the producer. */
export type SearchEntry = {
  id: string;
  /** Singular noun shown before the detail, e.g. "Client" or "Invoice". */
  group: string;
  label: string;
  detail?: string;
  href: string;
  keywords?: string;
  /** Authoritative module or document identifier (e.g. "invoices", "quotes", "credit_notes"). */
  moduleId?: string;
};

/** Contextual search descriptor derived from the authoritative module registry. */
export type SearchContextMeta = {
  moduleId: string;
  label: string;
  /** True only when cached workspace-search entries exist for this exact moduleId. */
  supportsPaletteScope?: boolean;
};

/**
 * Source of record results. It is read only while the palette is open and must return data the
 * current organization already holds (no requests). `subscribe` lets an open palette refresh.
 */
export type WorkspaceSearch = {
  getEntries: () => readonly SearchEntry[];
  subscribe: (listener: () => void) => () => void;
};

const PAGES_GROUP = "Page";
const INITIAL_EMPTY_GROUPS = new Set([PAGES_GROUP, "Action", "Settings"]);
export const COMMAND_PALETTE_RESULT_LIMIT = 20;

function describe(entry: SearchEntry): string {
  return [entry.group, entry.detail].filter(Boolean).join(" · ");
}

function rank(entry: SearchEntry, needle: string): number {
  const label = entry.label.toLowerCase();
  if (label === needle) return 0;
  if (label.startsWith(needle)) return 1;
  if (label.includes(needle)) return 2;
  const detail = entry.detail?.toLowerCase() ?? "";
  if (detail.includes(needle)) return 3;
  return 4;
}

/** Pages for an empty query; a ranked, capped, filtered list once the user types. */
export function filterEntries(
  entries: readonly SearchEntry[],
  query: string,
): SearchEntry[] {
  const needle = query.trim().toLowerCase();
  if (!needle)
    return entries
      .filter((entry) => INITIAL_EMPTY_GROUPS.has(entry.group))
      .slice(0, COMMAND_PALETTE_RESULT_LIMIT);
  return entries
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) =>
      `${entry.label} ${describe(entry)} ${entry.keywords ?? ""}`
        .toLowerCase()
        .includes(needle),
    )
    .sort(
      (a, b) =>
        rank(a.entry, needle) - rank(b.entry, needle) || a.index - b.index,
    )
    .slice(0, COMMAND_PALETTE_RESULT_LIMIT)
    .map(({ entry }) => entry);
}

function PaletteBody({
  navigation,
  search,
  context,
  scope,
  onScopeChange,
  onChoose,
  inputRef,
}: {
  navigation: readonly NavigationItem[];
  search?: WorkspaceSearch;
  context?: SearchContextMeta | null;
  scope: "module" | "all";
  onScopeChange: (scope: "module" | "all") => void;
  onChoose: (entry: SearchEntry) => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
}) {
  const baseId = useId();
  const listboxId = `${baseId}-listbox`;
  const optionId = (index: number) => `${baseId}-option-${index}`;
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const canScope = Boolean(context?.supportsPaletteScope);
  const activeScope = canScope ? scope : "all";
  const activeLabel =
    activeScope === "module" && context ? context.label : "Search workspace";

  // The body only exists while the palette is open, so entries are never read in the background.
  const [version, refresh] = useReducer((value: number) => value + 1, 0);
  useEffect(() => search?.subscribe(refresh), [search]);

  const entries = useMemo<SearchEntry[]>(
    () => {
      const cached = search?.getEntries() ?? [];
      if (activeScope === "module" && context) {
        return cached.filter((entry) => entry.moduleId === context.moduleId);
      }
      return [
        ...navigation.map((item) => ({
          id: `page:${item.href}`,
          group: PAGES_GROUP,
          label: item.label,
          href: item.href,
        })),
        ...cached,
      ];
    },
    // `version` invalidates the memo when the query cache changes while open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [navigation, search, version, activeScope, context],
  );

  const results = useMemo(
    () =>
      activeScope === "module" && !query.trim()
        ? entries.slice(0, COMMAND_PALETTE_RESULT_LIMIT)
        : filterEntries(entries, query),
    [entries, query, activeScope],
  );

  // Keep active item scrolled into view
  useEffect(() => {
    if (activeIndex >= 0) {
      document
        .getElementById(`${baseId}-option-${activeIndex}`)
        ?.scrollIntoView?.({ block: "nearest" });
    }
  }, [activeIndex, baseId]);

  return (
    <div className="combobox">
      {canScope && context && (
        <div
          className="command-palette-scope"
          role="tablist"
          aria-label="Search scope"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeScope === "module"}
            className="command-palette-scope-tab"
            data-active={activeScope === "module" ? "" : undefined}
            onClick={() => {
              onScopeChange("module");
              setActiveIndex(0);
              inputRef.current?.focus();
            }}
          >
            {context.label}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeScope === "all"}
            className="command-palette-scope-tab"
            data-active={activeScope === "all" ? "" : undefined}
            onClick={() => {
              onScopeChange("all");
              setActiveIndex(0);
              inputRef.current?.focus();
            }}
          >
            All workspace
          </button>
        </div>
      )}
      <input
        ref={inputRef}
        role="combobox"
        aria-label={activeLabel}
        data-dialog-escape="close"
        aria-expanded={true}
        aria-autocomplete="list"
        aria-controls={listboxId}
        aria-activedescendant={
          results.length > 0 && activeIndex >= 0 && activeIndex < results.length
            ? optionId(activeIndex)
            : undefined
        }
        placeholder={
          activeScope === "module" && context
            ? `${context.label} (loaded in this organization)`
            : "Search pages, settings and loaded records"
        }
        className="combobox-input"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setActiveIndex(0);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setActiveIndex((prev) =>
              results.length > 0 ? (prev + 1) % results.length : -1,
            );
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            setActiveIndex((prev) =>
              results.length > 0
                ? (prev - 1 + results.length) % results.length
                : -1,
            );
          } else if (event.key === "Enter") {
            event.preventDefault();
            const chosen = results[activeIndex] ?? results[0];
            if (chosen) {
              onChoose(chosen);
            }
          }
        }}
      />
      <div
        id={listboxId}
        role="listbox"
        aria-label={activeLabel}
        className="combobox-popup combobox-popup-inline"
      >
        {results.length > 0 ? (
          <div className="combobox-list">
            {results.map((entry, index) => (
              <div
                key={entry.id}
                id={optionId(index)}
                role="option"
                tabIndex={-1}
                aria-selected={activeIndex === index}
                className="combobox-option"
                data-active={activeIndex === index ? "" : undefined}
                onClick={() => onChoose(entry)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onChoose(entry);
                  }
                }}
                onMouseEnter={() => setActiveIndex(index)}
              >
                <span className="combobox-option-label">{entry.label}</span>
                {entry.group !== PAGES_GROUP && (
                  <span className="combobox-option-description">
                    {describe(entry)}
                  </span>
                )}
              </div>
            ))}
          </div>
        ) : (
          <div className="combobox-empty">
            <p>
              {activeScope === "module" && context
                ? "No matching records loaded in this module"
                : "No matching pages or loaded records"}
            </p>
          </div>
        )}
        <div className="command-palette-footer">
          <div className="command-palette-footer-hints">
            <span>
              <kbd className="command-palette-kbd">↑</kbd>
              <kbd className="command-palette-kbd">↓</kbd> navigate
            </span>
            <span>
              <kbd className="command-palette-kbd">↵</kbd> select
            </span>
            <span>
              <kbd className="command-palette-kbd">esc</kbd> close
            </span>
          </div>
          <span className="command-palette-footer-count">
            {results.length} {results.length === 1 ? "result" : "results"}
          </span>
        </div>
      </div>
    </div>
  );
}

export type CommandPaletteProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  navigation: readonly NavigationItem[];
  search?: WorkspaceSearch;
  context?: SearchContextMeta | null;
  initialScope?: "module" | "all";
};

/**
 * Global search dialog (design-standard 4.7): Radix Dialog with an integrated, always-open
 * command palette list. Searches module navigation plus records already loaded in this
 * organization's query cache (not a full backend database search).
 */
export function CommandPalette({
  open,
  onOpenChange,
  navigation,
  search,
  context,
  initialScope = "all",
}: CommandPaletteProps) {
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);
  const [scope, setScope] = useState<"module" | "all">(initialScope);
  useEffect(() => {
    if (open) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setScope(
        initialScope === "module" && context?.supportsPaletteScope
          ? "module"
          : "all",
      );
    }
  }, [open, initialScope, context?.moduleId, context?.supportsPaletteScope]);
  const title =
    scope === "module" && context?.supportsPaletteScope
      ? context.label
      : "Search workspace";
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description="Jump to a page, setting, or record already loaded in this organization."
      className="command-palette"
      initialFocusRef={inputRef}
    >
      <PaletteBody
        key={`${context?.moduleId ?? "workspace"}:${open}`}
        navigation={navigation}
        search={search}
        context={context}
        scope={scope}
        onScopeChange={setScope}
        inputRef={inputRef}
        onChoose={(entry) => {
          onOpenChange(false);
          void navigate(entry.href);
        }}
      />
    </Dialog>
  );
}
