/* eslint-disable local/feature-policy -- the tests type user-chosen document colours (user data, not theme colours) */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { RequestContext } from "../../../api/client";
import type { Organization } from "../../../api/contracts";
import { WorkspaceContext } from "../../../app/workspace-context";
import { stubObjectUrls } from "../../../test/template-fixtures";
import { createDocumentPdf } from "../pdf";
import { designById } from "./template-model";
import { valueOfDesign } from "./template-value";
import {
  MAX_CONCURRENT_THUMBNAILS,
  THUMBNAIL_CACHE_LIMIT,
  brandKey,
  resetThumbnails,
  runThumbnailJob,
  thumbnailCacheKey,
  thumbnailCacheSize,
  thumbnailQueueState,
  useTemplateThumbnail,
  type UseTemplateThumbnailOptions,
} from "./use-template-thumbnail";

vi.mock("../../../auth/provider", () => ({
  useAuth: () => ({ store: { isCurrent: () => true } }),
}));
vi.mock("../pdf", () => ({ createDocumentPdf: vi.fn() }));

const pdfPage = {
  getViewport: vi.fn(({ scale }: { scale: number }) => ({
    width: 595 * scale,
    height: 842 * scale,
  })),
  render: vi.fn(() => ({ promise: Promise.resolve(), cancel: vi.fn() })),
  cleanup: vi.fn(),
};
const pdfDocument = { getPage: vi.fn(async () => pdfPage) };
const destroy = vi.fn(async () => undefined);
const getDocument = vi.fn((options?: unknown): { promise: Promise<unknown>; destroy: typeof destroy; options?: unknown } => ({ options,
  promise: Promise.resolve(pdfDocument),
  destroy,
}));
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  getDocument: (options: unknown) => getDocument(options),
}));
vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({
  default: "pdf.worker.js",
}));

const render_ = vi.mocked(createDocumentPdf);
const context: RequestContext = Object.freeze({
  sessionKey: "s",
  generation: 1,
  userId: 7,
  orgId: 21,
});
const org = (patch: Record<string, unknown> = {}) =>
  ({
    id: 21,
    name: "Alpha Trading",
    slug: "alpha",
    currency: "AED",
    address: "Dubai",
    tax_id: "100",
    bank_details: "Bank 1234",
    logo_url: "https://files.test/logo.png",
    meta_json: {},
    ...patch,
  }) as unknown as Organization;
const value = valueOfDesign(designById("quotation")!, "quote");
const pdf = () =>
  ({
    type: "application/pdf",
    size: 8,
    arrayBuffer: async () => new ArrayBuffer(8),
  }) as unknown as Blob;

function wrapper({ children }: { children: ReactNode }) {
  return (
    <WorkspaceContext.Provider
      value={{ context, organization: org(), modules: [], role: "owner" }}
    >
      {children}
    </WorkspaceContext.Provider>
  );
}

/** An IntersectionObserver the test drives by hand. */
class FakeObserver {
  static all: FakeObserver[] = [];
  nodes = new Set<Element>();
  disconnected = false;
  constructor(readonly callback: IntersectionObserverCallback) {
    FakeObserver.all.push(this);
  }
  observe(node: Element) {
    this.nodes.add(node);
  }
  disconnect() {
    this.disconnected = true;
    this.nodes.clear();
  }
  unobserve() {}
  takeRecords() {
    return [];
  }
  fire(isIntersecting: boolean) {
    this.callback(
      [...this.nodes].map(
        (target) => ({ target, isIntersecting }) as IntersectionObserverEntry,
      ),
      this as unknown as IntersectionObserver,
    );
  }
}
/** Shows or hides every card that is being watched. */
const scrollTo = (isIntersecting: boolean) =>
  act(() => {
    for (const observer of FakeObserver.all)
      if (!observer.disconnected) observer.fire(isIntersecting);
  });

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
};

