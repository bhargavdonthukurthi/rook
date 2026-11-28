import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ToastProvider } from "../design-system";
import { ApiError } from "./errors";
import { useResourceAction } from "./resource-hooks";

const state = vi.hoisted(() => ({ current: true }));
vi.mock("../auth/provider", () => ({
  useAuth: () => ({ store: { isCurrent: () => state.current } }),
}));
vi.mock("../app/workspace-context", () => ({
  useWorkspace: () => ({
    context: { sessionKey: "s", generation: 1, userId: 7, orgId: 21 },
  }),
}));
beforeEach(() => {
  state.current = true;
});
afterEach(() => vi.restoreAllMocks());

/**
 * `inline` mimics a page that renders notice/error itself; the default mimics a migrated page that
 * only calls run() and leaves feedback to toasts (so it never reads notice or error).
 */
function Harness({
  action,
  message,
  inline = false,
}: {
  action: () => Promise<unknown>;
  message?: string;
  inline?: boolean;
}) {
  const resource = useResourceAction();
  return (
    <>
      <button onClick={() => void resource.run(action, [], message)}>
        Run
      </button>
      {inline && (
        <>
          <output aria-label="notice">{resource.notice}</output>
          <output aria-label="error">{resource.error}</output>
        </>
      )}
    </>
  );
}
function mount(ui: React.ReactNode, withToasts = true) {
  const client = new QueryClient();
  return render(
    <QueryClientProvider client={client}>
      {withToasts ? <ToastProvider>{ui}</ToastProvider> : ui}
    </QueryClientProvider>,
  );
}

test("success emits a success toast for a page that does not render the notice", async () => {
  const user = userEvent.setup();
  mount(<Harness action={async () => undefined} message="Client saved." />);
  await user.click(screen.getByRole("button", { name: "Run" }));
  const toast = (
    await screen.findByText("Client saved.", { selector: "strong" })
  ).closest(".toast");
  expect(toast).toHaveAttribute("role", "status");
  expect(toast).toHaveClass("toast-success");
});

test("the default notice is used when no message is passed", async () => {
  const user = userEvent.setup();
  mount(<Harness action={async () => undefined} />);
  await user.click(screen.getByRole("button", { name: "Run" }));
  expect(
    await screen.findByText("Changes saved.", { selector: "strong" }),
  ).toBeVisible();
});

test("failure emits a persistent error toast with the safe message", async () => {
  const user = userEvent.setup();
  mount(
    <Harness
      action={async () => {
        throw new ApiError(403);
      }}
    />,
  );
  await user.click(screen.getByRole("button", { name: "Run" }));
  const toast = await screen.findByRole("alert");
  expect(toast).toHaveTextContent(
    "You do not have permission to perform this action.",
  );
  expect(toast).toHaveClass("toast-error");
});

test("a page that renders notice and error inline still receives them unchanged and gets no duplicate toast", async () => {
  const user = userEvent.setup();
  let fail = false;
  mount(
    <Harness
      inline
      message="Saved inline."
      action={async () => {
        if (fail) throw new ApiError(403);
      }}
    />,
  );
  await user.click(screen.getByRole("button", { name: "Run" }));
  await waitFor(() =>
    expect(screen.getByLabelText("notice")).toHaveTextContent("Saved inline."),
  );
  expect(document.querySelector(".toast")).toBeNull();
  fail = true;
  await user.click(screen.getByRole("button", { name: "Run" }));
  await waitFor(() =>
    expect(screen.getByLabelText("error")).toHaveTextContent(
      "You do not have permission",
    ),
  );
  expect(document.querySelector(".toast")).toBeNull();
});

test("no toast provider is required: pages without one keep working with notice and error", async () => {
  const user = userEvent.setup();
  mount(
    <Harness inline action={async () => undefined} message="Saved quietly." />,
    false,
  );
  await user.click(screen.getByRole("button", { name: "Run" }));
  await waitFor(() =>
    expect(screen.getByLabelText("notice")).toHaveTextContent("Saved quietly."),
  );
  expect(document.querySelector(".toast")).toBeNull();
});

test("a result that arrives after the session or organization changed emits no toast", async () => {
  const user = userEvent.setup();
  mount(
    <Harness
      action={async () => {
        state.current = false;
      }}
    />,
  );
  await user.click(screen.getByRole("button", { name: "Run" }));
  await act(async () => {});
  expect(document.querySelector(".toast")).toBeNull();
});

test("stale failures are also silent", async () => {
  const user = userEvent.setup();
  mount(
    <Harness
      action={async () => {
        state.current = false;
        throw new ApiError(500, "Boom for the old org");
      }}
    />,
  );
  await user.click(screen.getByRole("button", { name: "Run" }));
  await act(async () => {});
  expect(screen.queryByText(/Boom for the old org/)).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

function RefreshHarness({ waitForRefresh }: { waitForRefresh?: boolean }) {
  const resource = useResourceAction(undefined, { waitForRefresh });
  return (
    <>
      <button
        onClick={() =>
          void resource.run(async () => undefined, ["accounts"], "Saved.")
        }
      >
        Save
      </button>
      <output aria-label="pending">{String(resource.pending)}</output>
    </>
  );
}

test("by default the action waits for the refetch, so a slow list refresh holds back the success", async () => {
  const user = userEvent.setup();
  const client = new QueryClient();
  vi.spyOn(client, "invalidateQueries").mockReturnValue(new Promise(() => {}));
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <RefreshHarness />
      </ToastProvider>
    </QueryClientProvider>,
  );
  await user.click(screen.getByRole("button", { name: "Save" }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.getByLabelText("pending")).toHaveTextContent("true");
  expect(document.querySelector(".toast")).toBeNull();
});

test("waitForRefresh: false reports success as soon as the write is done and refreshes in the background", async () => {
  const user = userEvent.setup();
  const client = new QueryClient();
  const refresh = vi
    .spyOn(client, "invalidateQueries")
    .mockReturnValue(new Promise(() => {}));
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <RefreshHarness waitForRefresh={false} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(
    await screen.findByText("Saved.", { selector: "strong" }),
  ).toBeVisible();
  expect(screen.getByLabelText("pending")).toHaveTextContent("false");
  expect(refresh).toHaveBeenCalledTimes(1);
});

test("waitForRefresh: false does not turn a failed background refresh into an unhandled rejection", async () => {
  const user = userEvent.setup();
  const client = new QueryClient();
  vi.spyOn(client, "invalidateQueries").mockRejectedValue(new Error("offline"));
  const unhandled = vi.fn();
  window.addEventListener("unhandledrejection", unhandled);
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <RefreshHarness waitForRefresh={false} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(
    await screen.findByText("Saved.", { selector: "strong" }),
  ).toBeVisible();
  window.removeEventListener("unhandledrejection", unhandled);
  expect(unhandled).not.toHaveBeenCalled();
});

test("synchronous double-submit before re-render only invokes action once", async () => {
  let resolveAction: () => void = () => {};
  const action = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        resolveAction = resolve;
      }),
  );
  function DoubleHarness() {
    const resource = useResourceAction();
    return (
      <button
        onClick={() => {
          void resource.run(action, [], "Done");
          void resource.run(action, [], "Done");
        }}
      >
        DoubleRun
      </button>
    );
  }
  const user = userEvent.setup();
  mount(<DoubleHarness />);
  await user.click(screen.getByRole("button", { name: "DoubleRun" }));
  expect(action).toHaveBeenCalledTimes(1);
  resolveAction();
  await act(async () => {});
});
