import { afterEach, test, expect, vi } from "vitest";
import { readMark } from "./files";
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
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

test.each([
  [200, 100, 625, 313],
  [100, 200, 313, 625],
])(
  "SVG %s×%s fills an aspect-preserving bounded raster without square padding",
  async (width, height, expectedWidth, expectedHeight) => {
    const drawn: unknown[][] = [];
    vi.stubGlobal(
      "Image",
      class {
        naturalWidth = width;
        naturalHeight = height;
        src = "";
        width = 0;
        height = 0;
        decode = async () => {};
      },
    );
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:svg");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      function (this: HTMLCanvasElement) {
        return {
          drawImage: (...args: unknown[]) =>
            drawn.push([this.width, this.height, ...args.slice(1)]),
        } as unknown as CanvasRenderingContext2D;
      },
    );
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(
      (callback) =>
        callback(new Blob([new Uint8Array([1])], { type: "image/png" })),
    );
    await readMark(
      new Blob(
        [
          `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"/>`,
        ],
        { type: "image/svg+xml" },
      ),
    );
    expect(drawn).toEqual([
      [expectedWidth, expectedHeight, 0, 0, expectedWidth, expectedHeight],
    ]);
  },
);

test("JPEG marks preserve JPEG encoding and downscale oversized photos to bounded dimensions", async () => {
  const toBlobMime: string[] = [];
  const drawnSizes: [number, number][] = [];
  vi.stubGlobal("createImageBitmap", async () => ({
    width: 2400,
    height: 1200,
    close: () => {},
  }));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    function (this: HTMLCanvasElement) {
      return {
        drawImage: () => {
          drawnSizes.push([this.width, this.height]);
        },
      } as unknown as CanvasRenderingContext2D;
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(
    (callback, type) => {
      toBlobMime.push(type ?? "");
      callback(new Blob([new Uint8Array([1, 2])], { type: "image/jpeg" }));
    },
  );
  // Valid minimal SOF0 header for 2400x1200 JPEG
  const jpegBytes = Uint8Array.from([
    255, 216, 255, 192, 0, 11, 8, 0x04, 0xb0, 0x09, 0x60, 1, 1, 17, 0, 255,
    217,
  ]);
  const mark = await readMark(new Blob([jpegBytes], { type: "image/jpeg" }));
  expect(mark.format).toBe("jpeg");
  expect(toBlobMime).toEqual(["image/jpeg"]);
  expect(drawnSizes).toEqual([[1200, 600]]);
});
