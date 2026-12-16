// Test-only stateful HTTP server for the AED quote-to-payment subcontracting E2E flow.
import { createServer } from "node:http";
import { Buffer } from "node:buffer";
import { URL } from "node:url";
import { recordSearchFixture } from "./record-search-fixture.mjs";

const origin = "http://127.0.0.1:4179";
const cors = {
  "Access-Control-Allow-Origin": origin,
  "Access-Control-Allow-Credentials": "true",
  "Access-Control-Allow-Methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
  "Access-Control-Allow-Headers":
    "Authorization,Content-Type,X-Org-Id,Idempotency-Key,X-Requested-With",
};

const tokens = {
  access_token: "subcontract-access",
  session_id: "subcontract-session",
  token_type: "bearer",
  expires_in: 900,
};

const identity = {
  user: {
    id: 1,
    username: "owner",
    display_name: "Site Director",
    email: "owner@uae-sub.test",
    is_super_admin: 0,
  },
  organizations: [
    { id: 21, name: "UAE Subcontractor LLC", slug: "uae-sub", role: "owner" },
  ],
};

const organization = {
  id: 21,
  name: "UAE Subcontractor LLC",
  slug: "uae-sub",
  currency: "AED",
  business_type: "subcontracting",
  plan_id: "pro",
  brand_color: "12467F",
  meta_json: JSON.stringify({
    work_week_schedule: "mon_fri",
    standard_hours_per_day: 8,
    standard_hours_per_week: 40,
    max_hours_per_day: 24,
    max_hours_per_week: 60,
    overtime_multiplier: 1.5,
    features: { milestone_billing: true },
  }),
};

const modules = [
  "team",
  "projects",
  "clients",
  "quotes",
  "invoices",
  "payments",
  "employees",
  "timesheets",
  "payroll",
];

let state;

function resetState() {
  state = {
    nextId: 900,
    clients: [
      {
        id: 4,
        name: "Al Futtaim MEP LLC",
        contact_name: "Ahmed Hassan",
        email: "ahmed@alfuttaim-mep.test",
        phone: "+971-50-000-0001",
        address: "Dubai, UAE",
        status: "Active",
        meta_json: {},
        created_at: "2026-04-01",
        updated_at: "2026-04-01",
      },
    ],
    employees: [
      {
        id: 1,
        org_id: 21,
        employee_code: "EMP-001",
        name: "Tariq Mason",
        first_name: "Tariq",
        last_name: "Mason",
        role: "Mason",
        department: "Operations",
        status: "Active",
        joining_date: "2026-01-01",
        meta_json: { currency: "AED" },
        active_compensation: {
          id: 11,
          employee_id: 1,
          pay_type: "hourly",
          rate_minor: 2000,
          currency: "AED",
          overtime_rate_minor: 3000,
          overtime_multiplier: 1.5,
          standard_hours_per_day: 8,
          standard_hours_per_week: 40,
          effective_from: "2026-01-01",
        },
      },
    ],
    documents: [
      {
        id: 70,
        org_id: 21,
        client_id: 4,
        project_id: null,
        contract_id: null,
        kind: "quote",
        reference: "Q-UAE-100",
        recipient: "Al Futtaim MEP LLC",
        client_email: "ahmed@alfuttaim-mep.test",
        client_address: "Dubai, UAE",
        project: "",
        status: "approved",
        issue_date: "2026-04-01",
        due_date: "2026-04-30",
        currency_code: "AED",
        currency: "AED",
        notes: "Labour-only masonry crew",
        payment_terms: "Net 30",
        tax_percent: 5,
        subtotal_minor: 0,
        tax_amount_minor: 0,
        total: 0,
        total_minor: 0,
        balance_due: 0,
        balance_due_minor: 0,
        retention_percent: 10,
        retention_amount: 0,
        retention_amount_minor: 0,
        retention_status: "held",
        items_json: JSON.stringify([
          {
            description: "Mason labour crew (AED/hr)",
            quantity: 1,
            unitPrice: 45,
          },
        ]),
        meta_json: { quote_pricing_mode: "rates_only" },
        created_at: "2026-04-01",
        updated_at: "2026-04-01",
      },
    ],
    projects: [],
    contracts: [],
    projectDocuments: [],
    tradeRates: [],
    assignments: [],
    timesheets: [],
    paymentsByInvoice: {},
  };
}

