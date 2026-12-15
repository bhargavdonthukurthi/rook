import { describe, it, expect } from "vitest";
import {
  contractSchema,
  itemSchema,
  contractTotals,
  itemPayload,
  claimPayload,
  changeOrderTransitions,
  quoteInvoiceDraft,
  milestoneInvoiceDraft,
  retentionDraft,
  LinkedInvoiceWorkflow,
} from "./model";
import { dateOnly } from "../../domain/dates";
import { documentRowSchema } from "../documents/public";
import { coreOrg, coreProject } from "../../test/core-fixtures";
const contract = {
  id: 1,
  org_id: 21,
  project_id: 5,
  contract_number: "CNT-01",
  title: "Primary",
  currency: "KWD",
  original_value_minor: 100000,
  revised_value_minor: 105000,
  approved_change_orders_minor: 5000,
  start_date: "2026-10-10",
  meta_json: { keep: { x: 1 } },
};
const item = {
  id: 2,
  org_id: 21,
  contract_id: 1,
  description: "Works",
  quantity: 1.5,
  unit_rate_minor: 1001,
  total_amount_minor: 1502,
  billed_amount_minor: 100,
  progress_percent: 50,
};
const row = documentRowSchema.parse({
  id: 6,
  org_id: 21,
  kind: "quote",
  reference: "Q6",
  status: "approved",
  issue_date: "2026-10-10",
  currency: "JPY",
  recipient: "Customer",
  items_json: '[{"description":"Works","quantity":1,"unitPrice":12}]',
  retention_amount: 3,
  retention_amount_minor: 3,
  meta_json: { keep: { x: 1 }, currency: "JPY" },
});
describe("source-compatible contract model", () => {
  it("groups stored contract totals by actual currency", () => {
    expect(
      contractTotals([
        contractSchema.parse(contract),
        contractSchema.parse({
          ...contract,
          id: 2,
          currency: "JPY",
          original_value_minor: 7,
          revised_value_minor: 7,
          approved_change_orders_minor: 0,
        }),
      ]),
    ).toEqual([
      { currency: "KWD", original: 100000, revised: 105000, changes: 5000 },
      { currency: "JPY", original: 7, revised: 7, changes: 0 },
    ]);
  });
  it("preserves source SOV arithmetic, stored fields and progress status", () => {
    expect(
      itemPayload(
        {
          description: "Works",
          item_number: "01.01",
          quantity: "1.5",
          rate: "1.001",
          progress: "50",
          unit_of_measure: "UNITS",
        },
        "KWD",
        itemSchema.parse(item),
      ),
    ).toMatchObject({
      unit_rate_minor: 1001,
      total_amount_minor: 1502,
      progress_percent: 50,
      status: "IN_PROGRESS",
      item_type: "SOV",
    });
  });
  it("selects exact IDs and progress percentages, no invented idempotency", () => {
    expect(
      claimPayload(1, {
        timesheets: [3],
        milestones: [4],
        items: [2],
        progress: { 2: 75 },
        retention: true,
      }),
    ).toEqual({
      contract_id: 1,
      timesheet_ids: [3],
      milestone_ids: [4],
      contract_item_ids: [2],
      item_progress_percentages: { 2: 75 },
      apply_retention: true,
    });
  });
  it("keeps backend change-order transitions", () => {
    expect(changeOrderTransitions("APPROVED")).toEqual(["CANCELLED"]);
    expect(changeOrderTransitions("REJECTED")).toEqual(["DRAFT", "CANCELLED"]);
    expect(changeOrderTransitions("unknown")).toEqual([]);
  });
  it("copies quote financial fields, deep metadata and dates for a new invoice", () => {
    const draft = quoteInvoiceDraft(row, "KWD", "INV-X", "2026-10-11");
    expect(draft).toMatchObject({
      id: null,
      kind: "invoice",
      status: "draft",
      reference: "INV-X",
      currencyCode: "JPY",
      issueDate: "2026-10-11",
    });
    draft.metaJson.keep = { x: 2 };
    expect(row.meta_json.keep).toEqual({ x: 1 });
  });
  it("uses source milestone ten-percent/year-release defaults", () => {
    expect(
      milestoneInvoiceDraft(
        coreOrg,
        coreProject,
        { id: 3, title: "Delivery", amount: 12.345, billing_percentage: 50 },
        undefined,
        "2026-10-11",
      ),
    ).toMatchObject({
      reference: "",
      retentionPercent: 10,
      retentionReleaseDate: "2027-10-11",
      projectId: 5,
      items: [
        {
          description: "Delivery (50.0% of total contract value)",
          quantity: 1,
          unitPrice: 12.345,
          type: "standard",
        },
      ],
    });
  });
  it("uses authoritative retention minors and copied metadata in release draft", () => {
    expect(
      retentionDraft({ ...row, kind: "invoice" }, "KWD", "2026-10-11"),
    ).toMatchObject({
      reference: "RET-Q6",
      retentionPercent: 0,
      retentionAmount: 0,
      items: [
        {
          description: "Release of Retention Money for Invoice #Q6",
          quantity: 1,
          unitPrice: 3,
          type: "standard",
        },
      ],
      metaJson: { keep: { x: 1 }, currency: "JPY" },
    });
  });
  it("retains committed identity and retries only link after partial failure", async () => {
    const saved = { ...row, kind: "invoice" as const, id: 19 };
    let links = 0;
    const workflow = new LinkedInvoiceWorkflow(
      async () => {
        links++;
        if (links === 1) throw Error("link denied");
      },
      () => true,
    );
    workflow.adopt(saved);
    await workflow.finish();
    expect(workflow.saved?.id).toBe(19);
    expect(workflow.state).toBe("link-failed");
    await workflow.finish();
    expect(workflow.state).toBe("complete");
    expect(links).toBe(2);
  });
  it("serializes deliberate actions, retains latest saved identity and blocks stale link", async () => {
    let resolve!: () => void;
    let calls = 0;
    const workflow = new LinkedInvoiceWorkflow(
      () => {
        calls++;
        return new Promise<void>((r) => {
          resolve = r;
        });
      },
      () => true,
    );
    workflow.adopt({ ...row, kind: "invoice", id: 20 });
    const first = workflow.finish();
    await workflow.finish();
    expect(calls).toBe(1);
    resolve();
    await first;
    const stale = new LinkedInvoiceWorkflow(
      async () => {
        calls++;
      },
      () => false,
    );
    stale.adopt({ ...row, kind: "invoice" });
    await stale.finish();
    expect(calls).toBe(1);
  });
});
it("rejects unsafe or fractional persisted cost breakdown minor fields", async () => {
  const { profitabilitySchema } = await import("../../api/billing");
  expect(
    profitabilitySchema.safeParse({
      project_id: 5,
      currency: "KWD",
      revenue_minor: 1,
      cost_minor: 1,
      profit_minor: 0,
      cost_breakdown: { labor_minor: 1.5 },
    }).success,
  ).toBe(false);
});

