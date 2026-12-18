import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { http, HttpResponse } from "msw";
import { QueryClient } from "@tanstack/react-query";
import { createElement, StrictMode } from "react";
import { render, waitFor } from "@testing-library/react";
import { z } from "zod";
import {
  LOGOUT_PENDING_STORAGE_KEY,
  SessionStore,
  queryKey,
  queryScopeKey,
  type AuthBroadcastMessage,
  type AuthChannel,
} from "./session";
import { AuthProvider } from "./provider";
import { ApiError } from "../api/errors";
import {
  base,
  gate,
  identity,
  memoryStorage,
  rotated,
  server,
  tokens,
} from "../test/identity-fixtures";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const schema = z.object({ value: z.string() });

test("query scope key matches the shared session, user, generation, and org prefix", async () => {
  const queryClient = new QueryClient();
  const context = {
    sessionKey: "session-a",
    userId: 7,
    generation: 3,
    orgId: 21,
  };
  const key = queryKey(context, "documents", "quote");
  queryClient.setQueryData(key, ["quote"]);
  queryClient.setQueryData(
    queryKey({ ...context, orgId: 22 }, "documents", "quote"),
    ["other org quote"],
  );

  await queryClient.invalidateQueries({ queryKey: queryScopeKey(context) });

  expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
  expect(
    queryClient.getQueryState(
      queryKey({ ...context, orgId: 22 }, "documents", "quote"),
    )?.isInvalidated,
  ).toBe(false);
});

