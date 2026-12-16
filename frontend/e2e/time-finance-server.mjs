// Test-only HTTP fixture for built Task 8 UI. Never imported into production.
import { createServer } from "node:http";
import { Buffer } from "node:buffer";
import { recordSearchFixture } from "./record-search-fixture.mjs";
const { URL, structuredClone } = globalThis;
const origin = "http://127.0.0.1:4178";
const employee = {
  id: 7,
  org_id: 21,
  name: "Ada Worker",
  first_name: "Ada",
  last_name: "Worker",
  joining_date: "2026-01-01",
  status: "Active",
  employee_code: "EMP-7",
  pii_masked: true,
  salary: null,
  national_id: "••1234",
  passport_number: "••4321",
  date_of_birth: null,
  meta_json: { currency: "KWD" },
  active_compensation: {
    id: 31,
    employee_id: 7,
    pay_type: "hourly",
    rate_minor: 1000,
    currency: "KWD",
    standard_hours_per_day: 8,
    standard_hours_per_week: 48,
    effective_from: "2026-01-01",
  },
};
const shift = {
  id: 1,
  employee_id: 7,
  employee_name: "Ada Worker",
  project_id: 5,
  project_name: "Site",
  work_date: "2026-10-12",
  total_hours: 8,
  regular_hours: 8,
  overtime_hours: 0,
  is_billable: true,
  billable_amount_minor: 12345,
  cost_amount_minor: 999,
  status: "DRAFT",
  notes: "Initial shift",
  meta_json: { unknown: 1 },
};
let options,
  employees,
  timesheets,
  advances,
  loans,
  claims,
  ledger,
  writes,
  requests,
  releaseRepay,
  heldRepay,
  completedRepay;
