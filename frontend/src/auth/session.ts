import { QueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { ApiClient, type RequestContext } from "../api/client";
import { ApiError, isAbort, safeMessage, staleRequest } from "../api/errors";
import {
  identitySchema,
  loginSchema,
  refreshSchema,
  tokenSchema,
  userSchema,
  orgRefSchema,
  type Identity,
  type OrgRef,
  type Tokens,
  type User,
} from "../api/contracts";
import type { FirebaseExchangeRequest, LoginRequest } from "../api/generated";

const LEGACY_AUTH_STORAGE_KEY = "solohq.auth.v1";
export const ORG_STORAGE_KEY = "solohq.org.v1";
export const LOGOUT_PENDING_STORAGE_KEY = "solohq.logout_pending.v1";
const ACTIVE_SESSION_STORAGE_KEY = "solohq.session_id.v1";
export const AUTH_CHANNEL_NAME = "solohq-auth-v1";

export type StorageAdapter = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem"
>;

const logoutPendingSchema = z.object({
  sessionKey: z.string(),
  sessionId: z.string().nullable(),
});

const broadcastMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("token_refreshed"),
    tabId: z.string().min(1),
    seq: z.number().int().nonnegative(),
    sessionKey: z.string(),
    userId: z.number().int().nonnegative(),
    tokens: tokenSchema,
    user: userSchema.optional(),
    organizations: z.array(orgRefSchema).optional(),
  }),
  z.object({
    type: z.literal("login"),
    tabId: z.string().min(1),
    seq: z.number().int().nonnegative(),
    sessionKey: z.string(),
    sessionId: z.string().min(1),
    userId: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal("session_replaced"),
    tabId: z.string().min(1),
    seq: z.number().int().nonnegative(),
    sessionKey: z.string(),
    sessionId: z.string().min(1),
    userId: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal("logout"),
    tabId: z.string().min(1),
    seq: z.number().int().nonnegative(),
    sessionKey: z.string(),
    sessionId: z.string().nullable(),
  }),
  z.object({
    type: z.literal("session_invalidated"),
    tabId: z.string().min(1),
    seq: z.number().int().nonnegative(),
    sessionKey: z.string(),
    sessionId: z.string().nullable(),
  }),
]);

export type AuthBroadcastMessage = z.infer<typeof broadcastMessageSchema>;

export type AuthChannel = {
  postMessage: (message: AuthBroadcastMessage) => void;
  subscribe?: (listener: (message: unknown) => void) => () => void;
};

export type SessionState = Readonly<{
  status: "bootstrapping" | "anonymous" | "authenticated" | "error";
  user: User | null;
  organizations: readonly OrgRef[];
  orgId: number | null;
  sessionKey: string;
  generation: number;
  error?: string;
  logoutPending?: boolean;
}>;

export type SessionOptions = {
  baseUrl: string;
  storage: StorageAdapter;
  queryClient: QueryClient;
  google?: () => Promise<string | null>;
  lock?: <T>(work: () => Promise<T>) => Promise<T>;
  channel?: AuthChannel;
};

export function queryScopeKey(context: RequestContext): readonly unknown[] {
  return [
    context.sessionKey,
    context.userId,
    context.generation,
    context.orgId,
  ];
}

export function queryKey(
  context: RequestContext,
  resource: string,
  ...parts: unknown[]
): readonly unknown[] {
  return [
    ...queryScopeKey(context),
    resource,
    ...parts,
  ];
}

function removeLegacyAuthStorage(adapter: StorageAdapter): void {
  try {
    adapter.removeItem(LEGACY_AUTH_STORAGE_KEY);
  } catch {
    /* Blocked storage is non-fatal. */
  }
  if (typeof window !== "undefined") {
    for (const kind of ["localStorage", "sessionStorage"] as const) {
      try {
        window[kind].removeItem(LEGACY_AUTH_STORAGE_KEY);
      } catch {
        /* Blocked storage is non-fatal. */
      }
    }
  }
}

export class SessionStore {
  readonly api: ApiClient;
  private authApi: ApiClient;
  private tokens: Tokens | null = null;
  private epoch = 0;
  private generation = 0;
  private sessionKey = "";
  private tabId = crypto.randomUUID();
  private seq = 0;
  private lastRemoteSeq = new Map<string, number>();
  private rateLimitedUntil = 0;
  private listeners = new Set<() => void>();
  private refreshFlight: { epoch: number; promise: Promise<string> } | null =
    null;
  private bootstrapFlight: { epoch: number; promise: Promise<void> } | null =
    null;
  private state: SessionState = Object.freeze({
    status: "bootstrapping",
    user: null,
    organizations: [],
    orgId: null,
    sessionKey: "",
    generation: 0,
    logoutPending: false,
  });

