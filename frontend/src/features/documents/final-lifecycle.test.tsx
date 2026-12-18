import {
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  test,
  expect,
  vi,
} from "vitest";
import {
  configure,
  render,
  screen,
  waitFor,
  act,
  cleanup,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { http, HttpResponse } from "msw";
import { base, server, gate } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { TableImportDialog } from "./table-import-dialog";
import { documentsApi } from "../../api/documents";
import { createDocumentPdf } from "./pdf";
import { documentRowSchema } from "./model";
import { parseSpreadsheetWorker } from "../../import-engine";
vi.mock("./pdf", async (original) => ({
  ...(await original<typeof import("./pdf")>()),
  createDocumentPdf: vi.fn(),
}));
// Workers are a browser boundary; keep the real buildCustomTable consumer.
vi.mock("../../import-engine", async (original) => ({
  ...(await original<typeof import("../../import-engine")>()),
  parseSpreadsheetWorker: vi.fn(),
}));
const record = {
  id: 8,
  org_id: 21,
  kind: "invoice",
  reference: "INV8",
  recipient: "Legal Client",
  status: "draft",
  issue_date: "2026-10-19",
  currency: "KWD",
  items_json: "[]",
  total_minor: 0,
  balance_due_minor: 0,
  meta_json: {},
  updated_at: "v1",
  storage_key: "stored.pdf",
};
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
beforeEach(() => {
  configure({ reactStrictMode: true });
  server.use(
    http.get(`${base}/organizations/:id/email-templates`, () =>
      HttpResponse.json([
        {
          template_key: "invoice_issued",
          category: "customer",
          purpose: "billing",
          supported: true,
          centrally_controlled: false,
          has_override: false,
          version: 1,
          subject_template: "Invoice {{document_reference}}",
          preheader_template: "Review and pay",
          message_template: "Please review invoice {{document_reference}}.",
        },
      ]),
    ),
    http.get(`${base}/organizations/21/tax-rates`, () => HttpResponse.json([])),
    http.get(`${base}/organizations/21/documents/8`, () =>
      HttpResponse.json(record),
    ),
    http.get(`${base}/organizations/21/documents/8/transitions`, () =>
      HttpResponse.json({
        kind: "invoice",
        status: "draft",
        allowed: ["approved"],
        money_locked: false,
        can_record_payment: false,
      }),
    ),
  );
});
afterEach(() => {
  cleanup();
  configure({ reactStrictMode: false });
  server.resetHandlers();
  vi.restoreAllMocks();
  localStorage.clear();
});
afterAll(() => server.close());
async function saveNew() {
  let payload: Record<string, unknown> | undefined;
  const { user } = await coreSetup("/org/21/invoices/new?clientId=4");
  server.use(
    http.post(`${base}/organizations/21/documents`, async ({ request }) => {
      payload = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ ...record, ...payload });
    }),
  );
  await waitFor(() =>
    expect(screen.getByLabelText(/^Client name/)).toHaveValue("Legal Client"),
  );
  await user.type(screen.getByLabelText("Item 1 description"), "Work");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Document saved.");
  expect(payload).toMatchObject({
    recipient: "Legal Client",
    status: "draft",
    items: [{ description: "Work" }],
  });
}
test("root StrictMode replay leaves autosave usable", async () => {
  const { user } = await coreSetup("/org/21/invoices/new?clientId=4");
  await user.type(await screen.findByLabelText("Notes"), "Local work");
  await waitFor(() =>
    expect(localStorage.getItem("solohq.draft.v1:7:21:invoice:new")).toContain(
      "Local work",
    ),
  );
  cleanup();
  await saveNew();
});
test("root StrictMode replay leaves actual document POST usable", saveNew);
test.each(["getter", "methods"])(
  "%s storage denial reports unavailable recovery but preserves server save and legacy import",
  async (failure) => {
    if (failure === "getter")
      vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
        throw new DOMException("Denied", "SecurityError");
      });
    else
      for (const method of ["getItem", "setItem", "removeItem"] as const)
        vi.spyOn(Storage.prototype, method).mockImplementation(() => {
          throw new DOMException("Denied", "SecurityError");
        });
    const { user } = await coreSetup("/org/21/invoices/new?clientId=4");
    await screen.findByLabelText(/^Client name/);
    expect(
      screen.getByText(/local recovery and autosave are unavailable/i),
    ).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: "More document actions" }),
    );
    await user.click(
      screen.getByRole("menuitem", { name: /^Import Flutter draft/ }),
    );
    await user.click(
      screen.getByRole("button", { name: "This draft belongs to me — import" }),
    );
    expect(
      await screen.findByText(/Flutter draft could not be imported/),
    ).toBeVisible();
    cleanup();
    await saveNew();
    expect(
      screen.getByText(/local recovery and autosave are unavailable/i),
    ).toBeVisible();
  },
);
test("setItem failure leaves live edits and server saving available", async () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Quota", "QuotaExceededError");
  });
  const { user } = await coreSetup("/org/21/invoices/new?clientId=4");
  await user.type(await screen.findByLabelText("Notes"), "Keep live work");
  await screen.findByText(/Local draft could not be stored/);
  expect(screen.getByLabelText("Notes")).toHaveValue("Keep live work");
  cleanup();
  await saveNew();
});
test("StrictMode detail downloads PDF with a live signal and revokes it on exit", async () => {
  let signal: AbortSignal | undefined;
  const original = documentsApi.downloadPdf;
  vi.spyOn(documentsApi, "downloadPdf").mockImplementation((...args) => {
    signal = args[3];
    return original(...args);
  });

  server.use(
    http.get(
      `${base}/organizations/21/documents/8/pdf`,
      () =>
        new HttpResponse("%PDF-fixture", {
          headers: { "Content-Type": "application/pdf" },
        }),
    ),
  );
  const create = vi
    .spyOn(URL, "createObjectURL")
    .mockReturnValue("blob:detail");
  const revoke = vi
    .spyOn(URL, "revokeObjectURL")
    .mockImplementation(() => undefined);
  const { user, router } = await coreSetup("/org/21/invoices/8");
  await user.click(await screen.findByRole("button", { name: "View PDF" }));
  await screen.findByTitle("Document PDF");
  expect(signal?.aborted).toBe(false);
  expect(create).toHaveBeenCalledTimes(1);
  await act(() => router.navigate("/org/21/clients"));
  expect(signal?.aborted).toBe(true);
  expect(revoke).toHaveBeenCalledWith("blob:detail");
});
test("emailing an unnumbered draft refreshes its stale PDF before sending", async () => {
  let current = { ...record, reference: "", pdf_reference: "", client_email: "client@example.com" };
  const steps: string[] = [];
  vi.mocked(createDocumentPdf).mockResolvedValue(new Blob(["%PDF"]));
  vi.spyOn(documentsApi, "uploadPdf").mockImplementation(async (_api, _context, _id, _pdf, reference) => {
    steps.push("pdf");
    expect(reference).toBe("INV-0001");
    current = { ...current, pdf_reference: reference };
    return documentRowSchema.parse(current);
  });
  server.use(
    http.get(`${base}/organizations/21/documents/8`, () => HttpResponse.json(current)),
    http.post(`${base}/organizations/21/documents/8/reference`, () => {
      steps.push("reference");
      current = { ...current, reference: "INV-0001" };
      return HttpResponse.json(current);
    }),
    http.post(`${base}/organizations/21/documents/8/send`, async ({ request }) => {
      steps.push("send");
      const body = await request.json() as { subject: string; message: string };
      expect(body.subject).toContain("INV-0001");
      expect(body.message).toContain("INV-0001");
      return HttpResponse.json({});
    }),
  );
  const { user } = await coreSetup("/org/21/invoices/8");
  await user.click(await screen.findByRole("button", { name: /send email/i }));
  await screen.findByRole("heading", { name: /Email invoice/i });
  expect(screen.getByRole("heading", { name: /Email invoice/i })).toBeVisible();
});
test("preview regenerates a PDF whose stored reference is stale", async () => {
  server.use(
    http.get(`${base}/organizations/21/documents/8`, () =>
      HttpResponse.json({ ...record, reference: "INV-0001", pdf_reference: "" }),
    ),
  );
  const download = vi.spyOn(documentsApi, "downloadPdf");
  vi.mocked(createDocumentPdf).mockClear();
  vi.mocked(createDocumentPdf).mockResolvedValue(new Blob(["%PDF"]));
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:fresh");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  const { user } = await coreSetup("/org/21/invoices/8");
  await user.click(await screen.findByRole("button", { name: "View PDF" }));
  await screen.findByTitle("Document PDF");
  expect(createDocumentPdf).toHaveBeenCalled();
  expect(download).not.toHaveBeenCalled();
});
test("StrictMode editor preview cancels pending work on unmount before URL creation", async () => {
  const pending = gate<Blob>();
  let signal: AbortSignal | undefined;
  vi.mocked(createDocumentPdf).mockImplementation(async (...args) => {
    signal = args[4];
    return pending.promise;
  });
  const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:late");
  const { user } = await coreSetup("/org/21/invoices/new");
  await user.click(await screen.findByRole("button", { name: "Preview PDF" }));
  expect(signal?.aborted).toBe(false);
  cleanup();
  expect(signal?.aborted).toBe(true);
  await act(async () => {
    pending.resolve(new Blob(["pdf"]));
  });
  expect(create).not.toHaveBeenCalled();
});
test.each([false, true])(
  "StrictMode import owns a live worker; unmount=%s rejects late results",
  async (unmount) => {
    const pending = gate<Record<string, string[][]>>();
    let signal: AbortSignal | undefined;
    vi.mocked(parseSpreadsheetWorker).mockImplementation(
      async (_name, _bytes, options) => {
        signal = options?.signal;
        return pending.promise;
      },
    );
    let imported: unknown;
    const user = userEvent.setup();
    const view = render(
      <StrictMode>
        <TableImportDialog
          onImport={(table) => {
            imported = table;
          }}
          close={() => undefined}
        />
      </StrictMode>,
    );
    const file = new File(["Item,Amount\nWork,2"], "items.csv", {
      type: "text/csv",
    });
    Object.defineProperty(file, "arrayBuffer", {
      value: async () => new TextEncoder().encode("Item,Amount\nWork,2").buffer,
    });
    await user.upload(screen.getByLabelText("Spreadsheet file"), file);
    await waitFor(() => expect(signal).toBeDefined());
    expect(signal?.aborted).toBe(false);
    if (unmount) view.unmount();
    await act(async () => {
      pending.resolve({
        Sheet1: [
          ["Item", "Amount"],
          ["Work", "2"],
        ],
      });
    });
    if (unmount) {
      expect(signal?.aborted).toBe(true);
      expect(imported).toBeUndefined();
    } else {
      await screen.findByText("2 rows available.");
      await user.click(
        screen.getByRole("button", { name: "Import selected sheet" }),
      );
      await waitFor(() =>
        expect(imported).toMatchObject({
          headers: ["Item", "Amount"],
          rows: [["Work", "2"]],
        }),
      );
    }
  },
);
