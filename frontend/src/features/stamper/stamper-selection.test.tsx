import { beforeAll, afterAll, afterEach, test, expect, vi } from "vitest";
import { screen, act, fireEvent, waitFor } from "@testing-library/react";
import { server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import * as files from "./files";
import type { PdfImage } from "../../document-engine";
const image = (n: number): PdfImage => ({
  format: "png",
  bytes: new Uint8Array([n]),
});
const held = () => {
  let resolve!: (value: PdfImage) => void;
  const promise = new Promise<PdfImage>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterAll(() => server.close());
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});
async function setup() {
  const blobs = new Map<string, Blob>();
  let next = 0;
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
    const url = `blob:selection-${++next}`;
    blobs.set(url, blob as Blob);
    return url;
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  const page = vi.fn(async () => ({
    image: image(3),
    width: 200,
    height: 100,
  }));
  vi.spyOn(files, "readLocalDocument").mockResolvedValue({
    name: "source.pdf",
    pages: 1,
    page,
    dispose: () => {},
  });
  const { user } = await coreSetup("/org/21/doc_stamper", "member", [
    "doc_stamper",
  ]);
  await user.upload(
    await screen.findByLabelText("Upload document"),
    new File(["pdf"], "source.pdf", { type: "application/pdf" }),
  );
  await screen.findByRole("img", { name: "Document page 1" });
  return {
    user,
    page,
    bytes: async (key: string) =>
      new Uint8Array(
        await blobs
          .get(screen.getByRole("img", { name: key }).getAttribute("src")!)!
          .arrayBuffer(),
      ),
  };
}
test("latest custom mark wins held A/B decode and export is blocked while replacement is pending", async () => {
  const a = held(),
    b = held();
  vi.spyOn(files, "readMark").mockImplementation((file) =>
    file instanceof File
      ? file.name === "A.svg"
        ? a.promise
        : b.promise
      : Promise.resolve(image(1)),
  );
  const { user, page, bytes } = await setup();
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Export stamped PDF" }),
    ).toBeEnabled(),
  );
  await user.upload(
    screen.getByLabelText("Upload custom stamp"),
    new File(["A"], "A.svg", { type: "image/svg+xml" }),
  );
  expect(
    screen.getByRole("button", { name: "Export stamped PDF" }),
  ).toBeDisabled();
  await act(async () => {
    fireEvent.submit(
      screen
        .getByRole("button", { name: "Export stamped PDF" })
        .closest("form")!,
    );
  });
  expect(page).toHaveBeenCalledTimes(1);
  await user.upload(
    screen.getByLabelText("Upload custom stamp"),
    new File(["B"], "B.svg", { type: "image/svg+xml" }),
  );
  await act(async () => b.resolve(image(22)));
  expect(await bytes("stamp")).toEqual(new Uint8Array([22]));
  expect(screen.getByText("Custom stamp: B.svg")).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Export stamped PDF" }),
  ).toBeEnabled();
  await act(async () => a.resolve(image(11)));
  expect(await bytes("stamp")).toEqual(new Uint8Array([22]));
  expect(screen.queryByText("Custom stamp: A.svg")).toBeNull();
});
test("late preset decode cannot replace custom bytes or its label", async () => {
  const preset = held();
  let defaults = 0;
  vi.spyOn(files, "readMark").mockImplementation((file) =>
    file instanceof File
      ? Promise.resolve(image(77))
      : ++defaults === 1
        ? preset.promise
        : Promise.resolve(image(2)),
  );
  const { user, bytes } = await setup();
  await user.upload(
    screen.getByLabelText("Upload custom stamp"),
    new File(["custom"], "custom.svg", { type: "image/svg+xml" }),
  );
  await screen.findByText("Custom stamp: custom.svg");
  expect(await bytes("stamp")).toEqual(new Uint8Array([77]));
  await act(async () => preset.resolve(image(1)));
  expect(await bytes("stamp")).toEqual(new Uint8Array([77]));
  expect(screen.getByText("Custom stamp: custom.svg")).toBeVisible();
});

test("older custom decode cannot overwrite a newer completed mark", async () => {
  const a = held(),
    b = held();
  vi.spyOn(files, "readMark").mockImplementation((file) =>
    file instanceof File
      ? file.name === "A.svg"
        ? a.promise
        : b.promise
      : Promise.resolve(image(1)),
  );
  const { user, bytes } = await setup();
  await user.upload(
    screen.getByLabelText("Upload custom signature"),
    new File(["A"], "A.svg", { type: "image/svg+xml" }),
  );
  await user.upload(
    screen.getByLabelText("Upload custom signature"),
    new File(["B"], "B.svg", { type: "image/svg+xml" }),
  );
  await act(async () => b.resolve(image(22)));
  expect(await bytes("signature")).toEqual(new Uint8Array([22]));
  await act(async () => a.resolve(image(11)));
  expect(await bytes("signature")).toEqual(new Uint8Array([22]));
  expect(screen.getByText("Custom signature: B.svg")).toBeVisible();
});
