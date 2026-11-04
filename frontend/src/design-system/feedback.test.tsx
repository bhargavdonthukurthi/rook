import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConfirmDialog, Dialog, FormDialog } from "./dialogs";
import { Input } from "./controls";
import {
  Skeleton,
  SkeletonCard,
  SkeletonStat,
  SkeletonTableRows,
  SkeletonText,
} from "./skeleton";
import { ToastProvider, useToast } from "./toast";

function ToastHarness() {
  const toast = useToast();
  return (
    <>
      <button
        onClick={() =>
          toast.notify({
            tone: "success",
            title: "Saved",
            description: "Done.",
          })
        }
      >
        success
      </button>
      <button onClick={() => toast.notify({ tone: "error", title: "Failed" })}>
        error
      </button>
      <button
        onClick={() => {
          for (let i = 1; i <= 4; i += 1) {
            toast.notify({ tone: "info", title: `Item ${i}` });
          }
        }}
      >
        many
      </button>
      <button onClick={toast.clear}>clear</button>
    </>
  );
}

describe("toast", () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  it("uses status for non-errors and alert for errors", async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ToastHarness />
      </ToastProvider>,
    );
    await user.click(screen.getByRole("button", { name: "success" }));
    expect(screen.getByRole("status")).toHaveTextContent("Saved");
    expect(screen.queryByRole("alert")).toBeNull();
    await user.click(screen.getByRole("button", { name: "error" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Failed");
  });
  it("limits visible toasts to three and promotes queued ones on dismiss", async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ToastHarness />
      </ToastProvider>,
    );
    await user.click(screen.getByRole("button", { name: "many" }));
    expect(screen.getAllByRole("status")).toHaveLength(3);
    expect(screen.queryByText("Item 4")).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "Dismiss notification: Item 1" }),
    );
    expect(screen.getAllByRole("status")).toHaveLength(3);
    expect(screen.getByText("Item 4")).toBeVisible();
    expect(screen.queryByText("Item 1")).toBeNull();
  });
  it("auto-dismisses non-errors after 5s, pauses on hover, and keeps errors", () => {
    vi.useFakeTimers();
    render(
      <ToastProvider>
        <ToastHarness />
      </ToastProvider>,
    );
    act(() => screen.getByRole("button", { name: "success" }).click());
    act(() => screen.getByRole("button", { name: "error" }).click());
    const success = screen.getByRole("status");
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    // Hovering freezes the remaining 2s.
    act(() => {
      success.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    expect(success).toBeVisible();
    act(() => {
      vi.advanceTimersByTime(10000);
    });
    expect(screen.getByRole("status")).toHaveTextContent("Saved");
    act(() => {
      success.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    });
    act(() => {
      vi.advanceTimersByTime(2100);
    });
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("Failed");
  });
  it("dismisses on close and clears everything for tenant switches", async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ToastHarness />
      </ToastProvider>,
    );
    await user.click(screen.getByRole("button", { name: "error" }));
    await user.click(
      screen.getByRole("button", { name: "Dismiss notification: Failed" }),
    );
    expect(screen.queryByRole("alert")).toBeNull();
    await user.click(screen.getByRole("button", { name: "many" }));
    await user.click(screen.getByRole("button", { name: "clear" }));
    expect(screen.queryByRole("status")).toBeNull();
  });
  it("requires a provider", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(() => render(<ToastHarness />)).toThrow(/ToastProvider/);
    spy.mockRestore();
  });
});

