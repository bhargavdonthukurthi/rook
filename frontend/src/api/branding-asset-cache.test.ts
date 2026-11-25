import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RequestContext } from "./client";
import { clearBrandingAssetCache, readBrandingAssetOnce } from "./branding-asset-cache";
import { readBrandingAsset } from "./branding-assets";

vi.mock("./branding-assets", () => ({ readBrandingAsset: vi.fn() }));

const read = vi.mocked(readBrandingAsset);
const context = (orgId = 21): RequestContext =>
  Object.freeze({ sessionKey: "s", generation: 1, userId: 7, orgId });
const png = (size = 4) => new Blob([new Uint8Array(size)], { type: "image/png" });
const input = (url: string, extra: Partial<Parameters<typeof readBrandingAssetOnce>[0]> = {}) => ({
  url,
  context: context(),
  current: () => true,
  ...extra,
});

beforeEach(() => {
  clearBrandingAssetCache();
  read.mockReset();
});

describe("a picture read once", () => {
  it("is not read from the network again for the same URL, and is the very same blob", async () => {
    const stored = png();
    read.mockResolvedValue(stored);
    const first = await readBrandingAssetOnce(input("https://files.test/logo_ab12.png"));
    const second = await readBrandingAssetOnce(input("https://files.test/logo_ab12.png"));
    expect(first).toBe(stored);
    expect(second).toBe(stored);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("reads a different URL (a replaced picture) and another organization's picture separately", async () => {
    read.mockImplementation(async () => png());
    await readBrandingAssetOnce(input("https://files.test/logo_ab12.png"));
    await readBrandingAssetOnce(input("https://files.test/logo_cd34.png"));
    await readBrandingAssetOnce(input("https://files.test/logo_ab12.png", { context: context(22) }));
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("answers a hit only to a caller that is still current and not aborted", async () => {
    read.mockResolvedValue(png());
    await readBrandingAssetOnce(input("https://files.test/a.png"));
    await expect(
      readBrandingAssetOnce(input("https://files.test/a.png", { current: () => false })),
    ).rejects.toMatchObject({ name: "AbortError" });
    const controller = new AbortController();
    controller.abort();
    await expect(
      readBrandingAssetOnce(input("https://files.test/a.png", { signal: controller.signal })),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("does not keep a failed read", async () => {
    read.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(png());
    await expect(readBrandingAssetOnce(input("https://files.test/a.png"))).rejects.toThrow("offline");
    await expect(readBrandingAssetOnce(input("https://files.test/a.png"))).resolves.toBeInstanceOf(Blob);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("forgets the least recently used pictures when over its byte budget", async () => {
    const big = 10 * 1024 * 1024;
    read.mockImplementation(async () => png(big));
    await readBrandingAssetOnce(input("https://files.test/one.png"));
    await readBrandingAssetOnce(input("https://files.test/two.png"));
    // Touch one: two is now the oldest.
    await readBrandingAssetOnce(input("https://files.test/one.png"));
    await readBrandingAssetOnce(input("https://files.test/three.png"));
    expect(read).toHaveBeenCalledTimes(3);
    await readBrandingAssetOnce(input("https://files.test/one.png"));
    expect(read).toHaveBeenCalledTimes(3);
    await readBrandingAssetOnce(input("https://files.test/two.png"));
    expect(read).toHaveBeenCalledTimes(4);
  });
});