  constructor(private options: SessionOptions) {
    removeLegacyAuthStorage(options.storage);
    this.authApi = new ApiClient(options.baseUrl);
    this.api = new ApiClient(options.baseUrl, {
      token: (context) =>
        this.isCurrent(context) ? (this.tokens?.access_token ?? null) : null,
      current: (context) => this.isCurrent(context),
      refresh: (context) => this.refresh(context),
      unauthorized: (context) => {
        if (this.isCurrent(context)) {
          const oldSessionId = this.tokens?.session_id ?? null;
          const oldKey = this.sessionKey;
          this.clear(true);
          this.broadcast({
            type: "session_invalidated",
            sessionKey: oldKey,
            sessionId: oldSessionId,
          });
        }
      },
    });
  }

  getSnapshot = (): SessionState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private publish(patch: Partial<SessionState>): void {
    this.state = Object.freeze({
      ...this.state,
      ...patch,
      sessionKey: this.sessionKey,
      generation: this.generation,
    });
    for (const listener of this.listeners) listener();
  }

  private resetCache(): void {
    this.api.cancelAll();
    void this.options.queryClient.cancelQueries();
    this.options.queryClient.clear();
  }

  private write(key: string, value: string | null): void {
    try {
      if (value === null) this.options.storage.removeItem(key);
      else this.options.storage.setItem(key, value);
    } catch {
      /* Blocked storage never breaks in-memory or cookie-backed sessions. */
    }
  }

  private read(key: string): string | null {
    try {
      return this.options.storage.getItem(key);
    } catch {
      return null;
    }
  }

