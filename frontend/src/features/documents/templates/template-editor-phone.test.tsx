import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { cleanup, screen } from "@testing-library/react";
import { server } from "../../../test/identity-fixtures";
import {
  libraryWith,
  setViewport,
  setupTemplates,
  stubObjectUrls,
  templateItem,
  templateWorld,
} from "../../../test/template-fixtures";
import { renderDocumentPdf } from "../../../api/render-document-pdf";

vi.mock("../../../api/render-document-pdf", () => ({
  renderDocumentPdf: vi.fn(),
}));
vi.mock("../../../api/branding-assets", () => ({
  readBrandingAsset: vi.fn(async () => {
    throw new Error("no asset");
  }),
}));

/** `window.matchMedia` for a viewport width: both min-width and max-width queries are evaluated. */
function viewport(width: number) {
  window.matchMedia = ((query: string) => {
    const min = /\(min-width:\s*(\d+)px\)/.exec(query);
    const max = /\(max-width:\s*(\d+)px\)/.exec(query);
    return {
      matches: min ? width >= Number(min[1]) : max ? width <= Number(max[1]) : false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => true,
    };
  }) as typeof window.matchMedia;
}

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
beforeEach(() => {
  stubObjectUrls();
  vi.mocked(renderDocumentPdf).mockReset();
  vi.mocked(renderDocumentPdf).mockImplementation(
    async () => new Blob(["%PDF-1.7"], { type: "application/pdf" }),
  );
});
afterEach(() => {
  server.resetHandlers();
  cleanup();
  setViewport(0);
});
afterAll(() => server.close());

const standard = templateItem("q1", "Standard quote", "quote", "classic_corporate");
const world = () => templateWorld(libraryWith([standard]));
const ready = () => screen.findByRole("heading", { name: /^(Edit|View) template$/ });

describe("the save bar on a phone", () => {
  it("is one compact row: the status, a More actions menu and Save; every action stays reachable", async () => {
    viewport(375);
    const { user } = await setupTemplates("/org/21/documents/templates/q1", { world: world() });
    await ready();
    expect(screen.getByRole("button", { name: /^Save$/ })).toBeInTheDocument();
    // The secondary actions are not in the bar, they are in the menu.
    expect(screen.queryByRole("button", { name: "Save as new" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Discard" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: /Use as default/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "More save actions" }));
    expect(await screen.findByRole("menuitem", { name: /Use as default for/ })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Discard" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Save as new" })).toBeInTheDocument();
  });

  it("keeps the full bar, with the same names, from 640px up", async () => {
    viewport(900);
    await setupTemplates("/org/21/documents/templates/q1", { world: world() });
    await ready();
    expect(screen.getByRole("button", { name: /^Save$/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save as new" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Discard" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /Use as default/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "More save actions" })).toBeNull();
  });
});
