import * as Sentry from "@sentry/react";
import { ApiError, isAbort } from "../api/errors";

let initialized = false;

export function scrubTelemetryText(value: string): string {
  return value
    .replace(/Bearer\s+\S+/gi, "Bearer [Filtered]")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")
    .replace(/https?:\/\/[^\s"'<>]+/gi, "[url]");
}

export function scrubTelemetryUrl(value: string): string | undefined {
  try {
    const url = new URL(value, "https://telemetry.invalid");
    if (!/^https?:$/.test(url.protocol)) return undefined;
    const isRelative = url.origin === "https://telemetry.invalid";
    url.search = "";
    url.hash = "";
    url.pathname = url.pathname
      .replace(/(\/public\/portal\/)[^/]+/i, "$1[Filtered]")
      .replace(/(\/auth\/invites\/)[^/]+/i, "$1[Filtered]")
      .replace(/\/\d+(?=\/|$)/g, "/[id]");
    return isRelative ? url.pathname : url.toString();
  } catch {
    return undefined;
  }
}

export function initializeFrontendTelemetry(): boolean {
  const dsn = import.meta.env.VITE_SENTRY_DSN?.trim();
  if (!dsn) return false;

  Sentry.init({
    dsn,
    environment: import.meta.env.VITE_APP_ENV || import.meta.env.MODE,
    release: import.meta.env.VITE_APP_RELEASE || undefined,
    maxBreadcrumbs: 20,
    tracesSampleRate: 0,
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 0,
    beforeSend(event) {
      event.user = undefined;
      event.extra = undefined;
      if (event.request) {
        event.request = {
          method: event.request.method,
          url: event.request.url
            ? scrubTelemetryUrl(event.request.url)
            : undefined,
        };
      }
      if (event.message) event.message = scrubTelemetryText(event.message);
      event.transaction = undefined;
      for (const exception of event.exception?.values ?? [])
        if (exception.value)
          exception.value = scrubTelemetryText(exception.value);
      event.breadcrumbs = (event.breadcrumbs ?? []).map((breadcrumb) => ({
        category: breadcrumb.category,
        level: breadcrumb.level,
        type: breadcrumb.type,
        timestamp: breadcrumb.timestamp,
        message: breadcrumb.message
          ? scrubTelemetryText(breadcrumb.message)
          : undefined,
      }));
      return event;
    },
  });
  initialized = true;
  return true;
}

export function reportFrontendException(
  error: unknown,
  context: { source: string; requestId?: string; status?: number },
): void {
  if (!initialized || isAbort(error)) return;
  Sentry.withScope((scope) => {
    scope.setTag("source", context.source);
    if (context.requestId) scope.setTag("request_id", context.requestId);
    if (context.status !== undefined)
      scope.setTag("http_status", String(context.status));
    Sentry.captureException(error);
  });
}

export function reportApiFailure(error: ApiError): void {
  if (!shouldReportApiFailure(error)) return;
  reportFrontendException(error, {
    source: "api",
    requestId: error.requestId,
    status: error.status,
  });
}

export function shouldReportApiFailure(error: ApiError): boolean {
  return error.status === 0 || error.status >= 500;
}