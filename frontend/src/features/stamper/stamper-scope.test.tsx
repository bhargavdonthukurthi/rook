import { beforeAll, afterAll, afterEach, test, expect, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { chooseOption, optionLabels, shownOption } from "../../test/select";
import * as files from "./files";
import * as exporter from "./export";
import type { PdfImage } from "../../document-engine";

// The native browser suite verifies real PDF bytes; here only the operating-system save boundary is replaced.
const saved = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../../api/render-branded", () => ({
  renderBrandedPdf: async () => new Blob(["pdf"], { type: "application/pdf" }),
  saveLocalPdf: saved,
}));
const image: PdfImage = { format: "png", bytes: new Uint8Array([1]) };
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterAll(() => server.close());
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
  saved.mockClear();
});
async function setup(pages: number) {
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => "blob:scope");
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
test("single-page documents have no page scope control", async () => {
  await setup(1);
  expect(screen.queryByLabelText("Apply to")).toBeNull();
});
test("apply-to defaults to this page, offers all and last pages, and exports with the chosen scope", async () => {
  const { user, stamp } = await setup(3);
  const scope = screen.getByLabelText("Apply to");
  expect(shownOption(scope)).toBe("This page (page 1)");
  expect(await optionLabels(user, scope)).toEqual([
    "This page (page 1)",
    "Custom pages",
    "Per-page placement",
    "All pages (3)",
    "Last page (page 3)",
  ]);

  // Default scope keeps the previous behaviour: only the previewed page is stamped.
  await user.click(screen.getByRole("button", { name: "Export stamped PDF" }));
  await waitFor(() => expect(stamp).toHaveBeenCalledTimes(1));
  expect(stamp.mock.calls[0]![3]).toBe("selected");
  expect(
    await screen.findByText(/Marks were applied to page 1\./),
  ).toBeVisible();

  await chooseOption(user, scope, "All pages (3)");
  expect(screen.getAllByText("Applied on all 3 pages")).toHaveLength(2);
  await user.click(screen.getByRole("button", { name: "Export stamped PDF" }));
  await waitFor(() => expect(stamp).toHaveBeenCalledTimes(2));
  expect(stamp.mock.calls[1]![3]).toBe("all");
  // Success feedback sits in the action bar next to the Export button, not at the end of the page.
  const notice = await screen.findByText(/Marks were applied to all 3 pages\./);
  expect(notice.closest(".form-actions")).toContainElement(
    screen.getByRole("button", { name: "Export stamped PDF" }),
  );

  await chooseOption(user, scope, "Last page (page 3)");
  await user.click(screen.getByRole("button", { name: "Export stamped PDF" }));
  await waitFor(() => expect(stamp).toHaveBeenCalledTimes(3));
  expect(stamp.mock.calls[2]![3]).toBe("last");
  expect(
    await screen.findByText(/applied to the last page \(page 3\)\./),
  ).toBeVisible();
  expect(saved).toHaveBeenCalledTimes(3);
});
test("loading another document resets the scope to this page", async () => {
  const { user } = await setup(3);
  await chooseOption(user, screen.getByLabelText("Apply to"), "All pages (3)");
  await user.upload(
    screen.getByLabelText("Upload document"),
    new File(["pdf"], "second.pdf", { type: "application/pdf" }),
  );
  expect(shownOption(await screen.findByLabelText("Apply to"))).toBe(
    "This page (page 1)",
  );
});
test("canvas marks keep their keyboard alternatives", async () => {
  const { user } = await setup(1);
  const move = await screen.findByRole("button", { name: "Move stamp" });
  expect(move).toHaveAccessibleDescription(/arrow keys to move/i);
  move.focus();
  await user.keyboard("{ArrowRight}");
  await user.click(screen.getByText("Fine-tune coordinates & sizing (%)"));
  expect(screen.getByLabelText("stamp x (%)")).toHaveValue(56);
  expect(screen.getByRole("button", { name: "Resize stamp" })).toBeVisible();
});

test("custom pages and per-page placement export multiple chosen pages and preserve independent placements", async () => {
  const { user, stamp } = await setup(3);
  const scope = screen.getByLabelText("Apply to");

  await chooseOption(user, scope, "Custom pages");
  const pagesInput = screen.getByLabelText("Selected pages");
  await user.clear(pagesInput);
  await user.type(pagesInput, "1, 3");
  expect(screen.getAllByText("Applied on 2 pages (1, 3)")).toHaveLength(2);
  await user.click(screen.getByRole("button", { name: "Export stamped PDF" }));
  await waitFor(() => expect(stamp).toHaveBeenCalledTimes(1));
  expect(stamp.mock.calls[0]![3]).toBe("custom");
  expect(stamp.mock.calls[0]![4]).toEqual({ customPages: [0, 2] });
  expect(
    await screen.findByText(/Marks were applied to pages 1, 3\./),
  ).toBeVisible();

  await chooseOption(user, scope, "Per-page placement");
  expect(screen.getByText("Stamped pages: 1")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Next page" }));
  await screen.findByRole("img", { name: "Document page 2" });
  // Page 2 starts with marks hidden until toggled on.
  expect(screen.getByLabelText("Show stamp")).not.toBeChecked();
  await user.click(screen.getByLabelText("Show signature"));
  expect(screen.getByText("Stamped pages: 1-2")).toBeVisible();

  await user.click(screen.getByRole("button", { name: "Export stamped PDF" }));
  await waitFor(() => expect(stamp).toHaveBeenCalledTimes(2));
  expect(stamp.mock.calls[1]![3]).toBe("perPage");
  expect(
    await screen.findByText(/Marks were applied to pages 1-2\./),
  ).toBeVisible();
});

test("mark opacity updates preview translucency", async () => {
  await setup(1);
  const slider = screen.getByLabelText("Stamp opacity");
  fireEvent.change(slider, { target: { value: "55" } });
  expect(screen.getByRole("img", { name: "stamp" })).toHaveStyle({
    opacity: "0.55",
  });
});
