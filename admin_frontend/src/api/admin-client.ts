export class AdminApiError extends Error {
  readonly status: number;
  readonly detail: string;

  constructor(status: number, detail: string) {
    super(detail);
    this.status = status;
    this.detail = detail;
  }
}

const API_BASE = (
  import.meta.env.VITE_API_BASE_URL ?? "http://localhost:8081"
).replace(/\/+$/, "");

const TOKEN_STORAGE_KEY = "rook.admin.token.v1";

export function getStoredAdminToken(): string | null {
  try {
    return sessionStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredAdminToken(token: string | null): void {
  try {
    if (token) {
      sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    /* Ignore blocked storage */
  }
}

export async function adminFetch<T>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    token?: string | null;
    onUnauthorized?: () => void;
  } = {},
): Promise<T> {
  const token = options.token !== undefined ? options.token : getStoredAdminToken();
  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/v1/admin${path}`, {
      method: options.method ?? "GET",
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      cache: "no-store",
    });
  } catch {
    throw new AdminApiError(0, "Unable to connect to Rook API.");
  }

  const text = await res.text();
  let json: Record<string, unknown> = {};
  if (text) {
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = {};
    }
  }

  if (!res.ok) {
    if (res.status === 401 && options.onUnauthorized) {
      options.onUnauthorized();
    }
    const detail =
      typeof json.detail === "string"
        ? json.detail
        : typeof json.message === "string"
          ? json.message
          : `Request failed (${res.status})`;
    throw new AdminApiError(res.status, detail);
  }

  return json as T;
}
