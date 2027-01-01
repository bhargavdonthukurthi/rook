import { z } from "zod";
import { ApiError, isAbort, staleRequest } from "./errors";
import { reportApiFailure } from "../observability/telemetry";
export type RequestContext = Readonly<{
  sessionKey: string;
  generation: number;
  userId: number | null;
  orgId: number | null;
}>;
export type AuthTransport = {
  token: (context: RequestContext) => string | null;
  current: (context: RequestContext) => boolean;
  refresh: (context: RequestContext) => Promise<string>;
  unauthorized: (context: RequestContext) => void;
};
export type RequestOptions<T> = {
  context?: RequestContext;
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  schema?: z.ZodType<T>;
  response?: "json" | "blob" | "void";
  query?: Readonly<
    Record<string, string | number | boolean | readonly string[] | undefined>
  >;
  signal?: AbortSignal;
  bearer?: string;
  refresh?: boolean;
  /** Existing org-scoped POST replay contract; callers own one opaque key per command. */
  idempotencyKey?: string;
  headers?: Readonly<Record<string, string>>;
  /** Override the request deadline in milliseconds, or pass false to disable. Defaults to 20s for JSON requests and disabled for uploads/downloads. */
  timeoutMs?: number | false;
};
const DEFAULT_JSON_TIMEOUT_MS = 20_000;
export type SseFrame = {
  event: string;
  data: string;
};
export type StreamOptions = {
  context?: RequestContext;
  query?: Readonly<
    Record<string, string | number | boolean | readonly string[] | undefined>
  >;
  signal?: AbortSignal;
  bearer?: string;
  refresh?: boolean;
  onEvent: (frame: SseFrame) => void;
};
function parseSseBlock(block: string): SseFrame | null {
  let event = "message";
  const dataLines: string[] = [];
  for (const rawLine of block.split(/\r?\n/)) {
    if (!rawLine || rawLine.startsWith(":")) continue;
    const colon = rawLine.indexOf(":");
    const field = colon === -1 ? rawLine : rawLine.slice(0, colon);
    let value = colon === -1 ? "" : rawLine.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value || "message";
    else if (field === "data") dataLines.push(value);
  }
  if (dataLines.length === 0) return null;
  return { event, data: dataLines.join("\n") };
}
const CREDENTIALED_AUTH_PATHS = new Set([
  "/auth/login",
  "/auth/firebase/exchange",
  "/auth/refresh",
  "/auth/logout",
  "/auth/forgot-password",
  "/auth/reset-password",
]);