it("normal generated editors supply source due date +15 while dedicated conversion keeps null", async () => {
  const { invoiceEditorDraft } = await import("./model");
  const raw = quoteInvoiceDraft(row, "USD", "INV-Q6", "2026-10-10");
  expect(raw.dueDate).toBeNull();
  expect(invoiceEditorDraft(raw).dueDate).toBe("2026-10-25");
  expect(raw.dueDate).toBeNull();
  expect(
    invoiceEditorDraft({ ...raw, dueDate: dateOnly("2026-11-01") }).dueDate,
  ).toBe("2026-11-01");
});

it("retention eligibility keeps the source paid held positive matured predicates", async () => {
  const { retentionEligible } = await import("./model");
  const original = {
    ...row,
    kind: "invoice" as const,
    status: "paid",
    retention_percent: 10,
    retention_status: "held",
    retention_release_date: "2026-10-09",
  };
  const now = new Date("2026-10-10T00:00:00Z").getTime();
  expect(retentionEligible(original, now)).toBe(true);
  expect(
    retentionEligible({ ...original, status: "paid_retention" }, now),
  ).toBe(true);
  for (const change of [
    { status: "sent" },
    { retention_status: "released" },
    { retention_percent: 0 },
    { retention_release_date: "2026-10-10" },
    { retention_release_date: null },
  ])
    expect(retentionEligible({ ...original, ...change }, now)).toBe(false);
});

it("retentionDraft strips retention settings and zeros VAT/retention so release never double-deducts or double-taxes", async () => {
  const { retentionDraft } = await import("./model");
  const draft = retentionDraft(
    {
      ...row,
      id: 42,
      kind: "invoice",
      reference: "INV-0042",
      status: "paid_retention",
      contract_id: 9,
      tax_percent: 5,
      retention_percent: 10,
      retention_amount: 200,
      retention_amount_minor: 20_000,
      retention_status: "held",
      retention_release_date: "2026-10-01",
      meta_json: {
        retention_percent: 10,
        retention_status: "held",
        retention_release_date: "2026-10-01",
        custom_note: "keep-me",
      },
    },
    "AED",
    "2026-10-10",
  );
  expect(draft.taxPercent).toBe(0);
  expect(draft.retentionPercent).toBe(0);
  expect(draft.retentionAmount).toBe(0);
  expect(draft.contractId).toBe(9);
  expect(draft.metaJson).toEqual({
    custom_note: "keep-me",
    is_retention_release: true,
    retention_release_for_invoice_id: 42,
  });
});
