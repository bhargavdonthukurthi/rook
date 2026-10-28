// Local HTTP fixtures only, consuming the accepted document fixture engine.
import { http, HttpResponse } from "msw";
const { structuredClone } = globalThis;
import { records, handlers, save, role } from "./documents-server.mjs";
const base = "http://127.0.0.1:4183/api/v1";
const initialContract = {
  id: 1,
  org_id: 21,
  project_id: 5,
  contract_number: "CNT-01",
  title: "Primary Contract",
  contract_type: "CLIENT",
  billing_model: "PROGRESS_SOV",
  currency: "KWD",
  original_value_minor: 100000,
  revised_value_minor: 100000,
  approved_change_orders_minor: 0,
  retention_percent: 10,
  status: "ACTIVE",
  start_date: "2026-10-10",
  payment_terms: "Net 30",
  meta_json: { keep: 1 },
};
const initialItem = {
  id: 2,
  org_id: 21,
  contract_id: 1,
  item_number: "01.01",
  description: "Foundation",
  item_type: "SOV",
  quantity: 1,
  unit_rate_minor: 10000,
  total_amount_minor: 10000,
  billed_amount_minor: 2000,
  progress_percent: 50,
  retention_applicable: true,
  status: "IN_PROGRESS",
  sort_order: 0,
};
const initialChange = {
  id: 3,
  org_id: 21,
  contract_id: 1,
  change_order_number: "CO-01",
  title: "Extra work",
  amount_minor: 5000,
  status: "DRAFT",
  meta_json: { keep: 1 },
};
const project = {
  id: 5,
  org_id: 21,
  client_id: 4,
  name: "Site",
  tagline: "Scope",
  contract_value: 100,
  contract_value_minor: 100000,
  status: "Active",
  start_date: "2026-10-10",
  meta_json: { keep: 1 },
};
let contracts = [],
  items = [],
  changes = [],
  milestones = [],
  projects = [],
  linkFails = true,
  retentionFails = true,
  disabled = false;
let state = {};
const deny = () =>
  HttpResponse.json(
    { detail: "Denied by fixture authorization" },
    { status: 403 },
  );
