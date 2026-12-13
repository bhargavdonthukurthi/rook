// @vitest-environment node
import { expect, test } from "vitest";
import { ApiError } from "../api/errors";
import {
  initializeFrontendTelemetry,
  scrubTelemetryText,
  scrubTelemetryUrl,
  shouldReportApiFailure,
} from "./telemetry";

test("scrubs emails and bearer credentials from telemetry text", () => {
  expect(
    scrubTelemetryText(
      "failed for alex@example.com using Bearer secret-value at https://api.test/path?token=secret",
    ),
  ).toBe("failed for [email] using Bearer [Filtered] at [url]");
});

test("removes query, hash, numeric record IDs and public tokens from telemetry URLs", () => {
  expect(
    scrubTelemetryUrl(
      "https://app.test/org/42/clients/18?email=private@example.com#record",
    ),
  ).toBe("https://app.test/org/[id]/clients/[id]");
  expect(
    scrubTelemetryUrl("https://app.test/api/v1/public/portal/secret-token/files"),
  ).toBe("https://app.test/api/v1/public/portal/[Filtered]/files");
  expect(scrubTelemetryUrl("javascript:alert(1)")).toBeUndefined();
});

test("reports only network and server API failures", () => {
  expect(shouldReportApiFailure(new ApiError(0))).toBe(true);
  expect(shouldReportApiFailure(new ApiError(503))).toBe(true);
  expect(shouldReportApiFailure(new ApiError(404))).toBe(false);
  expect(shouldReportApiFailure(new ApiError(422))).toBe(false);
});

test("keeps reporting disabled when no Sentry DSN is configured", () => {
  expect(initializeFrontendTelemetry()).toBe(false);
});