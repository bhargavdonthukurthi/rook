import { beforeAll, afterAll, afterEach, test, expect, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { chooseOption, shownOption } from "../../test/select";
import * as files from "./files";
import * as exporter from "./export";
import type { PdfImage } from "../../document-engine";

const saved = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../../api/render-branded", () => ({ saveLocalPdf: saved }));
const image: PdfImage = { format: "png", bytes: new Uint8Array([1]) };
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterAll(() => server.close());
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  saved.mockClear();
});
async function setup(pages: number) {
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:scope");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.spyOn(files, "readMark").mockResolvedValue(image);
  vi.spyOn(files, "readLocalDocument").mockResolvedValue({
    name: "source.pdf",
    pages,
    page: async () => ({ image, width: 200, height: 100 }),
    dispose: () => {},
  });
  const stamp = vi
    .spyOn(exporter, "stampRasterPages")
    .mockResolvedValue(new Blob(["stamped"], { type: "application/pdf" }));
  const { user } = await coreSetup("/org/21/doc_stamper", "member", [
    "doc_stamper",
  ]);
  await user.upload(
    await screen.findByLabelText("Upload document"),
    new File(["pdf"], "source.pdf", { type: "application/pdf" }),
  );
  await screen.findByRole("img", { name: "Document page 1" });
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Export stamped PDF" }),
    ).toBeEnabled(),
  );
  return { user, stamp };
}

test("separate linked scopes export only their own target pages and reset on document replacement", async () => {
  const { user, stamp } = await setup(3);
  const stampScope = screen.getByLabelText("Company stamp pages");
  const signatureScope = screen.getByLabelText("Signature pages");
  expect(shownOption(stampScope)).toBe("Current page (1)");
  await chooseOption(user, stampScope, "All pages (3)");
  await chooseOption(user, signatureScope, "Selected pages");
  const range = screen.getByLabelText("Signature selected pages");
  await user.clear(range);
  await user.type(range, "2-3");
  await user.click(screen.getByRole("button", { name: "Next page" }));
  await screen.findByRole("img", { name: "Document page 2" });
  const move = screen.getByRole("button", { name: "Move stamp" });
  move.focus();
  await user.keyboard("{ArrowRight}");
  await user.click(screen.getByRole("button", { name: "Export stamped PDF" }));
  await waitFor(() => expect(stamp).toHaveBeenCalledTimes(1));
  const perPage = stamp.mock.calls[0]![4]!.perPage!;
  expect([0, 1, 2].map((i) => perPage[i]!.stamp.show)).toEqual([
    true,
    true,
    true,
  ]);
  expect([0, 1, 2].map((i) => perPage[i]!.signature.show)).toEqual([
    false,
    true,
    true,
  ]);
  expect([0, 1, 2].map((i) => perPage[i]!.stamp.x)).toEqual([0.56, 0.56, 0.56]);
  await user.upload(
    screen.getByLabelText("Upload document"),
    new File(["pdf"], "other.pdf", { type: "application/pdf" }),
  );
  expect(shownOption(await screen.findByLabelText("Company stamp pages"))).toBe(
    "Current page (1)",
  );
  expect(shownOption(screen.getByLabelText("Signature pages"))).toBe(
    "Current page (1)",
  );
});

test("per-page drafts are seeded, independently editable and retained across mode changes", async () => {
  const { user, stamp } = await setup(3);
  const scope = screen.getByLabelText("Company stamp pages");
  await chooseOption(user, scope, "All pages (3)");
  await chooseOption(user, scope, "Independent per-page placement");
  await user.click(screen.getByRole("button", { name: "Next page" }));
  await screen.findByRole("img", { name: "Document page 2" });
  expect(screen.getByLabelText("Show stamp")).toBeChecked();
  screen.getByRole("button", { name: "Move stamp" }).focus();
  await user.keyboard("{ArrowRight}");
  await chooseOption(user, scope, "All pages (3)");
  await chooseOption(user, scope, "Independent per-page placement");
  await user.click(screen.getByRole("button", { name: "Export stamped PDF" }));
  await waitFor(() => expect(stamp).toHaveBeenCalledTimes(1));
  const perPage = stamp.mock.calls[0]![4]!.perPage!;
  expect([0, 1, 2].map((i) => perPage[i]!.stamp.x)).toEqual([0.55, 0.56, 0.55]);
  expect([0, 1, 2].map((i) => perPage[i]!.signature.show)).toEqual([
    false,
    true,
    false,
  ]);
});

