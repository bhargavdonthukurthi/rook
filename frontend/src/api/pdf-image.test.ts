import { test, expect, vi } from "vitest";
import { pdfImageBytes } from "./pdf-image";
test("accepted WebP/GIF branding decodes within bounded dimensions to PNG bytes and closes native bitmap", async () => {
  const close = vi.fn();
  vi.stubGlobal("createImageBitmap", async () => ({
    width: 4,
    height: 3,
    close,
  }));
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({ drawImage: () => {} }),
    toBlob: (fn: (b: Blob) => void) =>
      fn(new Blob([new Uint8Array([1, 2])], { type: "image/png" })),
  };
  vi.spyOn(document, "createElement").mockReturnValue(
    canvas as unknown as HTMLCanvasElement,
  );
  try {
    const image = await pdfImageBytes(new Blob(["x"], { type: "image/gif" }));
    expect(image.format).toBe("png");
    expect(Array.from(image.bytes)).toEqual([1, 2]);
    expect(close).toHaveBeenCalledOnce();
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