resetState();

function computeNextStep(proj) {
  if (proj.status === "Pending contract") {
    return {
      stage: 0,
      key: "pending_contract",
      title: "Authorize contract / LPO / LOA",
      description:
        "Project is Pending contract and its draft contract cannot be billed yet. Record a signed contract, LPO, or LOA reference to activate both.",
      action_label: "Authorize with Contract / LPO / LOA",
      action_kind: "authorize",
      target_tab: "details",
    };
  }
  const crew = state.assignments.filter((a) => a.project_id === proj.id);
  if (crew.length === 0) {
    return {
      stage: 1,
      key: "no_crew",
      title: "Assign project crew",
      description: "Assign workers to link site timesheets.",
      action_label: "Assign crew",
      action_kind: "tab",
      target_tab: "crew",
      count: 0,
    };
  }
  const ts = state.timesheets.filter((t) => t.project_id === proj.id);
  const unsigned = ts.filter(
    (t) =>
      ["DRAFT", "SUBMITTED", "REJECTED"].includes(t.status) ||
      (t.status === "APPROVED" && !t.client_signed_at),
  );
  if (unsigned.length > 0) {
    return {
      stage: 1,
      key: "unsigned_work",
      title: "Approve and sign timesheets",
      description: `${unsigned.length} timesheet(s) still require approval or client sign-off.`,
      action_label: "Review timesheets",
      action_kind: "timesheets",
      target_tab: "details",
      count: unsigned.length,
    };
  }
  const unbilled = ts.filter(
    (t) => t.status === "CLIENT_SIGNED" && t.invoice_id == null,
  );
  if (unbilled.length > 0) {
    return {
      stage: 2,
      key: "unbilled_work",
      title: "Bill unbilled work",
      description: "Approved, signed work is ready to invoice from Contracts.",
      action_label: "Bill unbilled work",
      action_kind: "tab",
      target_tab: "contracts",
      amount_minor: unbilled.reduce((s, r) => s + (r.billable_amount_minor || 0), 0),
      count: unbilled.length,
    };
  }
  const invs = state.documents.filter(
    (d) => d.kind === "invoice" && d.project_id === proj.id,
  );
  const retHeld = invs.reduce(
    (s, d) => s + (d.retention_status === "held" ? d.retention_amount_minor || 0 : 0),
    0,
  );
  if (retHeld > 0) {
    return {
      stage: 3,
      key: "retention_held",
      title: "Retention held",
      description: "Retention is held awaiting release.",
      action_label: "Manage retention",
      action_kind: "tab",
      target_tab: "financials",
      amount_minor: retHeld,
      count: invs.length,
    };
  }
  return {
    stage: 1,
    key: "active_ready",
    title: "Up to date",
    description: "No pending actions.",
    action_label: "Open Contracts & claims",
    action_kind: "tab",
    target_tab: "contracts",
  };
}

function hydrateProject(proj) {
  const contract = state.contracts.find((c) => c.project_id === proj.id) || null;
  return {
    ...proj,
    primary_contract: contract,
    budget: { id: 1, project_id: proj.id, currency: "AED" },
    documents_count: state.projectDocuments.filter((d) => d.project_id === proj.id).length,
    next_step: computeNextStep(proj),
  };
}

