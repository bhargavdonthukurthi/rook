import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import type { Organization } from "../../../../api/contracts";
import type { RequestContext } from "../../../../api/client";
import { WorkspaceContext } from "../../../../app/workspace-context";
import { fakeImage, layoutOf } from "../../../../test/page-view-fixtures";
import { DESIGNS, designById } from "../template-model";
import { valueOfDesign } from "../template-value";
import type { PageRenderer } from "./pdf-pages";
import type { PageRenderFn } from "./use-page-render";
import { prewarmPageView, usePageView } from "./use-page-view";

const warm = vi.hoisted(() => ({ render: vi.fn(async () => true), pdfjs: vi.fn() }));
vi.mock("../../../../api/render-document-pdf", () => ({ prewarmDocumentRender: warm.render }));
vi.mock("./pdf-pages", async (original) => ({
  ...(await original<typeof import("./pdf-pages")>()),
  preloadPdfjs: warm.pdfjs,
}));
vi.mock("../../../../auth/provider", () => ({
  useAuth: () => ({ store: { isCurrent: () => true } }),
}));

const context: RequestContext = Object.freeze({ sessionKey: "s", generation: 1, userId: 7, orgId: 21 });
const org = { id: 21, name: "Alpha Trading", currency: "AED" } as unknown as Organization;
function wrapper({ children }: { children: ReactNode }) {
  return (
    <WorkspaceContext.Provider value={{ context, organization: org, modules: [], role: "owner" }}>
      {children}
    </WorkspaceContext.Provider>
  );
}
const base = valueOfDesign(designById(DESIGNS[0]!.id)!, "quote");
const render: PageRenderFn = async () => ({
  blob: new Blob(["%PDF-1.7"], { type: "application/pdf" }),
  layout: layoutOf(base.layoutSchemaV2!),
});
const renderer = {
  render: vi.fn<PageRenderer["render"]>(async ({ blobId, scale }) => [fakeImage(0, `${blobId}@${scale}`)]),
  dispose: vi.fn(),
  stats: () => ({ cachedPages: 0, openPdfs: 0 }),
} satisfies PageRenderer;
const mount = (active: boolean) =>
  renderHook(
    (props: { active: boolean }) =>
      usePageView({ org, kind: "quote", value: base, scale: 1, active: props.active, render, renderer }),
    { wrapper, initialProps: { active } },
  );

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("warming the page view up", () => {
  it("does nothing in tests (MODE test)", () => {
    mount(true);
    expect(warm.render).not.toHaveBeenCalled();
    expect(warm.pdfjs).not.toHaveBeenCalled();
  });

  it("starts the PDF worker and pdf.js when the page view mounts active, once per mount", () => {
    vi.stubEnv("MODE", "production");
    const { rerender, unmount } = mount(true);
    expect(warm.render).toHaveBeenCalledTimes(1);
    expect(warm.pdfjs).toHaveBeenCalledTimes(1);
    // Edits and re-renders do not warm again.
    rerender({ active: true });
    rerender({ active: true });
    expect(warm.render).toHaveBeenCalledTimes(1);
    unmount();
  });

  it("does nothing while the page view is off (the classic canvas), and warms when it is switched on", () => {
    vi.stubEnv("MODE", "production");
    const { rerender } = mount(false);
    expect(warm.render).not.toHaveBeenCalled();
    expect(warm.pdfjs).not.toHaveBeenCalled();
    rerender({ active: true });
    expect(warm.render).toHaveBeenCalledTimes(1);
    expect(warm.pdfjs).toHaveBeenCalledTimes(1);
  });

  it("prewarmPageView never throws and is a no-op in tests", () => {
    expect(() => prewarmPageView()).not.toThrow();
    expect(warm.render).not.toHaveBeenCalled();
  });
});
