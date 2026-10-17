import { afterEach, test, expect, vi } from "vitest";
import { readMark } from "./files";
afterEach(() => vi.unstubAllGlobals());
test("oversized PNG is rejected from its header before allocating a decoder bitmap", async () => {
  vi.stubGlobal("createImageBitmap", () => {
    throw Error("Decoder invoked before dimension gate");
  });
  const bytes = new Uint8Array(33);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, 100000);
  view.setUint32(20, 100000);
  await expect(
    readMark(new Blob([bytes], { type: "image/png" })),
  ).rejects.toThrow(/16 million pixels/);
});
test("oversized JPEG is rejected from SOF dimensions before allocating a decoder bitmap", async () => {
  vi.stubGlobal("createImageBitmap", () => {
    throw Error("Decoder invoked before dimension gate");
  });
  const bytes = Uint8Array.from([
    255, 216, 255, 192, 0, 11, 8, 255, 255, 255, 255, 1, 1, 17, 0, 255, 217,
  ]);
  await expect(
    readMark(new Blob([bytes], { type: "image/jpeg" })),
  ).rejects.toThrow(/16 million pixels/);
});
