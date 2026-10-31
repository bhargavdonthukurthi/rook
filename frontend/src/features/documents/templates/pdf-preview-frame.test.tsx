/* eslint-disable local/feature-policy -- the tests type and compare user-chosen document colours (user data, not theme colours) */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Organization } from "../../../api/contracts";
import type { RequestContext } from "../../../api/client";
import { DocumentEngineError, type PdfDocumentSpec } from "../../../document-engine/types";
import { WorkspaceContext } from "../../../app/workspace-context";
import { stubObjectUrls } from "../../../test/template-fixtures";
import { renderDocumentPdf } from "../../../api/render-document-pdf";
import { documentPdfSpec, createDocumentPdf } from "../pdf";
import { presetConfig } from "../template-customization";
import {
  PdfPreviewFrame,
  PREVIEW_CAPTION,
  PREVIEW_DEBOUNCE_MS,
  PREVIEW_FRAME_TITLE,
  useTemplatePreview,
  type UseTemplatePreviewOptions,
} from "./pdf-preview-frame";
import { previewDraft } from "./sample";
import { STARTERS, TEMPLATE_KINDS } from "./template-model";
import { valueOfStarter, type TemplateValue } from "./template-value";

vi.mock("../../../auth/provider", () => ({
  useAuth: () => ({ store: { isCurrent: () => true } }),
}));
vi.mock("../../../api/render-document-pdf", () => ({ renderDocumentPdf: vi.fn() }));
vi.mock("../../../api/branding-assets", () => ({
  readBrandingAsset: vi.fn(async () => {
    throw new Error("no asset");
  }),
}));

const render_ = vi.mocked(renderDocumentPdf);
const context: RequestContext = Object.freeze({
  sessionKey: "s",
  generation: 1,
  userId: 7,
  orgId: 21,
});
const org = {
  id: 21,
  name: "Alpha Trading",
  slug: "alpha",
  currency: "AED",
  address: "Dubai",
  tax_id: "100",
  bank_details: "Bank 1234",
  meta_json: {},
} as unknown as Organization;
const pdf = () => new Blob(["%PDF-1.7"], { type: "application/pdf" });

function wrapper({ children }: { children: ReactNode }) {
  return (
    <WorkspaceContext.Provider value={{ context, organization: org, modules: [], role: "owner" }}>
      {children}
    </WorkspaceContext.Provider>
  );
}

const classic = (kind: "quote" | "invoice" = "quote"): TemplateValue => ({
  config: presetConfig("classic_corporate", kind)!,
  pdfLayout: null,
});
const withAccent = (value: TemplateValue, accentColor: string): TemplateValue => ({
  ...value,
  config: { ...value.config, accentColor },
});

