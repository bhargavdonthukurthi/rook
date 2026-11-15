import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Combobox, Dialog, type ComboboxOption } from "../design-system";
import type { NavigationItem } from "./app-shell";

/** One searchable destination. `id` must be unique and tenant-scoped by the producer. */
export type SearchEntry = {
  id: string;
  /** Singular noun shown before the detail, e.g. "Client" or "Invoice". */
  group: string;
  label: string;
  detail?: string;
  href: string;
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
export const COMMAND_PALETTE_RESULT_LIMIT = 20;

function describe(entry: SearchEntry): string {
  return [entry.group, entry.detail].filter(Boolean).join(" · ");
}

function rank(entry: SearchEntry, needle: string): number {
  const label = entry.label.toLowerCase();
  if (label === needle) return 0;
  if (label.startsWith(needle)) return 1;
  if (label.includes(needle)) return 2;
  return 3;
}

/** Pages for an empty query; a ranked, capped, filtered list once the user types. */
export function filterEntries(
  entries: readonly SearchEntry[],
  query: string,
): SearchEntry[] {
  const needle = query.trim().toLowerCase();
  if (!needle)
    return entries
      .filter((entry) => entry.group === PAGES_GROUP)
      .slice(0, COMMAND_PALETTE_RESULT_LIMIT);
  return entries
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) =>
      `${entry.label} ${describe(entry)}`.toLowerCase().includes(needle),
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
  const [query, setQuery] = useState("");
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
  const options = useMemo<ComboboxOption[]>(
    () =>
      results.map((entry) => ({
        value: entry.id,
        label: entry.label,
        description: entry.group === PAGES_GROUP ? undefined : describe(entry),
      })),
    [results],
  );
  // Open the result list immediately so Ctrl/Cmd+K, then arrows/Enter works without typing.
  // Focus is moved by the Dialog (initialFocusRef) so it can still record where to return it.
  useEffect(() => {
    inputRef.current?.click();
  }, [inputRef]);
  return (
    <Combobox
      ref={inputRef}
      aria-label="Search workspace"
      // The palette is the dialog: Escape closes all of it, even with the results list open.
      data-dialog-escape="close"
      placeholder="Search pages, clients, projects, invoices, quotes, employees"
      options={options}
      value={null}
      emptyText="No matching pages or records"
      inlinePopup={true}
      onInput={(event) => setQuery(event.currentTarget.value)}
      onValueChange={(id) => {
        const entry = results.find((candidate) => candidate.id === id);
        if (entry) onChoose(entry);
      }}
    />
  );
}

export type CommandPaletteProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  navigation: readonly NavigationItem[];
  search?: WorkspaceSearch;
};

/**
 * Global search dialog (design-standard 4.7): Radix Dialog + the shared Combobox. Searches module
 * navigation plus whatever the supplied `search` source already holds for this organization.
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
