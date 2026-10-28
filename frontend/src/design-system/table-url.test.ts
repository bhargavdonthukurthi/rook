import { it, expect } from "vitest";
import { readTableState, writeTableState } from "./table-url";
it("restores table URLs and preserves unrelated route parameters on write", () => {
  const params = new URLSearchParams(
    "tab=summary&table.q=alpha&table.page=2&table.size=50&table.sort=name:desc",
  );
  const state = readTableState(params);
  expect(state).toEqual({
    globalFilter: "alpha",
    pagination: { pageIndex: 2, pageSize: 50 },
    sorting: [{ id: "name", desc: true }],
  });
  const next = writeTableState(params, {
    ...state,
    pagination: { pageIndex: 0, pageSize: 50 },
    globalFilter: "beta",
  });
  expect(next.get("tab")).toBe("summary");
  expect(next.get("table.q")).toBe("beta");
  expect(next.get("table.page")).toBe("0");
});
it("bounds untrusted URL pagination and ignores malformed sort entries", () => {
  expect(
    readTableState(
      new URLSearchParams("table.page=-2&table.size=99999&table.sort=:oops"),
    ),
  ).toEqual({
    sorting: [],
    globalFilter: "",
    pagination: { pageIndex: 0, pageSize: 20 },
  });
});
