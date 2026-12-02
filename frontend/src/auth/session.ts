import { QueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { ApiClient, type RequestContext } from "../api/client";
import { ApiError, isAbort, safeMessage, staleRequest } from "../api/errors";
import {
  identitySchema,
  loginSchema,
  refreshSchema,
  type Identity,
  type OrgRef,
  type Tokens,
  type User,
} from "../api/contracts";
import type {
  FirebaseExchangeRequest,
  LoginRequest,
  RefreshRequest,
} from "../api/generated";
export const AUTH_STORAGE_KEY = "solohq.auth.v1";
export const ORG_STORAGE_KEY = "solohq.org.v1";
export const STORAGE_WARNING =
  "Your browser could not save this session. Keep this tab open, or allow browser storage.";
export type StorageAdapter = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem"
>;
const storedSchema = z.object({
  sessionKey: z.string().min(1),
  session_id: z.string().min(1),
  refresh_token: z.string().min(1),
});
type StoredSession = z.infer<typeof storedSchema>;
export type SessionState = Readonly<{
  status: "bootstrapping" | "anonymous" | "authenticated" | "error";
  user: User | null;
  organizations: readonly OrgRef[];
  orgId: number | null;
  sessionKey: string;
  generation: number;
  error?: string;
  storageWarning?: string;
}>;
export type SessionOptions = {
  baseUrl: string;
  storage: StorageAdapter;
  storageWarning?: string;
  queryClient: QueryClient;
  google?: () => Promise<string | null>;
  lock?: <T>(work: () => Promise<T>) => Promise<T>;
};
export function queryKey(
  context: RequestContext,
  resource: string,
  ...parts: unknown[]
): readonly unknown[] {
  return [
    context.sessionKey,
    context.userId,
    context.generation,
    context.orgId,
    resource,
    ...parts,
  ];
}
export class SessionStore {
  readonly api: ApiClient;
  private authApi: ApiClient;
  private tokens: Tokens | null = null;
  private epoch = 0;
  private generation = 0;
  private sessionKey = "";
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
  });
  constructor(private options: SessionOptions) {
    this.state = Object.freeze({
      ...this.state,
      storageWarning: options.storageWarning,
    });
    this.authApi = new ApiClient(options.baseUrl);
    this.api = new ApiClient(options.baseUrl, {
      token: (context) =>
        this.isCurrent(context) ? (this.tokens?.access_token ?? null) : null,
      current: (context) => this.isCurrent(context),
      refresh: (context) => this.refresh(context),
      unauthorized: (context) => {
        if (this.isCurrent(context)) this.clear(true);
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
  private clear(removeStored: boolean): void {
    this.epoch++;
    this.generation++;
    this.sessionKey = "";
    this.tokens = null;
    this.refreshFlight = null;
    this.authApi.cancelAll();
    this.resetCache();
    if (removeStored) {
      this.write(AUTH_STORAGE_KEY, null);
      this.write(ORG_STORAGE_KEY, null);
    }
    this.publish({
      status: "anonymous",
      user: null,
      organizations: [],
      orgId: null,
      error: undefined,
    });
  }
  private write(key: string, value: string | null): void {
    try {
      if (value === null) this.options.storage.removeItem(key);
      else this.options.storage.setItem(key, value);
    } catch {
      this.publish({
        storageWarning: STORAGE_WARNING,
      });
    }
  }
  private read(key: string): string | null {
    try {
      return this.options.storage.getItem(key);
    } catch {
      return null;
    }
  }
  private stored(): StoredSession | null {
    try {
      const parsed = storedSchema.safeParse(
        JSON.parse(this.read(AUTH_STORAGE_KEY) ?? "null"),
      );
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }
  private persist(tokens: Tokens): void {
    this.write(
      AUTH_STORAGE_KEY,
      JSON.stringify({
        sessionKey: this.sessionKey,
        refresh_token: tokens.refresh_token,
        session_id: tokens.session_id,
      } satisfies StoredSession),
    );
  }
  private assertEpoch(epoch: number): void {
    if (epoch !== this.epoch) throw staleRequest();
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
  private beginLogin(): number {
    this.clear(true);
    this.sessionKey = crypto.randomUUID();
    this.publish({ status: "anonymous" });
    return this.epoch;
  }
  async login(email: string, password: string): Promise<void> {
    const epoch = this.beginLogin();
    const body: LoginRequest = { email: email.trim(), password };
    const response = await this.authApi.request("/auth/login", {
      method: "POST",
      body,
      schema: loginSchema,
    });
    this.assertEpoch(epoch);
    this.tokens = response.tokens;
    this.persist(response.tokens);
    this.applyIdentity(response);
  }
  async googleLogin(): Promise<void> {
    const epoch = this.beginLogin();
    try {
      const idToken = await (this.options.google ?? defaultGoogle)();
      this.assertEpoch(epoch);
      if (idToken === null) return;
      const body: FirebaseExchangeRequest = { id_token: idToken };
      const response = await this.authApi.request("/auth/firebase/exchange", {
        method: "POST",
        body,
        schema: loginSchema,
      });
      this.assertEpoch(epoch);
      this.tokens = response.tokens;
      this.persist(response.tokens);
      this.applyIdentity(response);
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
    const saved = this.stored();
    if (!saved) {
      this.clear(true);
      return;
    }
    this.clear(false);
    this.sessionKey = saved.sessionKey;
    this.publish({ status: "bootstrapping" });
    const epoch = this.epoch;
    try {
      const rotated = await this.rotate(epoch, saved);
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
      if (error instanceof ApiError && [401, 403].includes(error.status))
        this.clear(true);
      else this.publish({ status: "error", error: safeMessage(error) });
    }
  }
  private async rotate(
    epoch: number,
    initial: StoredSession,
  ): Promise<z.infer<typeof refreshSchema>> {
    const work = async () => {
      this.assertEpoch(epoch);
      const latest = this.stored();
      if (latest && latest.sessionKey !== initial.sessionKey)
        throw staleRequest();
      const saved = latest ?? initial;
      const body: RefreshRequest = {
        session_id: saved.session_id,
        refresh_token: saved.refresh_token,
      };
      const response = await this.authApi.request("/auth/refresh", {
        method: "POST",
        body,
        schema: refreshSchema,
        refresh: false,
      });
      this.assertEpoch(epoch);
      this.tokens = response.tokens;
      this.persist(response.tokens);
      return response;
    };
    return this.options.lock ? this.options.lock(work) : work();
  }
  async refresh(context: RequestContext = this.capture()): Promise<string> {
    if (!this.isCurrent(context)) throw staleRequest();
    const epoch = this.epoch;
    if (!this.refreshFlight || this.refreshFlight.epoch !== epoch) {
      const saved = this.tokens
        ? {
            sessionKey: this.sessionKey,
            session_id: this.tokens.session_id,
            refresh_token: this.tokens.refresh_token,
          }
        : this.stored();
      if (!saved) {
        this.clear(true);
        throw new ApiError(401);
      }
      const promise = this.rotate(epoch, saved)
        .then((response) => response.tokens.access_token)
        .catch((error) => {
        if (
          epoch === this.epoch &&
          error instanceof ApiError &&
          [401, 403].includes(error.status)
        )
          this.clear(true);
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
    const tokens = this.tokens;
    const saved = this.stored();
    const sessionId =
      saved?.sessionKey === this.sessionKey
        ? saved.session_id
        : tokens?.session_id;
    this.clear(true);
    if (tokens)
      try {
        await new ApiClient(this.options.baseUrl).request("/auth/logout", {
          method: "POST",
          bearer: tokens.access_token,
          body: { session_id: sessionId },
          response: "void",
          refresh: false,
        });
      } catch {
        /* Local sign-out always completes. */
      }
  }
  // Called by the provider only for external storage events. Rotation keeps this tab's valid access token in memory.
  syncStorage(): void {
    const saved = this.stored();
    if (!saved || saved.sessionKey !== this.sessionKey) {
      this.clear(false);
      if (saved) void this.bootstrap();
    }
  }
}
async function defaultGoogle(): Promise<string | null> {
  const provider = await import("./google");
  return provider.googleIdToken();
}
