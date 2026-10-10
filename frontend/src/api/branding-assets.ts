import type { RequestContext } from "./client";
import { ApiError, staleRequest, isAbort } from "./errors";
export type BrandingRead = {
  context: RequestContext;
  url: string;
  current: (context: RequestContext) => boolean;
  signal?: AbortSignal;
};
/** The exact capability comes from the authenticated current-org DTO. Never forward backend tokens to storage. */
export async function readBrandingAsset({
  context,
  url,
  current,
  signal,
}: BrandingRead): Promise<Blob> {
  const assertCurrent = () => {
    if (signal?.aborted || !current(context)) throw staleRequest();
  };
  assertCurrent();
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ApiError(422, "Stored asset URL is invalid.");
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    parsed.hash
  )
    throw new ApiError(422, "Stored asset URL is invalid.");
  let response: Response | undefined;
  try {
    response = await fetch(parsed, {
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      signal,
    });
    assertCurrent();
    if (!response.ok) throw new ApiError(response.status);
    const type = response.headers
      .get("content-type")
      ?.split(";")[0]
      ?.trim()
      .toLowerCase();
    if (
      !type ||
      ![
        "image/png",
        "image/jpeg",
        "image/webp",
        "image/gif",
        "application/pdf",
      ].includes(type)
    )
      throw new ApiError(422, "Stored asset type is unsupported.");
    const limit = 5 * 1024 * 1024;
    if (Number(response.headers.get("content-length")) > limit)
      throw new ApiError(413);
    if (!response.body) throw new ApiError(502);
    const reader = response.body.getReader();
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        assertCurrent();
        if (done) break;
        size += value.length;
        if (size > limit) throw new ApiError(413);
        chunks.push(new Uint8Array(value));
      }
    } catch (e) {
      await reader.cancel();
      throw e;
    } finally {
      reader.releaseLock();
    }
    if (!size) throw new ApiError(422);
    assertCurrent();
    return new Blob(chunks, { type });
  } catch (e) {
    // fetch resolves at headers: dispose even when no reader was acquired (status/type/size/stale).
    if (response?.body && !response.body.locked) {
      try {
        await response.body.cancel();
      } catch {
        /* Preserve the original safe error. */
      }
    }
    if (isAbort(e) || signal?.aborted || !current(context))
      throw staleRequest();
    if (e instanceof ApiError) throw e;
    throw new ApiError(
      0,
      "Stored asset could not be loaded. Check its access expiry and storage CORS settings.",
    );
  }
}