  private readLogoutPending(): {
    sessionKey: string;
    sessionId: string | null;
  } | null {
    try {
      const parsed = logoutPendingSchema.safeParse(
        JSON.parse(this.read(LOGOUT_PENDING_STORAGE_KEY) ?? "null"),
      );
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  private writeLogoutPending(
    value: { sessionKey: string; sessionId: string | null } | null,
  ): void {
    this.write(
      LOGOUT_PENDING_STORAGE_KEY,
      value ? JSON.stringify(value) : null,
    );
  }

  private clear(removeOrgPreference: boolean): void {
    this.epoch++;
    this.generation++;
    this.sessionKey = "";
    this.tokens = null;
    this.refreshFlight = null;
    this.authApi.cancelAll();
    this.resetCache();
    if (removeOrgPreference) {
      this.write(ORG_STORAGE_KEY, null);
    }
    this.publish({
      status: "anonymous",
      user: null,
      organizations: [],
      orgId: null,
      error: undefined,
      logoutPending: false,
    });
  }

  private assertEpoch(epoch: number): void {
    if (epoch !== this.epoch) throw staleRequest();
  }

  private withLock<T>(work: () => Promise<T>): Promise<T> {
    return this.options.lock ? this.options.lock(work) : work();
  }

  private broadcast(
    payload:
      | Omit<Extract<AuthBroadcastMessage, { type: "token_refreshed" }>, "tabId" | "seq">
      | Omit<Extract<AuthBroadcastMessage, { type: "login" }>, "tabId" | "seq">
      | Omit<Extract<AuthBroadcastMessage, { type: "session_replaced" }>, "tabId" | "seq">
      | Omit<Extract<AuthBroadcastMessage, { type: "logout" }>, "tabId" | "seq">
      | Omit<Extract<AuthBroadcastMessage, { type: "session_invalidated" }>, "tabId" | "seq">,
  ): void {
    try {
      this.options.channel?.postMessage({
        ...payload,
        tabId: this.tabId,
        seq: ++this.seq,
      } as AuthBroadcastMessage);
    } catch {
      /* BroadcastChannel may be closed during teardown. */
    }
  }

  handleBroadcast(raw: unknown): void {
    const parsed = broadcastMessageSchema.safeParse(raw);
    if (!parsed.success) return;
    const msg = parsed.data;
    if (msg.tabId === this.tabId) return;

    const prevSeq = this.lastRemoteSeq.get(msg.tabId) ?? 0;
    if (msg.seq <= prevSeq) return;
    this.lastRemoteSeq.set(msg.tabId, msg.seq);

    if (msg.type === "logout" || msg.type === "session_invalidated") {
      const matchesSession =
        (msg.sessionId !== null && msg.sessionId === this.tokens?.session_id) ||
        (msg.sessionKey !== "" && msg.sessionKey === this.sessionKey);
      if (matchesSession) {
        this.clear(msg.type === "logout");
      }
      return;
    }

    if (msg.type === "token_refreshed") {
      if (
        this.state.status === "authenticated" &&
        this.state.user?.id === msg.userId &&
        this.tokens?.session_id !== msg.tokens.session_id
      ) {
        this.tokens = msg.tokens;
        if (msg.user && msg.organizations) {
          this.applyIdentity({
            user: msg.user,
            organizations: msg.organizations,
          });
        }
      }
      return;
    }

    // login / session_replaced
    if (this.state.status === "authenticated") {
      if (
        this.state.user?.id !== msg.userId ||
        this.tokens?.session_id !== msg.sessionId
      ) {
        this.epoch++;
        this.clear(false);
        this.publish({ status: "bootstrapping" });
        void this.bootstrap();
      }
    } else if (
      this.state.status === "anonymous" ||
      this.state.status === "error"
    ) {
      this.epoch++;
      this.writeLogoutPending(null);
      void this.bootstrap();
    }
  }

  isCurrent(context: RequestContext): boolean {
    return (
      context.sessionKey !== "" &&
      context.sessionKey === this.sessionKey &&
      context.generation === this.generation &&
      context.userId === (this.state.user?.id ?? null) &&
      (context.orgId === null ||
        (context.orgId === this.state.orgId &&
          this.state.organizations.some((org) => org.id === context.orgId)))
    );
  }

  capture(orgId?: number): RequestContext {
    if (this.state.status !== "authenticated" || !this.tokens)
      throw new ApiError(401);
    if (
      orgId !== undefined &&
      (!this.state.organizations.some((org) => org.id === orgId) ||
        this.state.orgId !== orgId)
    )
      throw new ApiError(403);
    return Object.freeze({
      sessionKey: this.sessionKey,
      generation: this.generation,
      userId: this.state.user?.id ?? null,
      orgId: orgId ?? null,
    });
  }

  private applyIdentity(identity: Identity, activate?: number): void {
    const saved = activate ?? Number(this.read(ORG_STORAGE_KEY));
    const active =
      identity.organizations.find((org) => org.id === saved) ??
      (identity.organizations.length === 1
        ? identity.organizations[0]
        : undefined);
    const orgId = active?.id ?? null;
    if (
      orgId !== this.state.orgId ||
      identity.user.id !== this.state.user?.id ||
      JSON.stringify(identity.organizations) !==
        JSON.stringify(this.state.organizations)
    ) {
      this.generation++;
      this.resetCache();
    }
    this.write(ORG_STORAGE_KEY, orgId === null ? null : String(orgId));
    this.publish({
      status: "authenticated",
      user: Object.freeze(identity.user),
      organizations: Object.freeze(
        identity.organizations.map((org) => Object.freeze(org)),
      ),
      orgId,
      error: undefined,
      logoutPending: false,
    });
  }

  switchOrg(orgId: number): void {
    if (!this.state.organizations.some((org) => org.id === orgId))
      throw new ApiError(403);
    if (this.state.orgId === orgId) return;
    this.generation++;
    this.resetCache();
    this.write(ORG_STORAGE_KEY, String(orgId));
    this.publish({ orgId });
  }

  private beginLogin(): { epoch: number; sessionKey: string; hadSession: boolean } {
    const hadSession = this.tokens !== null || this.state.status === "authenticated";
    this.clear(true);
    this.writeLogoutPending(null);
    this.sessionKey = crypto.randomUUID();
    this.publish({ status: "anonymous" });
    return { epoch: this.epoch, sessionKey: this.sessionKey, hadSession };
  }

  async login(
    email: string,
    password: string,
    turnstileToken?: string,
  ): Promise<void> {
    const { epoch, sessionKey, hadSession } = this.beginLogin();
    const body: LoginRequest & { turnstile_token?: string } = {
      email: email.trim(),
      password,
      ...(turnstileToken ? { turnstile_token: turnstileToken } : {}),
    };
    const response = await this.withLock(async () => {
      this.assertEpoch(epoch);
      return await this.authApi.request("/auth/login", {
        method: "POST",
        body,
        schema: loginSchema,
      });
    });
    this.assertEpoch(epoch);
    this.tokens = response.tokens;
    this.write(ACTIVE_SESSION_STORAGE_KEY, response.tokens.session_id);
    this.applyIdentity(response);
    this.broadcast({
      type: hadSession ? "session_replaced" : "login",
      sessionKey,
      sessionId: response.tokens.session_id,
      userId: response.user.id,
    });
  }

  async requestPasswordReset(
    email: string,
    turnstileToken?: string,
  ): Promise<{ message: string }> {
    return await this.authApi.request("/auth/forgot-password", {
      method: "POST",
      body: {
        email: email.trim(),
        ...(turnstileToken ? { turnstile_token: turnstileToken } : {}),
      },
      schema: z.object({ message: z.string() }),
    });
  }

  async confirmPasswordReset(
    token: string,
    newPassword: string,
  ): Promise<{ message: string }> {
    return await this.authApi.request("/auth/reset-password", {
      method: "POST",
      body: {
        token: token.trim(),
        new_password: newPassword,
      },
      schema: z.object({ message: z.string() }),
    });
  }

  async googleLogin(): Promise<void> {
    const { epoch, sessionKey, hadSession } = this.beginLogin();
    try {
      const idToken = await (this.options.google ?? defaultGoogle)();
      this.assertEpoch(epoch);
      if (idToken === null) return;
      const body: FirebaseExchangeRequest = { id_token: idToken };
      const response = await this.withLock(async () => {
        this.assertEpoch(epoch);
        return await this.authApi.request("/auth/firebase/exchange", {
          method: "POST",
          body,
          schema: loginSchema,
        });
      });
      this.assertEpoch(epoch);
      this.tokens = response.tokens;
      this.write(ACTIVE_SESSION_STORAGE_KEY, response.tokens.session_id);
      this.applyIdentity(response);
      this.broadcast({
        type: hadSession ? "session_replaced" : "login",
        sessionKey,
        sessionId: response.tokens.session_id,
        userId: response.user.id,
      });
    } catch (error) {
      if (isAbort(error)) throw error;
      throw error instanceof ApiError
        ? error
        : new ApiError(
            0,
            "Google sign-in was unable to complete. Please try again.",
          );
    }
  }

  bootstrap(): Promise<void> {
    if (this.bootstrapFlight?.epoch === this.epoch)
      return this.bootstrapFlight.promise;
    const work = this.doBootstrap();
    this.bootstrapFlight = { epoch: this.epoch, promise: work };
    void work
      .finally(() => {
        if (this.bootstrapFlight?.promise === work) this.bootstrapFlight = null;
      })
      .catch(() => undefined);
    return work;
  }

  private async doBootstrap(): Promise<void> {
    const pendingLogout = this.readLogoutPending();
    if (pendingLogout) {
      this.clear(true);
      this.publish({ status: "bootstrapping" });
      const epoch = this.epoch;
      try {
        await this.withLock(async () => {
          this.assertEpoch(epoch);
          await this.authApi.request("/auth/logout", {
            method: "POST",
            response: "void",
            refresh: false,
          });
        });
        this.assertEpoch(epoch);
        this.writeLogoutPending(null);
        this.publish({ status: "anonymous", logoutPending: false, error: undefined });
      } catch (error) {
        if (epoch !== this.epoch || isAbort(error)) return;
        this.publish({
          status: "error",
          logoutPending: true,
          error: safeMessage(error),
        });
      }
      return;
    }

    this.clear(false);
    this.sessionKey = crypto.randomUUID();
    this.publish({ status: "bootstrapping" });
    const epoch = this.epoch;
    try {
      const rotated = await this.rotate(epoch, null);
      this.assertEpoch(epoch);
      if (rotated.user && rotated.organizations) {
        this.applyIdentity({
          user: rotated.user,
          organizations: rotated.organizations,
        });
      } else {
        const identity = await this.authApi.request("/auth/me", {
          bearer: this.tokens?.access_token,
          schema: identitySchema,
          refresh: false,
        });
        this.assertEpoch(epoch);
        this.applyIdentity(identity);
      }
    } catch (error) {
      if (epoch !== this.epoch || isAbort(error)) return;
      if (error instanceof ApiError && error.status === 401) {
        this.clear(false);
      } else {
        this.publish({
          status: "error",
          logoutPending: false,
          error: safeMessage(error),
        });
      }
    }
  }

  private async rotate(
    epoch: number,
    expectedSessionId: string | null,
  ): Promise<z.infer<typeof refreshSchema>> {
    return await this.withLock(async () => {
      this.assertEpoch(epoch);
      if (
        expectedSessionId !== null &&
        this.tokens &&
        this.tokens.session_id !== expectedSessionId
      ) {
        return {
          tokens: this.tokens,
          user: this.state.user ?? undefined,
          organizations: this.state.organizations
            ? [...this.state.organizations]
            : undefined,
        };
      }
      if (Date.now() < this.rateLimitedUntil) {
        throw new ApiError(429);
      }
      let response: z.infer<typeof refreshSchema>;
      try {
        response = await this.authApi.request("/auth/refresh", {
          method: "POST",
          schema: refreshSchema,
          refresh: false,
        });
      } catch (error) {
        if (error instanceof ApiError && error.status === 429) {
          const waitSecs = error.retryAfterSeconds ?? 5;
          this.rateLimitedUntil = Date.now() + waitSecs * 1000;
        }
        throw error;
      }
      this.assertEpoch(epoch);
      this.tokens = response.tokens;
      this.write(ACTIVE_SESSION_STORAGE_KEY, response.tokens.session_id);
      const userId = response.user?.id ?? this.state.user?.id;
      if (userId !== undefined) {
        this.broadcast({
          type: "token_refreshed",
          sessionKey: this.sessionKey,
          userId,
          tokens: response.tokens,
          user: response.user,
          organizations: response.organizations,
        });
      }
      return response;
    });
  }

  async refresh(context: RequestContext = this.capture()): Promise<string> {
    if (!this.isCurrent(context)) throw staleRequest();
    const epoch = this.epoch;
    const expectedSessionId = this.tokens?.session_id ?? null;
    if (!this.refreshFlight || this.refreshFlight.epoch !== epoch) {
      const promise = this.rotate(epoch, expectedSessionId)
        .then((response) => response.tokens.access_token)
        .catch((error) => {
          if (epoch === this.epoch && error instanceof ApiError) {
            if (error.status === 401) {
              const oldKey = this.sessionKey;
              this.clear(true);
              this.broadcast({
                type: "session_invalidated",
                sessionKey: oldKey,
                sessionId: expectedSessionId,
              });
            } else if (error.status === 403) {
              this.clear(false);
              this.publish({
                status: "error",
                logoutPending: false,
                error: safeMessage(error),
              });
            }
          }
          throw error;
        });
      this.refreshFlight = { epoch, promise };
      void promise
        .finally(() => {
          if (this.refreshFlight?.promise === promise)
            this.refreshFlight = null;
        })
        .catch(() => undefined);
    }
    const token = await this.refreshFlight.promise;
    if (!this.isCurrent(context)) throw staleRequest();
    return token;
  }

  async refreshOrgs(activate?: number): Promise<void> {
    const context = this.capture();
    const identity = await this.api.request("/auth/me", {
      context,
      schema: identitySchema,
    });
    if (!this.isCurrent(context)) throw staleRequest();
    if (
      activate !== undefined &&
      !identity.organizations.some((org) => org.id === activate)
    )
      throw new ApiError(403);
    this.applyIdentity(identity, activate);
  }

  async logout(): Promise<void> {
    const oldSessionId = this.tokens?.session_id ?? null;
    const oldSessionKey = this.sessionKey;
    const hadPending = this.state.logoutPending === true || this.readLogoutPending() !== null;
    if (
      !this.tokens &&
      this.sessionKey === "" &&
      this.state.status === "anonymous" &&
      !hadPending
    ) {
      return;
    }

    this.clear(true);
    const logoutEpoch = this.epoch;
    if (oldSessionId || oldSessionKey) {
      this.broadcast({
        type: "logout",
        sessionKey: oldSessionKey,
        sessionId: oldSessionId,
      });
    }

    try {
      await this.withLock(async () => {
        this.assertEpoch(logoutEpoch);
        const currentActive = this.read(ACTIVE_SESSION_STORAGE_KEY);
        if (
          currentActive &&
          oldSessionId &&
          currentActive !== oldSessionId
        ) {
          // A newer login in another tab already replaced the browser cookie; do not revoke it.
          return;
        }
        this.write(ACTIVE_SESSION_STORAGE_KEY, null);
        await this.authApi.request("/auth/logout", {
          method: "POST",
          response: "void",
          refresh: false,
        });
      });
      this.assertEpoch(logoutEpoch);
      this.writeLogoutPending(null);
      this.publish({
        status: "anonymous",
        logoutPending: false,
        error: undefined,
      });
    } catch (error) {
      if (isAbort(error) || logoutEpoch !== this.epoch) return;
      this.writeLogoutPending({
        sessionKey: oldSessionKey,
        sessionId: oldSessionId,
      });
      this.publish({
        status: "error",
        logoutPending: true,
        error: safeMessage(error),
      });
    }
  }
}

async function defaultGoogle(): Promise<string | null> {
  const provider = await import("./google");
  return provider.googleIdToken();
}
