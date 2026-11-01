import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ToastProvider, useToast } from "./toast";

function Harness({ onUndo }: { onUndo: () => void }) {
  const toast = useToast();
  return (
    <>
      <button
        onClick={() =>
          toast.notify({
            tone: "success",
            title: "Item archived.",
            action: { label: "Undo", onSelect: onUndo },
          })
        }
      >
        archive
      </button>
      <button onClick={() => toast.notify({ tone: "success", title: "Saved" })}>
        plain
      </button>
    </>
  );
}

describe("toast action", () => {
  it("runs the action once and dismisses the toast", async () => {
    const user = userEvent.setup();
    const onUndo = vi.fn();
    render(
      <ToastProvider>
        <Harness onUndo={onUndo} />
      </ToastProvider>,
    );
    await user.click(screen.getByRole("button", { name: "archive" }));
    expect(screen.getByRole("status")).toHaveTextContent("Item archived.");
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("shows no action button on a plain toast", async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <Harness onUndo={() => undefined} />
      </ToastProvider>,
    );
    await user.click(screen.getByRole("button", { name: "plain" }));
    expect(screen.getByRole("status")).toHaveTextContent("Saved");
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });
});
