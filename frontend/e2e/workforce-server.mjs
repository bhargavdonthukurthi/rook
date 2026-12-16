// Test-only HTTP fixtures for the built React app. Never imported by production.
import { createServer } from "node:http";
import { Buffer } from "node:buffer";
const { Request, URL, structuredClone } = globalThis;
const origin = "http://127.0.0.1:4177";
const baseEmployee = {
  id: 7,
  org_id: 21,
  name: "Ada Worker",
  first_name: "Ada",
  last_name: "Worker",
  email: "ada@example.test",
  department: "Engineering",
  role: "Engineer",
  joining_date: "2026-01-01",
  status: "Active",
  pii_masked: true,
  salary: null,
  national_id: "••1234",
  passport_number: "••4321",
  date_of_birth: null,
  employee_code: "EMP-7",
  manager_id: null,
  meta_json: { currency: "KWD", unknown: { keep: 1 }, bank_name: "Bank" },
};
const revision = {
  id: 31,
  employee_id: 7,
  pay_type: "monthly_with_lop",
  rate_minor: 12501,
  currency: "KWD",
  overtime_rate_minor: 999,
  overtime_multiplier: 2,
  standard_hours_per_day: 7,
  standard_hours_per_week: 35,
  pay_group_id: 4,
  status: "ACTIVE",
  effective_from: "2026-01-01",
  effective_to: "2026-12-31",
  notes: "Keep notes",
  meta_json: { unknown: 9, lop_divisor: "26" },
  components: [
    {
      name: "Travel",
      component_type: "BENEFIT",
      amount_minor: 1234,
      percentage: 7,
      frequency: "ONE_TIME",
      is_taxable: false,
      meta_json: { keep: 2 },
    },
  ],
};
let employees,
  comps,
  documents,
  attachments,
  writes,
  uploads,
  settings,
  requests,
  reveals,
  releaseDelete,
  deletePending,
  deleteCompleted;