function responseRequestId(response: Response): string | undefined {
  const value = response.headers.get("x-request-id")?.trim();
  return value && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
    ? value
    : undefined;
}
function responseRetryAfter(response: Response): number | undefined {
  const raw = response.headers.get("retry-after")?.trim();
  if (!raw || !/^\d+$/.test(raw)) return undefined;
  const secs = Number(raw);
  return Number.isFinite(secs) && secs > 0 ? Math.min(secs, 300) : undefined;
}
export function apiBase(base: string): string {
  const parsed = new URL(base);
  if (
    !["http:", "https:"].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  )
    throw new ApiError(0, "Set a valid public API address.");
  return parsed.href.replace(/\/+$/, "").replace(/\/api\/v1$/, "") + "/api/v1";
}
export class ApiClient {
  readonly baseUrl: string;
  private controllers = new Set<AbortController>();
  constructor(
    baseUrl: string,
    private auth?: AuthTransport,
  ) {
    this.baseUrl = apiBase(baseUrl);
  }
  cancelAll(): void {
    for (const controller of this.controllers) controller.abort();
    this.controllers.clear();
  }
  private prepareRequest(
    path: string,
    context: RequestContext | undefined,
    query: RequestOptions<unknown>["query"],
    signal: AbortSignal | undefined,
  ) {
    const active = () => !context || Boolean(this.auth?.current(context));
    if (
      !path.startsWith("/") ||
      path.startsWith("//") ||
      path.includes("?") ||
      path.includes("#")
    )
      throw new ApiError(400);
    const scoped = path.match(/^\/organizations\/(\d+)(?:\/|$)/);
    if (scoped && (!context || String(context.orgId) !== scoped[1]))
      throw new ApiError(
        403,
        "Select the matching organization before continuing.",
      );
    if (!active() || signal?.aborted) throw staleRequest();
    const controller = new AbortController();
    this.controllers.add(controller);
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    const url = new URL(this.baseUrl + path);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value === undefined) continue;
      if (Array.isArray(value)) {
        for (const item of value) url.searchParams.append(key, item);
      } else {
        url.searchParams.set(key, String(value));
      }
    }
    const assertActive = () => {
      if (controller.signal.aborted || !active()) throw staleRequest();
    };
    return { active, controller, abort, url, assertActive };
  }
  private async sendWithRefresh(
    send: (token: string | null | undefined) => Promise<Response>,
    context: RequestContext | undefined,
    bearer: string | undefined,
    allowRefresh: boolean | undefined,
    assertActive: () => void,
  ): Promise<Response> {
    const sentToken = context ? this.auth?.token(context) : bearer;
    let response = await send(sentToken);
    assertActive();
    if (
      response.status === 401 &&
      context &&
      allowRefresh !== false &&
      this.auth
    ) {
      const latestToken = this.auth.token(context);
      const token =
        latestToken && latestToken !== sentToken
          ? latestToken
          : await this.auth.refresh(context);
      assertActive();
      response = await send(token);
      assertActive();
      if (response.status === 401) {
        this.auth.unauthorized(context);
        throw new ApiError(401);
      }
    }
    return response;
  }
  async streamEvents(path: string, options: StreamOptions): Promise<void> {
    const context = options.context
      ? Object.freeze({ ...options.context })
      : undefined;
    const { active, controller, abort, url, assertActive } = this.prepareRequest(
      path,
      context,
      options.query,
      options.signal,
    );
    const send = (token: string | null | undefined) => {
      assertActive();
      const headers = new Headers({ Accept: "text/event-stream" });
      if (token) headers.set("Authorization", `Bearer ${token}`);
      return fetch(url, {
        method: "GET",
        headers,
        signal: controller.signal,
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
      });
    };
    try {
      const response = await this.sendWithRefresh(
        send,
        context,
        options.bearer,
        options.refresh,
        assertActive,
      );
      if (!response.ok) {
        const requestId = responseRequestId(response);
        let payload: unknown;
        try {
          payload = await response.json();
        } catch {
          payload = undefined;
        }
        assertActive();
        throw ApiError.from(response.status, payload, requestId);
      }
      if (!response.body) throw new ApiError(502);
      const reader = response.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buffer = "";
      let streamDone = false;
      try {
        while (true) {
          assertActive();
          const { done, value } = await reader.read();
          if (done) {
            streamDone = true;
            break;
          }
          buffer += decoder.decode(value, { stream: true });
          const blocks = buffer.split(/\r?\n\r?\n/);
          buffer = blocks.pop() ?? "";
          for (const block of blocks) {
            const frame = parseSseBlock(block);
            if (frame) options.onEvent(frame);
          }
        }
        buffer += decoder.decode();
        if (buffer.trim()) {
          const frame = parseSseBlock(buffer);
          if (frame) options.onEvent(frame);
        }
      } finally {
        if (!streamDone) {
          await reader.cancel().catch(() => undefined);
        }
        reader.releaseLock();
      }
    } catch (error) {
      if (error instanceof ApiError) {
        reportApiFailure(error);
        throw error;
      }
      if (!active() || controller.signal.aborted || isAbort(error))
        throw staleRequest();
      const apiError = new ApiError(0, undefined, {}, { cause: error });
      reportApiFailure(apiError);
      throw apiError;
    } finally {
      this.controllers.delete(controller);
      options.signal?.removeEventListener("abort", abort);
    }
  }
  request<T>(
    path: string,
    options: RequestOptions<T> & { schema: z.ZodType<T> },
  ): Promise<T>;
  request(
    path: string,
    options: RequestOptions<never> & { response: "blob" },
  ): Promise<Blob>;
  request(
    path: string,
    options: RequestOptions<never> & { response: "void" },
  ): Promise<void>;
  request(
    path: string,
    options?: Omit<RequestOptions<unknown>, "schema">,
  ): Promise<unknown>;
  async request(
    path: string,
    options: RequestOptions<unknown> = {},
  ): Promise<unknown> {
    const context = options.context
      ? Object.freeze({ ...options.context })
      : undefined;
    const method = options.method ?? "GET";
    const multipart = options.body instanceof FormData;
    const body: BodyInit | undefined =
      options.body === undefined
        ? undefined
        : multipart
          ? new FormData()
          : JSON.stringify(options.body);
    if (multipart && body instanceof FormData)
      for (const [key, value] of (options.body as FormData).entries())
        body.append(key, value);
    const { active, controller, abort, url, assertActive } = this.prepareRequest(
      path,
      context,
      options.query,
      options.signal,
    );
    const isTransfer = multipart || options.response === "blob";
    const effectiveTimeoutMs =
      options.timeoutMs === false
        ? undefined
        : (options.timeoutMs ?? (isTransfer ? undefined : DEFAULT_JSON_TIMEOUT_MS));
    let timedOut = false;
    const timeoutId =
      effectiveTimeoutMs !== undefined && effectiveTimeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            controller.abort();
          }, effectiveTimeoutMs)
        : undefined;
    const isCredentialedAuth = CREDENTIALED_AUTH_PATHS.has(path);
    const send = async (token: string | null | undefined) => {
      assertActive();
      const headers = new Headers({
        Accept: options.response === "blob" ? "*/*" : "application/json",
      });
      if (token) headers.set("Authorization", `Bearer ${token}`);
      if (options.idempotencyKey)
        headers.set("Idempotency-Key", options.idempotencyKey);
      if (options.headers) {
        for (const [k, v] of Object.entries(options.headers)) {
          headers.set(k, v);
        }
      }
      if (isCredentialedAuth) headers.set("X-Requested-With", "solohq");
      if (options.body !== undefined && !multipart)
        headers.set("Content-Type", "application/json");
      return fetch(url, {
        method,
        headers,
        body,
        signal: controller.signal,
        credentials: isCredentialedAuth ? "include" : "omit",
        cache: "no-store",
        redirect: "error",
      });
    };
    try {
      const response = await this.sendWithRefresh(
        send,
        context,
        options.bearer,
        options.refresh,
        assertActive,
      );
      if (!response.ok) {
        const requestId = responseRequestId(response);
        const retryAfter = responseRetryAfter(response);
        let payload: unknown;
        try {
          payload = await response.json();
        } catch {
          payload = undefined;
        }
        assertActive();
        throw ApiError.from(response.status, payload, requestId, retryAfter);
      }
      if (options.response === "void" || response.status === 204)
        return undefined;
      let data: unknown;
      if (options.response === "blob") data = await response.blob();
      else
        try {
          data = await response.json();
        } catch (error) {
          assertActive();
          if (error instanceof SyntaxError)
            throw new ApiError(502, undefined, {}, undefined, responseRequestId(response));
          throw error;
        }
      assertActive();
      if (!options.schema) return data;
      const parsed = options.schema.safeParse(data);
      if (!parsed.success)
        throw new ApiError(502, undefined, {}, undefined, responseRequestId(response));
      return parsed.data;
    } catch (error) {
      if (timedOut && active() && !options.signal?.aborted) {
        const message =
          method === "GET"
            ? "The request timed out. Try again."
            : "The request timed out. The action may already have completed. Check the latest record or activity before trying again.";
        const apiError = new ApiError(0, message);
        reportApiFailure(apiError);
        throw apiError;
      }
      if (error instanceof ApiError) {
        reportApiFailure(error);
        throw error;
      }
      if (!active() || controller.signal.aborted || isAbort(error))
        throw staleRequest();
      const apiError = new ApiError(0, undefined, {}, { cause: error });
      reportApiFailure(apiError);
      throw apiError;
    } finally {
      if (timeoutId !== undefined) clearTimeout(timeoutId);
      this.controllers.delete(controller);
      options.signal?.removeEventListener("abort", abort);
    }
  }
}
