import {
  beforeAll,
  afterAll,
  afterEach,
  test,
  expect,
  vi,
  describe,
} from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { formatMoney } from "../../domain/money";

const doc = {
  id: 8,
  org_id: 21,
  client_id: 4,
  project_id: 5,
  kind: "invoice",
  reference: "INV8",
  recipient: "Legal Client",
  status: "draft",
  issue_date: "2026-10-10",
  due_date: "2026-10-25",
  currency: "KWD",
  items_json: JSON.stringify([
    { description: "Work", quantity: 2, unitPrice: 3.123, type: "standard" },
  ]),
  total_minor: 6246,
  balance_due_minor: 6246,
  meta_json: { unknown: "keep" },
  updated_at: "v1",
};

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.resetHandlers();
  localStorage.clear();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());

function newDocumentHandlers() {
  server.use(
    http.get(`${base}/organizations/21/tax-rates`, () => HttpResponse.json([])),
    // A first save adopts the server row, which then loads its transitions.
    http.get(`${base}/organizations/21/documents/8/transitions`, () =>
      HttpResponse.json({
        kind: "invoice",
        status: "draft",
        allowed: [],
        money_locked: false,
        can_record_payment: false,
      }),
    ),
  );
}

describe("simple line-items grid", () => {
  test("Enter appends a row, duplicate and reorder keep values, remove can be undone", async () => {
    newDocumentHandlers();
    const { user } = await coreSetup("/org/21/invoices/new?clientId=4");
    const description = (n: number) =>
      screen.getByLabelText(`Item ${n} description`);
    await user.type(
      await screen.findByLabelText("Item 1 description"),
      "Alpha",
    );
    await user.click(screen.getByLabelText("Item 1 rate"));
    await user.keyboard("{Enter}");
    // Enter in the last cell of the last row appends a row and focuses its description.
    expect(description(2)).toHaveFocus();
    await user.type(description(2), "Beta");
    // Enter in a cell that is not in the last row moves to the same column of the next row.
    await user.click(description(1));
    await user.keyboard("{Enter}");
    expect(description(2)).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "Duplicate item 2" }));
    expect(description(3)).toHaveValue("Beta");
    expect(description(3)).toHaveFocus();
    await user.clear(description(3));
    await user.type(description(3), "Gamma");

    await user.click(screen.getByRole("button", { name: "Move item 3 up" }));
    expect(description(2)).toHaveValue("Gamma");
    expect(description(3)).toHaveValue("Beta");
    expect(
      screen.getByRole("button", { name: "Move item 1 up" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Move item 3 down" }),
    ).toBeDisabled();

    // Removal is immediate, announced in a polite live region and can be undone (state only).
    await user.click(screen.getByRole("button", { name: "Remove item 2" }));
    expect(screen.queryByLabelText("Item 3 description")).toBeNull();
    expect(description(2)).toHaveValue("Beta");
    const undo = screen.getByRole("button", { name: "Undo" });
    expect(undo.closest("[aria-live='polite']")).toHaveTextContent(
      "Item 2 removed.",
    );
    await user.click(undo);
    expect(description(2)).toHaveValue("Gamma");
    expect(description(3)).toHaveValue("Beta");
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  test("the section title input has an accessible name", async () => {
    newDocumentHandlers();
    await coreSetup("/org/21/invoices/new?clientId=4");
    expect(
      await screen.findByRole("textbox", { name: "Section title" }),
    ).toBeVisible();
  });

  test("failed save lists every problem with jump links and shows row errors beside the cell", async () => {
    newDocumentHandlers();
    server.use(
      http.post(`${base}/organizations/21/documents`, () =>
        HttpResponse.json(
          {
            detail: [
              { loc: ["body", "items", 0, "quantity"], type: "value_error" },
              { loc: ["body", "recipient"], type: "string_too_short" },
            ],
          },
          { status: 422 },
        ),
      ),
    );
    const { user } = await coreSetup("/org/21/invoices/new?clientId=4");
    await screen.findByLabelText("Item 1 description");
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    const summary = await screen.findByText("There are 2 problems to fix");
    const alert = summary.closest("[role='alert']") as HTMLElement;
    const quantity = screen.getByLabelText("Item 1 quantity");
    expect(quantity).toHaveAttribute("aria-invalid", "true");
    const describedBy = quantity.getAttribute("aria-describedby")!;
    expect(document.getElementById(describedBy)).toHaveTextContent(
      "Check this value.",
    );
    expect(document.getElementById(describedBy)).toBeVisible();
    await user.click(
      within(alert).getByRole("link", { name: "Item 1 quantity" }),
    );
    expect(quantity).toHaveFocus();
    await user.click(within(alert).getByRole("link", { name: "Client name" }));
    expect(screen.getByLabelText(/^Client name/)).toHaveFocus();
  });
});

describe("save strip", () => {
  type Callback = (entries: Array<{ isIntersecting: boolean }>) => void;
  function stubObserver() {
    const callbacks: Callback[] = [];
    class FakeObserver {
      constructor(callback: Callback) {
        callbacks.push(callback);
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    }
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    return (isIntersecting: boolean) =>
      act(() => {
        for (const callback of callbacks) callback([{ isIntersecting }]);
      });
  }

  test("appears only after the command bar leaves the viewport and mirrors total, dirty state and save", async () => {
    newDocumentHandlers();
    const scrollTo = stubObserver();
    const { user } = await coreSetup("/org/21/invoices/new?clientId=4");
    await screen.findByLabelText("Item 1 description");
    expect(screen.queryByRole("region", { name: "Save strip" })).toBeNull();
    scrollTo(false);
    const strip = await screen.findByRole("region", { name: "Save strip" });
    // formatMoney separates currency and amount with a no-break space; the matcher normalizes only the DOM text.
    expect(strip).toHaveTextContent(formatMoney(0, "KWD").replace(/\s/g, " "));
    expect(strip).not.toHaveTextContent("Unsaved changes");
    await user.type(screen.getByLabelText("Item 1 description"), "Cable");
    expect(strip).toHaveTextContent("Unsaved changes");
    expect(
      within(strip).getByRole("button", { name: "Save draft" }),
    ).toBeEnabled();
    scrollTo(true);
    expect(screen.queryByRole("region", { name: "Save strip" })).toBeNull();
  });

  test("saves from the strip", async () => {
    newDocumentHandlers();
    let payload: Record<string, unknown> | undefined;
    server.use(
      http.post(`${base}/organizations/21/documents`, async ({ request }) => {
        payload = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ ...doc, ...payload, updated_at: "v2" });
      }),
    );
    const scrollTo = stubObserver();
    const { user } = await coreSetup("/org/21/invoices/new?clientId=4");
    await screen.findByLabelText("Item 1 description");
    scrollTo(false);
    const strip = await screen.findByRole("region", { name: "Save strip" });
    await user.click(within(strip).getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(payload).toMatchObject({ client_id: 4 }));
  });
});