describe("skeleton", () => {
  it("hides placeholders from assistive tech and announces one polite label", () => {
    const { container } = render(
      <>
        <Skeleton />
        <SkeletonText label="Loading text" />
        <SkeletonTableRows label="Loading rows" />
        <SkeletonStat label="Loading stat" />
        <SkeletonCard label="Loading card" />
      </>,
    );
    expect(screen.getAllByRole("status")).toHaveLength(4);
    expect(screen.getByText("Loading rows")).toHaveClass("sr-only");
    const blocks = container.querySelectorAll(".skeleton-block");
    expect(blocks.length).toBeGreaterThan(0);
    blocks.forEach((block) => {
      expect(block.closest('[aria-hidden="true"]')).not.toBeNull();
    });
  });
  it("renders no status when the consumer supplies none", () => {
    render(<SkeletonText />);
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("Dialog dirty close", () => {
  function Example({ dirty }: { dirty: boolean }) {
    const [closed, setClosed] = useState(0);
    return (
      <>
        <Dialog
          trigger={<button>Open</button>}
          title="Edit client"
          description="Update details"
          dirty={dirty}
          size="lg"
          onOpenChange={(open) => !open && setClosed((count) => count + 1)}
        >
          <Input aria-label="Name" />
        </Dialog>
        <output>closed:{closed}</output>
      </>
    );
  }
  it("closes immediately when clean and applies the size class", async () => {
    const user = userEvent.setup();
    render(<Example dirty={false} />);
    await user.click(screen.getByRole("button", { name: "Open" }));
    expect(screen.getByRole("dialog")).toHaveClass("dialog-lg");
    await user.click(screen.getByRole("button", { name: "Close dialog" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("closed:1")).toBeVisible();
  });
  it("asks before discarding; Keep editing leaves the dialog open", async () => {
    const user = userEvent.setup();
    render(<Example dirty />);
    await user.click(screen.getByRole("button", { name: "Open" }));
    await user.click(screen.getByRole("button", { name: "Close dialog" }));
    const confirm = screen.getByRole("alertdialog");
    expect(confirm).toHaveAccessibleName("Discard changes?");
    await user.click(
      within(confirm).getByRole("button", { name: "Keep editing" }),
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByRole("dialog")).toBeVisible();
    expect(screen.getByText("closed:0")).toBeVisible();
  });
  it("closes on Escape only after Discard is confirmed", async () => {
    const user = userEvent.setup();
    render(<Example dirty />);
    await user.click(screen.getByRole("button", { name: "Open" }));
    await user.keyboard("{Escape}");
    expect(screen.getByRole("alertdialog")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("closed:1")).toBeVisible();
  });
});

describe("ConfirmDialog", () => {
  it("shows the server's error message instead of the generic text", async () => {
    const user = userEvent.setup();
    render(
      <ConfirmDialog
        trigger={<button>Delete</button>}
        title="Delete invoice?"
        description="Removes it."
        confirmLabel="Delete invoice"
        onConfirm={() => Promise.reject(new Error("Invoice has payments."))}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await user.click(screen.getByRole("button", { name: "Delete invoice" }));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Invoice has payments.",
    );
    expect(screen.getByRole("alertdialog")).toBeVisible();
  });
  it("reads message from plain thrown objects and falls back to generic text", async () => {
    const user = userEvent.setup();
    let calls = 0;
    render(
      <ConfirmDialog
        trigger={<button>Delete</button>}
        title="Delete?"
        description="Removes it."
        confirmLabel="Confirm"
        onConfirm={() => {
          calls += 1;
          return Promise.reject(
            calls === 1 ? { message: "Locked by admin" } : "boom",
          );
        }}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await user.click(screen.getByRole("button", { name: "Confirm" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Locked by admin");
    await user.click(screen.getByRole("button", { name: "Confirm" }));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The action could not be completed. Try again.",
    );
  });
  it("enables the confirm button only when the typed text matches", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    render(
      <ConfirmDialog
        trigger={<button>Delete org</button>}
        title="Delete organization?"
        description="Permanent."
        confirmLabel="Delete organization"
        requireText="Acme Ltd"
        onConfirm={onConfirm}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Delete org" }));
    const confirm = screen.getByRole("button", { name: "Delete organization" });
    expect(confirm).toBeDisabled();
    const input = screen.getByRole("textbox", { name: /Acme Ltd/ });
    await user.type(input, "Acme");
    expect(confirm).toBeDisabled();
    await user.type(input, " Ltd");
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    expect(onConfirm).toHaveBeenCalledOnce();
  });
});

describe("FormDialog", () => {
  function Example({
    onSubmit,
    dirty = false,
  }: {
    onSubmit: () => void | Promise<unknown>;
    dirty?: boolean;
  }) {
    const [open, setOpen] = useState(true);
    return (
      <>
        <FormDialog
          open={open}
          onOpenChange={setOpen}
          title="New client"
          description="Create a client."
          submitLabel="Create client"
          dirty={dirty}
          onSubmit={async () => {
            await onSubmit();
            setOpen(false);
          }}
        >
          <Input aria-label="Name" />
        </FormDialog>
        <output>{open ? "open" : "closed"}</output>
      </>
    );
  }
  it("submits through the footer button and closes on success", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<Example onSubmit={onSubmit} />);
    await user.click(screen.getByRole("button", { name: "Create client" }));
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(screen.getByText("closed")).toBeVisible();
  });
  it("stays open and shows the server message when submit rejects", async () => {
    const user = userEvent.setup();
    render(
      <Example
        onSubmit={() => Promise.reject(new Error("Name already used."))}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Create client" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Name already used.");
    expect(screen.getByText("open")).toBeVisible();
    expect(screen.getByRole("button", { name: "Create client" })).toBeEnabled();
  });
  it("disables fields and cancel while pending", async () => {
    const user = userEvent.setup();
    let release: () => void = () => undefined;
    render(
      <Example
        onSubmit={() =>
          new Promise<void>((resolve) => {
            release = resolve;
          })
        }
      />,
    );
    await user.click(screen.getByRole("button", { name: "Create client" }));
    expect(screen.getByRole("textbox", { name: "Name" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Create client" }),
    ).toHaveAttribute("aria-busy", "true");
    await act(async () => release());
  });
  it("cancels directly when clean and asks to discard when dirty", async () => {
    const user = userEvent.setup();
    const view = render(<Example onSubmit={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("closed")).toBeVisible();
    view.unmount();
    render(<Example onSubmit={vi.fn()} dirty />);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("alertdialog")).toHaveAccessibleName(
      "Discard changes?",
    );
    expect(screen.getByText("open")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(screen.getByText("closed")).toBeVisible();
  });
});
