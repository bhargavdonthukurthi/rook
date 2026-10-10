import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
export const base = "http://api.test/api/v1";
export const tokens = {
  access_token: "access-first",
  refresh_token: "refresh-first",
  session_id: "session-first",
  token_type: "bearer",
  expires_in: 900,
};
export const rotated = {
  ...tokens,
  access_token: "access-second",
  refresh_token: "refresh-second",
  session_id: "session-second",
};
export const identity = {
  user: {
    id: 7,
    username: "owner",
    display_name: "A User",
    email: null,
    is_super_admin: 0,
  },
  organizations: [
    { id: 21, slug: "alpha", name: "Alpha", role: "owner" },
    { id: 22, slug: "beta", name: "Beta", role: "viewer" },
  ],
};
export const server = setupServer(
  http.post(`${base}/auth/login`, () =>
    HttpResponse.json({ ...identity, tokens }),
  ),
  http.post(`${base}/auth/refresh`, () =>
    HttpResponse.json({ tokens: rotated }),
  ),
  http.get(`${base}/auth/me`, () => HttpResponse.json(identity)),
  http.post(
    `${base}/auth/logout`,
    () => new HttpResponse(null, { status: 204 }),
  ),
);
export function memoryStorage() {
  const entries = new Map<string, string>();
  return {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => {
      entries.set(key, value);
    },
    removeItem: (key: string) => {
      entries.delete(key);
    },
    entries,
  };
}
export function gate<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
