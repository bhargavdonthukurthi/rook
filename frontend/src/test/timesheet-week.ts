import { http, HttpResponse } from "msw";
import { base } from "./identity-fixtures";

export type WeekBody = {
  employee_id: number;
  week_start: string;
  entries: Record<string, unknown>[];
  delete_ids: number[];
};

/**
 * Test double for the atomic week endpoint: applies deletes, edits and creates to the rows it is
 * given, or (when `reject` returns a response) changes nothing, like the real transaction.
 */
export function weekSaveHandler<T extends { id: number }>(o: {
  template: T;
  rows: { get: () => T[]; set: (rows: T[]) => void };
  /** Every saved entry body, in request order. */
  writes: Record<string, unknown>[];
  deletes?: number[];
  onCreate?: (entry: Record<string, unknown>) => void;
  reject?: (body: WeekBody) => Response | undefined;
  /** Awaited before the request is applied, to hold a save in flight. */
  gate?: () => Promise<void>;
}) {
  return http.post(
    `${base}/organizations/:org/timesheets/week`,
    async ({ request }) => {
      const body = (await request.json()) as WeekBody;
      await o.gate?.();
      const refused = o.reject?.(body);
      if (refused) return refused;
      let rows = o.rows.get();
      for (const id of body.delete_ids) {
        o.deletes?.push(id);
        rows = rows.filter((r) => r.id !== id);
      }
      let created = 0;
      let updated = 0;
      for (const entry of body.entries) {
        o.writes.push(entry);
        if (typeof entry.id === "number") {
          updated++;
          rows = rows.map((r) => (r.id === entry.id ? { ...r, ...entry } : r));
        } else {
          created++;
          o.onCreate?.(entry);
          rows = [
            ...rows,
            { ...o.template, ...entry, id: 40 + o.writes.length } as T,
          ];
        }
      }
      o.rows.set(rows);
      return HttpResponse.json({
        entries: rows,
        created,
        updated,
        deleted: body.delete_ids.length,
      });
    },
  );
}
