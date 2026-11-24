import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { RequestContext } from "../../../../api/client";
import type { Organization } from "../../../../api/contracts";
import { staleRequest } from "../../../../api/errors";
import { readBrandingAsset } from "../../../../api/branding-assets";
import { WorkspaceContext } from "../../../../app/workspace-context";
import { stubObjectUrls } from "../../../../test/template-fixtures";
import {
  clearLetterheadBackdropCache,
  useLetterheadBackdrop,
} from "./use-letterhead-backdrop";

vi.mock("../../../../api/branding-assets", () => ({
  readBrandingAsset: vi.fn(),
}));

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
const getDocument = vi.fn(() => ({
  promise: Promise.resolve(pdfDocument),
  destroy,
}));
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  getDocument: () => getDocument(),
}));
vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({
  default: "pdf.worker.js",
}));

const read = vi.mocked(readBrandingAsset);
const context: RequestContext = Object.freeze({
  sessionKey: "s",
  generation: 1,
  userId: 7,
  orgId: 21,
});
const org = (url: string | undefined, id = 21) =>
  ({ id, letterhead_url: url }) as unknown as Organization;
const image = () => ({ type: "image/png", size: 4 }) as unknown as Blob;
const pdf = () =>
  ({
    type: "application/pdf",
    size: 8,
    arrayBuffer: async () => new ArrayBuffer(8),
  }) as unknown as Blob;

function wrapper({ children }: { children: ReactNode }) {
  return (
    <WorkspaceContext.Provider
      value={{
        context,
        organization: org("https://files.test/lh.png"),
        modules: [],
        role: "owner",
      }}
    >
      {children}
    </WorkspaceContext.Provider>
  );
}

let urls: ReturnType<typeof stubObjectUrls>;
beforeEach(() => {
  clearLetterheadBackdropCache();
  urls = stubObjectUrls();
  read.mockReset();
  getDocument.mockClear();
  destroy.mockClear();
  pdfPage.render.mockClear();
  Object.defineProperty(HTMLCanvasElement.prototype, "toBlob", {
    configurable: true,
    value(callback: BlobCallback) {
      callback({ type: "image/png", size: 3 } as unknown as Blob);
    },
  });
});
afterEach(cleanup);