describe("document status and client picker", () => {
  test("status control explains why it is disabled while edits are unsaved", async () => {
    server.use(
      http.get(`${base}/organizations/21/documents/8`, () =>
        HttpResponse.json(doc),
      ),
      http.get(`${base}/organizations/21/documents/8/transitions`, () =>
        HttpResponse.json({
          kind: "invoice",
          status: "draft",
          allowed: ["open"],
          money_locked: false,
          can_record_payment: false,
        }),
      ),
      http.get(`${base}/organizations/21/tax-rates`, () =>
        HttpResponse.json([]),
      ),
    );
    const { user } = await coreSetup("/org/21/invoices/8/edit");
    const status = await screen.findByLabelText("Document status");
    await waitFor(() => expect(status).toBeEnabled());
    expect(
      screen.queryByText("Save your changes before changing the status."),
    ).toBeNull();
    await user.type(screen.getByLabelText("Notes"), "edit");
    expect(status).toBeDisabled();
    const hint = screen.getByText(
      "Save your changes before changing the status.",
    );
    expect(status).toHaveAttribute("aria-describedby", hint.id);
  });

  test("changing status updates version for subsequent save and keeps dialog open on failure", async () => {
    let savedExpectedVersion: unknown;
    let failStatusOnce = true;
    let currentStatus = "draft";
    server.use(
      http.get(`${base}/organizations/21/documents/8`, () =>
        HttpResponse.json({ ...doc, status: currentStatus }),
      ),
      http.get(`${base}/organizations/21/documents/8/transitions`, () =>
        HttpResponse.json({
          kind: "invoice",
          status: currentStatus,
          allowed: currentStatus === "draft" ? ["open"] : ["void"],
          money_locked: currentStatus !== "draft",
          can_record_payment: currentStatus !== "draft",
        }),
      ),
      http.get(`${base}/organizations/21/tax-rates`, () =>
        HttpResponse.json([]),
      ),
      http.patch(`${base}/organizations/21/documents/8/status`, () => {
        if (failStatusOnce) {
          failStatusOnce = false;
          return HttpResponse.json(
            { detail: "Cannot move status" },
            { status: 422 },
          );
        }
        currentStatus = "open";
        return HttpResponse.json({
          ...doc,
          status: "open",
          updated_at: "v2",
        });
      }),
      http.put(`${base}/organizations/21/documents/8`, async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        savedExpectedVersion = body.expected_updated_at;
        return HttpResponse.json({ ...doc, ...body, status: "open", updated_at: "v3" });
      }),
    );

    const { user } = await coreSetup("/org/21/invoices/8/edit");
    const status = await screen.findByLabelText("Document status");
    await waitFor(() => expect(status).toBeEnabled());

    // Trigger status change dialog via Select combobox
    await user.click(status);
    await user.click(await screen.findByRole("option", { name: "open" }));
    const dialog = await screen.findByRole("alertdialog");

    // 1. Failing transition keeps dialog open and surfaces error alert inside dialog
    await user.click(within(dialog).getByRole("button", { name: "Confirm change" }));
    await waitFor(() =>
      expect(within(screen.getByRole("alertdialog")).getByRole("alert")).toBeVisible(),
    );

    // 2. Retry succeeds, closes dialog, and updates optimistic-lock version to v2
    await user.click(within(dialog).getByRole("button", { name: "Confirm change" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

    await user.type(screen.getByLabelText("Notes"), "after status");
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(savedExpectedVersion).toBe("v2"));
  });

  test("saved client picker filters by typing and explains an empty result", async () => {
    newDocumentHandlers();
    const { user } = await coreSetup("/org/21/invoices/new");
    const picker = await screen.findByRole("combobox", {
      name: "Saved client",
    });
    await user.click(picker);
    expect(
      await screen.findByRole("option", { name: /^Legal Client/ }),
    ).toBeVisible();
    await user.type(picker, "zzz");
    await waitFor(() => expect(screen.queryByRole("listbox", { name: "Saved client" })).toBeNull());
    // The debounced server search announces its empty result.
    expect((await screen.findAllByText(/No matching clients/)).length).toBeGreaterThan(0);
  });
});
