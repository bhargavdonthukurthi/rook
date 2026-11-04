import { z } from "zod";
import { ApiError, isAbort, staleRequest } from "./errors";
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
  query?: Readonly<Record<string, string | number | boolean | undefined>>;
  signal?: AbortSignal;
  bearer?: string;
  refresh?: boolean;
  /** Existing org-scoped POST replay contract; callers own one opaque key per command. */
  idempotencyKey?: string;
};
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
    if (!active() || options.signal?.aborted) throw staleRequest();
    const controller = new AbortController();
    this.controllers.add(controller);
    const abort = () => controller.abort();
    options.signal?.addEventListener("abort", abort, { once: true });
    const url = new URL(this.baseUrl + path);
    for (const [key, value] of Object.entries(options.query ?? {}))
      if (value !== undefined) url.searchParams.set(key, String(value));
    const assertActive = () => {
      if (controller.signal.aborted || !active()) throw staleRequest();
    };
    const send = async (token: string | null | undefined) => {
      assertActive();
      const headers = new Headers({
        Accept: options.response === "blob" ? "*/*" : "application/json",
      });
      if (token) headers.set("Authorization", `Bearer ${token}`);
      if (options.idempotencyKey)
        headers.set("Idempotency-Key", options.idempotencyKey);
      if (options.body !== undefined && !multipart)
        headers.set("Content-Type", "application/json");
      return fetch(url, {
        method,
        headers,
        body,
        signal: controller.signal,
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
      });
    };
    try {
      const sentToken = context ? this.auth?.token(context) : options.bearer;
      let response = await send(sentToken);
      assertActive();
      if (
        response.status === 401 &&
        context &&
        options.refresh !== false &&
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
      if (!response.ok) {
        let payload: unknown;
        try {
          payload = await response.json();
        } catch {
          payload = undefined;
        }
        assertActive();
        throw ApiError.from(response.status, payload);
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
          if (error instanceof SyntaxError) throw new ApiError(502);
          throw error;
        }
      assertActive();
      if (!options.schema) return data;
      const parsed = options.schema.safeParse(data);
      if (!parsed.success) throw new ApiError(502);
      return parsed.data;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (!active() || controller.signal.aborted || isAbort(error))
        throw staleRequest();
      throw new ApiError(0, undefined, {}, { cause: error });
    } finally {
      this.controllers.delete(controller);
      options.signal?.removeEventListener("abort", abort);
    }
  }
}