function reset(options = {}) {
  employees = [
    structuredClone(baseEmployee),
    {
      ...structuredClone(baseEmployee),
      id: 8,
      name: "Bea Worker",
      first_name: "Bea",
    },
  ];
  if (options.aReportsToB)
    Object.assign(employees[0], { manager_id: 8, manager_name: "Bea Worker" });
  reveals = 0;
  releaseDelete = undefined;
  deletePending = false;
  deleteCompleted = false;
  comps = [structuredClone(revision)];
  documents = [];
  attachments = [];
  writes = [];
  uploads = 0;
  settings = options;
  requests = [];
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
  session_id: "browser-session",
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
  const url = new URL(req.url, "http://127.0.0.1:4184");
  const p = url.pathname;
  const parts = [];
  for await (const part of req) parts.push(part);
  const body = Buffer.concat(parts);
  let data = {};
  if (req.headers["content-type"]?.includes("application/json") && body.length)
    data = JSON.parse(body.toString());
  let status = 200,
    result;
  if (p === "/health") result = { ok: true };
  else if (p === "/testing/reset") {
    reset(data);
    result = { ok: true };
  } else if (p === "/testing/state")
    result = {
      writes,
      uploads,
      documents,
      attachments,
      comps,
      requests,
      reveals,
      deletePending,
      deleteCompleted,
    };
  else if (p === "/testing/release-delete") {
    releaseDelete?.();
    result = { ok: true };
  } else if (p.endsWith("/auth/login")) {
    const role = data.email ?? "owner";
    res.setHeader(
      "Set-Cookie",
      `solohq_refresh=browser-session.${role}; Path=/api/v1/auth; HttpOnly; SameSite=Lax`,
    );
    result = { ...identity(role), tokens: tokens(role) };
  } else if (p.endsWith("/auth/me"))
    result = identity(req.headers.authorization?.slice(15) || "owner");
  else if (p.endsWith("/auth/refresh")) {
    const m = (req.headers.cookie ?? "").match(/solohq_refresh=browser-session\.([^;\s]+)/);
    if (!m) {
      status = 401;
      result = { detail: "Invalid refresh token" };
    } else {
      result = { tokens: tokens(m[1]) };
    }
  } else if (p.endsWith("/auth/logout")) {
    res.setHeader(
      "Set-Cookie",
      "solohq_refresh=; Path=/api/v1/auth; HttpOnly; Max-Age=0; SameSite=Lax",
    );
    status = 204;
  }
  else if (p.endsWith("/deleted-organizations")) result = [];
  else if (p.includes("/organizations/")) {
    const role =
      req.headers.authorization?.replace("Bearer browser-", "") ?? "";
    requests.push({ method: req.method, path: p, role });
    if (!["owner", "admin", "member", "viewer"].includes(role)) {
      status = 401;
      result = { detail: "Unauthorized" };
    } else if (req.method !== "GET" && role === "viewer") {
      status = 403;
      result = { detail: "Forbidden" };
    } else if (/^\/api\/v1\/organizations\/\d+$/.test(p))
      result = {
        id: Number(p.split("/").at(-1)),
        name: p.endsWith("/22") ? "Beta" : "Alpha",
        slug: p.endsWith("/22") ? "beta" : "alpha",
        currency: "KWD",
        business_type: "custom",
        plan_id: "trial",
        meta_json: {},
      };
    else if (p.endsWith("/modules"))
      result = settings.noModule ? [] : ["employees"];
    else if (p.endsWith("/pay-groups"))
      result = [
        { id: 4, name: "Monthly", frequency: "MONTHLY", meta_json: {} },
      ];
    else if (p.endsWith("/employees") && req.method === "GET") {
      if (
        settings.failList &&
        writes.some((w) => w.method === "POST" && w.path.endsWith("/employees"))
      ) {
        status = 503;
        result = { detail: "Refresh unavailable" };
      } else result = employees;
    } else if (p.endsWith("/employees") && req.method === "POST") {
      writes.push({ method: req.method, path: p, body: data });
      const row = { ...baseEmployee, ...data, id: 10 };
      employees.push(row);
      result = row;
    } else if (/\/employees\/\d+\/pii$/.test(p)) {
      if (!["owner", "admin"].includes(role)) {
        status = 403;
        result = { detail: "Forbidden" };
      } else {
        reveals++;
        result = {
          ...employees.find((e) => e.id === Number(p.split("/").at(-2))),
          pii_masked: false,
          national_id: "BROWSER-SECRET",
          passport_number: "PASSPORT-SECRET",
          date_of_birth: "1980-01-01",
          salary: 12345,
          ...(settings.repeatPii
            ? {
                salary: reveals === 1 ? 12.501 : 44.123,
                national_id: `FRESH-ID-${reveals}`,
                passport_number: `FRESH-PASSPORT-${reveals}`,
                date_of_birth: reveals === 1 ? "1980-01-01" : "1981-02-03",
              }
            : {}),
        };
      }
    } else if (p.endsWith("/assignments"))
      result = [
        {
          id: 9,
          employee_id: 7,
          job_title: "Engineer",
          department: "Engineering",
          manager_name: "Manager",
          location: "Office",
          employment_type: "FULL_TIME",
          effective_from: "2026-01-01",
          notes: "",
        },
      ];
    else if (/\/employees\/\d+\/compensations(?:\/\d+)?$/.test(p)) {
      if (!["owner", "admin"].includes(role)) {
        status = 403;
        result = { detail: "Forbidden" };
      } else if (req.method === "GET") result = comps;
      else {
        writes.push({ method: req.method, path: p, body: data });
        if (req.method === "DELETE") {
          comps = [];
          status = 204;
        } else {
          result = { ...revision, ...data, id: p.endsWith("/31") ? 31 : 32 };
          comps = p.endsWith("/31") ? [result] : [...comps, result];
        }
      }
    } else if (/\/employees\/\d+\/documents(?:\/\d+)?$/.test(p)) {
      if (req.method === "GET") {
        if (settings.failDocs && uploads) {
          status = 503;
          result = { detail: "Visibility unavailable" };
        } else result = documents;
      } else if (req.method === "POST") {
        writes.push({ method: req.method, path: p, body: data });
        result = {
          ...data,
          id: 51,
          employee_id: 7,
          document_number_masked: "•••• 1234",
          temporal_status: "VALID",
          meta_json: {},
        };
        delete result.document_number;
        documents.push(result);
      } else {
        writes.push({ method: req.method, path: p });
        documents = documents.filter(
          (d) => d.id !== Number(p.split("/").at(-1)),
        );
        status = 204;
      }
    } else if (/\/employees\/\d+\/attachments$/.test(p)) {
      if (req.method === "GET")
        result = attachments.filter(
          (a) => a.owner_id === Number(p.split("/").at(-2)),
        );
      else {
        uploads++;
        const request = new Request(url, {
          method: "POST",
          headers: req.headers,
          body,
        });
        const file = (await request.formData()).get("file");
        result = {
          id: 42,
          owner_type: "employee",
          owner_id: Number(p.split("/").at(-2)),
          filename: file.name,
          mime_type: file.type,
          size_bytes: file.size,
          created_at: "2026-10-15",
        };
        attachments.push(result);
        documents.push({
          id: 52,
          employee_id: 7,
          document_type: "ATTACHMENT",
          title: file.name,
          attachment_id: 42,
          status: "VERIFIED",
          temporal_status: "VALID",
          meta_json: {},
        });
      }
    } else if (/\/attachments\/\d+\/content$/.test(p)) {
      if (settings.denyDownload) {
        status = 403;
        result = { detail: "Download denied" };
      } else {
        res.setHeader("Content-Type", "application/pdf");
        res.end(Buffer.from("%PDF-1.4\nfixture employee file"));
        return;
      }
    } else if (/\/attachments\/\d+$/.test(p) && req.method === "DELETE") {
      attachments = [];
      documents = documents.filter((d) => !d.attachment_id);
      status = 204;
    } else if (/\/employees\/\d+\/(terminate|archive|restore)$/.test(p)) {
      const action = p.split("/").at(-1);
      writes.push({ method: req.method, path: p, body: data });
      const row = employees.find((e) => e.id === Number(p.split("/").at(-2)));
      Object.assign(
        row,
        action === "terminate"
          ? {
              status: "Terminated",
              leaving_date: data.leaving_date,
              termination_reason: data.termination_reason,
            }
          : action === "archive"
            ? { status: "Archived" }
            : { status: "Active" },
      );
      result = row;
    } else if (/\/employees\/\d+$/.test(p)) {
      const id = Number(p.split("/").at(-1));
      const row = employees.find((e) => e.id === id);
      if (req.method === "PUT") {
        writes.push({ method: req.method, path: p, body: data });
        Object.assign(row, data);
        if (row.pii_masked)
          Object.assign(row, {
            salary: null,
            national_id: "••1234",
            passport_number: "••4321",
            date_of_birth: null,
          });
      }
      if (req.method === "DELETE" && settings.delayDelete) {
        deletePending = true;
        await new Promise((resolve) => {
          releaseDelete = resolve;
        });
        employees = employees.filter((e) => e.id !== id);
        writes.push({ method: req.method, path: p });
        deletePending = false;
        deleteCompleted = true;
        releaseDelete = undefined;
        status = 204;
      } else if (req.method === "DELETE") {
        status = 409;
        result = {
          detail: "Cannot delete employee with history; terminate or archive.",
        };
      } else result = row;
    } else {
      status = 404;
      result = { detail: "Missing fixture" };
    }
  } else {
    status = 404;
    result = { detail: "Missing fixture" };
  }
  res.statusCode = status;
  if (status === 204) {
    res.end();
    return;
  }
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(result ?? {}));
}).listen(4184, "127.0.0.1");
