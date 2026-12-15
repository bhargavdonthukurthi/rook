// Test-only implementation of the bounded client/project search response.
import { URL } from "node:url";
export function recordSearchFixture(request, rows) {
  const query = new URL(request.url).searchParams;
  const q = (query.get("q") ?? "").trim().toLowerCase();
  const exact = query.get("exact_name")?.trim().toLowerCase();
  const id = query.get("id");
  const ids = query.get("ids")?.split(",");
  const archived = query.get("archived") === "true";
  const all = query.get("include_archived") === "true";
  const filtered = rows.filter((row) =>
    (query.get("exclude_walk_in") !== "true" || row.meta_json?.walk_in !== true) &&
    (!id || String(row.id) === id) && (!ids || ids.includes(String(row.id))) &&
    (!query.get("client_id") || String(row.client_id) === query.get("client_id")) &&
    (!query.get("status") || row.status === query.get("status")) &&
    (all || !!row.archived_at === archived) &&
    (!exact || [row.name, row.meta_json?.display_name].some((value) => String(value ?? "").trim().toLowerCase() === exact)) &&
    (!q || [row.name, row.meta_json?.display_name, row.email, row.phone, row.contact_name, row.tagline, row.status].some((value) => String(value ?? "").toLowerCase().includes(q))),
  );
  const limit = Math.min(100, Math.max(1, Number(query.get("limit")) || 25));
  const offset = Math.max(0, Number(query.get("offset")) || 0);
  return { data: filtered.slice(offset, offset + limit), total: filtered.length, limit, offset };
}