let urls: ReturnType<typeof stubObjectUrls>;
beforeEach(async () => {
  urls = stubObjectUrls();
  render_.mockReset();
  render_.mockImplementation(async () => pdf());
  // The preview loads the PDF builder lazily; have it ready so a fake clock never waits on a module load.
  await import("../pdf");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const specOf = (call: number) => render_.mock.calls[call]![0] as PdfDocumentSpec;

function hook(initial: UseTemplatePreviewOptions) {
  return renderHook((props: UseTemplatePreviewOptions) => useTemplatePreview(props), {
    wrapper,
    initialProps: initial,
  });
}

describe("useTemplatePreview", () => {
  test("draws the sample with the real spec builder: the preview spec is documentPdfSpec over previewDraft", async () => {
    const value = classic();
    const view = hook({ org, kind: "quote", value });
    expect(view.result.current).toMatchObject({ url: null, rendering: true, error: "" });
    await settle();
    expect(render_).toHaveBeenCalledTimes(1);
    expect(specOf(0)).toEqual(documentPdfSpec(org, previewDraft(org, "quote", value)));
    expect(view.result.current).toMatchObject({ url: "blob:preview-1", rendering: false });
  });

  test.each(TEMPLATE_KINDS.flatMap((kind) => STARTERS.map((starter) => [kind, starter] as const)))(
    "%s / %s: createDocumentPdf hands the engine exactly documentPdfSpec(org, previewDraft(...))",
    async (kind, starter) => {
      const value = valueOfStarter(starter, kind);
      const draft = previewDraft(org, kind, value);
      await createDocumentPdf(org, draft, context, () => true);
      expect(specOf(0)).toEqual(documentPdfSpec(org, draft));
    },
  );

  test("settings changes are debounced and only the last one is drawn", async () => {
    const view = hook({ org, kind: "quote", value: classic() });
    await settle();
    render_.mockClear();
    for (const colour of ["#111111", "#222222", "#333333"]) {
      view.rerender({ org, kind: "quote", value: withAccent(classic(), colour) });
      await settle(100);
    }
    expect(render_).not.toHaveBeenCalled();
    expect(view.result.current.rendering).toBe(true);
    await settle(PREVIEW_DEBOUNCE_MS - 100);
    expect(render_).toHaveBeenCalledTimes(1);
    expect(specOf(0).branding.color).toBe("#333333");
    expect(view.result.current.rendering).toBe(false);
  });

  test("the accent colour and the table styles reach the spec", async () => {
    const view = hook({ org, kind: "quote", value: classic() });
    await settle();
    const base = classic();
    view.rerender({
      org,
      kind: "quote",
      value: {
        ...base,
        config: {
          ...base.config,
          accentColor: "#AA0000",
          tableHeaderStyle: "charcoal",
          tableGridStyle: "minimal",
          tableDensity: "relaxed",
        },
      },
    });
    await settle(PREVIEW_DEBOUNCE_MS);
    const spec = specOf(render_.mock.calls.length - 1);
    expect(spec.branding.color).toBe("#AA0000");
    expect(spec.tableStyle).toEqual({ header: "charcoal", grid: "minimal", density: "relaxed" });
  });

  test("a draw that is overtaken is aborted and never shown; the last good frame stays meanwhile", async () => {
    const gates: { signal: AbortSignal; release: () => void }[] = [];
    render_.mockImplementation(
      (_spec, _current, signal) =>
        new Promise<Blob>((resolve) => {
          gates.push({ signal: signal!, release: () => resolve(pdf()) });
        }),
    );
    const view = hook({ org, kind: "quote", value: classic() });
    await settle();
    gates[0]!.release();
    await settle();
    expect(view.result.current.url).toBe("blob:preview-1");

    view.rerender({ org, kind: "quote", value: withAccent(classic(), "#010101") });
    await settle(PREVIEW_DEBOUNCE_MS);
    expect(gates).toHaveLength(2);
    expect(view.result.current).toMatchObject({ url: "blob:preview-1", rendering: true });

    view.rerender({ org, kind: "quote", value: withAccent(classic(), "#020202") });
    expect(gates[1]!.signal.aborted).toBe(true);
    await settle(PREVIEW_DEBOUNCE_MS);
    expect(gates).toHaveLength(3);
    // The overtaken draw finishing late changes nothing.
    gates[1]!.release();
    await settle();
    expect(view.result.current.url).toBe("blob:preview-1");
    expect(urls.create).toHaveBeenCalledTimes(1);
    gates[2]!.release();
    await settle();
    expect(view.result.current).toMatchObject({ url: "blob:preview-2", rendering: false });
  });

  test("every replaced object URL is revoked, and the last one when the page goes away", async () => {
    const view = hook({ org, kind: "quote", value: classic() });
    await settle();
    expect(urls.revoke).not.toHaveBeenCalled();
    view.rerender({ org, kind: "quote", value: withAccent(classic(), "#010101") });
    await settle(PREVIEW_DEBOUNCE_MS);
    expect(urls.revoke).toHaveBeenCalledWith("blob:preview-1");
    expect(urls.revoke).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(urls.revoke).toHaveBeenCalledWith("blob:preview-2");
  });

  test("leaving while a draw is in flight aborts it and creates no URL", async () => {
    let signal: AbortSignal | undefined;
    render_.mockImplementation((_s, _c, s) => {
      signal = s;
      return new Promise<Blob>(() => undefined);
    });
    const view = hook({ org, kind: "quote", value: classic() });
    await settle();
    view.unmount();
    expect(signal?.aborted).toBe(true);
    expect(urls.create).not.toHaveBeenCalled();
  });

  test("a failed draw keeps the last frame, reports the reason and can be retried", async () => {
    const view = hook({ org, kind: "quote", value: classic() });
    await settle();
    render_.mockRejectedValueOnce(new DocumentEngineError("invalid-layout", "A table word cannot fit"));
    view.rerender({ org, kind: "quote", value: withAccent(classic(), "#010101") });
    await settle(PREVIEW_DEBOUNCE_MS);
    expect(view.result.current).toMatchObject({
      url: "blob:preview-1",
      rendering: false,
      error: "A table word cannot fit",
    });
    act(() => view.result.current.retry());
    await settle();
    expect(view.result.current).toMatchObject({ url: "blob:preview-2", error: "" });
  });

  test("an inactive preview does nothing until it is shown, and unchanged settings are not drawn twice", async () => {
    const value = classic();
    const view = hook({ org, kind: "quote", value, active: false });
    await settle(PREVIEW_DEBOUNCE_MS);
    expect(render_).not.toHaveBeenCalled();
    expect(view.result.current.rendering).toBe(false);
    view.rerender({ org, kind: "quote", value, active: true });
    await settle();
    expect(render_).toHaveBeenCalledTimes(1);
    view.rerender({ org, kind: "quote", value, active: false });
    view.rerender({ org, kind: "quote", value, active: true });
    await settle(PREVIEW_DEBOUNCE_MS);
    expect(render_).toHaveBeenCalledTimes(1);
  });

  test("a refreshed organization object with the same settings does not redraw", async () => {
    const value = classic();
    const view = hook({ org, kind: "quote", value });
    await settle();
    view.rerender({ org: { ...org, meta_json: { document_templates: {} } }, kind: "quote", value });
    await settle(PREVIEW_DEBOUNCE_MS);
    expect(render_).toHaveBeenCalledTimes(1);
  });
});

describe("PdfPreviewFrame", () => {
  test("shows the PDF in a titled frame with the sample-data caption and an Updating state", () => {
    const { rerender } = render(
      <PdfPreviewFrame preview={{ url: "blob:x", rendering: false, error: "", retry: vi.fn() }} />,
    );
    const frame = screen.getByTitle(PREVIEW_FRAME_TITLE);
    expect(frame).toHaveAttribute("src", "blob:x");
    expect(PREVIEW_FRAME_TITLE).toBe("Template preview (sample data)");
    expect(screen.getByText(PREVIEW_CAPTION)).toBeVisible();
    expect(screen.queryByText("Updating...")).toBeNull();
    rerender(
      <PdfPreviewFrame preview={{ url: "blob:x", rendering: true, error: "", retry: vi.fn() }} />,
    );
    expect(screen.getByText("Updating...")).toBeVisible();
    expect(screen.getByTitle(PREVIEW_FRAME_TITLE)).toBe(frame);
  });

  test("an error shows with a retry while the last frame stays", async () => {
    const retry = vi.fn();
    vi.useRealTimers();
    render(<PdfPreviewFrame preview={{ url: "blob:x", rendering: false, error: "Not now", retry }} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Not now");
    expect(screen.getByTitle(PREVIEW_FRAME_TITLE)).toBeVisible();
    await userEvent.setup().click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledOnce();
  });

  test("before the first frame a placeholder reports that the preview is being prepared", () => {
    render(<PdfPreviewFrame preview={{ url: null, rendering: true, error: "", retry: vi.fn() }} />);
    expect(screen.queryByTitle(PREVIEW_FRAME_TITLE)).toBeNull();
    expect(screen.getByText("Preparing the preview")).toBeInTheDocument();
  });
});
