import { describe, expect, it } from "vitest";
import type { TemplateLayoutSchema } from "../types/template-schema";
import { designDefById } from "../template-designs";
import { NO_PENDING_EDITS, diffPendingEdits, pendingIdsOf } from "./pending-edits";

const base = (): TemplateLayoutSchema => structuredClone(designDefById("tax_invoice")!.build());

const ids = (set: ReadonlySet<string>) => [...set].sort();
const blockIds = (row: TemplateLayoutSchema["rows"][number]) => row.columns.map((column) => column.block.id);

describe("what the design changed since the pages were drawn", () => {
  it("reports nothing for the same design, or when either side is missing", () => {
    const schema = base();
    expect(diffPendingEdits(schema, schema)).toBe(NO_PENDING_EDITS);
    expect(diffPendingEdits(undefined, schema)).toBe(NO_PENDING_EDITS);
    expect(diffPendingEdits(schema, undefined)).toBe(NO_PENDING_EDITS);
    expect(diffPendingEdits(schema, structuredClone(schema))).toEqual({
      removed: new Set(),
      added: new Set(),
      moved: new Set(),
      changed: new Set(),
    });
  });

  it("reports a deleted row and its blocks as removed", () => {
    const before = base();
    const after = structuredClone(before);
    const [gone] = after.rows.splice(2, 1);
    const pending = diffPendingEdits(before, after);
    expect(ids(pending.removed)).toEqual([gone!.id, ...blockIds(gone!)].sort());
    expect(pending.added.size).toBe(0);
    expect(pending.moved.size).toBe(0);
    expect(ids(pendingIdsOf(pending))).toEqual(ids(pending.removed));
  });

  it("does not call the rows after a deleted row moved", () => {
    const before = base();
    const after = structuredClone(before);
    after.rows.splice(0, 1);
    expect(diffPendingEdits(before, after).moved.size).toBe(0);
  });

  it("reports a duplicated or dropped row as added", () => {
    const before = base();
    const after = structuredClone(before);
    const copy = structuredClone(after.rows[2]!);
    copy.id = "row_copy";
    copy.columns.forEach((column, index) => {
      column.id = `col_copy_${index}`;
      column.block = { ...column.block, id: `block_copy_${index}` } as typeof column.block;
    });
    after.rows.splice(3, 0, copy);
    const pending = diffPendingEdits(before, after);
    expect(ids(pending.added)).toEqual(["row_copy", ...blockIds(copy)].sort());
    expect(pending.removed.size).toBe(0);
    expect(pending.moved.size).toBe(0);
  });

  it("reports exactly the row that moved, however far", () => {
    const before = base();
    const after = structuredClone(before);
    const [row] = after.rows.splice(1, 1);
    after.rows.splice(after.rows.length - 1, 0, row!);
    const pending = diffPendingEdits(before, after);
    expect(ids(pending.moved)).toEqual([row!.id]);
    expect(pending.removed.size + pending.added.size).toBe(0);

    const up = structuredClone(before);
    const [last] = up.rows.splice(up.rows.length - 1, 1);
    up.rows.splice(0, 0, last!);
    expect(ids(diffPendingEdits(before, up).moved)).toEqual([last!.id]);
  });

  it("treats a hidden row as removed and a row shown again as added", () => {
    const before = base();
    const hidden = structuredClone(before);
    hidden.rows[2]!.visible = false;
    const gone = diffPendingEdits(before, hidden);
    expect(ids(gone.removed)).toEqual([hidden.rows[2]!.id, ...blockIds(hidden.rows[2]!)].sort());
    const back = diffPendingEdits(hidden, before);
    expect(ids(back.added)).toEqual(ids(gone.removed));
  });

  it("reports a block dropped into another row as moved, and a block moved to another place in its row as moved", () => {
    const before = base();
    const withTwo = before.rows.findIndex((row) => row.columns.length > 1);
    expect(withTwo).toBeGreaterThanOrEqual(0);
    const swapped = structuredClone(before);
    swapped.rows[withTwo]!.columns.reverse();
    const inRow = diffPendingEdits(before, swapped);
    expect(inRow.moved.size).toBe(1);
    expect(blockIds(swapped.rows[withTwo]!)).toContain([...inRow.moved][0]);

    const elsewhere = structuredClone(before);
    const target = (withTwo + 1) % elsewhere.rows.length;
    const [column] = elsewhere.rows[withTwo]!.columns.splice(0, 1);
    elsewhere.rows[target]!.columns.push(column!);
    const across = diffPendingEdits(before, elsewhere);
    expect(ids(across.moved)).toContain(column!.block.id);
  });

  it("reports an edited block as changed, not as pending", () => {
    const before = base();
    const after = structuredClone(before);
    const block = after.rows[1]!.columns[0]!.block as { title?: string };
    block.title = "Edited";
    const pending = diffPendingEdits(before, after);
    expect(ids(pending.changed)).toEqual([after.rows[1]!.columns[0]!.block.id]);
    expect(pendingIdsOf(pending).size).toBe(0);
  });
});
