// Isolated browser-test fixtures. Never imported by production code.
import { createServer } from "node:http";
import { Buffer } from "node:buffer";
import { URL } from "node:url";
import { recordSearchFixture } from "./record-search-fixture.mjs";

let entries, runs, writes, options;
const employees = [
  {
    id: 7,
    name: "Aisha Khan",
    employee_code: "EMP-007",
    role: "Site engineer",
  },
  { id: 8, name: "Daniel Reed", employee_code: "EMP-008", role: "Supervisor" },
  {
    id: 9,
    name: "Nila Ahmed",
    employee_code: "EMP-009",
    role: "Office manager",
  },
].map((employee) => ({
  ...employee,
  worker_type: "employee",
  status: "Active",
  joining_date: "2026-01-01",
  department: "Operations",
  meta_json: {},
}));
function reset(settings = {}) {
  options = settings;
  runs = [];
  writes = [];
  entries = [
    {
      id: 1,
      employee_id: 7,
      work_date: "2026-10-12",
      project_id: 5,
      total_hours: 10,
      regular_hours: 8,
      overtime_hours: 2,
      status: "SUBMITTED",
    },
    {
      id: 2,
      employee_id: 7,
      work_date: "2026-10-13",
      project_id: 6,
      total_hours: 8,
      regular_hours: 8,
      overtime_hours: 0,
      status: "APPROVED",
    },
    {
      id: 3,
      employee_id: 8,
      work_date: "2026-10-12",
      project_id: 5,
      total_hours: 8,
      regular_hours: 8,
      overtime_hours: 0,
      status: "SUBMITTED",
    },
  ].map((entry) => ({
    ...entry,
    org_id: 21,
    employee_name: employees.find((e) => e.id === entry.employee_id).name,
    project_name:
      entry.project_id === 5 ? "Marina fit-out" : "Office renovation",
    is_billable: true,
    billable_amount_minor: 0,
    notes: "Reviewed site records",
    meta_json: {},
  }));
}
reset();
const identity = (role) => ({
  user: {
    id: 7,
    username: role,
    display_name: "Test Manager",
    email: null,
    is_super_admin: 0,
  },
  organizations: [
    { id: 21, name: "Alpha", slug: "alpha", role },
    { id: 22, name: "Beta", slug: "beta", role: "viewer" },
  ],
});
const tokens = (role) => ({
  access_token: `monthly-${role}`,
  session_id: "monthly-session",
  token_type: "bearer",
  expires_in: 900,
});
createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "http://127.0.0.1:4190");
  res.setHeader("Access-Control-Allow-Credentials", "true");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Authorization,Content-Type,Idempotency-Key,X-Requested-With",
  );
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,OPTIONS");
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }
  const url = new URL(req.url, "http://127.0.0.1:4191");
  const path = url.pathname;
  const parts = [];
  for await (const chunk of req) parts.push(chunk);
  const data = parts.length ? JSON.parse(Buffer.concat(parts).toString()) : {};
  const role =
    req.headers.authorization?.replace("Bearer monthly-", "") || "owner";
  let result,
    status = 200;
  if (path === "/health") result = { ok: true };
  else if (path === "/testing/reset") {
    reset(data);
    result = { ok: true };
  } else if (path === "/testing/state") result = { entries, runs, writes };
  else if (path.endsWith("/auth/login")) {
    res.setHeader(
      "Set-Cookie",
      `solohq_refresh=monthly-session.${data.email}; Path=/api/v1/auth; HttpOnly; SameSite=Lax`,
    );
    result = { ...identity(data.email), tokens: tokens(data.email) };
  } else if (path.endsWith("/auth/me")) result = identity(role);
  else if (path.endsWith("/auth/refresh")) {
    const m = (req.headers.cookie ?? "").match(/solohq_refresh=monthly-session\.([^;\s]+)/);
    if (!m) {
      status = 401;
      result = { detail: "Invalid refresh token" };
    } else {
      result = { tokens: tokens(m[1]) };
    }
  } else if (path.endsWith("/auth/logout")) {
    res.setHeader(
      "Set-Cookie",
      "solohq_refresh=; Path=/api/v1/auth; HttpOnly; Max-Age=0; SameSite=Lax",
    );
    status = 204;
  }
  else if (path.endsWith("/deleted-organizations")) result = [];
  else if (path.includes("/organizations/")) {
    const orgId = Number(path.split("/")[4]);
    if (req.method !== "GET" && (role === "viewer" || orgId !== 21)) {
      status = 403;
      result = { detail: "Forbidden" };
    } else if (/\/organizations\/\d+$/.test(path))
      result = {
        id: orgId,
        name: orgId === 21 ? "Alpha" : "Beta",
        slug: orgId === 21 ? "alpha" : "beta",
        currency: "AED",
        business_type: "custom",
        plan_id: "trial",
        meta_json: {},
      };
    else if (path.endsWith("/modules"))
      result = ["employees", "projects", "timesheets", "payroll"];
    else if (path.endsWith("/employees"))
      result =
        orgId === 21
          ? [
              ...employees,
              ...(options.largeRoster
                ? Array.from({ length: 30 }, (_, index) => ({
                    ...employees[0],
                    id: 100 + index,
                    name: `Roster employee ${index + 1}`,
                    employee_code: `ROSTER-${index + 1}`,
                  }))
                : []),
            ]
          : [];
    else if (path.endsWith("/projects") || path.endsWith("/projects/search")) {
      const rows = [
        {
          id: 5,
          org_id: orgId,
          name: "Marina fit-out",
          status: "Active",
          start_date: "2026-01-01",
          meta_json: {},
        },
        {
          id: 6,
          org_id: orgId,
          name: "Office renovation",
          status: "Active",
          start_date: "2026-01-01",
          meta_json: {},
        },
      ];
      result = path.endsWith("/search") ? recordSearchFixture({ url: url.href }, rows) : rows;
    }
    else if (path.endsWith("/timesheets/summary"))
      result = {
        entries_count: entries.length,
        total_hours: 26,
        regular_hours: 24,
        overtime_hours: 2,
        billable_hours: 26,
        non_billable_hours: 0,
        billable_amount_minor: 0,
        status_breakdown: { SUBMITTED: 2, APPROVED: 1 },
      };
    else if (path.endsWith("/timesheets/status")) {
      writes.push({ path, body: data });
      if (options.failApproval) {
        status = 503;
        result = { detail: "Unavailable" };
      } else {
        const selected = entries.filter(
          (e) => data.timesheet_ids.includes(e.id) && e.status === "SUBMITTED",
        );
        selected.forEach((e) => {
          e.status = data.status;
        });
        result = { updated: selected.length, status: data.status };
      }
    } else if (path.endsWith("/timesheets"))
      result =
        orgId !== 21
          ? []
          : entries.filter(
              (e) =>
                (!url.searchParams.get("start_date") ||
                  e.work_date >= url.searchParams.get("start_date")) &&
                (!url.searchParams.get("end_date") ||
                  e.work_date <= url.searchParams.get("end_date")) &&
                (!url.searchParams.get("project_id") ||
                  e.project_id ===
                    Number(url.searchParams.get("project_id"))) &&
                (!url.searchParams.get("employee_id") ||
                  e.employee_id ===
                    Number(url.searchParams.get("employee_id"))) &&
                (!url.searchParams.get("status") ||
                  e.status === url.searchParams.get("status")),
            );
    else if (path.endsWith("/payroll-runs/capabilities")) {
      if (options.oldBackend) {
        status = 404;
        result = { detail: "Not found" };
      } else result = { employee_scope: true };
    } else if (path.endsWith("/payroll-runs") && req.method === "POST") {
      writes.push({ path, body: data });
      result = {
        ...data,
        id: 51,
        org_id: orgId,
        status: "DRAFT",
        run_number: "PAY-2026-10-001",
        meta_json: data.meta_json ?? {},
      };
      runs.push(result);
    } else if (path.endsWith("/payroll-runs")) result = runs;
    else if (/\/payroll-runs\/\d+$/.test(path))
      result = runs.find((r) => r.id === Number(path.split("/").at(-1))) ?? {};
    else if (
      path.endsWith("/payslips") ||
      path.endsWith("/activity") ||
      path.endsWith("/notifications")
    )
      result = [];
    else {
      status = 404;
      result = { detail: `Missing test fixture: ${path}` };
    }
  } else {
    status = 404;
    result = { detail: "Not found" };
  }
  res.statusCode = status;
  if (status === 204) {
    res.end();
    return;
  }
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(result ?? {}));
}).listen(4191, "127.0.0.1");
