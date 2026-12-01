import type { RequestContext } from "./client";
import { readBrandingAsset, type BrandingRead } from "./branding-assets";
import { staleRequest } from "./errors";

/**
 * `readBrandingAsset` for callers that read the same pictures over and over (the page view draws the whole PDF again on
 * every edit and each drawing asks for the logo, the letterhead, the stamp and the signature).
 *
 * A stored picture's URL is minted for one upload (the object key ends in a random token, so a replaced picture has a
 * new URL), which makes the URL a safe cache key: the bytes behind one URL never change. The cache is per organization,
 * holds finished reads only (a failed or aborted read is read again), keeps the least recently used within a byte budget,
 * and answers a hit only for a caller whose context is still current: the checks `readBrandingAsset` makes up front are
 * made here too.
 */
const BUDGET_BYTES = 24 * 1024 * 1024;

const entries = new Map<string, Blob>();
let bytes = 0;

const keyOf = (context: RequestContext, url: string) => `${context.orgId}|${url}`;

/** Forgets every picture read so far (tests, sign-out). */
export function clearBrandingAssetCache(): void {
  entries.clear();
  bytes = 0;
}

export async function readBrandingAssetOnce(input: BrandingRead): Promise<Blob> {
  const { context, url, current, signal } = input;
  const key = keyOf(context, url);
  const hit = entries.get(key);
  if (hit) {
    if (signal?.aborted || !current(context)) throw staleRequest();
    // Most recently used goes last.
    entries.delete(key);
    entries.set(key, hit);
    return hit;
  }
  const blob = await readBrandingAsset(input);
  if (blob.size <= BUDGET_BYTES) {
    const old = entries.get(key);
    if (old) bytes -= old.size;
    entries.set(key, blob);
    bytes += blob.size;
    while (bytes > BUDGET_BYTES && entries.size > 1) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      bytes -= entries.get(oldest)!.size;
      entries.delete(oldest);
    }
  }
  return blob;
}
