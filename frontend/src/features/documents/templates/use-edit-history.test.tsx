import { act, fireEvent, render, renderHook } from "@testing-library/react";
import { Button, Input, Textarea } from "../../../design-system";
import { describe, expect, it, vi } from "vitest";
import {
  COALESCE_MS,
  GESTURE_SOURCE_PREFIX,
  HISTORY_LIMIT,
  useEditHistory,
  useUndoRedoShortcuts,
} from "./use-edit-history";

describe("useEditHistory", () => {
  it("undoes and redoes steps", () => {
    const { result } = renderHook(() => useEditHistory(0));
    expect(result.current.canUndo).toBe(false);
    act(() => result.current.set(1));
    act(() => result.current.set((n) => n + 1));
    expect(result.current.state).toBe(2);
    act(() => result.current.undo());
    expect(result.current.state).toBe(1);
    expect(result.current.canRedo).toBe(true);
    act(() => result.current.redo());
    expect(result.current.state).toBe(2);
    expect(result.current.canRedo).toBe(false);
  });

  it("drops the redo branch on a new edit", () => {
    const { result } = renderHook(() => useEditHistory(0));
    act(() => result.current.set(1));
    act(() => result.current.undo());
    act(() => result.current.set(5));
    expect(result.current.canRedo).toBe(false);
  });

  it("ignores an edit that changes nothing", () => {
    const { result } = renderHook(() => useEditHistory(0));
    act(() => result.current.set(0));
    expect(result.current.canUndo).toBe(false);
  });

  it("caps the history", () => {
    const { result } = renderHook(() => useEditHistory(0));
    for (let i = 1; i <= HISTORY_LIMIT + 20; i++) act(() => result.current.set(i));
    let steps = 0;
    while (result.current.canUndo) {
      act(() => result.current.undo());
      steps++;
    }
    expect(steps).toBe(HISTORY_LIMIT);
    expect(result.current.state).toBe(20);
  });

  it("merges rapid edits from the same source into one step", () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useEditHistory("a"));
      act(() => result.current.set("b", "text"));
      act(() => result.current.set("bc", "text"));
      act(() => result.current.set("bcd", "text"));
      act(() => result.current.undo());
      expect(result.current.state).toBe("a");
      act(() => result.current.redo());
      vi.advanceTimersByTime(COALESCE_MS + 10);
      act(() => result.current.set("bcde", "text"));
      act(() => result.current.undo());
      expect(result.current.state).toBe("bcd");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a gesture source merges its edits into one step however long it pauses, and another gesture is a new step", () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useEditHistory("a"));
      act(() => result.current.set("b", `${GESTURE_SOURCE_PREFIX}one`));
      vi.advanceTimersByTime(COALESCE_MS * 5);
      act(() => result.current.set("c", `${GESTURE_SOURCE_PREFIX}one`));
      vi.advanceTimersByTime(COALESCE_MS * 5);
      act(() => result.current.set("d", `${GESTURE_SOURCE_PREFIX}two`));
      act(() => result.current.undo());
      expect(result.current.state).toBe("c");
      act(() => result.current.undo());
      expect(result.current.state).toBe("a");
      expect(result.current.canUndo).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not merge edits from different or missing sources", () => {
    const { result } = renderHook(() => useEditHistory(0));
    act(() => result.current.set(1, "a"));
    act(() => result.current.set(2, "b"));
    act(() => result.current.set(3));
    act(() => result.current.set(4));
    act(() => result.current.undo());
    expect(result.current.state).toBe(3);
    act(() => result.current.undo());
    expect(result.current.state).toBe(2);
  });

  it("reset clears every step", () => {
    const { result } = renderHook(() => useEditHistory(0));
    act(() => result.current.set(1));
    act(() => result.current.reset(0));
    expect(result.current.state).toBe(0);
    expect(result.current.canUndo).toBe(false);
    expect(result.current.canRedo).toBe(false);
  });
});

function Harness({
  undo,
  redo,
  enabled = true,
}: {
  undo: () => void;
  redo: () => void;
  enabled?: boolean;
}) {
  useUndoRedoShortcuts({ undo, redo }, enabled);
  return (
    <div>
      <Input aria-label="field" />
      <Textarea aria-label="area" />
      <Button type="button">btn</Button>
    </div>
  );
}

describe("useUndoRedoShortcuts", () => {
  it("maps Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z and Ctrl+Y", () => {
    const undo = vi.fn();
    const redo = vi.fn();
    render(<Harness undo={undo} redo={redo} />);
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    fireEvent.keyDown(document.body, { key: "z", metaKey: true });
    expect(undo).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(document.body, { key: "Z", ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(document.body, { key: "y", ctrlKey: true });
    expect(redo).toHaveBeenCalledTimes(2);
  });

  it("is ignored inside text controls and when disabled", () => {
    const undo = vi.fn();
    const redo = vi.fn();
    const { getByLabelText, rerender } = render(<Harness undo={undo} redo={redo} />);
    fireEvent.keyDown(getByLabelText("field"), { key: "z", ctrlKey: true });
    fireEvent.keyDown(getByLabelText("area"), { key: "y", ctrlKey: true });
    expect(undo).not.toHaveBeenCalled();
    expect(redo).not.toHaveBeenCalled();
    rerender(<Harness undo={undo} redo={redo} enabled={false} />);
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    expect(undo).not.toHaveBeenCalled();
  });
});