function reset(settings = {}) {
  options = settings;
  employees = [
    structuredClone(employee),
    {
      ...structuredClone(employee),
      id: 8,
      name: "Bea Worker",
      first_name: "Bea",
    },
  ];
  timesheets = [structuredClone(shift)];
  advances = [
    {
      id: 1,
      employee_id: 7,
      advance_number: "ADV-1",
      advance_type: "TRAVEL",
      amount_minor: 12345,
      repaid_amount_minor: 0,
      status: "REQUESTED",
      currency: "KWD",
      request_date: "2026-10-15",
      purpose: "Travel",
      recovery_method: "NEXT_PAYROLL",
      meta_json: { unknown: { keep: 1 } },
    },
  ];
  loans = [
    {
      id: 2,
      employee_id: 7,
      loan_number: "LN-2",
      principal_minor: 10001,
      monthly_installment_minor: 3333,
      interest_rate: 0,
      term_months: 3,
      balance_minor: 123,
      total_repaid_minor: 9878,
      status: "ACTIVE",
      currency: "USD",
      meta_json: { purpose: "Equipment", unknown: 2 },
    },
  ];
  if (options.partialLoan) loans[0].balance_minor = 10000;
  if (options.legacyLoanCurrency) loans[0].currency = "";
  claims = [
    {
      id: 3,
      employee_id: 7,
      claim_number: "EXP-3",
      category: "TRAVEL",
      title: "Taxi",
      description: "Site taxi",
      expense_date: "2026-10-15",
      amount_minor: 1234,
      status: "DRAFT",
      currency: "JPY",
      is_billable: false,
      meta_json: { unknown: 3 },
    },
  ];
  ledger = [
    {
      id: 1,
      employee_id: 7,
      entry_date: "2026-10-15",
      entry_type: "LOAN_DISBURSEMENT",
      direction: "DEBIT",
      amount_minor: 10001,
      balance_after_minor: 10001,
      currency: "USD",
      notes: "Equipment",
    },
  ];
  writes = [];
  requests = [];
  releaseRepay = undefined;
  heldRepay = false;
  completedRepay = false;
}
reset();
const identity = (role) => ({
  user: {
    id: 7,
    username: role,
    display_name: "Browser User",
    email: null,
    is_super_admin: 0,
  },
  organizations: [
    { id: 21, name: "Alpha", slug: "alpha", role },
    { id: 22, name: "Beta", slug: "beta", role: "viewer" },
  ],
});
const tokens = (role) => ({
  access_token: `browser-${role}`,
  session_id: "task8-session",
  token_type: "bearer",
  expires_in: 900,
});
createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Access-Control-Allow-Credentials", "true");
  res.setHeader("Access-Control-Allow-Headers", "Authorization,Content-Type,Idempotency-Key,X-Requested-With");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,OPTIONS");
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }
  const url = new URL(req.url, "http://127.0.0.1:4185"),
    p = url.pathname,
    parts = [];
  for await (const chunk of req) parts.push(chunk);
  const raw = Buffer.concat(parts);
  const body = raw.length ? JSON.parse(raw.toString()) : {};
  let status = 200,
    result;
  const method = req.method,
    role = req.headers.authorization?.replace("Bearer browser-", "") ?? "",
    manage = ["owner", "admin"].includes(role);
  const record = (path, data) =>
    writes.push({ method, path, body: data, role });
  if (p === "/health") result = { ok: true };
  else if (p === "/testing/reset") {
    reset(body);
    result = { ok: true };
  } else if (p === "/testing/state")
    result = {
      writes,
      requests,
      timesheets,
      advances,
      loans,
      claims,
      ledger,
      heldRepay,
      completedRepay,
    };
  else if (p === "/testing/options") {
    Object.assign(options, body);
    result = { ok: true };
  } else if (p === "/testing/release-repay") {
    releaseRepay?.();
    result = { ok: true };
  } else if (p.endsWith("/auth/login")) {
    if (!body.email) {
      status = 422;
      result = { detail: "email required" };
    } else {
      const who = body.email;
      res.setHeader(
        "Set-Cookie",
        `solohq_refresh=task8-session.${who}; Path=/api/v1/auth; HttpOnly; SameSite=Lax`,
      );
      result = { ...identity(who), tokens: tokens(who) };
    }
  } else if (p.endsWith("/auth/refresh")) {
    const m = (req.headers.cookie ?? "").match(/solohq_refresh=task8-session\.([^;\s]+)/);
    if (!m) {
      status = 401;
      result = { detail: "Invalid refresh token" };
    } else {
      result = { tokens: tokens(m[1]) };
    }
  } else if (p.endsWith("/auth/me")) result = identity(role);
  else if (p.endsWith("/auth/logout")) {
    res.setHeader(
      "Set-Cookie",
      "solohq_refresh=; Path=/api/v1/auth; HttpOnly; Max-Age=0; SameSite=Lax",
    );
    status = 204;
  }
  else if (p.endsWith("/deleted-organizations")) result = [];
  else if (p.includes("/organizations/")) {
    requests.push({ method, path: p, query: url.search, role });
    const modules = options.modules ?? ["employees", "projects", "timesheets"];
    if (!["owner", "admin", "member", "viewer"].includes(role)) {
      status = 401;
      result = { detail: "Unauthorized" };
    } else if (method !== "GET" && role === "viewer") {
      status = 403;
      result = { detail: "Forbidden" };
    } else if (/^\/api\/v1\/organizations\/\d+$/.test(p))
      result = {
        id: Number(p.split("/").at(-1)),
        name: p.endsWith("/22") ? "Beta" : "Alpha",
        slug: p.endsWith("/22") ? "beta" : "alpha",
        currency: options.currency ?? "KWD",
        business_type: "custom",
        plan_id: "trial",
        meta_json: { standard_hours_per_day: 8, standard_hours_per_week: 40 },
      };
    else if (p.endsWith("/modules")) result = modules;
    else if (p.endsWith("/members")) result = [];
    else if (p.endsWith("/projects") || p.endsWith("/projects/search")) {
      const rows = [{ id: 5, org_id: 21, name: "Site", start_date: "2026-01-01", status: "Active", meta_json: {} }];
      result = p.endsWith("/search") ? recordSearchFixture({ url: url.href }, rows) : rows;
    }
    else if (p.includes("/employees") && !modules.includes("employees")) {
      status = 403;
      result = { detail: "Employees disabled" };
    } else if (p.endsWith("/employees")) result = employees;
    else if (/\/employees\/\d+$/.test(p))
      result = employees.find((e) => e.id === Number(p.split("/").at(-1)));
    else if (/\/employees\/\d+\/pii$/.test(p))
      result = {
        ...employee,
        pii_masked: false,
        national_id: "TASK8-SECRET",
        salary: 100,
      };
    else if (p.endsWith("/timesheets/summary")) {
      const rows = timesheets.filter(
        (e) =>
          !url.searchParams.get("employee_id") ||
          e.employee_id === Number(url.searchParams.get("employee_id")),
      );
      result = {
        entries_count: rows.length,
        total_hours: rows.reduce((a, e) => a + e.total_hours, 0),
        regular_hours: rows.reduce((a, e) => a + e.regular_hours, 0),
        overtime_hours: rows.reduce((a, e) => a + e.overtime_hours, 0),
        billable_hours: rows
          .filter((e) => e.is_billable)
          .reduce((a, e) => a + e.total_hours, 0),
        billable_amount_minor: rows.reduce(
          (a, e) => a + e.billable_amount_minor,
          0,
        ),
        cost_amount_minor: manage
          ? rows.reduce((a, e) => a + e.cost_amount_minor, 0)
          : null,
        status_breakdown: Object.fromEntries(
          ["DRAFT", "SUBMITTED", "APPROVED", "REJECTED", "LOCKED"].map((s) => [
            s,
            rows.filter((e) => e.status === s).length,
          ]),
        ),
      };
    } else if (p.endsWith("/timesheets/status")) {
      record(p, body);
      for (const e of timesheets)
        if (body.timesheet_ids.includes(e.id)) e.status = body.status;
      result = { updated: body.timesheet_ids.length, status: body.status };
    } else if (p.endsWith("/timesheets") && method === "GET") {
      if (
        options.failRefresh &&
        writes.some((w) => w.path.includes("/timesheets"))
      ) {
        status = 503;
        result = { detail: "Refresh offline" };
      } else
        result = timesheets.filter(
          (e) =>
            (!url.searchParams.get("employee_id") ||
              e.employee_id === Number(url.searchParams.get("employee_id"))) &&
            (!url.searchParams.get("project_id") ||
              e.project_id === Number(url.searchParams.get("project_id"))) &&
            (!url.searchParams.get("status") ||
              e.status === url.searchParams.get("status")) &&
            e.work_date >= url.searchParams.get("start_date") &&
            e.work_date <= url.searchParams.get("end_date"),
        );
    } else if (p.includes("/timesheets") && ["POST", "PUT"].includes(method)) {
      record(p, body);
      if (options.failTuesday && body.work_date === "2026-10-13") {
        status = 400;
        result = { detail: "Denied Tuesday shift" };
      } else {
        const id =
          method === "PUT" ? Number(p.split("/").at(-1)) : 40 + writes.length;
        result = { ...shift, ...body, id };
        timesheets = timesheets.filter((e) => e.id !== id);
        timesheets.push(result);
      }
    } else if (p.includes("/timesheets/") && method === "DELETE") {
      const id = Number(p.split("/").at(-1));
      record(p, {});
      if (options.failDelete && id === options.failDelete) {
        status = 400;
        result = { detail: "Delete denied" };
      } else {
        timesheets = timesheets.filter((e) => e.id !== id);
        status = 204;
      }
    } else if (/\/employees\/\d+\/financial-summary$/.test(p)) {
      const emp = Number(p.split("/").at(-2)),
        a = advances.filter(
          (e) => e.employee_id === emp && e.status === "DISBURSED",
        ),
        l = loans.filter((e) => e.employee_id === emp && e.status === "ACTIVE"),
        c = claims.filter(
          (e) => e.employee_id === emp && e.status === "APPROVED",
        ),
        av = a.reduce((s, r) => s + r.amount_minor - r.repaid_amount_minor, 0),
        ln = l.reduce((s, r) => s + r.balance_minor, 0),
        cl = c.reduce((s, r) => s + r.amount_minor, 0);
      result = {
        employee_id: emp,
        total_advance_balance_minor: av,
        active_advances_count: a.length,
        total_loan_balance_minor: ln,
        active_loans_count: l.length,
        total_pending_reimbursement_minor: cl,
        pending_reimbursements_count: c.length,
        net_receivable_minor: av + ln - cl,
        pending_requests_count: 1,
      };
    } else if (/\/employees\/\d+\/ledger$/.test(p))
      result = ledger.filter(
        (e) => e.employee_id === Number(p.split("/").at(-2)),
      );
    else if (
      /\/(advances|loans|reimbursements)(\/\d+)?(\/(repay|disburse|submit|approve|reject|pay))?$/.test(
        p,
      )
    ) {
      const match = p.match(
          /\/(advances|loans|reimbursements)(?:\/(\d+))?(?:\/(repay|disburse|submit|approve|reject|pay))?$/,
        ),
        kind = match[1],
        id = match[2] ? Number(match[2]) : undefined,
        action = match[3],
        records =
          kind === "advances" ? advances : kind === "loans" ? loans : claims,
        empMatch = p.match(/\/employees\/(\d+)\//),
        emp = empMatch
          ? Number(empMatch[1])
          : Number(url.searchParams.get("employee_id") || 7),
        current = records.find((r) => r.id === id);
      if (!modules.includes("employees")) {
        status = 403;
        result = { detail: "Employees disabled" };
      } else if (method === "GET") {
        if (options.failFinanceReads) {
          status = 503;
          result = { detail: "Persisted records unavailable" };
        } else
          result = id ? current : records.filter((r) => r.employee_id === emp);
      } else if (
        !manage &&
        (kind === "loans" ||
          (id &&
            !(
              kind === "reimbursements" &&
              ["PUT", "POST"].includes(method) &&
              (!action || action === "submit")
            )))
      ) {
        status = 403;
        result = { detail: "Manage role required" };
      } else if (action) {
        record(p, body);
        if (action === "repay") {
          if (options.holdRepay && !completedRepay) {
            heldRepay = true;
            await new Promise((resolve) => {
              releaseRepay = resolve;
            });
            completedRepay = true;
          }
          const balance =
            kind === "loans"
              ? current.balance_minor
              : current.amount_minor - current.repaid_amount_minor;
          if (body.amount_minor > balance) {
            status = 400;
            result = { detail: "Exceeds balance" };
          } else {
            if (kind === "loans") {
              current.balance_minor -= body.amount_minor;
              current.total_repaid_minor += body.amount_minor;
              current.status =
                current.balance_minor === 0 ? "PAID_OFF" : "ACTIVE";
            } else {
              current.repaid_amount_minor += body.amount_minor;
              current.status =
                current.repaid_amount_minor === current.amount_minor
                  ? "REPAID"
                  : "DISBURSED";
            }
            ledger.push({
              id: ledger.length + 1,
              employee_id: current.employee_id,
              entry_date: body.repayment_date,
              entry_type:
                kind === "loans" ? "LOAN_REPAYMENT" : "ADVANCE_REPAYMENT",
              direction: "CREDIT",
              amount_minor: body.amount_minor,
              balance_after_minor: 0,
              currency: current.currency,
              notes: body.notes,
            });
            result = current;
            if (options.lostRepayOnce) {
              options.lostRepayOnce = false;
              options.failFinanceReads = true;
              status = 503;
              result = { detail: "Committed repayment response lost" };
            }
          }
        } else {
          current.status =
            action === "disburse"
              ? kind === "loans"
                ? "ACTIVE"
                : "DISBURSED"
              : action === "submit"
                ? "SUBMITTED"
                : action === "approve"
                  ? "APPROVED"
                  : action === "reject"
                    ? "REJECTED"
                    : "PAID";
          if (action === "disburse")
            current.disbursed_date = body.disbursed_date;
          if (action === "pay") {
            current.payment_method = body.payment_method;
            current.paid_date = body.paid_date;
          }
          if (action === "reject") current.rejection_reason = body.reason;
          result = current;
        }
      } else if (method === "DELETE") {
        record(p, {});
        records.splice(
          records.findIndex((r) => r.id === id),
          1,
        );
        status = 204;
      } else {
        record(p, body);
        if (id) {
          const preservedPrincipal = current.principal_minor;
          Object.assign(current, body);
          if (kind === "loans") current.principal_minor = preservedPrincipal;
          result = current;
        } else {
          const newId = 10 + writes.length;
          result = {
            ...body,
            id: newId,
            employee_id: emp,
            status: kind === "reimbursements" ? "DRAFT" : "REQUESTED",
            meta_json: { ...body.meta_json },
            repaid_amount_minor: 0,
            total_repaid_minor: 0,
          };
          if (kind === "advances") result.advance_number = `ADV-${newId}`;
          else if (kind === "loans") {
            result.loan_number = `LN-${newId}`;
            result.balance_minor = body.principal_minor;
            result.monthly_installment_minor =
              body.interest_rate === 0
                ? Math.floor(body.principal_minor / body.term_months)
                : Math.round(
                    (body.principal_minor *
                      (body.interest_rate / 1200) *
                      (1 + body.interest_rate / 1200) ** body.term_months) /
                      ((1 + body.interest_rate / 1200) ** body.term_months - 1),
                  );
          } else result.claim_number = `EXP-${newId}`;
          records.push(result);
          if (options.lostCreateOnce) {
            options.lostCreateOnce = false;
            options.failFinanceReads = true;
            status = 503;
            result = { detail: "Committed request response lost" };
          }
        }
      }
    } else {
      status = 404;
      result = { detail: `No fixture ${method} ${p}` };
    }
  } else {
    status = 404;
    result = { detail: "Not found" };
  }
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(status === 204 ? "" : JSON.stringify(result ?? {}));
}).listen(4185, "127.0.0.1");
