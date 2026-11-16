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
  onChoose,
  inputRef,
}: {
  navigation: readonly NavigationItem[];
  search?: WorkspaceSearch;
  onChoose: (entry: SearchEntry) => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
}) {
  const baseId = useId();
  const listboxId = `${baseId}-listbox`;
  const optionId = (index: number) => `${baseId}-option-${index}`;
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);

  // The body only exists while the palette is open, so entries are never read in the background.
  const [version, refresh] = useReducer((value: number) => value + 1, 0);
  useEffect(() => search?.subscribe(refresh), [search]);

  const entries = useMemo<SearchEntry[]>(
    () => [
      ...navigation.map((item) => ({
        id: `page:${item.href}`,
        group: PAGES_GROUP,
        label: item.label,
        href: item.href,
      })),
      ...(search?.getEntries() ?? []),
    ],
    // `version` invalidates the memo when the query cache changes while open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [navigation, search, version],
  );

  const results = useMemo(
    () => filterEntries(entries, query),
    [entries, query],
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
      <input
        ref={inputRef}
        role="combobox"
        aria-label="Search workspace"
        data-dialog-escape="close"
        aria-expanded={true}
        aria-autocomplete="list"
        aria-controls={listboxId}
        aria-activedescendant={
          results.length > 0 && activeIndex >= 0 && activeIndex < results.length
            ? optionId(activeIndex)
            : undefined
        }
        placeholder="Search pages, clients, projects, invoices, quotes, employees"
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
        aria-label="Search workspace"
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
            <p>No matching pages or records</p>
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
};

/**
 * Global search dialog (design-standard 4.7): Radix Dialog with an integrated, always-open
 * command palette list. Searches module navigation plus whatever the supplied `search` source
 * already holds for this organization.
 */
export function CommandPalette({
  open,
  onOpenChange,
  navigation,
  search,
}: CommandPaletteProps) {
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Search workspace"
      description="Jump to a page, or to a client, project, invoice, quote or employee already loaded in this organization."
      className="command-palette"
      initialFocusRef={inputRef}
    >
      <PaletteBody
        navigation={navigation}
        search={search}
        inputRef={inputRef}
        onChoose={(entry) => {
          onOpenChange(false);
          void navigate(entry.href);
        }}
      />
    </Dialog>
  );
}
