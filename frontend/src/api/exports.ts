import { useCallback } from "react";
import { ApiClient, type RequestContext } from "./client";
import { orgPath } from "./organizations";
import { useResourceAction } from "./resource-hooks";
import { useAuth } from "../auth/provider";
import { useWorkspace } from "../app/workspace-context";
import { today } from "../domain/dates";

/**
 * CSV exports (docs/retail-api-contract.md, section "Exports"): one `GET .../export` route per screen. Each takes the filters of
 * the screen's list route, answers a CSV with an Excel-friendly byte-order mark, and refuses a cashier with 403. The file is fetched
 * through the typed client as a Blob (the same way the organization JSON export is), then saved from a short-lived object URL.
 */
export type ExportQuery = Readonly<
  Record<string, string | number | boolean | undefined | null>
>;

/** What an export button asks for: the route under `/organizations/{id}/`, the screen's filters, and the file name stem. */
export type ExportSpec = {
  route: string;
  query?: ExportQuery;
  /** File name without the date and the extension: `customers` becomes `customers-2026-10-31.csv`. */
  name: string;
  /** File extension, defaults to "csv". */
  extension?: "csv" | "xml" | string;
};

/** Only filters that are set go on the URL (a blank search or a `false` toggle is "no filter"). */
export function exportQuery(query: ExportQuery = {}) {
  const clean: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(query))
    if (value !== undefined && value !== null && value !== "" && value !== false)
      clean[key] = value;
  return clean;
}

/** `customers-2026-10-31.csv`; accents are dropped and anything but letters and digits in the stem becomes a dash. */
export function exportFileName(name: string, day: string, extension = "csv"): string {
  const stem =
    name
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^A-Za-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .toLowerCase() || "export";
  return `${stem}-${day}.${extension}`;
}

/** How long the object URL of a download stays valid after the click: some browsers read it after the click has returned. */
export const OBJECT_URL_LIFETIME_MS = 1000;

/**
 * Saves a Blob as a download (the one helper for every file the app saves). The object URL is revoked a moment after the
 * click, or at once when the click itself throws.
 */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
  } catch (caught) {
    URL.revokeObjectURL(url);
    throw caught;
  }
  setTimeout(() => URL.revokeObjectURL(url), OBJECT_URL_LIFETIME_MS);
}

export const exportsApi = {
  download: (
    api: ApiClient,
    context: RequestContext,
    spec: Pick<ExportSpec, "route" | "query">,
    signal?: AbortSignal,
  ) =>
    api.request(`${orgPath(context)}/${spec.route}`, {
      context,
      signal,
      query: exportQuery(spec.query),
      response: "blob",
    }),
};

/**
 * Runs one export: fetch, then save. A failure (403, the 100,000-row limit, a lost connection) is reported through
 * `safeMessage` as a toast by `useResourceAction`; a switched organization drops the result instead of saving it.
 */
export function useCsvExport() {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const action = useResourceAction();
  const { run } = action;
  const start = useCallback(
    (spec: ExportSpec) =>
      run(
        async () => {
          const blob = await exportsApi.download(store.api, context, spec);
          if (!store.isCurrent(context)) return;
          saveBlob(blob, exportFileName(spec.name, today(organization), spec.extension ?? "csv"));
        },
        [],
        "Export ready.",
      ),
    [run, store, context, organization],
  );
  return { start, pending: action.pending };
}