const quote = () => records.get(9);
function reset(p = {}) {
  contracts = [structuredClone(initialContract)];
  items = [structuredClone(initialItem)];
  changes = [structuredClone(initialChange)];
  milestones = [
    {
      id: 7,
      project_id: 5,
      title: "Delivery",
      billing_percentage: 25,
      amount: 25,
      amount_minor: 25000,
      status: "Approved",
      invoice_id: null,
      meta_json: { keep: 1 },
    },
  ];
  projects = [structuredClone(project)];
  state = {
    conversions: 0,
    projectCreates: 0,
    claims: 0,
    links: 0,
    retentionUpdates: 0,
    itemWrites: [],
    contractWrites: [],
    changeWrites: [],
    milestoneWrites: [],
    claimsPayloads: [],
  };
  linkFails = p.linkFails ?? true;
  retentionFails = p.retentionFails ?? true;
  disabled = Boolean(p.disabled);
  contracts[0].currency = p.mixed ? "JPY" : "KWD";
  records.set(9, {
    ...records.get(9),
    status: "approved",
    project_id: 5,
    client_id: 4,
    reference: "Q9",
    currency: "KWD",
    storage_key: null,
    recipient: "Customer",
    total: 12,
    total_minor: 12000,
    items_json:
      '[{"description":"Work","quantity":1,"unitPrice":12,"type":"standard"}]',
    meta_json: { keep: 1 },
    updated_at: "v1",
  });
  records.set(7, {
    ...records.get(8),
    id: 7,
    project_id: 5,
    reference: "INV7",
    status: "paid_retention",
    retention_percent: 10,
    retention_amount: 1,
    retention_amount_minor: 1000,
    retention_release_date: "2025-10-10",
    retention_status: "held",
  });
}
const profit = () => ({
  project_id: 5,
  project_name: "Site",
  currency: "KWD",
  contract_value_minor: 100000,
  revised_contract_value_minor: contracts[0].revised_value_minor,
  revenue_minor: 12000,
  cost_minor: 3000,
  profit_minor: 9000,
  cash_collected_minor: 10000,
  outstanding_receivable_minor: 1000,
  retention_held_minor: 1000,
  unbilled_work_minor: 28000,
  subcontractor_commitments_minor: 0,
  projected_profit_minor: 97000,
  gross_margin_percent: 75,
  projected_margin_percent: 97,
  cost_burn_rate_percent: 3,
  invoiced_progress_percent: 12,
  cash_realization_percent: 83.3,
  is_at_risk: false,
  is_over_budget: false,
  cost_breakdown: { labor_minor: 3000, materials_minor: 0, total_minor: 3000 },
  labor_hours: { regular_hours: 5, overtime_hours: 0, total_hours: 5 },
  invoices_count: 1,
  expenses_count: 1,
  timesheets_count: 1,
  reimbursements_count: 0,
});
handlers.unshift(
  http.post(
    "http://127.0.0.1:4183/testing/billing-reset",
    async ({ request }) => {
      reset(await request.json());
      return HttpResponse.json(state);
    },
  ),
  http.get("http://127.0.0.1:4183/testing/billing-state", () =>
    HttpResponse.json({
      ...state,
      contracts,
      items,
      changes,
      milestones,
      documents: [...records.values()],
    }),
  ),
  http.get(`${base}/organizations/21/modules`, () =>
    HttpResponse.json(
      disabled
        ? ["projects", "quotes", "clients"]
        : ["projects", "quotes", "invoices", "clients", "payments"],
    ),
  ),
  http.get(`${base}/organizations/21/projects`, () =>
    HttpResponse.json(projects),
  ),
  http.get(`${base}/organizations/21/projects/profitability-summary`, () =>
    HttpResponse.json({
      currency: "KWD",
      total_projects: 1,
      active_projects: 1,
      at_risk_projects_count: 0,
      over_budget_projects_count: 0,
      portfolio_contract_value_minor: 100000,
      portfolio_revised_contract_value_minor: contracts[0].revised_value_minor,
      portfolio_revenue_minor: 12000,
      portfolio_cost_minor: 3000,
      portfolio_profit_minor: 9000,
      portfolio_cash_collected_minor: 10000,
      portfolio_margin_percent: 75,
      portfolio_burn_rate_percent: 3,
      projects: [{ ...profit(), id: 5, name: "Site", status: "Active" }],
    }),
  ),
  http.get(`${base}/organizations/21/projects/:id`, ({ params }) =>
    HttpResponse.json(projects.find((p) => p.id === Number(params.id))),
  ),
  http.get(`${base}/organizations/21/projects/5/profitability`, () =>
    HttpResponse.json(profit()),
  ),
  http.get(`${base}/organizations/21/projects/5/milestones`, () =>
    HttpResponse.json(milestones),
  ),
  http.get(`${base}/organizations/21/projects/5/expenses`, () =>
    HttpResponse.json([]),
  ),
  http.put(
    `${base}/organizations/21/projects/5/milestones/7`,
    async ({ request }) => {
      const p = await request.json();
      state.milestoneWrites.push(p);
      milestones[0] = { ...milestones[0], ...p };
      return HttpResponse.json(milestones[0]);
    },
  ),
  http.get(`${base}/organizations/21/contracts`, () =>
    HttpResponse.json(contracts),
  ),
  http.post(`${base}/organizations/21/contracts`, async ({ request }) => {
    if (role === "viewer") return deny();
    const p = await request.json();
    state.contractWrites.push(p);
    const c = {
      ...p,
      id: contracts.length + 1,
      org_id: 21,
      revised_value_minor: p.original_value_minor,
      approved_change_orders_minor: 0,
    };
    contracts.push(c);
    return HttpResponse.json(c);
  }),
  http.put(`${base}/organizations/21/contracts/1`, async ({ request }) => {
    const p = await request.json();
    state.contractWrites.push(p);
    contracts[0] = {
      ...contracts[0],
      ...p,
      revised_value_minor:
        p.original_value_minor + contracts[0].approved_change_orders_minor,
    };
    return HttpResponse.json(contracts[0]);
  }),
  http.get(`${base}/organizations/21/contracts/1/items`, () =>
    HttpResponse.json(items),
  ),
  http.put(
    `${base}/organizations/21/contracts/1/items/2`,
    async ({ request }) => {
      if (role === "viewer") return deny();
      const p = await request.json();
      state.itemWrites.push(p);
      items[0] = { ...items[0], ...p };
      return HttpResponse.json(items[0]);
    },
  ),
  http.get(`${base}/organizations/21/contracts/1/change-orders`, () =>
    HttpResponse.json(changes),
  ),
  http.post(
    `${base}/organizations/21/contracts/1/change-orders/3/status`,
    async ({ request }) => {
      if (!["owner", "admin"].includes(role)) return deny();
      const p = await request.json();
      changes[0].status = p.status;
      contracts[0].approved_change_orders_minor =
        p.status === "APPROVED" ? 5000 : 0;
      contracts[0].revised_value_minor =
        contracts[0].original_value_minor +
        contracts[0].approved_change_orders_minor;
      state.changeWrites.push(p);
      return HttpResponse.json(changes[0]);
    },
  ),
  http.get(`${base}/organizations/21/contracts/1/unbilled-work`, () =>
    HttpResponse.json({
      contract: contracts[0],
      unbilled_timesheets: [],
      unbilled_milestones: milestones.filter((m) => !m.invoice_id),
      unbilled_sov_items: items
        .filter(
          (i) =>
            (i.total_amount_minor * i.progress_percent) / 100 >
            i.billed_amount_minor,
        )
        .map((i) => ({
          ...i,
          available_billable_minor:
            (i.total_amount_minor * i.progress_percent) / 100 -
            i.billed_amount_minor,
        })),
    }),
  ),
  http.post(
    `${base}/organizations/21/contracts/1/generate-invoice`,
    async ({ request }) => {
      if (role === "viewer" || disabled) return deny();
      const p = await request.json();
      state.claims++;
      state.claimsPayloads.push(p);
      const r = {
        ...records.get(8),
        id: 60 + state.claims,
        project_id: 5,
        contract_id: 1,
        reference: `CLAIM${state.claims}`,
        currency: contracts[0].currency,
        status: "draft",
        total_minor: 28000,
        items_json:
          '[{"description":"Progress claim","quantity":1,"unitPrice":28}]',
      };
      records.set(r.id, r);
      for (const m of milestones)
        if (p.milestone_ids.includes(m.id)) {
          m.invoice_id = r.id;
          m.status = "Billed";
        }
      for (const i of items)
        if (p.contract_item_ids.includes(i.id))
          i.billed_amount_minor = Math.round(
            (i.total_amount_minor * p.item_progress_percentages[i.id]) / 100,
          );
      return HttpResponse.json(r);
    },
  ),
  http.post(
    `${base}/organizations/21/quotes/9/convert-to-invoice`,
    async ({ request }) => {
      if (!["owner", "admin"].includes(role) || disabled) return deny();
      const p = await request.json();
      const id = 40 + ++state.conversions;
      const res = save(p, 21, id);
      const invoice = await res.json();
      quote().status = "approved";
      return HttpResponse.json({ invoice, quote: quote() });
    },
  ),
  http.patch(`${base}/organizations/21/documents/9/status`, async () => {
    state.links++;
    if (role === "member" || role === "viewer") return deny();
    if (linkFails) {
      linkFails = false;
      return HttpResponse.json(
        { detail: "Follow-up status failed" },
        { status: 503 },
      );
    }
    quote().status = "approved";
    return HttpResponse.json(quote());
  }),
  http.post(`${base}/organizations/21/quotes/9/create-project`, () => {
    if (role === "viewer" || disabled) return deny();
    const p = {
      ...project,
      id: 70 + ++state.projectCreates,
      name: "Customer Project",
      tagline: "Created from Quote Q9",
      contract_value: quote().total,
      contract_value_minor: 12000,
    };
    projects.push(p);
    quote().project_id = p.id;
    return HttpResponse.json({ project: p, quote: quote() });
  }),
  http.put(`${base}/organizations/21/documents/7`, async ({ request }) => {
    state.retentionUpdates++;
    if (retentionFails) {
      retentionFails = false;
      return HttpResponse.json(
        { detail: "Original update failed" },
        { status: 409 },
      );
    }
    return save(await request.json(), 21, 7);
  }),
);
reset();
