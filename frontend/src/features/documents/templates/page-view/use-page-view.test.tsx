import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { Organization } from "../../../../api/contracts";
import type { RequestContext } from "../../../../api/client";
import { WorkspaceContext } from "../../../../app/workspace-context";
import type { PdfLayoutReport } from "../../../../document-engine/layout-report";
import { fakeImage, layoutOf } from "../../../../test/page-view-fixtures";
import { DESIGNS, designById } from "../template-model";
import { valueOfDesign, valueOfSchema, type TemplateValue } from "../template-value";
import type { PageRenderer } from "./pdf-pages";
import type { PageRenderFn } from "./use-page-render";
import { usePageView, type UsePageViewOptions } from "./use-page-view";

vi.mock("../../../../auth/provider", () => ({
  useAuth: () => ({ store: { isCurrent: () => true } }),
}));

const context: RequestContext = Object.freeze({
  sessionKey: "s",
  generation: 1,
  userId: 7,
  orgId: 21,
});
const org = { id: 21, name: "Alpha Trading", currency: "AED" } as unknown as Organization;

function wrapper({ children }: { children: ReactNode }) {
  return (
    <WorkspaceContext.Provider value={{ context, organization: org, modules: [], role: "owner" }}>
      {children}
    </WorkspaceContext.Provider>
  );
}

const base = valueOfDesign(designById(DESIGNS[0]!.id)!, "quote");
const edited = (accent: string): TemplateValue =>
  valueOfSchema(
    {
      ...base.layoutSchemaV2!,
      brandConfig: { ...base.layoutSchemaV2!.brandConfig, accentColor: accent },
    },
    "quote",
    base.pdfLayout,
  );

const pdf = () => new Blob(["%PDF-1.7"], { type: "application/pdf" });
const layout = (): PdfLayoutReport => layoutOf(base.layoutSchemaV2!);

function fakeRenderer() {
  const render = vi.fn<PageRenderer["render"]>(async ({ blobId, scale }) => [
    fakeImage(0, `${blobId}@${scale}`),
  ]);
  return {
    render,
    dispose: vi.fn(),
    stats: () => ({ cachedPages: 0, openPdfs: 0 }),
  } satisfies PageRenderer;
}

/** A drawing that finishes when the test says so. */
function deferred() {
  const pending: Array<{
    resolve: () => void;
    signal: AbortSignal;
  }> = [];
  const render = vi.fn<PageRenderFn>(
    ({ signal }) =>
      new Promise((resolve) => {
        pending.push({
          resolve: () => resolve({ blob: pdf(), layout: layout() }),
          signal,
        });
      }),
  );
  return { render, pending };
}

function setup(options: { render: PageRenderFn } & Partial<UsePageViewOptions>) {
  const renderer = fakeRenderer();
  const hook = renderHook(
    (props: Partial<UsePageViewOptions>) =>
      usePageView({
        org,
        kind: "quote",
        value: base,
        scale: 1,
        debounceMs: 0,
        zoomDebounceMs: 0,
        renderer,
        ...options,
        ...props,
      }),
    { wrapper },
  );
  return { ...hook, renderer };
}

afterEach(cleanup);

describe("usePageView", () => {
  it("starts loading, then shows the pages and the layout together", async () => {
    const drawing = vi.fn<PageRenderFn>(async () => ({ blob: pdf(), layout: layout() }));
    const { result, renderer } = setup({ render: drawing });
    expect(result.current.loading).toBe(true);
    expect(result.current.shown).toBeNull();
    await waitFor(() => expect(result.current.shown).not.toBeNull());
    expect(result.current.loading).toBe(false);
    expect(result.current.shown!.layout.pages.length).toBeGreaterThan(0);
    expect(result.current.shown!.pages).toHaveLength(1);
    expect(renderer.render).toHaveBeenCalledTimes(1);
    expect(drawing).toHaveBeenCalledWith(expect.objectContaining({ kind: "quote", context }));
  });

  it("keeps the previous pages while a newer design is drawn, then swaps both together", async () => {
    const { render, pending } = deferred();
    const { result, rerender } = setup({ render });
    await waitFor(() => expect(pending).toHaveLength(1));
    await act(async () => pending[0]!.resolve());
    await waitFor(() => expect(result.current.shown).not.toBeNull());
    const first = result.current.shown!;
    expect(result.current.updating).toBe(false);

    rerender({ value: edited("accent-a") });
    await waitFor(() => expect(pending).toHaveLength(2));
    expect(result.current.shown).toBe(first);
    expect(result.current.updating).toBe(true);
    expect(result.current.loading).toBe(false);

    await act(async () => pending[1]!.resolve());
    await waitFor(() => expect(result.current.shown).not.toBe(first));
    expect(result.current.shown!.id).not.toBe(first.id);
    expect(result.current.updating).toBe(false);
  });

  it("aborts a drawing that a newer edit overtakes, and never shows it", async () => {
    const { render, pending } = deferred();
    const { result, rerender } = setup({ render });
    await waitFor(() => expect(pending).toHaveLength(1));
    rerender({ value: edited("accent-b") });
    await waitFor(() => expect(pending).toHaveLength(2));
    expect(pending[0]!.signal.aborted).toBe(true);
    await act(async () => pending[0]!.resolve());
    expect(result.current.shown).toBeNull();
  });

  it("keeps the last good pages on a failed drawing and draws again on retry", async () => {
    const calls: Array<"ok" | "fail"> = ["ok", "fail", "ok"];
    const render = vi.fn<PageRenderFn>(async () => {
      if (calls.shift() === "fail") throw new Error("boom");
      return { blob: pdf(), layout: layout() };
    });
    const { result, rerender } = setup({ render });
    await waitFor(() => expect(result.current.shown).not.toBeNull());
    const good = result.current.shown!;
    rerender({ value: edited("accent-c") });
    await waitFor(() => expect(result.current.error).not.toBe(""));
    expect(result.current.shown).toBe(good);
    expect(result.current.updating).toBe(false);
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.error).toBe(""));
    await waitFor(() => expect(result.current.shown).not.toBe(good));
  });

  it("draws the pages again at a new zoom without redrawing the PDF", async () => {
    const drawing = vi.fn<PageRenderFn>(async () => ({ blob: pdf(), layout: layout() }));
    const { result, rerender, renderer } = setup({ render: drawing });
    await waitFor(() => expect(result.current.shown).not.toBeNull());
    const first = result.current.shown!;
    rerender({ scale: 2 });
    await waitFor(() => expect(result.current.shown).not.toBe(first));
    expect(drawing).toHaveBeenCalledTimes(1);
    expect(renderer.render.mock.calls[1]![0].scale).toBeGreaterThan(
      renderer.render.mock.calls[0]![0].scale,
    );
    expect(result.current.shown!.id).toBe(first.id);
  });

  it("does nothing while inactive", async () => {
    const render = vi.fn<PageRenderFn>(async () => ({ blob: pdf(), layout: layout() }));
    const { result, renderer } = setup({ render, active: false });
    await act(async () => undefined);
    expect(render).not.toHaveBeenCalled();
    expect(renderer.render).not.toHaveBeenCalled();
    expect(result.current.shown).toBeNull();
  });

  it("stops drawing when the view goes away", async () => {
    const { render, pending } = deferred();
    const { unmount } = setup({ render });
    await waitFor(() => expect(pending).toHaveLength(1));
    unmount();
    expect(pending[0]!.signal.aborted).toBe(true);
  });
});
