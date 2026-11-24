import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { server } from "../../../test/identity-fixtures";
import {
  libraryWith,
  setViewport,
  setupTemplates,
  stubObjectUrls,
  templateItem,
  templateWorld,
} from "../../../test/template-fixtures";
import { chooseOption } from "../../../test/select";
import { renderDocumentPdf } from "../../../api/render-document-pdf";

vi.mock("../../../api/render-document-pdf", () => ({ renderDocumentPdf: vi.fn() }));
vi.mock("../../../api/branding-assets", () => ({
  readBrandingAsset: vi.fn(async () => {
    throw new Error("no asset");
  }),
}));

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
beforeEach(() => {
  stubObjectUrls();
  vi.mocked(renderDocumentPdf).mockReset();
  vi.mocked(renderDocumentPdf).mockImplementation(async () => new Blob(["%PDF-1.7"], { type: "application/pdf" }));
  setViewport(1200);
});
afterEach(() => {
  server.resetHandlers();
  cleanup();
  setViewport(0);
});
afterAll(() => server.close());

const offer = { ...templateItem("o1", "Offer A", "letter"), category: "offer" };
const quote = templateItem("q1", "Standard quote", "quote", "quotation");
const world = () => {
  const lib = libraryWith([offer, quote]);
  lib.defaultByCategory = { letter: { offer: "o1" } };
  return templateWorld(lib);
};

test("a letter's editor header has a Letter type select; changing it saves the category and gives up the old default", async () => {
  const w = world();
  const { user } = await setupTemplates("/org/21/documents/templates/o1", { world: w });
  const select = await screen.findByRole("combobox", { name: "Letter type" });
  expect(select).toHaveValue("Offer letter");
  expect(await screen.findByLabelText("Use as default for Offer letter")).toBeChecked();
  await chooseOption(user, select, "Experience letter");
  await waitFor(() => expect(w.rows.find((row) => row.id === "o1")?.category).toBe("experience"));
  expect(w.rows.find((row) => row.id === "o1")?.is_default).toBe(false);
  expect(w.puts.find((put) => put.method === "PUT")?.body).toMatchObject({ category: "experience" });
  expect(await screen.findByLabelText("Use as default for Experience letter")).not.toBeChecked();
});

test("clearing the letter type saves a null category", async () => {
  const w = world();
  const { user } = await setupTemplates("/org/21/documents/templates/o1", { world: w });
  await chooseOption(user, await screen.findByRole("combobox", { name: "Letter type" }), "Not set");
  await waitFor(() => expect(w.rows.find((row) => row.id === "o1")?.category).toBeNull());
  expect(w.puts.find((put) => put.method === "PUT")?.body).toMatchObject({ category: null });
});

test("a quote's editor has no Letter type select", async () => {
  await setupTemplates("/org/21/documents/templates/q1", { world: world() });
  await screen.findByLabelText("Template name");
  expect(screen.queryByRole("combobox", { name: "Letter type" })).toBeNull();
});

test("an owner can switch the default of a letter type on in the editor", async () => {
  const w = templateWorld(libraryWith([offer, quote]));
  const { user } = await setupTemplates("/org/21/documents/templates/o1", { world: w });
  await user.click(await screen.findByLabelText("Use as default for Offer letter"));
  await waitFor(() => expect(w.rows.find((row) => row.id === "o1")?.is_default).toBe(true));
  expect(w.puts.find((put) => put.path.endsWith("/defaults/letter"))?.body).toEqual({
    template_id: "o1",
    category: "offer",
  });
});
