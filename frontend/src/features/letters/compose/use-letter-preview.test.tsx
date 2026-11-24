import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Organization } from "../../../api/contracts";
import type { DocumentDraft } from "../../../domain/document";
import {
  LETTER_PREVIEW_DEBOUNCE_MS,
  LETTER_PREVIEW_MAX_DELAY_MS,
  adaptiveDelay,
  useLetterPreview,
  type LetterPdfInput,
} from "./use-letter-preview";

vi.mock("../../../auth/provider", () => ({
  useAuth: () => ({ store: { isCurrent: () => true } }),
}));
vi.mock("../../../app/workspace-context", () => ({
  useWorkspace: () => ({ context: { sessionKey: "s", generation: 1, userId: 1, orgId: 21 } }),
}));

const org = { id: 21, name: "Alpha" } as unknown as Organization;
const input = (body: string): LetterPdfInput => ({
  org,
  draft: { orgId: 21, notes: body } as unknown as DocumentDraft,
  extraContext: { "letter.subject": "Hello" },
});

let urls = 0;
const original = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
beforeEach(() => {
  vi.useFakeTimers();
  urls = 0;
  URL.createObjectURL = () => `blob:draw-${++urls}`;
  URL.revokeObjectURL = () => undefined;
});
afterEach(() => {
  vi.useRealTimers();
  URL.createObjectURL = original.create;
  URL.revokeObjectURL = original.revoke;
});

const settle = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

test("the wait grows with the last draw, floored at 600 ms and capped at 3 s", () => {
  expect(adaptiveDelay(0)).toBe(LETTER_PREVIEW_DEBOUNCE_MS);
  expect(adaptiveDelay(100)).toBe(LETTER_PREVIEW_DEBOUNCE_MS);
  expect(adaptiveDelay(300)).toBe(LETTER_PREVIEW_DEBOUNCE_MS);
  expect(adaptiveDelay(1000)).toBe(2000);
  expect(adaptiveDelay(20_000)).toBe(LETTER_PREVIEW_MAX_DELAY_MS);
  expect(adaptiveDelay(Number.NaN)).toBe(LETTER_PREVIEW_DEBOUNCE_MS);
  // A caller's own floor (the `debounceMs` argument) is never undercut by the cap.
  expect(adaptiveDelay(0, 5000)).toBe(5000);
});

test("after a slow draw the next one waits twice as long, after a quick one 600 ms", async () => {
  let clock = 0;
  const render = vi.fn(async () => {
    clock += 1000; // this draw "took" 1 s
    return new Blob(["%PDF"]);
  });
  const deps = { render, countPages: async () => 1, now: () => clock };
  const { result, rerender } = renderHook(({ value }) => useLetterPreview(value, true, 600, deps), {
    initialProps: { value: input("a") },
  });
  await settle(10);
  expect(render).toHaveBeenCalledTimes(1);
  expect(result.current.url).toBe("blob:draw-1");

  rerender({ value: input("ab") });
  await settle(1500); // 2 x 1 s = 2 s are owed, not 600 ms
  expect(render).toHaveBeenCalledTimes(1);
  await settle(600);
  expect(render).toHaveBeenCalledTimes(2);
  expect(result.current.url).toBe("blob:draw-2");

  // A quick draw brings the wait back down to the floor.
  render.mockImplementation(async () => new Blob(["%PDF"]));
  rerender({ value: input("abc") });
  await settle(2100);
  expect(render).toHaveBeenCalledTimes(3);
  rerender({ value: input("abcd") });
  await settle(590);
  expect(render).toHaveBeenCalledTimes(3);
  await settle(20);
  expect(render).toHaveBeenCalledTimes(4);
});

test("a draw that finishes after a newer one started never replaces the newer picture", async () => {
  const pending: Array<(blob: Blob) => void> = [];
  const render = vi.fn(
    () => new Promise<Blob>((resolve) => { pending.push(resolve); }),
  );
  const deps = { render, countPages: async () => 1, now: () => 0 };
  const { result, rerender } = renderHook(({ value }) => useLetterPreview(value, true, 600, deps), {
    initialProps: { value: input("a") },
  });
  await settle(10);
  expect(render).toHaveBeenCalledTimes(1);

  // The first draw is still running when the letter changes: it is overtaken.
  rerender({ value: input("ab") });
  await settle(10);
  await act(async () => { pending[0]!(new Blob(["old"])); });
  await settle(10);
  expect(result.current.url).toBeNull();
  expect(result.current.rendering).toBe(true);

  await settle(600);
  expect(render).toHaveBeenCalledTimes(2);
  await act(async () => { pending[1]!(new Blob(["new"])); });
  await settle(10);
  expect(result.current.url).toBe("blob:draw-1");
  expect(urls).toBe(1);
  expect(result.current.rendering).toBe(false);

  // A late result from the overtaken draw is ignored as well.
  await act(async () => { pending[0]!(new Blob(["late"])); });
  await settle(10);
  expect(urls).toBe(1);
});

test("inputs that are equal but rebuilt draw nothing again", async () => {
  const render = vi.fn(async () => new Blob(["%PDF"]));
  const deps = { render, countPages: async () => 1, now: () => 0 };
  const { rerender } = renderHook(({ value }) => useLetterPreview(value, true, 600, deps), {
    initialProps: { value: input("same") },
  });
  await settle(10);
  expect(render).toHaveBeenCalledTimes(1);
  rerender({ value: input("same") });
  await settle(5000);
  expect(render).toHaveBeenCalledTimes(1);
});

test("an idle (inactive) preview draws nothing", async () => {
  const render = vi.fn(async () => new Blob(["%PDF"]));
  renderHook(() => useLetterPreview(input("x"), false, 600, { render }));
  await settle(5000);
  expect(render).not.toHaveBeenCalled();
});