test("custom page selection seeds only those pages and copying a stamp leaves signature targets unchanged", async () => {
  const { user, stamp } = await setup(3);
  const scope = screen.getByLabelText("Company stamp pages");
  await chooseOption(user, scope, "Selected pages");
  const range = screen.getByLabelText("Company stamp selected pages");
  await user.clear(range);
  await user.type(range, "1, 3");
  await chooseOption(user, scope, "Independent per-page placement");
  await user.click(screen.getByRole("button", { name: "Next page" }));
  await screen.findByRole("img", { name: "Document page 2" });
  expect(screen.getByLabelText("Show stamp")).not.toBeChecked();
  await user.click(screen.getByRole("button", { name: "Next page" }));
  await screen.findByRole("img", { name: "Document page 3" });
  expect(screen.getByLabelText("Show stamp")).toBeChecked();
  await user.click(
    screen.getByRole("button", { name: "Copy stamp on page 3 to all pages" }),
  );
  await user.click(screen.getByRole("button", { name: "Export stamped PDF" }));
  await waitFor(() => expect(stamp).toHaveBeenCalledTimes(1));
  const perPage = stamp.mock.calls[0]![4]!.perPage!;
  expect([0, 1, 2].map((i) => perPage[i]!.stamp.show)).toEqual([
    true,
    true,
    true,
  ]);
  expect([0, 1, 2].map((i) => perPage[i]!.signature.show)).toEqual([
    false,
    false,
    true,
  ]);
});

test("invalid and empty custom ranges block export for an enabled mark", async () => {
  const { user, stamp } = await setup(3);
  await chooseOption(
    user,
    screen.getByLabelText("Company stamp pages"),
    "Selected pages",
  );
  const range = screen.getByLabelText("Company stamp selected pages");
  await user.clear(range);
  await user.type(range, "1, 9");
  expect(screen.getByText(/Invalid page entry/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Export stamped PDF" }));
  expect(screen.getByText(/Correct the stamp page selection/)).toBeVisible();
  expect(stamp).not.toHaveBeenCalled();
  await user.clear(range);
  await user.click(screen.getByRole("button", { name: "Export stamped PDF" }));
  expect(stamp).not.toHaveBeenCalled();
});

test("marks have keyboard move and resize controls but no canvas resize handles", async () => {
  const { user } = await setup(1);
  const move = screen.getByRole("button", { name: "Move stamp" });
  expect(move).toHaveAccessibleDescription(/arrow keys to move/i);
  move.focus();
  await user.keyboard("{ArrowRight}+");
  await user.click(screen.getByText("Fine-tune coordinates & sizing (%)"));
  expect(screen.getByLabelText("stamp x (%)")).toHaveValue(56);
  expect(screen.getByLabelText("stamp width (%)")).toHaveValue(20);
  expect(
    screen.queryByRole("button", { name: /Resize (stamp|signature)/ }),
  ).toBeNull();
  fireEvent.change(screen.getByLabelText("Stamp opacity"), {
    target: { value: "55" },
  });
  expect(screen.getByRole("img", { name: "stamp" })).toHaveStyle({
    opacity: "0.55",
  });
});

test("pointer dragging changes position without changing mark dimensions", async () => {
  vi.stubGlobal(
    "PointerEvent",
    class extends MouseEvent {
      pointerId = 1;
    },
  );
  const { user } = await setup(1);
  const move = screen.getByRole("button", { name: "Move stamp" });
  const canvas = screen.getByRole("group", {
    name: "Stamp placement on page 1",
  });
  vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 200, 100),
  );
  move.setPointerCapture = vi.fn();
  move.hasPointerCapture = vi.fn(() => true);
  fireEvent.pointerDown(move, { pointerId: 1, clientX: 20, clientY: 20 });
  fireEvent.pointerMove(move, { pointerId: 1, clientX: 60, clientY: 30 });
  fireEvent.pointerUp(move, { pointerId: 1, clientX: 60, clientY: 30 });
  await user.click(screen.getByText("Fine-tune coordinates & sizing (%)"));
  expect(screen.getByLabelText("stamp x (%)")).toHaveValue(75);
  expect(screen.getByLabelText("stamp y (%)")).toHaveValue(75);
  expect(screen.getByLabelText("stamp width (%)")).toHaveValue(19);
  expect(screen.getByLabelText("stamp height (%)")).toHaveValue(13.57);
});