function buildProfitability(projectId) {
  const proj = state.projects.find((p) => p.id === projectId);
  const invs = state.documents.filter(
    (d) => d.kind === "invoice" && d.project_id === projectId,
  );
  const revMinor = invs.reduce((s, d) => s + (d.subtotal_minor || 0), 0);
  const ts = state.timesheets.filter(
    (t) =>
      t.project_id === projectId &&
      ["APPROVED", "CLIENT_SIGNED", "LOCKED"].includes(t.status),
  );
  const laborMinor = ts.reduce((s, t) => s + (t.cost_amount_minor || 0), 0);
  const cashMinor = Object.values(state.paymentsByInvoice)
    .flat()
    .filter((p) => invs.some((i) => i.id === p.invoice_id))
    .reduce((s, p) => s + (p.amount_minor || 0), 0);
  const retMinor = invs.reduce(
    (s, d) => s + (d.retention_status === "held" ? d.retention_amount_minor || 0 : 0),
    0,
  );
  return {
    project_id: projectId,
    project_name: proj?.name || "Project",
    currency: "AED",
    pricing_mode: "RATE_ONLY",
    has_budget: true,
    budget_cost_minor: 0,
    forecast_available: false,
    forecast_unavailable_reason: "Rate-only contracts track margin to date.",
    cost_visible: true,
    revenue_minor: revMinor,
    gross_invoiced_minor: revMinor,
    credit_notes_minor: 0,
    cost_minor: laborMinor,
    profit_minor: revMinor - laborMinor,
    contract_value_minor: 0,
    revised_contract_value_minor: 0,
    cash_collected_minor: cashMinor,
    outstanding_receivable_minor: invs.reduce(
      (s, d) => s + (d.balance_due_minor || 0),
      0,
    ),
    unpaid_balance_minor: 0,
    retention_held_minor: retMinor,
    unbilled_work_minor: 0,
    cost_breakdown: {
      timesheet_or_payroll_labor_minor: laborMinor,
      unlinked_labor_expense_minor: 0,
      linked_labor_expense_minor: 0,
      total_minor: laborMinor,
    },
    labor_hours: {
      regular_hours: ts.reduce((s, t) => s + (t.regular_hours || 0), 0),
      overtime_hours: ts.reduce((s, t) => s + (t.overtime_hours || 0), 0),
      total_hours: ts.reduce((s, t) => s + (t.total_hours || 0), 0),
    },
    gross_margin_percent:
      revMinor > 0 ? Math.round(((revMinor - laborMinor) * 10000) / revMinor) / 100 : 0,
    forecast_profit_minor: null,
    invoices_count: invs.length,
    expenses_count: 0,
    linked_expenses_count: 0,
    timesheets_count: ts.length,
    reimbursements_count: 0,
  };
}

