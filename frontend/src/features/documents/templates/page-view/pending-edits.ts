import type { TemplateLayoutSchema } from "../types/template-schema";

/**
 * What the design has changed since the pages on screen were drawn, by region id (the ids of the layout report: a design
 * row's id for a `row` region, a block's id for a `block` / `table_row` region). The page view shows the old pages for
 * a moment after an edit; it uses this to draw the structural part of the change at once (a deleted block's region
 * dimmed and no longer clickable, a duplicate or a drop shown as pending, a moved row marked) instead of leaving the
 * old picture as if nothing had happened.
 *
 * Only what is drawn counts: a row that is switched off (`visible: false`) is not on the page, so hiding it is a removal
 * and showing it again an addition.
 */
export interface PendingEdits {
  /** On the pages on screen, not in the design any more (deleted, hidden, or its row deleted or hidden). */
  removed: ReadonlySet<string>;
  /** In the design, not on the pages on screen (added, duplicated, dropped, shown again). */
  added: ReadonlySet<string>;
  /**
   * On both, in a different place. A row: it is not part of the longest run of rows that kept their relative order (so
   * moving one row moves exactly that row). A block: it is in another row now, or not part of the longest run of its
   * row's blocks that kept their order. The blocks of a row that moved are not listed (look at the region's `rowId`).
   */
  moved: ReadonlySet<string>;
  /** On both, in the same place, with different content or settings. Not part of `pendingIds` (typing would flicker). */
  changed: ReadonlySet<string>;
}

const EMPTY_SET: ReadonlySet<string> = new Set();
export const NO_PENDING_EDITS: PendingEdits = {
  removed: EMPTY_SET,
  added: EMPTY_SET,
  moved: EMPTY_SET,
  changed: EMPTY_SET,
};

/** `removed`, `added` and `moved` together: every region id whose picture on screen is out of date structurally. */
export function pendingIdsOf(pending: PendingEdits): Set<string> {
  return new Set([...pending.removed, ...pending.added, ...pending.moved]);
}

interface Placed {
  /** The row id and the content signature of the row's own settings. */
  rows: Map<string, { index: number; sig: string }>;
  blocks: Map<string, { rowId: string; column: number; sig: string }>;
  /** The blocks of each row, in column order. */
  columnsOf: Map<string, string[]>;
}

function place(schema: TemplateLayoutSchema | undefined): Placed {
  const placed: Placed = { rows: new Map(), blocks: new Map(), columnsOf: new Map() };
  let drawnRow = 0;
  for (const row of schema?.rows ?? []) {
    if (row.visible === false) continue;
    const { columns, ...own } = row;
    placed.rows.set(row.id, {
      index: drawnRow,
      sig: JSON.stringify([own, columns.map((column) => column.widthPct)]),
    });
    drawnRow += 1;
    const ids: string[] = [];
    columns.forEach((column, index) => {
      const id = column.block.id;
      ids.push(id);
      placed.blocks.set(id, { rowId: row.id, column: index, sig: JSON.stringify(column.block) });
    });
    placed.columnsOf.set(row.id, ids);
  }
  return placed;
}

/**
 * The ids that are not in the longest increasing run of `positions` (their positions on the old pages, listed in the
 * order they now have): the minimal set that has to move for the others to stay put.
 */
function outOfOrder(ids: string[], positions: number[]): string[] {
  const n = positions.length;
  if (n < 2) return [];
  // Patience sorting with back pointers: O(n log n).
  const tails: number[] = [];
  const back: number[] = new Array(n).fill(-1);
  for (let i = 0; i < n; i += 1) {
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (positions[tails[mid]!]! < positions[i]!) low = mid + 1;
      else high = mid;
    }
    if (low > 0) back[i] = tails[low - 1]!;
    tails[low] = i;
  }
  const stays = new Set<number>();
  for (let at = tails[tails.length - 1]!; at !== undefined && at >= 0; at = back[at]!) stays.add(at);
  return ids.filter((_, index) => !stays.has(index));
}

/** What changed between the design the pages were drawn from (`before`) and the design now (`after`). */
export function diffPendingEdits(
  before: TemplateLayoutSchema | undefined,
  after: TemplateLayoutSchema | undefined,
): PendingEdits {
  if (!before || !after || before === after) return NO_PENDING_EDITS;
  const was = place(before);
  const now = place(after);
  const removed = new Set<string>();
  const added = new Set<string>();
  const moved = new Set<string>();
  const changed = new Set<string>();

  for (const id of was.rows.keys()) if (!now.rows.has(id)) removed.add(id);
  for (const id of now.rows.keys()) if (!was.rows.has(id)) added.add(id);
  for (const id of was.blocks.keys()) if (!now.blocks.has(id)) removed.add(id);
  for (const id of now.blocks.keys()) if (!was.blocks.has(id)) added.add(id);

  // Rows that are on both: moved when they left the longest run that kept its order.
  const rowIds = [...now.rows.keys()].filter((id) => was.rows.has(id));
  for (const id of outOfOrder(
    rowIds,
    rowIds.map((id) => was.rows.get(id)!.index),
  ))
    moved.add(id);
  for (const id of rowIds)
    if (was.rows.get(id)!.sig !== now.rows.get(id)!.sig) changed.add(id);

  // Blocks on both: another row, or out of order among the blocks that stayed in their row.
  for (const [id, after_] of now.blocks) {
    const before_ = was.blocks.get(id);
    if (!before_) continue;
    if (before_.rowId !== after_.rowId) moved.add(id);
    else if (before_.sig !== after_.sig) changed.add(id);
  }
  for (const [rowId, ids] of now.columnsOf) {
    const stayed = ids.filter((id) => was.blocks.get(id)?.rowId === rowId);
    for (const id of outOfOrder(
      stayed,
      stayed.map((id) => was.blocks.get(id)!.column),
    ))
      moved.add(id);
  }
  return { removed, added, moved, changed };
}