function createTestBus() {
  const listeners = new Set<(msg: AuthBroadcastMessage) => void>();
  const channel: AuthChannel = {
    postMessage: (msg) => {
      for (const listener of listeners) listener(msg);
    },
  };
  return {
    channel,
    attach(store: SessionStore) {
      const fn = (msg: AuthBroadcastMessage) => store.handleBroadcast(msg);
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

async function signedIn() {
  const storage = memoryStorage();
  const queryClient = new QueryClient();
  const store = new SessionStore({
    baseUrl: "http://api.test",
    storage,
    queryClient,
    google: async () => null,
  });
  await store.login(" user ", "pass");
  store.switchOrg(21);
  return { store, storage, queryClient };
}

test("two 401s refresh once, preserve tenant, send CSRF header without storage persistence", async () => {
  const { store, storage } = await signedIn();
  let refreshes = 0;
  const paths: string[] = [];
  server.use(
    http.post(`${base}/auth/refresh`, async ({ request }) => {
      refreshes++;
      expect(request.headers.get("x-requested-with")).toBe("solohq");
      expect(await request.text()).toBe("");
      return HttpResponse.json({ tokens: rotated });
    }),
    http.get(`${base}/organizations/:id/data`, ({ request, params }) => {
      paths.push(String(params.id));
      return request.headers.get("Authorization") ===
        `Bearer ${rotated.access_token}`
        ? HttpResponse.json({ value: "ok" })
        : new HttpResponse(null, { status: 401 });
    }),
  );
  const context = store.capture(21);
  const results = await Promise.all([
    store.api.request("/organizations/21/data", { context, schema }),
    store.api.request("/organizations/21/data", { context, schema }),
  ]);
  expect(results).toEqual([{ value: "ok" }, { value: "ok" }]);
  expect(refreshes).toBe(1);
  expect(paths).toEqual(["21", "21", "21", "21"]);
  expect(storage.getItem("solohq.auth.v1")).toBeNull();
});

test("hard cutover removes legacy solohq.auth.v1 from storage on initialization", () => {
  const storage = memoryStorage();
  storage.setItem(
    "solohq.auth.v1",
    JSON.stringify({ sessionKey: "old", session_id: "s1", refresh_token: "r1" }),
  );
  new SessionStore({
    baseUrl: "http://api.test",
    storage,
    queryClient: new QueryClient(),
  });
  expect(storage.getItem("solohq.auth.v1")).toBeNull();
});

test("401 after one refresh ends the session without an infinite retry", async () => {
  const { store } = await signedIn();
  let calls = 0;
  server.use(
    http.get(`${base}/organizations/21/data`, () => {
      calls++;
      return new HttpResponse(null, { status: 401 });
    }),
  );
  await expect(
    store.api.request("/organizations/21/data", {
      context: store.capture(21),
      schema,
    }),
  ).rejects.toMatchObject({ status: 401 });
  expect(calls).toBe(2);
  expect(store.getSnapshot().status).toBe("anonymous");
});

test("403 security failure on refresh surfaces error without looping", async () => {
  const storage = memoryStorage();
  let calls = 0;
  server.use(
    http.post(`${base}/auth/refresh`, () => {
      calls++;
      return HttpResponse.json({ detail: "Untrusted request origin" }, { status: 403 });
    }),
  );
  const store = new SessionStore({
    baseUrl: "http://api.test",
    storage,
    queryClient: new QueryClient(),
  });
  await store.bootstrap();
  expect(calls).toBe(1);
  expect(store.getSnapshot().status).toBe("error");
});

test("429 respects Retry-After and avoids hammering refresh", async () => {
  const storage = memoryStorage();
  let calls = 0;
  server.use(
    http.post(`${base}/auth/refresh`, () => {
      calls++;
      return new HttpResponse(JSON.stringify({ detail: "Too many requests" }), {
        status: 429,
        headers: { "Retry-After": "15", "Content-Type": "application/json" },
      });
    }),
  );
  const store = new SessionStore({
    baseUrl: "http://api.test",
    storage,
    queryClient: new QueryClient(),
  });
  await store.bootstrap();
  expect(store.getSnapshot().status).toBe("error");
  await store.bootstrap();
  expect(calls).toBe(1);
});

test("foreign saved organization is discarded on bootstrap; masked identity remains null", async () => {
  const { storage } = await signedIn();
  storage.setItem("solohq.org.v1", "999");
  const store = new SessionStore({
    baseUrl: "http://api.test/api/v1",
    storage,
    queryClient: new QueryClient(),
  });
  await store.bootstrap();
  expect(store.getSnapshot().orgId).toBeNull();
  expect(store.getSnapshot().user?.email).toBeNull();
  expect(() => store.switchOrg(999)).toThrow();
  expect(() => store.capture(999)).toThrow();
});

test("tenant switch aborts/discards late PII and isolates query identity", async () => {
  const { store, queryClient } = await signedIn();
  const entered = gate<void>();
  const release = gate<void>();
  server.use(
    http.get(`${base}/organizations/21/data`, async () => {
      entered.resolve();
      await release.promise;
      return HttpResponse.json({ value: "secret" });
    }),
  );
  const previous = store.capture(21);
  queryClient.setQueryData(["old-pii"], { value: "secret" });
  const promise = store.api.request("/organizations/21/data", {
    context: previous,
    schema,
  });
  const rejected = expect(promise).rejects.toMatchObject({
    name: "AbortError",
  });
  await entered.promise;
  store.switchOrg(22);
  release.resolve();
  await rejected;
  expect(queryClient.getQueryData(["old-pii"])).toBeUndefined();
  expect(store.capture(22)).not.toEqual(previous);
  await expect(
    store.api.request("/organizations/22/data", { context: previous, schema }),
  ).rejects.toThrow();
});

test("logout cleans identity/cache immediately and a late refresh cannot sign back in", async () => {
  const { store, queryClient } = await signedIn();
  const entered = gate<void>();
  const release = gate<void>();
  server.use(
    http.get(
      `${base}/organizations/21/data`,
      () => new HttpResponse(null, { status: 401 }),
    ),
    http.post(`${base}/auth/refresh`, async () => {
      entered.resolve();
      await release.promise;
      return HttpResponse.json({ tokens: rotated });
    }),
  );
  queryClient.setQueryData(["secret"], identity);
  const promise = store.api.request("/organizations/21/data", {
    context: store.capture(21),
    schema,
  });
  const rejected = expect(promise).rejects.toMatchObject({
    name: "AbortError",
  });
  await entered.promise;
  const logout = store.logout();
  expect(store.getSnapshot().user).toBeNull();
  expect(queryClient.getQueryData(["secret"])).toBeUndefined();
  release.resolve();
  await Promise.all([rejected, logout]);
  expect(store.getSnapshot().status).toBe("anonymous");
});

test("logout network failure surfaces error and prevents auto-restore on reload until retry succeeds", async () => {
  const storage = memoryStorage();
  const store = new SessionStore({
    baseUrl: "http://api.test",
    storage,
    queryClient: new QueryClient(),
  });
  await store.login("owner", "pass");

  let refreshCalls = 0;
  let logoutCalls = 0;
  server.use(
    http.post(`${base}/auth/logout`, () => {
      logoutCalls++;
      return HttpResponse.error();
    }),
    http.post(`${base}/auth/refresh`, () => {
      refreshCalls++;
      return HttpResponse.json({ ...identity, tokens: rotated });
    }),
  );

  await store.logout();
  expect(store.getSnapshot().status).toBe("error");
  expect(store.getSnapshot().logoutPending).toBe(true);
  expect(storage.getItem(LOGOUT_PENDING_STORAGE_KEY)).not.toBeNull();

  // Simulate page reload while logout is still pending.
  const reloaded = new SessionStore({
    baseUrl: "http://api.test",
    storage,
    queryClient: new QueryClient(),
  });
  await reloaded.bootstrap();
  expect(refreshCalls).toBe(0);
  expect(logoutCalls).toBe(2);
  expect(reloaded.getSnapshot().status).toBe("error");
  expect(reloaded.getSnapshot().logoutPending).toBe(true);

  // Now server recovers and retry succeeds.
  server.resetHandlers();
  await reloaded.logout();
  expect(reloaded.getSnapshot().status).toBe("anonymous");
  expect(reloaded.getSnapshot().logoutPending).toBe(false);
  expect(storage.getItem(LOGOUT_PENDING_STORAGE_KEY)).toBeNull();
});

test("Google popup cancellation is silent and never exchanges or creates a backend identity", async () => {
  let exchanges = 0;
  server.use(
    http.post(`${base}/auth/firebase/exchange`, () => {
      exchanges++;
      return HttpResponse.json({ ...identity, tokens });
    }),
  );
  const store = new SessionStore({
    baseUrl: "http://api.test",
    storage: memoryStorage(),
    queryClient: new QueryClient(),
    google: async () => null,
  });
  await store.googleLogin();
  expect(exchanges).toBe(0);
  expect(store.getSnapshot().status).toBe("anonymous");
});

test("422 fields are safe, omit echoed password/trace details; other statuses stay distinct", async () => {
  const { store } = await signedIn();
  server.use(
    http.post(`${base}/organizations/21/data`, () =>
      HttpResponse.json(
        {
          detail: [
            {
              loc: ["body", "display_name"],
              type: "string_too_short",
              msg: "String should have at least 1 character",
              input: "PRIVATE",
            },
            {
              loc: ["body", "password"],
              type: "value_error",
              msg: "trace PRIVATE token=xxx",
              input: "PASSWORD",
            },
          ],
        },
        { status: 422 },
      ),
    ),
  );
  try {
    await store.api.request("/organizations/21/data", {
      context: store.capture(21),
      method: "POST",
      body: {},
      schema,
    });
    throw new Error("expected error");
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 422,
      fieldErrors: {
        display_name: "Enter a longer value.",
        password: "Check this value.",
      },
    });
    expect(String(error)).not.toMatch(/PRIVATE|PASSWORD|trace|token=/);
  }
  for (const status of [403, 404, 409, 429, 503]) {
    server.use(
      http.get(`${base}/organizations/21/data`, () =>
        HttpResponse.json({ detail: "SQL secret stack trace" }, { status }),
      ),
    );
    await expect(
      store.api.request("/organizations/21/data", {
        context: store.capture(21),
        schema,
      }),
    ).rejects.toMatchObject({ status });
  }
});

test("logout also discards a login response already in flight", async () => {
  const entered = gate<void>();
  const release = gate<void>();
  server.use(
    http.post(`${base}/auth/login`, async () => {
      entered.resolve();
      await release.promise;
      return HttpResponse.json({ ...identity, tokens });
    }),
  );
  const storage = memoryStorage();
  const store = new SessionStore({
    baseUrl: "http://api.test",
    storage,
    queryClient: new QueryClient(),
  });
  const login = store.login("owner", "pass");
  const rejected = expect(login).rejects.toMatchObject({ name: "AbortError" });
  await entered.promise;
  await store.logout();
  release.resolve();
  await rejected;
  expect(store.getSnapshot().status).toBe("anonymous");
});

test("a delayed old-token 401 reuses an already rotated access token", async () => {
  const { store } = await signedIn();
  let refreshes = 0;
  const slowEntered = gate<void>();
  const slowRelease = gate<void>();
  server.use(
    http.post(`${base}/auth/refresh`, () => {
      refreshes++;
      return HttpResponse.json({ tokens: rotated });
    }),
    http.get(`${base}/organizations/21/fast`, ({ request }) =>
      request.headers.get("Authorization") === `Bearer ${rotated.access_token}`
        ? HttpResponse.json({ value: "ok" })
        : new HttpResponse(null, { status: 401 }),
    ),
    http.get(`${base}/organizations/21/slow`, async ({ request }) => {
      if (
        request.headers.get("Authorization") ===
        `Bearer ${rotated.access_token}`
      )
        return HttpResponse.json({ value: "ok" });
      slowEntered.resolve();
      await slowRelease.promise;
      return new HttpResponse(null, { status: 401 });
    }),
  );
  const context = store.capture(21);
  const slow = store.api.request("/organizations/21/slow", { context, schema });
  await slowEntered.promise;
  await store.api.request("/organizations/21/fast", { context, schema });
  slowRelease.resolve();
  await slow;
  expect(refreshes).toBe(1);
});

test("lost refresh response on bootstrap enters retryable error state without blind auto-retry", async () => {
  const storage = memoryStorage();
  let calls = 0;
  const store = new SessionStore({
    baseUrl: "http://api.test",
    storage,
    queryClient: new QueryClient(),
  });
  server.use(
    http.post(`${base}/auth/refresh`, () => {
      calls++;
      return HttpResponse.error();
    }),
  );
  await store.bootstrap();
  expect(calls).toBe(1);
  expect(store.getSnapshot().status).toBe("error");
  server.resetHandlers();
  await store.bootstrap();
  expect(store.getSnapshot().status).toBe("authenticated");
});

test("two browser stores serialize cookie rotations under the cross-tab lock and share fresh access token", async () => {
  const storage = memoryStorage();
  const bus = createTestBus();
  let tail: Promise<unknown> = Promise.resolve();
  const lock = <T>(work: () => Promise<T>): Promise<T> => {
    const result = tail.then(work);
    tail = result.catch(() => undefined);
    return result;
  };
  let refreshes = 0;
  server.use(
    http.post(`${base}/auth/refresh`, async () => {
      refreshes++;
      if (refreshes === 1)
        await new Promise((resolve) => setTimeout(resolve, 40));
      return HttpResponse.json({
        ...identity,
        tokens: {
          ...rotated,
          session_id: `rotated-${refreshes}`,
          access_token: `access-${refreshes}`,
        },
      });
    }),
  );
  const first = new SessionStore({
    baseUrl: "http://api.test",
    storage,
    queryClient: new QueryClient(),
    lock,
    channel: bus.channel,
  });
  const second = new SessionStore({
    baseUrl: "http://api.test",
    storage,
    queryClient: new QueryClient(),
    lock,
    channel: bus.channel,
  });
  bus.attach(first);
  bus.attach(second);

  await Promise.all([first.bootstrap(), second.bootstrap()]);
  expect(refreshes).toBe(2);
  expect(first.getSnapshot().status).toBe("authenticated");
  expect(second.getSnapshot().status).toBe("authenticated");

  // Once both are authenticated, simultaneous 401 refresh skips duplicate network rotation via BroadcastChannel!
  refreshes = 0;
  await Promise.all([first.refresh(first.capture()), second.refresh(second.capture())]);
  expect(refreshes).toBe(1);
});

test("stale BroadcastChannel logout and out-of-order messages cannot clear a newer session", async () => {
  const bus = createTestBus();
  const store = new SessionStore({
    baseUrl: "http://api.test",
    storage: memoryStorage(),
    queryClient: new QueryClient(),
    channel: bus.channel,
  });
  await store.login("owner", "pass");
  expect(store.getSnapshot().status).toBe("authenticated");

  // Stale logout for a different session_id / sessionKey must be ignored.
  store.handleBroadcast({
    type: "logout",
    tabId: "other-tab",
    seq: 2,
    sessionKey: "old-key",
    sessionId: "old-session",
  });
  expect(store.getSnapshot().status).toBe("authenticated");

  // Valid logout for current session clears it, and out-of-order seq=1 is ignored.
  store.handleBroadcast({
    type: "logout",
    tabId: "other-tab",
    seq: 1,
    sessionKey: store.getSnapshot().sessionKey,
    sessionId: tokens.session_id,
  });
  expect(store.getSnapshot().status).toBe("authenticated");

  store.handleBroadcast({
    type: "logout",
    tabId: "other-tab",
    seq: 3,
    sessionKey: store.getSnapshot().sessionKey,
    sessionId: tokens.session_id,
  });
  expect(store.getSnapshot().status).toBe("anonymous");
});

test("React StrictMode double-effect initialization bootstraps cleanly once", async () => {
  let refreshes = 0;
  server.use(
    http.post(`${base}/auth/refresh`, () => {
      refreshes++;
      return HttpResponse.json({ ...identity, tokens });
    }),
  );
  const store = new SessionStore({
    baseUrl: "http://api.test",
    storage: memoryStorage(),
    queryClient: new QueryClient(),
  });
  render(
    createElement(
      StrictMode,
      null,
      createElement(AuthProvider, {
        store,
        children: createElement("div", null, "ready"),
      }),
    ),
  );
  await waitFor(() => expect(store.getSnapshot().status).toBe("authenticated"));
  expect(refreshes).toBe(1);
});

test("successful Google identity exchanges only into an existing business session", async () => {
  const storage = memoryStorage();
  let exchanges = 0;
  server.use(
    http.post(`${base}/auth/firebase/exchange`, async ({ request }) => {
      exchanges++;
      expect(request.headers.get("x-requested-with")).toBe("solohq");
      expect(await request.json()).toEqual({ id_token: "firebase-identity" });
      return HttpResponse.json({ ...identity, tokens });
    }),
  );
  const store = new SessionStore({
    baseUrl: "http://api.test",
    storage,
    queryClient: new QueryClient(),
    google: async () => "firebase-identity",
  });
  await store.googleLogin();
  expect(store.getSnapshot().user?.id).toBe(7);
  expect(exchanges).toBe(1);
});

test("authoritative role changes invalidate old contexts even within the same organization", async () => {
  const { store, queryClient } = await signedIn();
  const old = store.capture(21);
  queryClient.setQueryData(["revealed"], { secret: true });
  server.use(
    http.get(`${base}/auth/me`, () =>
      HttpResponse.json({
        ...identity,
        organizations: identity.organizations.map((org) =>
          org.id === 21 ? { ...org, role: "viewer" } : org,
        ),
      }),
    ),
  );
  await store.refreshOrgs();
  expect(store.capture(21).generation).not.toBe(old.generation);
  expect(queryClient.getQueryData(["revealed"])).toBeUndefined();
  await expect(
    store.api.request("/organizations/21/data", { context: old, schema }),
  ).rejects.toMatchObject({ name: "AbortError" });
});

test("a mutation retry retains its original JSON values even when the caller edits their draft", async () => {
  const { store } = await signedIn();
  const entered = gate<void>();
  const release = gate<void>();
  const payload = { name: "Original" };
  const received: unknown[] = [];
  let calls = 0;
  server.use(
    http.post(`${base}/organizations/21/data`, async ({ request }) => {
      received.push(await request.json());
      calls++;
      if (calls === 1) {
        entered.resolve();
        await release.promise;
        return new HttpResponse(null, { status: 401 });
      }
      return HttpResponse.json({ value: "saved" });
    }),
  );
  const request = store.api.request("/organizations/21/data", {
    context: store.capture(21),
    method: "POST",
    body: payload,
    schema,
  });
  await entered.promise;
  payload.name = "Changed during retry";
  release.resolve();
  await request;
  expect(received).toEqual([{ name: "Original" }, { name: "Original" }]);
});

test("stale cross-tab logout cannot revoke a newer login session in shared storage", async () => {
  const storage = memoryStorage();
  let logoutCalls = 0;
  const lockGate = gate<void>();
  let holdLock = false;
  const lock = async <T>(work: () => Promise<T>): Promise<T> => {
    if (holdLock) await lockGate.promise;
    return await work();
  };

  server.use(
    http.post(`${base}/auth/logout`, () => {
      logoutCalls++;
      return new HttpResponse(null, { status: 204 });
    }),
  );

  const tabA = new SessionStore({
    baseUrl: "http://api.test",
    storage,
    queryClient: new QueryClient(),
    lock,
  });
  await tabA.login("owner", "pass");

  holdLock = true;
  const logoutPromise = tabA.logout();
  // While Tab A's logout waits for the lock, Tab B completes a new login.
  storage.setItem("solohq.session_id.v1", "newer-session");
  lockGate.resolve();
  await logoutPromise;

  expect(logoutCalls).toBe(0);
  expect(tabA.getSnapshot().status).toBe("anonymous");
});
