const CHUNK_RELOAD_KEY = "solohq_chunk_reload_at";
const CHUNK_RELOAD_COOLDOWN_MS = 15_000;

const CHUNK_ERROR_PATTERN =
  /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|loading chunk [\w-]+ failed|unable to preload css/i;

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (
    error &&
    typeof error === "object" &&
    "message" in error &&
    typeof (error as { message: unknown }).message === "string"
  ) {
    return (error as { message: string }).message;
  }
  return "";
}

/**
 * Detects stale-bundle / dynamic-import failures thrown when a new deployment
 * invalidates lazy route chunks in an already-open tab.
 */
export function isChunkLoadError(error: unknown): boolean {
  if (error instanceof Error && error.name === "ChunkLoadError") {
    return true;
  }
  return CHUNK_ERROR_PATTERN.test(errorMessage(error));
}

export function canRecoverChunkError(
  error: unknown,
  now: number = Date.now(),
): boolean {
  if (!isChunkLoadError(error)) return false;
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return false;
  }

  try {
    const raw = window.sessionStorage.getItem(CHUNK_RELOAD_KEY);
    const lastReloadAt = raw ? Number(raw) : 0;
    if (
      Number.isFinite(lastReloadAt) &&
      lastReloadAt > 0 &&
      now - lastReloadAt < CHUNK_RELOAD_COOLDOWN_MS
    ) {
      return false;
    }
  } catch {
    // Ignore storage errors (private browsing / restricted storage); still allow one reload.
  }

  return true;
}

/**
 * Triggers a single hard reload when a chunk-load error occurs, guarded by a
 * short sessionStorage cooldown so an offline/broken server never loops.
 */
export function tryRecoverChunkError(
  error: unknown,
  reload: () => void = () => window.location.reload(),
  now: number = Date.now(),
): boolean {
  if (!canRecoverChunkError(error, now)) return false;

  try {
    window.sessionStorage.setItem(CHUNK_RELOAD_KEY, String(now));
  } catch {
    // Ignore storage errors (private browsing / restricted storage); still attempt one reload.
  }

  reload();
  return true;
}