function send(res, status, data) {
  if (status === 204) {
    res.writeHead(204, cors);
    res.end();
    return;
  }
  res.writeHead(status, { ...cors, "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return {};
  }
}

const server = createServer(async (req, res) => {
  if (req.method === "OPTIONS") return send(res, 204, null);
  const url = new URL(req.url, "http://127.0.0.1:4189");
  const path = url.pathname;

  if (path === "/health") return send(res, 200, { status: "ok" });
  if (path === "/testing/reset" && req.method === "POST") {
    resetState();
    return send(res, 200, { ok: true });
  }
  if (path === "/api/v1/auth/login" && req.method === "POST") {
    res.setHeader(
      "Set-Cookie",
      "solohq_refresh=subcontract-session.secret; Path=/api/v1/auth; HttpOnly; SameSite=Lax",
    );
    return send(res, 200, { ...identity, tokens });
  }
  if (path === "/api/v1/auth/refresh" && req.method === "POST") {
    const cookie = req.headers.cookie ?? "";
    if (!cookie.includes("solohq_refresh=subcontract-session.secret")) {
      return send(res, 401, { detail: "Invalid refresh token" });
    }
    return send(res, 200, { tokens });
  }
  if (path === "/api/v1/auth/me") return send(res, 200, identity);
  if (path === "/api/v1/auth/logout") {
    res.setHeader(
      "Set-Cookie",
      "solohq_refresh=; Path=/api/v1/auth; HttpOnly; Max-Age=0; SameSite=Lax",
    );
    return send(res, 204, null);
  }
  if (path === "/api/v1/deleted-organizations") return send(res, 200, []);

  if (path === "/api/v1/organizations/21") return send(res, 200, organization);
  if (path === "/api/v1/organizations/21/modules") return send(res, 200, modules);
  if (path === "/api/v1/organizations/21/notifications") return send(res, 200, []);
  if (path === "/api/v1/organizations/21/events") return send(res, 200, []);
  if (path === "/api/v1/organizations/21/clients/search" && req.method === "GET") {
    return send(res, 200, recordSearchFixture({ url: url.href }, state.clients));
  }
  if (path === "/api/v1/organizations/21/clients") return send(res, 200, state.clients);
  if (path === "/api/v1/organizations/21/employees") return send(res, 200, state.employees);
  if (path === "/api/v1/organizations/21/leaves") return send(res, 200, []);

  if (path === "/api/v1/organizations/21/documents" && req.method === "GET") {
    const kind = url.searchParams.get("kind");
    return send(
      res,
      200,
      kind ? state.documents.filter((d) => d.kind === kind) : state.documents,
    );
  }
  const docMatch = path.match(/^\/api\/v1\/organizations\/21\/documents\/(\d+)$/);
  if (docMatch && req.method === "GET") {
    const doc = state.documents.find((d) => d.id === Number(docMatch[1]));
    return doc ? send(res, 200, doc) : send(res, 404, { detail: "Not found" });
  }
  const transMatch = path.match(
    /^\/api\/v1\/organizations\/21\/documents\/(\d+)\/transitions$/,
  );
  if (transMatch) {
    const doc = state.documents.find((d) => d.id === Number(transMatch[1]));
    const allowed =
      doc?.kind === "invoice" && doc.status === "draft"
        ? ["approved", "void"]
        : [];
    return send(res, 200, {
      kind: doc?.kind || "invoice",
      status: doc?.status || "approved",
      allowed,
      money_locked: doc?.status !== "draft",
      can_record_payment:
        doc?.kind === "invoice" &&
        ["approved", "overdue", "partially_paid", "paid_retention"].includes(
          doc.status,
        ) &&
        (doc.balance_due_minor || 0) > 0,
    });
  }
  const docSubMatch = path.match(
    /^\/api\/v1\/organizations\/21\/documents\/(\d+)\/(payments|follow-ups)$/,
  );
  if (docSubMatch) {
    return send(
      res,
      200,
      docSubMatch[2] === "payments"
        ? state.paymentsByInvoice[Number(docSubMatch[1])] || []
        : [],
    );
  }
  const invPayListMatch = path.match(
    /^\/api\/v1\/organizations\/21\/invoices\/(\d+)\/payments$/,
  );
  if (invPayListMatch && req.method === "GET") {
    return send(
      res,
      200,
      state.paymentsByInvoice[Number(invPayListMatch[1])] || [],
    );
  }
  if (invPayListMatch && req.method === "POST") {
    const invId = Number(invPayListMatch[1]);
    const inv = state.documents.find((d) => d.id === invId);
    if (!inv) return send(res, 404, { detail: "Invoice not found" });
    const body = await readBody(req);
    const amtMinor =
      body.amount_minor ?? Math.round(Number(body.amount || 0) * 100);
    const pmt = {
      id: ++state.nextId,
      invoice_id: invId,
      amount: amtMinor / 100,
      amount_minor: amtMinor,
      payment_date: body.payment_date || "2026-04-15",
      method: body.method || "Bank transfer",
      reference: body.reference || "FT-UAE-01",
      notes: body.notes || "",
      currency: "AED",
    };
    state.paymentsByInvoice[invId] = [
      ...(state.paymentsByInvoice[invId] || []),
      pmt,
    ];
    inv.balance_due_minor = Math.max(0, (inv.balance_due_minor || 0) - amtMinor);
    inv.balance_due = inv.balance_due_minor / 100;
    inv.status =
      (inv.retention_amount_minor || 0) > 0 && inv.retention_status === "held"
        ? "paid_retention"
        : "paid";
    return send(res, 201, pmt);
  }

  // Convert quote 70 -> project 10 + contract 30
  if (
    path === "/api/v1/organizations/21/quotes/70/create-project" &&
    req.method === "POST"
  ) {
    const body = await readBody(req);
    const existing = state.projects.find((p) => p.id === 10);
    if (existing) {
      return send(res, 200, {
        already_converted: true,
        project: hydrateProject(existing),
        contract: state.contracts[0],
        budget: { id: 1, project_id: 10 },
        trade_rates: state.tradeRates,
        quote: state.documents[0],
      });
    }
    const proj = {
      id: 10,
      org_id: 21,
      client_id: 4,
      source_quote_id: 70,
      source_quote_reference: "Q-UAE-100",
      source_quote_status: "approved",
      name: "Al Futtaim MEP — Masonry Crew",
      tagline: "Labour-only masonry",
      scope_text: "Labour-only masonry crew",
      currency: "AED",
      lpo_reference: "",
      authorized_at: null,
      contract_value: 0,
      contract_value_minor: 0,
      status: "Pending contract",
      start_date: "2026-04-01",
      end_date: "2026-06-30",
      meta_json: {},
    };
    const contract = {
      id: 30,
      org_id: 21,
      project_id: 10,
      client_id: 4,
      contract_number: "CON-10",
      title: body.contract_title || "Q-UAE-100 Contract",
      contract_type: "CLIENT",
      billing_model: body.billing_model || "HOURLY",
      billing_category: "HOURLY",
      lump_sum_billing_source: "MILESTONES",
      original_value_minor: 0,
      revised_value_minor: 0,
      approved_change_orders_minor: 0,
      billed_minor: 0,
      remaining_minor: 0,
      currency: "AED",
      retention_percent: 10,
      tax_percent: 5,
      bill_unworked_public_holidays: true,
      bill_worked_holiday_premium: true,
      status: "DRAFT",
      start_date: "2026-04-01",
      end_date: "2026-06-30",
      payment_terms: "Net 30",
      billing_frequency: "Monthly",
      notes: "",
    };
    state.projects.push(proj);
    state.contracts.push(contract);
    for (const r of body.trade_rates || []) {
      state.tradeRates.push({
        id: ++state.nextId,
        org_id: 21,
        contract_id: 30,
        trade: r.trade,
        billing_unit: r.billing_unit || "HOURLY",
        normal_rate_minor: r.normal_rate_minor || 4500,
        overtime_rate_minor: r.overtime_rate_minor || 6750,
        holiday_rate_minor: r.holiday_rate_minor || 9000,
        minimum_hours_milli: r.minimum_hours_milli || 0,
        currency: "AED",
      });
    }
    state.documents[0].project_id = 10;
    state.documents[0].project = proj.name;
    state.documents[0].meta_json.converted_project_id = 10;
    return send(res, 200, {
      already_converted: false,
      project: hydrateProject(proj),
      contract,
      budget: { id: 1, project_id: 10 },
      trade_rates: state.tradeRates,
      quote: state.documents[0],
    });
  }

  if (path === "/api/v1/organizations/21/projects/search" && req.method === "GET") {
    return send(
      res,
      200,
      recordSearchFixture({ url: url.href }, state.projects.map(hydrateProject)),
    );
  }
  if (path === "/api/v1/organizations/21/projects" && req.method === "GET") {
    return send(res, 200, state.projects.map(hydrateProject));
  }
  const projMatch = path.match(/^\/api\/v1\/organizations\/21\/projects\/(\d+)$/);
  if (projMatch && req.method === "GET") {
    const p = state.projects.find((x) => x.id === Number(projMatch[1]));
    return p ? send(res, 200, hydrateProject(p)) : send(res, 404, { detail: "Not found" });
  }
  if (path === "/api/v1/organizations/21/projects/10/authorize" && req.method === "POST") {
    const body = await readBody(req);
    const p = state.projects.find((x) => x.id === 10);
    const c = state.contracts.find((x) => x.id === 30);
    p.status = "Active";
    p.lpo_reference = body.reference || "LPO-UAE-900";
    p.authorized_at = "2026-04-02T09:00:00Z";
    c.status = "ACTIVE";
    c.authorization_method = body.method || "LPO";
    c.authorization_ref = body.reference || "LPO-UAE-900";
    const doc = {
      id: ++state.nextId,
      org_id: 21,
      project_id: 10,
      doc_type: body.method || "LPO",
      title: body.title || `Authorization ${body.reference || "LPO-UAE-900"}`,
      reference: body.reference || "LPO-UAE-900",
      notes: body.notes || "",
      created_at: "2026-04-02",
    };
    state.projectDocuments.push(doc);
    return send(res, 200, { project: hydrateProject(p), contract: c, document: doc });
  }
  if (path === "/api/v1/organizations/21/projects/10/milestones") return send(res, 200, []);
  if (path === "/api/v1/organizations/21/projects/10/expenses") return send(res, 200, []);
  if (path === "/api/v1/organizations/21/projects/10/documents") {
    return send(res, 200, state.projectDocuments);
  }
  if (path === "/api/v1/organizations/21/projects/10/contracts") {
    return send(res, 200, state.contracts.filter((c) => c.project_id === 10));
  }
  if (path === "/api/v1/organizations/21/projects/10/profitability") {
    return send(res, 200, buildProfitability(10));
  }
  if (path === "/api/v1/organizations/21/projects/profitability-summary") {
    return send(res, 200, {
      currency: "AED",
      cost_visible: true,
      total_projects: state.projects.length,
      active_projects: state.projects.filter((p) => p.status === "Active").length,
      at_risk_projects_count: 0,
      over_budget_projects_count: 0,
      portfolio_contract_value_minor: 0,
      portfolio_revised_contract_value_minor: 0,
      portfolio_revenue_minor: 0,
      portfolio_cost_minor: 0,
      portfolio_profit_minor: 0,
      portfolio_cash_collected_minor: 0,
      portfolio_margin_percent: 0,
      portfolio_burn_rate_percent: 0,
      projects: [],
    });
  }
  if (path === "/api/v1/organizations/21/projects/10/assignments") {
    if (req.method === "GET") {
      return send(
        res,
        200,
        state.assignments.filter((a) => a.project_id === 10),
      );
    }
    if (req.method === "POST") {
      const body = await readBody(req);
      const emp = state.employees.find((e) => e.id === Number(body.employee_id));
      const a = {
        id: ++state.nextId,
        org_id: 21,
        project_id: 10,
        employee_id: Number(body.employee_id),
        employee_name: emp?.name || "Worker",
        employee_code: emp?.employee_code || "EMP-001",
        employee_role: emp?.role || "Mason",
        trade: body.trade || emp?.role || "Mason",
        start_date: body.start_date || "2026-04-01",
        end_date: body.end_date || null,
        status: body.status || "ACTIVE",
        notes: body.notes || "",
        expiry_warnings: [],
        has_expired_docs: false,
        has_expiring_docs: false,
      };
      state.assignments.push(a);
      return send(res, 201, a);
    }
  }

  // Timesheets
  if (path === "/api/v1/organizations/21/timesheets" && req.method === "GET") {
    return send(res, 200, state.timesheets);
  }
  if (path === "/api/v1/organizations/21/timesheets/summary" && req.method === "GET") {
    const totalHours = state.timesheets.reduce((s, t) => s + (t.total_hours || 0), 0);
    return send(res, 200, {
      total_hours: totalHours,
      regular_hours: state.timesheets.reduce((s, t) => s + (t.regular_hours || 0), 0),
      overtime_hours: state.timesheets.reduce((s, t) => s + (t.overtime_hours || 0), 0),
      billable_amount_minor: state.timesheets.reduce(
        (s, t) => s + (t.billable_amount_minor || 0),
        0,
      ),
      entries_count: state.timesheets.length,
    });
  }
  if (path === "/api/v1/organizations/21/timesheets/week" && req.method === "POST") {
    const body = await readBody(req);
    const saved = [];
    for (const entry of body.entries || []) {
      const empId = Number(entry.employee_id || body.employee_id || 1);
      const projId = entry.project_id != null ? Number(entry.project_id) : body.project_id != null ? Number(body.project_id) : 10;
      const emp = state.employees.find((e) => e.id === empId);
      const proj = state.projects.find((p) => p.id === projId);
      const regH = Number(entry.regular_hours ?? entry.total_hours ?? 0);
      const otH = Number(entry.overtime_hours ?? 0);
      const row = {
        id: ++state.nextId,
        org_id: 21,
        employee_id: empId,
        employee_name: emp?.name || "Tariq Mason",
        project_id: projId,
        project_name: proj?.name || "Al Futtaim MEP — Masonry Crew",
        contract_id: 30,
        trade: "Mason",
        work_date: entry.work_date,
        total_hours: regH + otH,
        regular_hours: regH,
        overtime_hours: otH,
        is_billable: 1,
        billable_amount_minor: Math.round(regH * 4500 + otH * 6750),
        cost_amount_minor: Math.round(regH * 2000 + otH * 3000),
        status: "DRAFT",
        invoice_id: null,
        client_signed_by: "",
        client_signed_at: null,
        signature_waived_at: null,
        notes: entry.notes || body.notes || "",
        meta_json: {},
      };
      state.timesheets.push(row);
      saved.push(row);
    }
    return send(res, 200, { entries: saved, created: saved.length, updated: 0, deleted: 0 });
  }
  if (path === "/api/v1/organizations/21/timesheets" && req.method === "POST") {
    const body = await readBody(req);
    const emp = state.employees.find((e) => e.id === Number(body.employee_id));
    const proj = state.projects.find((p) => p.id === Number(body.project_id));
    const regH = Number(body.regular_hours ?? body.total_hours ?? 0);
    const otH = Number(body.overtime_hours ?? 0);
    const row = {
      id: ++state.nextId,
      org_id: 21,
      employee_id: Number(body.employee_id),
      employee_name: emp?.name || "Tariq Mason",
      project_id: Number(body.project_id),
      project_name: proj?.name || "Project",
      contract_id: 30,
      trade: "Mason",
      work_date: body.work_date,
      total_hours: regH + otH,
      regular_hours: regH,
      overtime_hours: otH,
      is_billable: 1,
      billable_amount_minor: Math.round(regH * 4500 + otH * 6750),
      cost_amount_minor: Math.round(regH * 2000 + otH * 3000),
      status: "DRAFT",
      invoice_id: null,
      client_signed_by: "",
      client_signed_at: null,
      signature_waived_at: null,
      notes: body.notes || "",
      meta_json: {},
    };
    state.timesheets.push(row);
    return send(res, 201, row);
  }
  if (path === "/api/v1/organizations/21/timesheets/status" && req.method === "POST") {
    const body = await readBody(req);
    let updated = 0;
    for (const id of body.timesheet_ids || []) {
      const t = state.timesheets.find((x) => x.id === Number(id));
      if (t) {
        t.status = body.status;
        updated += 1;
      }
    }
    return send(res, 200, { updated, status: body.status });
  }
  if (
    path === "/api/v1/organizations/21/timesheets/client-sign" &&
    req.method === "POST"
  ) {
    const body = await readBody(req);
    let updated = 0;
    for (const id of body.timesheet_ids || []) {
      const t = state.timesheets.find((x) => x.id === Number(id));
      if (t) {
        t.status = "CLIENT_SIGNED";
        t.client_signed_by = body.client_signed_by || "Client Engineer";
        t.client_signed_at = "2026-04-09T17:00:00Z";
        updated += 1;
      }
    }
    return send(res, 200, { updated, status: "CLIENT_SIGNED" });
  }

  // Contracts & billing
  if (path === "/api/v1/organizations/21/contracts") return send(res, 200, state.contracts);
  if (path === "/api/v1/organizations/21/contracts/30/items") return send(res, 200, []);
  if (path === "/api/v1/organizations/21/contracts/30/change-orders") return send(res, 200, []);
  if (path === "/api/v1/organizations/21/contracts/30/trade-rates") {
    return send(res, 200, state.tradeRates);
  }
  if (path === "/api/v1/organizations/21/contracts/30/unbilled-work") {
    const unbilled = state.timesheets
      .filter((t) => t.project_id === 10 && t.status === "CLIENT_SIGNED" && t.invoice_id == null)
      .map((t) => ({
        id: t.id,
        employee_name: t.employee_name,
        trade: t.trade,
        work_date: t.work_date,
        total_hours: t.total_hours,
        client_signed_at: t.client_signed_at,
        signature_waived: false,
        billable_amount_minor: t.billable_amount_minor,
        currency: "AED",
        description: `${t.work_date} · ${t.total_hours}h`,
        notes: t.notes || "",
      }));
    return send(res, 200, {
      contract: state.contracts[0],
      billing_category: "HOURLY",
      currency: "AED",
      billed_to_date_minor: state.contracts[0]?.billed_minor || 0,
      lpo_cap_minor: null,
      unbilled_timesheets: unbilled,
      unbilled_milestones: [],
      unbilled_sov_items: [],
    });
  }
  if (
    path === "/api/v1/organizations/21/contracts/30/generate-invoice" &&
    req.method === "POST"
  ) {
    const body = await readBody(req);
    const tsIds = body.timesheet_ids || [];
    const selected = state.timesheets.filter((t) => tsIds.includes(t.id));
    const subMinor = selected.reduce((s, t) => s + (t.billable_amount_minor || 0), 0);
    const vatMinor = Math.round((subMinor * 5) / 100);
    const retMinor = body.apply_retention === false ? 0 : Math.round((subMinor * 10) / 100);
    const totalMinor = subMinor + vatMinor;
    const inv = {
      id: 801,
      org_id: 21,
      client_id: 4,
      project_id: 10,
      contract_id: 30,
      kind: "invoice",
      reference: "INV-UAE-801",
      recipient: "Al Futtaim MEP LLC",
      client_email: "ahmed@alfuttaim-mep.test",
      client_address: "Dubai, UAE",
      project: state.projects[0]?.name || "",
      status: "approved",
      issue_date: "2026-04-10",
      due_date: "2026-05-10",
      currency_code: "AED",
      currency: "AED",
      notes: "Timesheet claim",
      payment_terms: "Net 30",
      tax_percent: 5,
      subtotal_minor: subMinor,
      tax_amount_minor: vatMinor,
      total: totalMinor / 100,
      total_minor: totalMinor,
      balance_due: (totalMinor - retMinor) / 100,
      balance_due_minor: totalMinor - retMinor,
      retention_percent: 10,
      retention_amount: retMinor / 100,
      retention_amount_minor: retMinor,
      retention_status: "held",
      items_json: JSON.stringify([
        {
          description: "Mason labour — signed site hours",
          quantity: selected.reduce((s, t) => s + t.total_hours, 0),
          unitPrice: 45,
        },
      ]),
      meta_json: {},
      created_at: "2026-04-10",
      updated_at: "2026-04-10",
    };
    state.documents.push(inv);
    for (const t of selected) {
      t.status = "LOCKED";
      t.invoice_id = 801;
    }
    if (state.contracts[0]) {
      state.contracts[0].billed_minor = subMinor;
    }
    return send(res, 201, inv);
  }

  return send(res, 404, { detail: `Unhandled route: ${req.method} ${path}` });
});

server.listen(4189, "127.0.0.1");
