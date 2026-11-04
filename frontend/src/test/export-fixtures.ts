import { vi } from "vitest";
import { http, HttpResponse } from "msw";
import { base } from "./identity-fixtures";
import { localCalendarDate } from "../domain/dates";

/** Shared helpers for the CSV export tests (docs/retail-api-contract.md, "Exports"). */
export const csvBody = "﻿Name,Amount\r\nRavi,7.00\r\n";
export const csvReply = () =>
  new HttpResponse(csvBody, {
    headers: { "Content-Type": "text/csv; charset=utf-8" },
  });

/** The export route of org 21, recording every request URL it receives. */
export const exportRoute = (path: string, requests: URL[]) =>
  http.get(`${base}/organizations/21/${path}`, ({ request }) => {
    requests.push(new URL(request.url));
    return csvReply();
  });

/** What the export asked the browser to save. Call `vi.restoreAllMocks()` after the test (an `afterEach`). */
export function captureDownloads() {
  const saved: { name: string; blob: Blob }[] = [];
  let latest: Blob | undefined;
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
    latest = blob as Blob;
    return "blob:export";
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved.push({ name: this.download, blob: latest as Blob });
  });
  return saved;
}

/** `customers-2026-10-31.csv` for today in the test organization (no time zone set: the browser's day). */
export const fileFor = (stem: string) =>
  `${stem}-${localCalendarDate(new Date())}.csv`;
