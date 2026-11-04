import type { DataTableState } from "./data-table";
export function readTableState(
  params: URLSearchParams,
  prefix = "table",
): DataTableState {
  const page = Number(params.get(`${prefix}.page`) ?? 0);
  const size = Number(params.get(`${prefix}.size`) ?? 20);
  const sorting = (params.get(`${prefix}.sort`) ?? "")
    .split(",")
    .flatMap((entry) => {
      const [id, direction] = entry.split(":");
      return id && (direction === "asc" || direction === "desc")
        ? [{ id, desc: direction === "desc" }]
        : [];
    });
  return {
    globalFilter: params.get(`${prefix}.q`) ?? "",
    sorting,
    pagination: {
      pageIndex: Number.isSafeInteger(page) && page >= 0 ? page : 0,
      pageSize: [10, 20, 50, 100].includes(size) ? size : 20,
    },
  };
}
export function writeTableState(
  params: URLSearchParams,
  state: DataTableState,
  prefix = "table",
): URLSearchParams {
  const next = new URLSearchParams(params);
  next.set(`${prefix}.q`, state.globalFilter);
  next.set(`${prefix}.page`, String(state.pagination.pageIndex));
  next.set(`${prefix}.size`, String(state.pagination.pageSize));
  next.set(
    `${prefix}.sort`,
    state.sorting
      .map((sort) => `${sort.id}:${sort.desc ? "desc" : "asc"}`)
      .join(","),
  );
  return next;
}
