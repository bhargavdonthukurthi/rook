import { isHeaderRow, type CustomTable } from "./custom-table";

type VerticalGroup = { start: number; end: number; value: string };

/** Financial sentinels would change row calculations, so these roles cannot merge. */
export function protectedColumnReason(
  t: CustomTable,
  column: number,
): string | undefined {
  if (!Number.isInteger(column) || column < 0 || column >= t.headers.length)
    return "Choose an existing column.";
  if (
    column === t.amountColumnIndex ||
    column === t.quantityColumnIndex ||
    column === t.rateColumnIndex
  )
    return "Amount, quantity and rate columns cannot be merged or unmerged because that would change financial calculations.";
  return undefined;
}

export function canMergeColumn(t: CustomTable, column: number): boolean {
  return protectedColumnReason(t, column) === undefined;
}

function horizontal(t: CustomTable, row: number, column: number): boolean {
  return t.rows[row]?.[column] === "<<" || t.rows[row]?.[column + 1] === "<<";
}

/** Validate first, including complete existing groups, so failures never partially write. */
function validate(
  t: CustomTable,
  column: number,
  start: number,
  end: number,
): VerticalGroup[] {
  const reason = protectedColumnReason(t, column);
  if (reason) throw new Error(reason);
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end < start ||
    end >= t.rows.length
  )
    throw new Error("Choose a valid row range within the table.");
  for (let row = 0; row < t.rows.length; row++) {
    if (typeof t.rows[row]?.[column] !== "string")
      throw new Error(
        `Row ${row + 1} is missing a cell in this column. Repair the row before merging.`,
      );
  }
  const groups: VerticalGroup[] = [];
  for (let row = 0; row < t.rows.length; row++) {
    const value = t.rows[row]![column]!;
    if (value === "<<") {
      let anchorColumn = column - 1;
      while (anchorColumn >= 0 && t.rows[row]![anchorColumn] === "<<")
        anchorColumn--;
      if (anchorColumn < 0 || typeof t.rows[row]![anchorColumn] !== "string")
        throw new Error(
          `Row ${row + 1} has an orphan horizontal merge. Restore its anchor before merging.`,
        );
    }
    if (value === "^^")
      throw new Error(
        `Row ${row + 1} has an orphan vertical merge. Restore its anchor before merging.`,
      );
    let groupEnd = row;
    while (t.rows[groupEnd + 1]?.[column] === "^^") groupEnd++;
    if (groupEnd === row) continue;
    if (!value.trim() || value === "<<")
      throw new Error(
        `Row ${row + 1} has a malformed vertical merge without a nonempty anchor.`,
      );
    for (let member = row; member <= groupEnd; member++) {
      if (isHeaderRow(t, member) || horizontal(t, member, column))
        throw new Error(
          `Row ${member + 1} has an incompatible horizontal or header merge. Split it before merging this column.`,
        );
    }
    if (row <= end && groupEnd >= start && (row < start || groupEnd > end))
      throw new Error(
        "Select the entire existing vertical merge; a partial merge cannot be changed safely.",
      );
    groups.push({ start: row, end: groupEnd, value });
    row = groupEnd;
  }
  return groups;
}

/** Merge equal values (and blanks) within one column; never discard a distinct value. */
export function mergeColumnCells(
  t: CustomTable,
  column: number,
  startRow: number,
  endRow: number,
): number {
  const groups = validate(t, column, startRow, endRow);
  if (endRow <= startRow) throw new Error("Select at least two rows to merge.");
  let anchor: string | undefined;
  for (let row = startRow; row <= endRow; row++) {
    if (isHeaderRow(t, row) || horizontal(t, row, column))
      throw new Error(
        "The selected range crosses a header or horizontal merge. Select ordinary cells in one column.",
      );
    const value = t.rows[row]![column]!;
    if (value === "^^" || !value.trim()) continue;
    if (anchor !== undefined && value !== anchor)
      throw new Error(
        "The selected cells contain distinct values. Select identical values or blank cells to avoid losing data.",
      );
    anchor = value;
  }
  if (anchor === undefined)
    throw new Error(
      "Select a range containing a nonempty value to use as the merge anchor.",
    );
  if (groups.some((group) => group.start === startRow && group.end === endRow))
    return 0;
  t.rows[startRow]![column] = anchor;
  for (let row = startRow + 1; row <= endRow; row++)
    t.rows[row]![column] = "^^";
  return 1;
}

/** Explicitly merge consecutive exact nonempty matches, stopping at existing merges. */
export function autoMergeColumn(
  t: CustomTable,
  column: number,
  startRow = 0,
  endRow = t.rows.length - 1,
): number {
  const groups = validate(t, column, startRow, endRow);
  const mergedRows = new Set<number>();
  for (const group of groups)
    for (let row = group.start; row <= group.end; row++) mergedRows.add(row);
  const eligible = (row: number) =>
    !mergedRows.has(row) &&
    !isHeaderRow(t, row) &&
    !horizontal(t, row, column) &&
    !!t.rows[row]![column]!.trim();
  const planned: { start: number; end: number }[] = [];
  for (let row = startRow; row <= endRow; row++) {
    if (!eligible(row)) continue;
    let last = row;
    while (
      last < endRow &&
      eligible(last + 1) &&
      t.rows[last + 1]![column] === t.rows[row]![column]
    )
      last++;
    if (last > row) planned.push({ start: row, end: last });
    row = last;
  }
  for (const group of planned)
    for (let row = group.start + 1; row <= group.end; row++)
      t.rows[row]![column] = "^^";
  return planned.length;
}

/** Restore repeated anchor text into every continuation of complete selected groups. */
export function unmergeColumnCells(
  t: CustomTable,
  column: number,
  startRow = 0,
  endRow = t.rows.length - 1,
): number {
  const groups = validate(t, column, startRow, endRow).filter(
    (group) => group.start >= startRow && group.end <= endRow,
  );
  for (const group of groups)
    for (let row = group.start + 1; row <= group.end; row++)
      t.rows[row]![column] = group.value;
  return groups.length;
}
