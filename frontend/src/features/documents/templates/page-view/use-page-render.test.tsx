import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { Organization } from "../../../../api/contracts";
import type { RequestContext } from "../../../../api/client";
import { bindTrace, traceOf } from "../../../../api/pipeline-trace";
import { WorkspaceContext } from "../../../../app/workspace-context";
import { layoutOf } from "../../../../test/page-view-fixtures";
import { designDefById } from "../template-designs";
import { valueOfSchema, type TemplateValue } from "../template-value";
import {
  PAGE_RENDER_DEBOUNCE_MS,
  PAGE_RENDER_DISCRETE_DEBOUNCE_MS,
  usePageRender,
  type PageRenderFn,
} from "./use-page-render";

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

const base = valueOfSchema(designDefById("tax_invoice")!.build(), "quote");
const withSchema = (edit: (schema: NonNullable<TemplateValue["layoutSchemaV2"]>) => void): TemplateValue => {
  const schema = structuredClone(base.layoutSchemaV2!);
  edit(schema);
  return valueOfSchema(schema, "quote", base.pdfLayout);
};
/** Free text typed into the title. */
const typed = (title: string) =>
  withSchema((schema) => {
    for (const row of schema.rows)
      for (const column of row.columns)
        if (column.block.type === "document_title") column.block.title = title;
  });
/** A colour chosen. */
const coloured = (accent: string) =>
  withSchema((schema) => {
    schema.brandConfig.accentColor = accent;
  });
/** A block deleted. */
const deleted = () =>
  withSchema((schema) => {
    schema.rows.pop();
  });

const drawing = () =>
  vi.fn<PageRenderFn>(async () => ({
    blob: new Blob(["%PDF-1.7"], { type: "application/pdf" }),
    layout: layoutOf(base.layoutSchemaV2!),
  }));

function setup(render: PageRenderFn) {
  return renderHook(
    (props: { value: TemplateValue }) => usePageRender({ org, kind: "quote", value: props.value, render }),
    { wrapper, initialProps: { value: base } },
  );
}
const tick = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("when an edit is drawn", () => {
  it("draws the first design at once", async () => {
    const render = drawing();
    setup(render);
    await tick(0);
    expect(render).toHaveBeenCalledTimes(1);
  });

  it("waits for a pause in typing, but starts a discrete edit after the short wait", async () => {
    expect(PAGE_RENDER_DISCRETE_DEBOUNCE_MS).toBeLessThan(PAGE_RENDER_DEBOUNCE_MS);
    const render = drawing();
    const { rerender, result } = setup(render);
    await tick(0);
    expect(result.current.result).not.toBeNull();

    rerender({ value: typed("Quotatio") });
    await tick(PAGE_RENDER_DEBOUNCE_MS - 1);
    expect(render).toHaveBeenCalledTimes(1);
    await tick(1);
    expect(render).toHaveBeenCalledTimes(2);

    rerender({ value: coloured("accent-a") });
    await tick(PAGE_RENDER_DISCRETE_DEBOUNCE_MS - 1);
    expect(render).toHaveBeenCalledTimes(2);
    await tick(1);
    expect(render).toHaveBeenCalledTimes(3);
  });

  it("draws a deleted block after the short wait too", async () => {
    const render = drawing();
    const { rerender } = setup(render);
    await tick(0);
    rerender({ value: deleted() });
    await tick(PAGE_RENDER_DISCRETE_DEBOUNCE_MS);
    expect(render).toHaveBeenCalledTimes(2);
  });

  it("restarts the wait on every keystroke, and a discrete edit in the middle of typing shortens it", async () => {
    const render = drawing();
    const { rerender } = setup(render);
    await tick(0);
    rerender({ value: typed("A") });
    await tick(200);
    rerender({ value: typed("AB") });
    await tick(200);
    expect(render).toHaveBeenCalledTimes(1);
    rerender({ value: coloured("accent-b") });
    await tick(PAGE_RENDER_DISCRETE_DEBOUNCE_MS);
    expect(render).toHaveBeenCalledTimes(2);
    expect(render.mock.calls[1]![0].value.layoutSchemaV2!.brandConfig.accentColor).toBe("accent-b");
  });

  it("never waits longer than a debounce the caller set shorter", async () => {
    const render = drawing();
    const { rerender } = renderHook(
      (props: { value: TemplateValue }) =>
        usePageRender({ org, kind: "quote", value: props.value, render, debounceMs: 10 }),
      { wrapper, initialProps: { value: base } },
    );
    await tick(0);
    rerender({ value: coloured("accent-c") });
    await tick(10);
    expect(render).toHaveBeenCalledTimes(2);
  });

  it("draws a retry at once and carries the design key and design on the result", async () => {
    const render = drawing();
    const { result, rerender } = setup(render);
    await tick(0);
    const first = result.current.result!;
    expect(first.key).toBe(result.current.key);
    expect(first.schema).toBe(base.layoutSchemaV2);
    rerender({ value: coloured("accent-d") });
    // The key changes with the edit, before it is drawn: that is what makes the pages on screen stale.
    expect(result.current.key).not.toBe(first.key);
    await tick(PAGE_RENDER_DISCRETE_DEBOUNCE_MS);
    expect(result.current.result!.key).toBe(result.current.key);
    expect(result.current.result!.schema!.brandConfig.accentColor).toBe("accent-d");
  });

  it("gives the drawing a trace its pipeline phases report through", async () => {
    let seen: ReturnType<typeof traceOf>;
    const render = vi.fn<PageRenderFn>(async ({ signal }) => {
      seen = traceOf(signal);
      seen?.end("pv:assets");
      return { blob: new Blob(["%PDF-1.7"]), layout: layoutOf(base.layoutSchemaV2!) };
    });
    setup(render);
    await tick(0);
    expect(seen).toBeDefined();
    const owner = new AbortController();
    expect(traceOf(owner.signal)).toBeUndefined();
    bindTrace(owner.signal, seen!);
    expect(traceOf(owner.signal)).toBe(seen);
  });
});