let urls: ReturnType<typeof stubObjectUrls>;
beforeEach(async () => {
  resetThumbnails();
  // Load the mocked engine module before any card asks for it: two first-time dynamic imports at once can race.
  await import("../pdf");
  FakeObserver.all = [];
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  urls = stubObjectUrls();
  render_.mockReset();
  render_.mockImplementation(async () => pdf());
  getDocument.mockClear();
  destroy.mockClear();
  pdfPage.render.mockClear();
  pdfPage.getViewport.mockClear();
  Object.defineProperty(HTMLCanvasElement.prototype, "toBlob", {
    configurable: true,
    value(callback: BlobCallback) {
      callback({ type: "image/png", size: 3 } as unknown as Blob);
    },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const options = (
  patch: Partial<UseTemplateThumbnailOptions> = {},
): UseTemplateThumbnailOptions => ({
  org: org(),
  kind: "quote",
  value,
  enabled: true,
  id: "template:t1",
  version: 1,
  ...patch,
});

/** Mounts a card's hook and attaches it to an element, as the card does. */
function mount(initial: UseTemplateThumbnailOptions = options()) {
  const view = renderHook((props: UseTemplateThumbnailOptions) => useTemplateThumbnail(props), {
    wrapper,
    initialProps: initial,
  });
  act(() => view.result.current.watch(document.createElement("div")));
  return view;
}

describe("the shared queue", () => {
  it("runs at most two jobs at a time and starts the next as one finishes", async () => {
    expect(MAX_CONCURRENT_THUMBNAILS).toBe(2);
    const gates = Array.from({ length: 5 }, () => deferred<number>());
    const started: number[] = [];
    let peak = 0;
    const jobs = gates.map((gate, index) =>
      runThumbnailJob(async () => {
        started.push(index);
        peak = Math.max(peak, thumbnailQueueState().running);
        return gate.promise;
      }),
    );
    await waitFor(() => expect(started).toEqual([0, 1]));
    expect(thumbnailQueueState()).toEqual({ running: 2, waiting: 3 });
    gates[0]!.resolve(10);
    expect(await jobs[0]!.promise).toBe(10);
    await waitFor(() => expect(started).toEqual([0, 1, 2]));
    gates[1]!.resolve(11);
    gates[2]!.resolve(12);
    await waitFor(() => expect(started).toEqual([0, 1, 2, 3, 4]));
    gates[3]!.resolve(13);
    gates[4]!.resolve(14);
    expect(await Promise.all(jobs.map((job) => job.promise))).toEqual([10, 11, 12, 13, 14]);
    expect(peak).toBeLessThanOrEqual(2);
    expect(thumbnailQueueState()).toEqual({ running: 0, waiting: 0 });
  });

  it("a job cancelled before its turn never starts and rejects as an abort", async () => {
    const gates = [deferred<void>(), deferred<void>()];
    const blockers = gates.map((gate) => runThumbnailJob(() => gate.promise));
    const task = vi.fn(async () => "never");
    const waitingJob = runThumbnailJob(task);
    expect(thumbnailQueueState().waiting).toBe(1);
    waitingJob.cancel();
    await expect(waitingJob.promise).rejects.toMatchObject({ name: "AbortError" });
    expect(thumbnailQueueState().waiting).toBe(0);
    gates.forEach((gate) => gate.resolve());
    await Promise.all(blockers.map((job) => job.promise));
    expect(task).not.toHaveBeenCalled();
  });

  it("a running job gets an aborted signal and keeps its slot until it settles", async () => {
    const gate = deferred<void>();
    let signal!: AbortSignal;
    const running = runThumbnailJob(async (given) => {
      signal = given;
      await gate.promise;
    });
    const other = deferred<void>();
    runThumbnailJob(() => other.promise);
    const third = vi.fn(async () => undefined);
    const queued = runThumbnailJob(third);
    await waitFor(() => expect(signal).toBeDefined());
    running.cancel();
    expect(signal.aborted).toBe(true);
    expect(third).not.toHaveBeenCalled();
    gate.resolve();
    await running.promise;
    await queued.promise;
    expect(third).toHaveBeenCalledTimes(1);
    other.resolve();
  });

  it("a job that throws frees its slot", async () => {
    const failing = runThumbnailJob(async () => {
      throw new Error("boom");
    });
    await expect(failing.promise).rejects.toThrow("boom");
    expect(thumbnailQueueState().running).toBe(0);
  });
});

describe("useTemplateThumbnail", () => {
  it("draws only while the card is on screen", async () => {
    const { result } = mount();
    expect(result.current.status).toBe("idle");
    expect(render_).not.toHaveBeenCalled();
    scrollTo(true);
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(render_).toHaveBeenCalledTimes(1);
    expect(result.current.url).toBe("blob:preview-1");
  });

  it("renders the real engine over the labelled sample document and takes page one at about 240 px", async () => {
    const { result } = mount();
    scrollTo(true);
    await waitFor(() => expect(result.current.status).toBe("ready"));
    const [organization, draft, requestContext] = render_.mock.calls[0]!;
    expect(organization.id).toBe(21);
    expect(requestContext).toBe(context);
    // The sample data is labelled; the organization side is the real one.
    expect(draft.reference).toBe("SAMPLE-001");
    expect(draft.clientName).toBe("Sample Client");
    expect(pdfPage.getViewport).toHaveBeenLastCalledWith({ scale: 240 / 595 });
    expect(getDocument).toHaveBeenCalledTimes(1);
    expect(destroy).toHaveBeenCalled();
  });

  it("a card that is not enabled draws nothing even when it is on screen", () => {
    const { result } = mount(options({ enabled: false }));
    scrollTo(true);
    expect(result.current.status).toBe("idle");
    expect(render_).not.toHaveBeenCalled();
    expect(FakeObserver.all).toHaveLength(0);
  });

  it("only the cards on screen are drawn", async () => {
    const first = mount(options({ id: "template:a" }));
    const second = mount(options({ id: "template:b" }));
    // Only the first card's element is intersecting.
    act(() => FakeObserver.all[0]!.fire(true));
    await waitFor(() => expect(first.result.current.status).toBe("ready"));
    expect(second.result.current.status).toBe("idle");
    expect(render_).toHaveBeenCalledTimes(1);
  });

  it("draws at most two at once across all cards and the rest wait their turn", async () => {
    const gates = Array.from({ length: 4 }, () => deferred<Blob>());
    let calls = 0;
    render_.mockImplementation(() => gates[calls++]!.promise);
    const cards = Array.from({ length: 4 }, (_, index) => mount(options({ id: `template:c${index}` })));
    scrollTo(true);
    await waitFor(() => expect(render_).toHaveBeenCalledTimes(2));
    expect(cards.map((card) => card.result.current.status)).toEqual(["loading", "loading", "loading", "loading"]);
    gates[0]!.resolve(pdf());
    await waitFor(() => expect(cards[0]!.result.current.status).toBe("ready"));
    await waitFor(() => expect(render_).toHaveBeenCalledTimes(3));
    expect(thumbnailQueueState().running).toBeLessThanOrEqual(2);
    gates[1]!.resolve(pdf());
    gates[2]!.resolve(pdf());
    gates[3]!.resolve(pdf());
    await waitFor(() => expect(cards.map((card) => card.result.current.status)).toEqual(["ready", "ready", "ready", "ready"]));
  });

  it("a card that scrolls away before its turn is dropped from the queue", async () => {
    const gates = [deferred<Blob>(), deferred<Blob>()];
    let calls = 0;
    render_.mockImplementation(() => (calls < 2 ? gates[calls++]!.promise : Promise.resolve(pdf())));
    const busy = [mount(options({ id: "template:a" })), mount(options({ id: "template:b" }))];
    const late = mount(options({ id: "template:late" }));
    scrollTo(true);
    await waitFor(() => expect(render_).toHaveBeenCalledTimes(2));
    expect(thumbnailQueueState().waiting).toBe(1);
    // The late card leaves the screen while it still waits.
    act(() => FakeObserver.all[2]!.fire(false));
    await waitFor(() => expect(thumbnailQueueState().waiting).toBe(0));
    gates.forEach((gate) => gate.resolve(pdf()));
    await waitFor(() => expect(busy[0]!.result.current.status).toBe("ready"));
    expect(render_).toHaveBeenCalledTimes(2);
    expect(late.result.current.status).toBe("idle");
  });

  it("serves a second card with the same template, version and branding from the cache", async () => {
    const first = mount();
    scrollTo(true);
    await waitFor(() => expect(first.result.current.status).toBe("ready"));
    expect(thumbnailCacheSize()).toBe(1);
    first.unmount();
    const second = mount();
    scrollTo(true);
    await waitFor(() => expect(second.result.current.status).toBe("ready"));
    expect(render_).toHaveBeenCalledTimes(1);
    expect(getDocument).toHaveBeenCalledTimes(1);
    // The new card made its own object URL.
    expect(second.result.current.url).toBe("blob:preview-2");
  });

  it("draws again for another version, another template or another organization", async () => {
    const view = mount();
    scrollTo(true);
    await waitFor(() => expect(view.result.current.status).toBe("ready"));
    view.rerender(options({ version: 2 }));
    await waitFor(() => expect(render_).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(view.result.current.status).toBe("ready"));
    view.rerender(options({ version: 2, id: "starter:quotation" }));
    await waitFor(() => expect(render_).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(view.result.current.status).toBe("ready"));
    view.rerender(options({ version: 2, id: "starter:quotation", org: org({ id: 22 }) }));
    await waitFor(() => expect(render_).toHaveBeenCalledTimes(4));
  });

  it("draws again when the branding changes, and only then", async () => {
    const view = mount();
    scrollTo(true);
    await waitFor(() => expect(view.result.current.status).toBe("ready"));
    // A refreshed organization object with the same branding is a cache hit.
    view.rerender(options({ org: org() }));
    await waitFor(() => expect(view.result.current.status).toBe("ready"));
    expect(render_).toHaveBeenCalledTimes(1);
    for (const [field, next] of [
      ["name", "Alpha Trading LLC"],
      ["logo_url", "https://files.test/new-logo.png"],
      ["letterhead_url", "https://files.test/letterhead.pdf"],
      ["brand_color", "#112233"],
      ["name_arabic", "ألفا"],
      ["tagline", "We build"],
      ["address", "Abu Dhabi"],
      ["tax_id", "200"],
    ] as const) {
      const before = render_.mock.calls.length;
      view.rerender(options({ org: org({ [field]: next }) }));
      await waitFor(() => expect(render_).toHaveBeenCalledTimes(before + 1));
      await waitFor(() => expect(view.result.current.status).toBe("ready"));
    }
  });

  it("the cache key is organization, template or starter, version and a hash of the branding", () => {
    expect(thumbnailCacheKey(org(), "template:t1", 3)).toBe(`21:template:t1:3:${brandKey(org())}`);
    expect(brandKey(org())).toMatch(/^[0-9a-f]{8}$/);
    expect(brandKey(org({ tagline: "x" }))).not.toBe(brandKey(org()));
    expect(brandKey(org({ unrelated: "x" }))).toBe(brandKey(org()));
  });

  it("keeps the 60 most recently used pictures and forgets the oldest", async () => {
    expect(THUMBNAIL_CACHE_LIMIT).toBe(60);
    const view = mount(options({ id: "template:n0" }));
    scrollTo(true);
    await waitFor(() => expect(view.result.current.status).toBe("ready"));
    for (let index = 1; index <= THUMBNAIL_CACHE_LIMIT; index += 1) {
      view.rerender(options({ id: `template:n${index}` }));
      await waitFor(() => expect(render_).toHaveBeenCalledTimes(index + 1));
      await waitFor(() => expect(view.result.current.status).toBe("ready"));
    }
    expect(thumbnailCacheSize()).toBe(THUMBNAIL_CACHE_LIMIT);
    // The first picture was pushed out, the latest are still there.
    const before = render_.mock.calls.length;
    view.rerender(options({ id: "template:n60" }));
    await waitFor(() => expect(view.result.current.status).toBe("ready"));
    expect(render_).toHaveBeenCalledTimes(before);
    view.rerender(options({ id: "template:n0" }));
    await waitFor(() => expect(render_).toHaveBeenCalledTimes(before + 1));
  });

  it("revokes its object URL when the card goes away, and when it is replaced", async () => {
    const view = mount();
    scrollTo(true);
    await waitFor(() => expect(view.result.current.status).toBe("ready"));
    expect(urls.revoke).not.toHaveBeenCalled();
    view.rerender(options({ version: 2 }));
    await waitFor(() => expect(urls.revoke).toHaveBeenCalledWith("blob:preview-1"));
    await waitFor(() => expect(view.result.current.url).toBe("blob:preview-2"));
    view.unmount();
    expect(urls.revoke).toHaveBeenCalledWith("blob:preview-2");
  });

  it("revokes the picture when the card leaves the screen", async () => {
    const view = mount();
    scrollTo(true);
    await waitFor(() => expect(view.result.current.status).toBe("ready"));
    scrollTo(false);
    expect(urls.revoke).toHaveBeenCalledWith("blob:preview-1");
    expect(view.result.current).toMatchObject({ status: "idle", url: null });
  });

  it("aborts a render that is under way when the card unmounts, and never shows it", async () => {
    let signal!: AbortSignal;
    const gate = deferred<Blob>();
    render_.mockImplementation(async (_org, _draft, _context, _current, given) => {
      signal = given!;
      return gate.promise;
    });
    const view = mount();
    scrollTo(true);
    await waitFor(() => expect(signal).toBeDefined());
    view.unmount();
    expect(signal.aborted).toBe(true);
    gate.resolve(pdf());
    await act(async () => {
      await Promise.resolve();
    });
    expect(urls.create).not.toHaveBeenCalled();
    expect(thumbnailCacheSize()).toBe(0);
    expect(getDocument).not.toHaveBeenCalled();
  });

  it("stops watching the card when it unmounts", () => {
    const view = mount();
    view.unmount();
    expect(FakeObserver.all.every((observer) => observer.disconnected)).toBe(true);
  });

  it("falls back (status failed) when the engine cannot draw the page, and does not retry on its own", async () => {
    render_.mockRejectedValue(new Error("engine said no"));
    const view = mount();
    scrollTo(true);
    await waitFor(() => expect(view.result.current.status).toBe("failed"));
    expect(view.result.current.url).toBeNull();
    expect(urls.create).not.toHaveBeenCalled();
    expect(render_).toHaveBeenCalledTimes(1);
    expect(thumbnailQueueState()).toEqual({ running: 0, waiting: 0 });
  });

  it("falls back when pdf.js cannot draw it", async () => {
    getDocument.mockImplementationOnce(() => ({
      promise: Promise.reject(new Error("bad pdf")) as never,
      destroy,
    }));
    const view = mount();
    scrollTo(true);
    await waitFor(() => expect(view.result.current.status).toBe("failed"));
  });

  it("falls back when the canvas gives no picture", async () => {
    Object.defineProperty(HTMLCanvasElement.prototype, "toBlob", {
      configurable: true,
      value(callback: BlobCallback) {
        callback(null);
      },
    });
    const view = mount();
    scrollTo(true);
    await waitFor(() => expect(view.result.current.status).toBe("failed"));
  });

  it("a failure does not poison the queue: the next card is still drawn", async () => {
    render_.mockRejectedValueOnce(new Error("first fails"));
    const failing = mount(options({ id: "template:bad" }));
    const fine = mount(options({ id: "template:good" }));
    scrollTo(true);
    await waitFor(() => expect(failing.result.current.status).toBe("failed"));
    await waitFor(() => expect(fine.result.current.status).toBe("ready"));
  });

  it("without IntersectionObserver the card stays a text card (status failed) and nothing is drawn", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const { result } = renderHook(() => useTemplateThumbnail(options()), { wrapper });
    expect(result.current.status).toBe("failed");
    expect(render_).not.toHaveBeenCalled();
  });

  it("retains skipped-logo branding warnings across initial render and cache hits", async () => {
    render_.mockImplementationOnce(async (_org, _draft, _ctx, _cur, _sig, _saved, _extra, onWarning) => {
      onWarning?.("Your organization's company logo is a PDF and was skipped.");
      return pdf();
    });
    const first = mount();
    scrollTo(true);
    await waitFor(() => expect(first.result.current.status).toBe("ready"));
    expect(first.result.current.warning).toContain("company logo is a PDF");

    const second = mount();
    scrollTo(true);
    await waitFor(() => expect(second.result.current.status).toBe("ready"));
    expect(second.result.current.warning).toContain("company logo is a PDF");
    expect(render_).toHaveBeenCalledTimes(1);
  });
});
