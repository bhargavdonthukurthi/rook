import { test, expect, vi } from "vitest";
import { pdfImageBytes, pdfImageBytesOnce } from "./pdf-image";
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
test("a picture is read into bytes once per blob, and a failure is tried again", async () => {
  const blob = new Blob([new Uint8Array([9, 8, 7])], { type: "image/png" });
  const read = vi.spyOn(blob, "arrayBuffer");
  const first = await pdfImageBytesOnce(blob);
  const second = await pdfImageBytesOnce(blob);
  expect(second).toBe(first);
  expect(Array.from(first.bytes)).toEqual([9, 8, 7]);
  expect(read).toHaveBeenCalledTimes(1);
  // Another blob with the same bytes is its own read.
  const other = new Blob([new Uint8Array([9, 8, 7])], { type: "image/png" });
  expect(await pdfImageBytesOnce(other)).not.toBe(first);
  const bad = new Blob(["x"], { type: "text/plain" });
  await expect(pdfImageBytesOnce(bad)).rejects.toThrow("unsupported");
  await expect(pdfImageBytesOnce(bad)).rejects.toThrow("unsupported");
});
