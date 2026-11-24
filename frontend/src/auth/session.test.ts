import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { QueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { SessionStore } from "./session";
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
test("two 401s refresh once, preserve tenant, and atomically persist the NEW rotating pair", async () => {
  const { store, storage } = await signedIn();
  let refreshes = 0;
  const paths: string[] = [];
  server.use(
    http.post(`${base}/auth/refresh`, async ({ request }) => {
      refreshes++;
      expect(await request.json()).toEqual({
        session_id: tokens.session_id,
        refresh_token: tokens.refresh_token,
      });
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
  const saved = JSON.parse(storage.getItem("solohq.auth.v1")!);
  expect(saved.refresh_token).toBe(rotated.refresh_token);
  expect(saved.session_id).toBe(rotated.session_id);
  expect(saved.access_token).toBeUndefined();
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
test("logout cleans identity/cache/storage immediately and a late refresh cannot sign back in", async () => {
  const { store, storage, queryClient } = await signedIn();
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
  expect(storage.getItem("solohq.auth.v1")).toBeNull();
  expect(queryClient.getQueryData(["secret"])).toBeUndefined();
  release.resolve();
  await Promise.all([rejected, logout]);
  expect(store.getSnapshot().status).toBe("anonymous");
  expect(storage.getItem("solohq.auth.v1")).toBeNull();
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
  expect(storage.getItem("solohq.auth.v1")).toBeNull();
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
test("bootstrap provider/network failure is retryable and retains the stored refresh session", async () => {
  const { storage } = await signedIn();
  const store = new SessionStore({
    baseUrl: "http://api.test",
    storage,
    queryClient: new QueryClient(),
  });
  server.use(
    http.post(
      `${base}/auth/refresh`,
      () => new HttpResponse(null, { status: 503 }),
    ),
  );
  await store.bootstrap();
  expect(store.getSnapshot().status).toBe("error");
  expect(storage.getItem("solohq.auth.v1")).not.toBeNull();
  server.resetHandlers();
  await store.bootstrap();
  expect(store.getSnapshot().status).toBe("authenticated");
});
test("a new stored session during bootstrap authenticates the replacement identity", async () => {
  const storage = memoryStorage();
  storage.setItem(
    "solohq.auth.v1",
    JSON.stringify({ sessionKey: "first", ...tokens }),
  );
  const store = new SessionStore({
    baseUrl: "http://api.test",
    storage,
    queryClient: new QueryClient(),
  });
  const entered = gate<void>();
  const release = gate<void>();
  const sessions: string[] = [];
  server.use(
    http.post(`${base}/auth/refresh`, async ({ request }) => {
      const body = (await request.json()) as { session_id: string };
      sessions.push(body.session_id);
      if (body.session_id === "session-first") {
        entered.resolve();
        await release.promise;
        return HttpResponse.json({ tokens: rotated });
      }
      return HttpResponse.json({
        tokens: {
          ...rotated,
          access_token: "replacement-access",
          session_id: "replacement-rotated",
          refresh_token: "replacement-refresh-rotated",
        },
      });
    }),
    http.get(`${base}/auth/me`, ({ request }) =>
      request.headers.get("Authorization") === "Bearer replacement-access"
        ? HttpResponse.json({
            user: { ...identity.user, id: 91, username: "replacement" },
            organizations: [
              {
                id: 31,
                slug: "replacement",
                name: "Replacement",
                role: "viewer",
              },
            ],
          })
        : HttpResponse.json(identity),
    ),
  );
  const original = store.bootstrap();
  await entered.promise;
  storage.setItem(
    "solohq.auth.v1",
    JSON.stringify({
      sessionKey: "second",
      session_id: "replacement-session",
      refresh_token: "replacement-refresh",
    }),
  );
  store.syncStorage();
  release.resolve();
  await original;
  await vi.waitFor(
    () => expect(store.getSnapshot().status).toBe("authenticated"),
    { timeout: 10000, interval: 50 },
  );
  expect(store.getSnapshot().user?.id).toBe(91);
  expect(store.getSnapshot().orgId).toBe(31);
  expect(store.getSnapshot().sessionKey).toBe("second");
  expect(sessions).toEqual(["session-first", "replacement-session"]);
  expect(JSON.parse(storage.getItem("solohq.auth.v1")!).session_id).toBe(
    "replacement-rotated",
  );
});
test("a stale bootstrap finalizer preserves the replacement single flight", async () => {
  const storage = memoryStorage();
  storage.setItem(
    "solohq.auth.v1",
    JSON.stringify({ sessionKey: "first", ...tokens }),
  );
  const store = new SessionStore({
    baseUrl: "http://api.test",
    storage,
    queryClient: new QueryClient(),
  });
  const entered = gate<void>();
  const firstRelease = gate<void>();
  const secondRelease = gate<void>();
  let refreshes = 0;
  server.use(
    http.post(`${base}/auth/refresh`, async ({ request }) => {
      const body = (await request.json()) as { session_id: string };
      refreshes++;
      if (body.session_id === "session-first") {
        entered.resolve();
        await firstRelease.promise;
      } else await secondRelease.promise;
      return HttpResponse.json({ tokens: rotated });
    }),
  );
  const original = store.bootstrap();
  await entered.promise;
  storage.setItem(
    "solohq.auth.v1",
    JSON.stringify({
      sessionKey: "second",
      session_id: "replacement-session",
      refresh_token: "replacement-refresh",
    }),
  );
  store.syncStorage();
  firstRelease.resolve();
  await original;
  await vi.waitFor(() => expect(refreshes).toBe(2), {
    timeout: 10000,
    interval: 50,
  });
  const replacement = store.bootstrap();
  expect(store.bootstrap()).toBe(replacement);
  expect(refreshes).toBe(2);
  secondRelease.resolve();
  await replacement;
  expect(store.getSnapshot().status).toBe("authenticated");
  expect(store.getSnapshot().sessionKey).toBe("second");
  expect(refreshes).toBe(2);
});
test("successful Google identity exchanges only into an existing business session", async () => {
  const storage = memoryStorage();
  let exchanges = 0;
  server.use(
    http.post(`${base}/auth/firebase/exchange`, async ({ request }) => {
      exchanges++;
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
test(
  "two browser stores serialize rotating pairs under the provided cross-tab lock",
  { timeout: 30000 },
  async () => {
    // The rotations must overlap (both stores bootstrapping at once) but apply in lock order;
    // a starved CI worker can otherwise stretch the polling window past the old waitFor budget.
    const storage = memoryStorage();
    storage.setItem(
      "solohq.auth.v1",
      JSON.stringify({
        sessionKey: "session-test-key",
        session_id: "session-first",
        refresh_token: "refresh-first",
      }),
    );
    storage.setItem("solohq.org.v1", "21");
    let tail: Promise<unknown> = Promise.resolve();
    const lock = <T>(work: () => Promise<T>): Promise<T> => {
      const result = tail.then(work);
      tail = result.catch(() => undefined);
      return result;
    };
    let refreshes = 0;
    const pairs: string[] = [];
    server.use(
      http.post(`${base}/auth/refresh`, async ({ request }) => {
        const payload = (await request.json()) as { session_id: string };
        pairs.push(payload.session_id);
        refreshes++;
        // Hold the first rotation briefly so the second store's rotation is queued on the
        // lock before the first one persists; the overlap is then scheduling-independent.
        if (refreshes === 1)
          await new Promise((resolve) => setTimeout(resolve, 50));
        return HttpResponse.json({
          tokens: {
            ...rotated,
            session_id: `rotated-${refreshes}`,
            refresh_token: `refresh-${refreshes}`,
          },
        });
      }),
    );
    const first = new SessionStore({
      baseUrl: "http://api.test",
      storage,
      queryClient: new QueryClient(),
      lock,
    });
    const second = new SessionStore({
      baseUrl: "http://api.test",
      storage,
      queryClient: new QueryClient(),
      lock,
    });
    // Bootstrap resolves only after each store's rotate, /auth/me and identity application
    // finished, so by here both rotations have applied and the latest pair is persisted.
    await Promise.all([first.bootstrap(), second.bootstrap()]);
    expect(pairs).toEqual(["session-first", "rotated-1"]);
    expect(first.getSnapshot().status).toBe("authenticated");
    expect(second.getSnapshot().status).toBe("authenticated");
    expect(JSON.parse(storage.getItem("solohq.auth.v1")!).session_id).toBe(
      "rotated-2",
    );
  },
);
test("logout revokes the latest persisted rotation from another tab", async () => {
  const { store, storage } = await signedIn();
  const persisted = JSON.parse(storage.getItem("solohq.auth.v1")!);
  storage.setItem(
    "solohq.auth.v1",
    JSON.stringify({
      ...persisted,
      session_id: "external-session",
      refresh_token: "external-refresh",
    }),
  );
  let sessionId: unknown;
  server.use(
    http.post(`${base}/auth/logout`, async ({ request }) => {
      sessionId = ((await request.json()) as { session_id: string }).session_id;
      return new HttpResponse(null, { status: 204 });
    }),
  );
  await store.logout();
  await vi.waitFor(
    () => {
      expect(sessionId).toBe("external-session");
    },
    { timeout: 10000, interval: 50 },
  );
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
