import { File as NodeFile } from "node:buffer";
import { beforeAll, afterAll, afterEach, test, expect, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreClient, coreOrg, coreSetup } from "../../test/core-fixtures";
import { parseSpreadsheetWorker } from "../../import-engine";

// Keep real buildCustomTablesFromWorkbook; mock only the Web Worker boundary.
vi.mock("../../import-engine", async (original) => ({
  ...(await original<typeof import("../../import-engine")>()),
  parseSpreadsheetWorker: vi.fn(),
}));

const subcontractorOrg = {
  ...coreOrg,
  currency: "AED",
  business_type: "subcontractor",
  meta_json: {
    features: { milestone_billing: true },
  },
};

function stubEditorFollowUpRoutes(docId: number, kind: "invoice" | "quote") {
  return [
    http.get(`${base}/organizations/21/tax-rates`, () => HttpResponse.json([])),
    http.get(`${base}/organizations/21/document-templates`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${base}/organizations/21/documents/${docId}`, () =>
      HttpResponse.json({
        id: docId,
        org_id: 21,
        client_id: coreClient.id,
        kind,
        reference: kind === "invoice" ? `INV-${docId}` : `Q-${docId}`,
        recipient: coreClient.name,
        client_email: coreClient.email,
        client_address: coreClient.address,
        status: "draft",
        issue_date: "2026-12-03",
        due_date: "2027-01-02",
        currency: "AED",
        items_json: "[]",
        total_minor: 0,
        balance_due_minor: 0,
        meta_json: {},
        updated_at: "v1",
      }),
    ),
  ];
}

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  server.resetHandlers();
  localStorage.clear();
});
afterAll(() => server.close());

async function useNativeMultipart() {
  const nativeForm = (
    await new Response("", {
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    }).formData()
  ).constructor;
  vi.stubGlobal("FormData", nativeForm);
}

test("imports multi-sheet xlsx workbook, shows section reconciliation, and creates Payment Application draft", async () => {
  vi.mocked(parseSpreadsheetWorker).mockResolvedValue({
    "Section 1": [
      ["SN", "Scope", "Qty", "Rate", "Amount"],
      ["22. GI BOX", "<<", "<<", "<<", "<<"],
      ["1", "Ground Floor", "22+17", "^^", "1,500.25"],
    ],
    "Section 2": [
      ["SN", "Scope", "Amount"],
      ["2", "First Floor", "500.00"],
    ],
  });

  let savedBody: Record<string, unknown> | undefined;
  server.use(
    ...stubEditorFollowUpRoutes(99, "invoice"),
    http.post(`${base}/organizations/21/documents`, async ({ request }) => {
      const parsed = (await request.json()) as Record<string, unknown>;
      savedBody = parsed;
      return HttpResponse.json({
        id: 99,
        org_id: 21,
        kind: "invoice",
        reference: "INV-0099",
        recipient: coreClient.name,
        client_email: coreClient.email,
        client_address: coreClient.address,
        status: "draft",
        issue_date: "2026-12-03",
        currency: "AED",
        items_json: "[]",
        total_minor: 200025,
        balance_due_minor: 200025,
        meta_json: parsed.meta_json ?? {},
        updated_at: "v1",
      });
    }),
  );

  const { user, router } = await coreSetup(
    "/org/21/invoices",
    "owner",
    ["clients", "projects", "invoices", "quotes", "payment_applications"],
    subcontractorOrg,
  );

  await user.click(await screen.findByRole("button", { name: "Import draft" }));
  const dialog = await screen.findByRole("dialog");

  const fileInput = within(dialog).getByLabelText(/Source file/i);
  const xlsx = new File(["dummy"], "villa_pc03.xlsx", {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  Object.defineProperty(xlsx, "arrayBuffer", {
    value: async () => new ArrayBuffer(4),
  });
  await user.upload(fileInput, xlsx);

  await within(dialog).findByText("Extracted sections (2)");
  expect(within(dialog).getByText("Section 1")).toBeInTheDocument();
  expect(within(dialog).getByText("Section 2")).toBeInTheDocument();
  expect(within(dialog).getByText(/2,000\.25/)).toBeInTheDocument();

  await user.click(within(dialog).getByLabelText("Client (optional)"));
  await user.click(await screen.findByRole("option", { name: /Legal Client/i }));

  await user.click(
    within(dialog).getByLabelText("Mark header as Payment Application"),
  );
  await user.click(
    within(dialog).getByRole("button", { name: "Create invoice draft" }),
  );

  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/org/21/invoices/99/edit"),
  );
  if (!savedBody) throw new Error("Expected savedBody to be recorded");
  expect(savedBody.status).toBe("draft");
  expect(savedBody.client_id).toBe(coreClient.id);
  expect(
    (savedBody.meta_json as Record<string, unknown>)?.document_title,
  ).toBe("PAYMENT APPLICATION");
  expect(savedBody.custom_table).toMatchObject({
    label: "Section 1",
    amount_column_index: 4,
    quantity_column_index: null,
    rate_column_index: null,
  });
  expect(savedBody.additional_tables).toHaveLength(1);
});

test("uploads PDF via async document-imports API, polls until ready when SSE is unavailable, and commits draft quote", async () => {
  await useNativeMultipart();
  let pollCount = 0;
  let committedOverrides: Record<string, unknown> | undefined;

  server.use(
    ...stubEditorFollowUpRoutes(100, "quote"),
    http.get(`${base}/organizations/21/document-imports/events`, () =>
      HttpResponse.json({ detail: "Stream unavailable" }, { status: 503 }),
    ),
    http.post(`${base}/organizations/21/document-imports`, () =>
      HttpResponse.json(
        {
          id: "job-pdf-1",
          org_id: 21,
          source_name: "boq_scan.pdf",
          mime_type: "application/pdf",
          file_size_bytes: 128,
          status: "queued",
          document_kind: "quote",
          parsed_payload: null,
        },
        { status: 202 },
      ),
    ),
    http.get(`${base}/organizations/21/document-imports/job-pdf-1`, () => {
      pollCount += 1;
      if (pollCount === 1) {
        return HttpResponse.json({
          id: "job-pdf-1",
          org_id: 21,
          source_name: "boq_scan.pdf",
          mime_type: "application/pdf",
          file_size_bytes: 128,
          status: "processing",
          document_kind: "quote",
          parsed_payload: null,
        });
      }
      return HttpResponse.json({
        id: "job-pdf-1",
        org_id: 21,
        source_name: "boq_scan.pdf",
        mime_type: "application/pdf",
        file_size_bytes: 128,
        status: "ready",
        document_kind: "quote",
        parsed_payload: {
          kind: "quote",
          extraction_status: "parsed_pdf",
          custom_table: {
            label: "Extracted Scope",
            headers: ["Item", "Amount"],
            rows: [["1", "750.00"]],
            amount_column_index: 1,
          },
        },
      });
    }),
    http.post(
      `${base}/organizations/21/document-imports/job-pdf-1/commit`,
      async ({ request }) => {
        committedOverrides = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(
          {
            job: {
              id: "job-pdf-1",
              org_id: 21,
              source_name: "boq_scan.pdf",
              mime_type: "application/pdf",
              file_size_bytes: 128,
              status: "committed",
              document_kind: "quote",
              committed_document_id: 100,
            },
            document: {
              id: 100,
              org_id: 21,
              kind: "quote",
              reference: "Q-0100",
              recipient: "",
              client_email: "",
              client_address: "",
              status: "draft",
              issue_date: "2026-12-03",
              currency: "AED",
              items_json: "[]",
              total_minor: 75000,
              balance_due_minor: 75000,
              meta_json: {},
              updated_at: "v1",
            },
          },
          { status: 201 },
        );
      },
    ),
  );

  const { user, router } = await coreSetup(
    "/org/21/quotes",
    "owner",
    ["clients", "projects", "invoices", "quotes"],
    subcontractorOrg,
  );

  await user.click(await screen.findByRole("button", { name: "Import draft" }));
  const dialog = await screen.findByRole("dialog");

  const pdf = new NodeFile(["%PDF-1.7"], "boq_scan.pdf", {
    type: "application/pdf",
  });
  await user.upload(
    within(dialog).getByLabelText(/Source file/i),
    pdf as unknown as File,
  );

  await within(dialog).findByText("Extracted Scope");
  expect(pollCount).toBeGreaterThanOrEqual(2);

  await user.click(
    within(dialog).getByRole("button", { name: "Create quote draft" }),
  );
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/org/21/quotes/100/edit"),
  );
  if (!committedOverrides) {
    throw new Error("Expected committedOverrides to be recorded");
  }
  expect(committedOverrides.status).toBe("draft");
});

test("shows server job error cleanly and hides Import draft button from viewers", async () => {
  await useNativeMultipart();
  server.use(
    http.post(`${base}/organizations/21/document-imports`, () =>
      HttpResponse.json(
        {
          id: "job-fail-1",
          org_id: 21,
          source_name: "corrupt.pdf",
          mime_type: "application/pdf",
          file_size_bytes: 64,
          status: "failed",
          document_kind: "invoice",
          error_message: "Unable to read encrypted PDF.",
        },
        { status: 202 },
      ),
    ),
  );

  const { user } = await coreSetup(
    "/org/21/invoices",
    "owner",
    ["clients", "invoices", "quotes"],
    subcontractorOrg,
  );

  await user.click(await screen.findByRole("button", { name: "Import draft" }));
  const dialog = await screen.findByRole("dialog");
  const badPdf = new NodeFile(["bad"], "corrupt.pdf", {
    type: "application/pdf",
  });
  await user.upload(
    within(dialog).getByLabelText(/Source file/i),
    badPdf as unknown as File,
  );

  await within(dialog).findByText("Unable to read encrypted PDF.");
  expect(
    within(dialog).getByRole("button", { name: "Create invoice draft" }),
  ).toBeDisabled();

  // Close dialog via Cancel cleanly before switching to viewer test.
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

  await coreSetup(
    "/org/21/invoices",
    "viewer",
    ["clients", "invoices", "quotes"],
    subcontractorOrg,
  );
  expect(screen.queryByRole("button", { name: "Import draft" })).toBeNull();
});

test("prefills reference, currency, matched client, Payment Application toggle, and shows reconciliation warning on AI PDF extraction", async () => {
  await useNativeMultipart();
  let committedBody: Record<string, unknown> | undefined;

  server.use(
    ...stubEditorFollowUpRoutes(101, "invoice"),
    http.post(`${base}/organizations/21/document-imports`, () =>
      HttpResponse.json(
        {
          id: "job-ai-1",
          org_id: 21,
          source_name: "payapp02.pdf",
          mime_type: "application/pdf",
          file_size_bytes: 256,
          status: "ready",
          document_kind: "invoice",
          parsed_payload: {
            kind: "invoice",
            extraction_status: "extracted_ai",
            reference_hint: "PAY-APP-02",
            client_name_hint: "Legal Client",
            currency: "AED",
            document_title: "PAYMENT APPLICATION",
            reconciliation: {
              computed_total_minor: 75000,
              reported_total_minor: 80000,
              matches: false,
            },
            custom_table: {
              label: "22. GI BOX FIXING",
              headers: ["Item", "Amount"],
              rows: [["1", "750.00"]],
              amount_column_index: 1,
            },
          },
        },
        { status: 202 },
      ),
    ),
    http.post(
      `${base}/organizations/21/document-imports/job-ai-1/commit`,
      async ({ request }) => {
        committedBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(
          {
            job: {
              id: "job-ai-1",
              org_id: 21,
              source_name: "payapp02.pdf",
              mime_type: "application/pdf",
              file_size_bytes: 256,
              status: "committed",
              document_kind: "invoice",
              committed_document_id: 101,
            },
            document: {
              id: 101,
              org_id: 21,
              kind: "invoice",
              reference: "PAY-APP-02",
              recipient: coreClient.name,
              client_id: coreClient.id,
              client_email: coreClient.email,
              client_address: coreClient.address,
              status: "draft",
              issue_date: "2026-12-03",
              currency: "AED",
              items_json: "[]",
              total_minor: 75000,
              balance_due_minor: 75000,
              meta_json: committedBody.meta_json ?? {},
              updated_at: "v1",
            },
          },
          { status: 201 },
        );
      },
    ),
  );

  const { user, router } = await coreSetup(
    "/org/21/invoices",
    "owner",
    ["clients", "projects", "invoices", "quotes", "payment_applications"],
    subcontractorOrg,
  );

  await user.click(await screen.findByRole("button", { name: "Import draft" }));
  const dialog = await screen.findByRole("dialog");

  const pdf = new NodeFile(["%PDF-1.7"], "payapp02.pdf", {
    type: "application/pdf",
  });
  await user.upload(
    within(dialog).getByLabelText(/Source file/i),
    pdf as unknown as File,
  );

  await within(dialog).findByText("22. GI BOX FIXING");
  expect(
    within(dialog).getByText(/Extracted sections sum to/i),
  ).toBeInTheDocument();
  expect(within(dialog).getByText(/Detected bill-to: Legal Client/i)).toBeInTheDocument();
  expect(
    within(dialog).getByLabelText("Mark header as Payment Application"),
  ).toBeChecked();

  const createDraft = within(dialog).getByRole("button", { name: "Create invoice draft" });
  await waitFor(() => expect(createDraft).toBeEnabled());
  await user.click(createDraft);
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/org/21/invoices/101/edit"),
  );
  if (!committedBody) throw new Error("Expected committedBody");
  expect(committedBody.status).toBe("draft");
  expect(committedBody.reference).toBe("PAY-APP-02");
  expect(committedBody.client_id).toBe(coreClient.id);
  expect(
    (committedBody.meta_json as Record<string, unknown>)?.document_title,
  ).toBe("PAYMENT APPLICATION");
});

function sseResponse(
  setup: (emit: (event: string, data: unknown) => void, close: () => void) => void,
): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const emit = (event: string, data: unknown) => {
        controller.enqueue(
          encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
        );
      };
      const close = () => {
        try {
          controller.close();
        } catch {
          // Ignore already-closed stream.
        }
      };
      setup(emit, close);
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

test("updates open dialog immediately via SSE push when extraction finishes", async () => {
  await useNativeMultipart();
  const sse: {
    emit: ((event: string, data: unknown) => void) | null;
    close: (() => void) | null;
  } = { emit: null, close: null };

  server.use(
    http.post(`${base}/organizations/21/document-imports`, () =>
      HttpResponse.json(
        {
          id: "job-open-sse-1",
          org_id: 21,
          source_name: "open_boq.pdf",
          mime_type: "application/pdf",
          file_size_bytes: 512000,
          status: "queued",
          document_kind: "invoice",
          parsed_payload: null,
        },
        { status: 202 },
      ),
    ),
    http.get(`${base}/organizations/21/document-imports/events`, () =>
      sseResponse((emit, close) => {
        sse.emit = emit;
        sse.close = close;
        emit("connected", {});
      }),
    ),
    http.get(`${base}/organizations/21/document-imports/job-open-sse-1`, () =>
      HttpResponse.json({
        id: "job-open-sse-1",
        org_id: 21,
        source_name: "open_boq.pdf",
        mime_type: "application/pdf",
        file_size_bytes: 512000,
        status: "ready",
        document_kind: "invoice",
        parsed_payload: {
          kind: "invoice",
          extraction_status: "extracted_ai",
          currency: "AED",
          custom_table: {
            label: "Instant SSE Table",
            headers: ["Item", "Amount"],
            rows: [["1", "950.00"]],
            amount_column_index: 1,
          },
        },
      }),
    ),
  );

  const { user } = await coreSetup(
    "/org/21/invoices",
    "owner",
    ["clients", "projects", "invoices", "quotes"],
    subcontractorOrg,
  );

  await user.click(await screen.findByRole("button", { name: "Import draft" }));
  const dialog = await screen.findByRole("dialog");

  const pdf = new NodeFile(["%PDF-1.7"], "open_boq.pdf", {
    type: "application/pdf",
  });
  await user.upload(
    within(dialog).getByLabelText(/Source file/i),
    pdf as unknown as File,
  );

  await within(dialog).findByText("Analyzing document...");
  await waitFor(() => expect(sse.emit).not.toBeNull());

  sse.emit!("import_job", {
    org_id: 21,
    job_id: "job-open-sse-1",
    status: "ready",
    document_kind: "invoice",
    source_name: "open_boq.pdf",
  });
  sse.close?.();

  await within(dialog).findByText("Instant SSE Table");
  expect(
    within(dialog).getByRole("button", { name: "Create invoice draft" }),
  ).toBeEnabled();
  // No duplicate background toast when dialog is already showing this job.
  expect(screen.queryByText("open_boq.pdf is ready")).toBeNull();
});

test("continues in background, notifies via toast on SSE ready, and resumes draft creation from anywhere", async () => {
  await useNativeMultipart();
  const sse: {
    emit: ((event: string, data: unknown) => void) | null;
    close: (() => void) | null;
  } = { emit: null, close: null };
  let getJobCalls = 0;

  server.use(
    ...stubEditorFollowUpRoutes(102, "invoice"),
    http.post(`${base}/organizations/21/document-imports`, () =>
      HttpResponse.json(
        {
          id: "job-sse-1",
          org_id: 21,
          source_name: "villa_pc03.pdf",
          mime_type: "application/pdf",
          file_size_bytes: 763000,
          status: "queued",
          document_kind: "invoice",
          parsed_payload: null,
        },
        { status: 202 },
      ),
    ),
    http.get(`${base}/organizations/21/document-imports/events`, () =>
      sseResponse((emit, close) => {
        sse.emit = emit;
        sse.close = close;
        emit("connected", {});
      }),
    ),
    http.get(`${base}/organizations/21/document-imports/job-sse-1`, () => {
      getJobCalls += 1;
      return HttpResponse.json({
        id: "job-sse-1",
        org_id: 21,
        source_name: "villa_pc03.pdf",
        mime_type: "application/pdf",
        file_size_bytes: 763000,
        status: "ready",
        document_kind: "invoice",
        parsed_payload: {
          kind: "invoice",
          extraction_status: "extracted_ai",
          reference_hint: "PC-03",
          currency: "AED",
          custom_table: {
            label: "Villa Nova Works",
            headers: ["Item", "Amount"],
            rows: [["1", "1250.00"]],
            amount_column_index: 1,
          },
        },
      });
    }),
    http.post(`${base}/organizations/21/document-imports/job-sse-1/commit`, () =>
      HttpResponse.json(
        {
          job: {
            id: "job-sse-1",
            org_id: 21,
            source_name: "villa_pc03.pdf",
            mime_type: "application/pdf",
            file_size_bytes: 763000,
            status: "committed",
            document_kind: "invoice",
            committed_document_id: 102,
          },
          document: {
            id: 102,
            org_id: 21,
            kind: "invoice",
            reference: "PC-03",
            recipient: "",
            client_email: "",
            client_address: "",
            status: "draft",
            issue_date: "2026-12-03",
            currency: "AED",
            items_json: "[]",
            total_minor: 125000,
            balance_due_minor: 125000,
            meta_json: {},
            updated_at: "v1",
          },
        },
        { status: 201 },
      ),
    ),
  );

  const { user, router } = await coreSetup(
    "/org/21/invoices",
    "owner",
    ["clients", "projects", "invoices", "quotes"],
    subcontractorOrg,
  );

  await user.click(await screen.findByRole("button", { name: "Import draft" }));
  const dialog = await screen.findByRole("dialog");

  const pdf = new NodeFile(["%PDF-1.7"], "villa_pc03.pdf", {
    type: "application/pdf",
  });
  await user.upload(
    within(dialog).getByLabelText(/Source file/i),
    pdf as unknown as File,
  );

  await within(dialog).findByText("Analyzing document...");
  await waitFor(() => expect(sse.emit).not.toBeNull());

  // Continue in background while analysis runs and navigate elsewhere.
  await user.click(
    within(dialog).getByRole("button", { name: "Continue in background" }),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await router.navigate("/org/21/clients");
  expect(
    await screen.findByRole("heading", { name: "Clients", level: 1 }),
  ).toBeVisible();

  // Push ready event over SSE from backend.
  sse.emit!("import_job", {
    org_id: 21,
    job_id: "job-sse-1",
    status: "ready",
    document_kind: "invoice",
    source_name: "villa_pc03.pdf",
  });
  sse.close?.();

  expect(await screen.findByText("villa_pc03.pdf is ready")).toBeVisible();
  expect(getJobCalls).toBe(1);

  // Click Review draft from the toast anywhere in the workspace.
  await user.click(screen.getByRole("button", { name: "Review draft" }));
  const resumedDialog = await screen.findByRole("dialog");
  await within(resumedDialog).findByText("Villa Nova Works");

  await user.click(
    within(resumedDialog).getByRole("button", { name: "Create invoice draft" }),
  );
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/org/21/invoices/102/edit"),
  );
});

test("does not automatically choose between customers with the same detected name", async () => {
  await useNativeMultipart();
  server.use(http.post(`${base}/organizations/21/document-imports`, () => HttpResponse.json({
    id: "job-ambiguous", org_id: 21, source_name: "bill.pdf", mime_type: "application/pdf", file_size_bytes: 12,
    status: "ready", document_kind: "invoice", parsed_payload: {
      extraction_status: "extracted_ai", client_name_hint: "Legal Client",
      custom_table: { label: "Imported line", headers: ["Description", "Amount"], rows: [["Service", "10.00"]], amount_column_index: 1 },
    },
  }, { status: 202 })));
  const { user } = await coreSetup("/org/21/invoices", "owner", ["clients", "invoices", "quotes"]);
  server.use(http.get(`${base}/organizations/:id/clients/search`, ({ request }) => {
    const params = new URL(request.url).searchParams;
    const rows = params.has("exact_name") ? [coreClient, { ...coreClient, id: 55 }] : [coreClient];
    return HttpResponse.json({ data: rows, total: rows.length, limit: 50, offset: 0 });
  }));
  await user.click(await screen.findByRole("button", { name: "Import draft" }));
  const dialog = await screen.findByRole("dialog");
  await user.upload(within(dialog).getByLabelText(/Source file/i), new NodeFile(["%PDF-1.7"], "bill.pdf", { type: "application/pdf" }) as unknown as File);
  await within(dialog).findByText("Imported line");
  await waitFor(() => expect(within(dialog).getByRole("button", { name: "Create invoice draft" })).toBeEnabled());
  expect(within(dialog).getByRole("combobox", { name: /Client \(optional\)/ })).toHaveValue("");
});