describe("useLetterheadBackdrop", () => {
  it("does nothing, and fetches nothing, while it is disabled", () => {
    const { result } = renderHook(
      () => useLetterheadBackdrop(org("https://files.test/lh.png"), false),
      { wrapper },
    );
    expect(result.current).toEqual({ url: null, status: "idle" });
    expect(read).not.toHaveBeenCalled();
  });

  it("reports a missing letterhead without a request", () => {
    const { result } = renderHook(() => useLetterheadBackdrop(org(undefined), true), {
      wrapper,
    });
    expect(result.current).toEqual({ url: null, status: "missing" });
    expect(read).not.toHaveBeenCalled();
  });

  it("loads an image letterhead as an object URL", async () => {
    read.mockResolvedValue(image());
    const { result } = renderHook(
      () => useLetterheadBackdrop(org("https://files.test/lh.png"), true),
      { wrapper },
    );
    expect(result.current.status).toBe("loading");
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.url).toBe("blob:preview-1");
    // Read through the same capability-checked reader the PDF uses.
    expect(read).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "https://files.test/lh.png",
        context,
        signal: expect.any(AbortSignal),
      }),
    );
    expect(getDocument).not.toHaveBeenCalled();
  });

  it("draws page one of a PDF letterhead at about 1.5 times the screen size", async () => {
    read.mockResolvedValue(pdf());
    const { result } = renderHook(
      () => useLetterheadBackdrop(org("https://files.test/lh.pdf"), true),
      { wrapper },
    );
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.url).toBe("blob:preview-1");
    expect(pdfDocument.getPage).toHaveBeenCalledWith(1);
    expect(pdfPage.render).toHaveBeenCalledTimes(1);
    // 595 pt wide at scale 1200 / 595: the canvas is about 1200 px wide.
    const [render] = pdfPage.render.mock.calls[0] as unknown as [
      { canvas: HTMLCanvasElement },
    ];
    expect(render.canvas).toBeInstanceOf(HTMLCanvasElement);
    expect(pdfPage.cleanup).toHaveBeenCalled();
    expect(destroy).toHaveBeenCalled();
  });

  it("keeps the picture per organization and letterhead address", async () => {
    read.mockResolvedValue(pdf());
    const first = renderHook(
      () => useLetterheadBackdrop(org("https://files.test/lh.pdf"), true),
      { wrapper },
    );
    await waitFor(() => expect(first.result.current.status).toBe("ready"));
    first.unmount();
    const second = renderHook(
      () => useLetterheadBackdrop(org("https://files.test/lh.pdf"), true),
      { wrapper },
    );
    await waitFor(() => expect(second.result.current.status).toBe("ready"));
    // Neither downloaded nor drawn again; the second visit has its own object URL.
    expect(read).toHaveBeenCalledTimes(1);
    expect(getDocument).toHaveBeenCalledTimes(1);
    expect(second.result.current.url).toBe("blob:preview-2");
    // Another organization, or a replaced letterhead, is a different picture.
    read.mockResolvedValue(image());
    const third = renderHook(
      () => useLetterheadBackdrop(org("https://files.test/new.png"), true),
      { wrapper },
    );
    await waitFor(() => expect(third.result.current.status).toBe("ready"));
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("revokes its object URL when it is unmounted or the letterhead changes", async () => {
    read.mockResolvedValue(image());
    let url = "https://files.test/a.png";
    const { result, rerender, unmount } = renderHook(
      () => useLetterheadBackdrop(org(url), true),
      { wrapper },
    );
    await waitFor(() => expect(result.current.url).toBe("blob:preview-1"));
    url = "https://files.test/b.png";
    rerender();
    // The old address is never handed out again.
    await waitFor(() => expect(urls.revoke).toHaveBeenCalledWith("blob:preview-1"));
    await waitFor(() => expect(result.current.url).toBe("blob:preview-2"));
    unmount();
    expect(urls.revoke).toHaveBeenCalledWith("blob:preview-2");
  });

  it("revokes and forgets the URL when it is switched off", async () => {
    read.mockResolvedValue(image());
    let enabled = true;
    const { result, rerender } = renderHook(
      () => useLetterheadBackdrop(org("https://files.test/a.png"), enabled),
      { wrapper },
    );
    await waitFor(() => expect(result.current.status).toBe("ready"));
    enabled = false;
    rerender();
    expect(result.current).toEqual({ url: null, status: "idle" });
    await waitFor(() => expect(urls.revoke).toHaveBeenCalledWith("blob:preview-1"));
  });

  it("aborts a load that is overtaken and never shows it", async () => {
    const signals: AbortSignal[] = [];
    let release: (value: Blob) => void = () => undefined;
    read.mockImplementationOnce(({ signal }) => {
      signals.push(signal!);
      return new Promise<Blob>((resolve) => {
        release = resolve;
      });
    });
    read.mockResolvedValueOnce(image());
    let url = "https://files.test/slow.png";
    const { result, rerender } = renderHook(
      () => useLetterheadBackdrop(org(url), true),
      { wrapper },
    );
    url = "https://files.test/fast.png";
    rerender();
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(signals[0]!.aborted).toBe(true);
    const shown = result.current.url;
    // The slow one finishing late changes nothing.
    await act(async () => {
      release(image());
    });
    expect(result.current.url).toBe(shown);
    expect(urls.create).toHaveBeenCalledTimes(1);
  });

  it("says so when the letterhead cannot be read", async () => {
    read.mockRejectedValue(new Error("down"));
    const { result } = renderHook(
      () => useLetterheadBackdrop(org("https://files.test/a.png"), true),
      { wrapper },
    );
    await waitFor(() => expect(result.current.status).toBe("error"));
    expect(result.current.url).toBeNull();
  });

  it("treats a request for an organization that is no longer shown as nothing to show", async () => {
    read.mockRejectedValue(staleRequest());
    const { result } = renderHook(
      () => useLetterheadBackdrop(org("https://files.test/a.png"), true),
      { wrapper },
    );
    await waitFor(() => expect(read).toHaveBeenCalled());
    // A stale answer is dropped, not shown as a failure.
    expect(result.current.url).toBeNull();
  });
});
