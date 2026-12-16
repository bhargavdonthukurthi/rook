// Test-only HTTP fixtures for the built application. Never imported by production.
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";
const { URL, Request, structuredClone, setTimeout } = globalThis;
const employee = {
  id: 7,
  org_id: 21,
  name: "Ada Worker",
  role: "Engineer",
  nationality: "Indian",
  joining_date: "2026-01-01",
  employee_code: "EMP-7",
  pii_masked: true,
  passport_number: "••123",
  national_id: "••456",
  meta_json: {},
};
const initial = {
  id: 1,
  org_id: 21,
  run_number: "PAY-1",
  title: "October Payroll",
  period_start: "2026-10-01",
  period_end: "2026-10-31",
  pay_date: "2026-11-05",
  currency: "KWD",
  status: "DRAFT",
  employees_count: 1,
  total_gross_minor: 15000,
  total_deductions_minor: 2655,
  total_reimbursements_minor: 0,
  total_net_minor: 12345,
  meta_json: { keep: 1 },
  exceptions: [],
  overrides: [],
};
let options,
  runs,
  letters,
  pdfs,
  writes,
  requests,
  releasePay,
  releaseReveal,
  idempotency,
  payslipNotes;
function reset(settings = {}) {
  options = settings;
  runs = [{ ...structuredClone(initial), status: settings.status ?? "DRAFT" }];
  letters = [];
  pdfs = new Map();
  writes = [];
  requests = [];
  idempotency = new Map();
  payslipNotes = "";
  releasePay = undefined;
  releaseReveal = undefined;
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
  session_id: "task9-session",
  token_type: "bearer",
  expires_in: 900,
});
createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "http://127.0.0.1:4178");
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
  try {
    const url = new URL(req.url, "http://127.0.0.1:4185"),
      p = url.pathname,
      parts = [];
    for await (const chunk of req) parts.push(chunk);
    const raw = Buffer.concat(parts),
      multipart = req.headers["content-type"]?.startsWith(
        "multipart/form-data",
      ),
      body = raw.length && !multipart ? JSON.parse(raw.toString()) : {},
      method = req.method,
      role = req.headers.authorization?.replace("Bearer browser-", "") ?? "",
      manager = ["owner", "admin"].includes(role);
    let status = 200,
      result,
      reservedKey,
      reservedFingerprint;
    const remember = () => {
      if (!reservedKey) return;
      if (status >= 200 && status < 300)
        idempotency.set(reservedKey, {
          fingerprint: reservedFingerprint,
          status,
          result: structuredClone(result),
        });
      else idempotency.delete(reservedKey);
    };
    if (p === "/health") result = { ok: true };
    else if (p === "/testing/reset") {
      reset(body);
      result = { ok: true };
    } else if (p === "/testing/state")
      result = { runs, letters, writes, requests };
    else if (p === "/testing/options") {
      Object.assign(options, body);
      result = { ok: true };
    } else if (p === "/testing/release-pay") {
      releasePay?.();
      result = { ok: true };
    } else if (p === "/testing/release-reveal") {
      releaseReveal?.();
      result = { ok: true };
    } else if (p.endsWith("/auth/login")) {
      res.setHeader(
        "Set-Cookie",
        `solohq_refresh=task9-session.${body.email}; Path=/api/v1/auth; HttpOnly; SameSite=Lax`,
      );
      result = { ...identity(body.email), tokens: tokens(body.email) };
    } else if (p.endsWith("/auth/refresh")) {
      const m = (req.headers.cookie ?? "").match(/solohq_refresh=task9-session\.([^;\s]+)/);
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
      requests.push({
        method,
        path: p,
        role,
        key: req.headers["idempotency-key"] ?? null,
      });
      const org = Number(p.split("/")[4]),
        modules = options.modules ?? ["employees", "payroll", "letters", "doc_stamper"];
      // Match backend/app/idempotency.py: org + human principal + opaque key;
      // fingerprint method/path/query/raw body; reserve before the business handler.
      const key = req.headers["idempotency-key"];
      if (
        method === "POST" &&
        key &&
        ["owner", "admin", "member", "viewer"].includes(role)
      ) {
        const scope = `${org}:user:7:${key}`;
        const fingerprint = createHash("sha256")
          .update(
            Buffer.concat([
              Buffer.from(`${method}\n${p}\n${url.search.slice(1)}\n`),
              raw,
            ]),
          )
          .digest("hex");
        const existing = idempotency.get(scope);
        if (existing) {
          const mismatch = existing.fingerprint !== fingerprint;
          res.writeHead(mismatch ? 422 : (existing.status ?? 409), {
            "Content-Type": "application/json",
            ...(existing.status
              ? { "Idempotent-Replay": "true" }
              : { "Retry-After": "1" }),
          });
          res.end(
            JSON.stringify(
              mismatch
                ? {
                    detail:
                      "This Idempotency-Key was already used with a different request",
                  }
                : existing.status
                  ? existing.result
                  : {
                      detail:
                        "A request with this Idempotency-Key is still being processed",
                    },
            ),
          );
          return;
        }
        reservedKey = scope;
        reservedFingerprint = fingerprint;
        idempotency.set(scope, { fingerprint });
      }

      if (!["owner", "admin", "member", "viewer"].includes(role)) {
        status = 401;
        result = { detail: "Unauthorized" };
      } else if (method !== "GET" && role === "viewer") {
        status = 403;
        result = { detail: "Forbidden" };
      } else if (/^\/api\/v1\/organizations\/\d+$/.test(p))
        result = {
          id: org,
          name: org === 22 ? "Beta" : "Alpha",
          slug: org === 22 ? "beta" : "alpha",
          currency: "KWD",
          business_type: "custom",
          plan_id: "trial",
          brand_color: "12467F",
          logo_url: "",
          letterhead_url: "",
          meta_json: {},
        };
      else if (p.endsWith("/modules")) result = modules;
      else if (p.endsWith("/members")) result = [];
      else if (p.endsWith("/employees")) result = org === 22 ? [] : [employee];
      else if (/\/employees\/7$/.test(p)) result = employee;
      else if (p.endsWith("/advances"))
        result = [
          {
            id: 1,
            employee_id: 7,
            org_id: org,
            advance_number: "ADV-PAY",
            currency: "KWD",
            amount_minor: 10000,
            repaid_amount_minor: runs[0]?.status === "PAID" ? 2500 : 0,
            status:
              runs[0]?.status === "PAID" ? "PARTIALLY_REPAID" : "DISBURSED",
            meta_json: {},
          },
        ];
      else if (
        p.endsWith("/loans") ||
        p.endsWith("/reimbursements") ||
        p.endsWith("/ledger")
      )
        result = [];
      else if (p.endsWith("/financial-summary"))
        result = {
          employee_id: 7,
          total_advance_balance_minor: runs[0]?.status === "PAID" ? 0 : 10000,
          active_advances_count: runs[0]?.status === "PAID" ? 0 : 1,
          total_loan_balance_minor: 0,
          active_loans_count: 0,
          total_pending_reimbursement_minor: 0,
          pending_reimbursements_count: 0,
          net_receivable_minor: runs[0]?.status === "PAID" ? 0 : 10000,
          pending_requests_count: 0,
        };
      else if (p.endsWith("/pii")) {
        if (options.holdReveal)
          await new Promise((r) => {
            releaseReveal = r;
          });
        result = {
          ...employee,
          pii_masked: false,
          passport_number: "PASSPORT-REAL-7",
          national_id: "NATIONAL-REAL-7",
        };
      } else if (p.endsWith("/payroll-runs")) {
        if (method === "GET") result = runs.filter((r) => r.org_id === org);
        else {
          writes.push({ method, path: p, body });
          const row = {
            ...initial,
            ...body,
            id: runs.length + 1,
            run_number: `PAY-${runs.length + 1}`,
          };
          runs.push(row);
          result = row;
        }
      } else if (/\/payroll-runs\/\d+(?:\/[a-z]+)?$/.test(p)) {
        const match = /\/payroll-runs\/(\d+)(?:\/([a-z]+))?$/.exec(p),
          id = Number(match[1]),
          action = match[2],
          run = runs.find((r) => r.id === id && r.org_id === org);
        if (!run) {
          status = 404;
          result = { detail: "Not found" };
        } else if (method === "GET") result = run;
        else {
          if (["approve", "pay", "cancel"].includes(action) && !manager) {
            status = 403;
            result = { detail: "Forbidden" };
          } else if (
            (action === "pay" && run.status !== "APPROVED") ||
            (action === "approve" && run.status !== "CALCULATED") ||
            (["calculate"].includes(action) &&
              ["APPROVED", "PAID"].includes(run.status))
          ) {
            status = 400;
            result = { detail: "Payroll status does not allow this command" };
          } else if (action === "calculate") {
            writes.push({ method, path: p, body });
            run.status = "CALCULATED";
            run.exceptions = body.override_entry_ids?.length
              ? [
                  {
                    type: "MISSING_TIMESHEET_HOURS",
                    message: "Missing hours remain",
                    employee_id: 7,
                    entry_ids: [],
                  },
                ]
              : [
                  {
                    type: "UNAPPROVED_HOURS",
                    employee_name: "Ada Worker",
                    message: "Unapproved hours",
                    employee_id: 7,
                    entry_ids: [4, 5],
                  },
                  {
                    type: "MISSING_TIMESHEET_HOURS",
                    message: "Missing hours remain",
                    employee_id: 7,
                    entry_ids: [],
                  },
                ];
            run.overrides = body.override_entry_ids?.length
              ? [
                  {
                    user_id: 7,
                    timestamp: "2026-10-16",
                    entry_ids: body.override_entry_ids,
                    reason: body.override_reason,
                  },
                ]
              : [];
            result = run;
          } else if (action === "approve") {
            writes.push({ method, path: p, body });
            run.status = "APPROVED";
            result = run;
          } else if (action === "pay") {
            writes.push({ method, path: p, body });
            if (options.holdPay)
              await new Promise((r) => {
                releasePay = r;
              });
            run.status = "PAID";
            run.payment_reference = body.payment_reference;
            run.paid_date = body.paid_date;
            result = run;
            if (options.dropPayBeforeHeaders) {
              remember();
              res.destroy();
              return;
            }
            if (options.dropPay) {
              remember();
              // A committed response truncated after headers exercises uncertain delivery
              // without asking Chromium to replay a pre-header connection failure.
              res.writeHead(200, {
                "Content-Type": "application/json",
                "Content-Length": "100000",
              });
              res.write('{"committed":');
              setTimeout(() => res.destroy(), 10);
              return;
            }
          } else if (action === "cancel") {
            writes.push({ method, path: p, body });
            run.status = "CANCELLED";
            result = run;
          } else if (method === "DELETE") {
            writes.push({ method, path: p, body });
            runs = runs.filter((r) => r.id !== id);
            status = 204;
          } else if (method === "PUT") {
            writes.push({ method, path: p, body });
            Object.assign(run, body);
            result = run;
          }
        }
      } else if (p.endsWith("/payslips"))
        result =
          runs[0].status === "DRAFT"
            ? []
            : [
                {
                  id: 1,
                  org_id: org,
                  payroll_run_id: 1,
                  employee_id: 7,
                  payslip_number: "PS-1",
                  employee_name: "Ada Worker",
                  employee_code: "EMP-7",
                  department: "Engineering",
                  employee_role: "Engineer",
                  period_start: "2026-10-01",
                  period_end: "2026-10-31",
                  pay_date: "2026-11-05",
                  currency: "KWD",
                  status:
                    runs[0].status === "CALCULATED" ? "DRAFT" : runs[0].status,
                  regular_hours: 160,
                  overtime_hours: 2,
                  gross_pay_minor: 15000,
                  basic_salary_minor: 13000,
                  total_deductions_minor: 2655,
                  reimbursements_minor: 0,
                  net_pay_minor: 12345,
                  notes: "",
                  line_items: [
                    {
                      category: "EARNING",
                      name: "Salary",
                      amount_minor: 15000,
                      quantity: 160,
                      unit: "HOUR",
                      effective_rate_minor: 1000,
                      base_rate_minor: 1000,
                      multiplier: 1,
                      rate_source: "AGREEMENT",
                      rule_used: "STANDARD",
                      source_type: "timesheet",
                      source_ids: [4],
                      work_dates: ["2026-10-01"],
                    },
                  ],
                  meta_json: {},
                },
              ];
      else if (/\/payslips\/\d+$/.test(p)) {
        if (method === "PUT") payslipNotes = body.notes ?? "";
        result = {
          id: 1,
          org_id: org,
          payroll_run_id: 1,
          employee_id: 7,
          payslip_number: "PS-1",
          employee_name: "Ada Worker",
          employee_code: "EMP-7",
          department: "Engineering",
          employee_role: "Engineer",
          period_start: "2026-10-01",
          period_end: "2026-10-31",
          pay_date: "2026-11-05",
          currency: "KWD",
          status: runs[0].status === "CALCULATED" ? "DRAFT" : runs[0].status,
          regular_hours: 160,
          overtime_hours: 2,
          gross_pay_minor: 15000,
          basic_salary_minor: 13000,
          total_deductions_minor: 2655,
          reimbursements_minor: 0,
          net_pay_minor: 12345,
          notes: payslipNotes,
          line_items: [
            {
              category: "EARNING",
              name: "Salary",
              amount_minor: 15000,
              quantity: 160,
              unit: "HOUR",
              effective_rate_minor: 1000,
              base_rate_minor: 1000,
              multiplier: 1,
              rate_source: "AGREEMENT",
              rule_used: "STANDARD",
              source_type: "timesheet",
              source_ids: [4],
              work_dates: ["2026-10-01"],
            },
          ],
          meta_json: {},
        };
        if (method === "PUT") writes.push({ method, path: p, body });
      } else if (p.endsWith("/letters")) {
        if (method === "GET") {
          if (options.denyHistory) {
            status = 503;
            result = { detail: "Unavailable" };
          } else result = letters;
        } else {
          const form = await new Request(url, {
            method: "POST",
            headers: { "Content-Type": req.headers["content-type"] },
            body: raw,
          }).formData();
          const metadata = JSON.parse(form.get("metadata"));
          writes.push({ method, path: p, body: metadata });
          const row = {
            ...metadata,
            id: letters.length + 1,
            org_id: org,
            storage_key: "fixture-owned-key",
            created_at: "2026-10-16",
          };
          letters.push(row);
          pdfs.set(row.id, Buffer.from(await form.get("file").arrayBuffer()));
          result = row;
          if (options.dropArchiveBeforeHeaders) {
            remember();
            res.destroy();
            return;
          }
          if (options.dropArchive) {
            remember();
            res.writeHead(200, {
              "Content-Type": "application/json",
              "Content-Length": "100000",
            });
            res.write('{"committed":');
            setTimeout(() => res.destroy(), 10);
            return;
          }
        }
      } else if (/\/letters\/\d+\/pdf$/.test(p)) {
        const id = Number(p.split("/").at(-2));
        if (options.denyDownload) {
          status = 403;
          result = { detail: "Forbidden" };
        } else {
          res.setHeader("Content-Type", "application/pdf");
          res.end(pdfs.get(id));
          return;
        }
      } else if (/\/letters\/\d+$/.test(p) && method === "DELETE") {
        const id = Number(p.split("/").at(-1));
        letters = letters.filter((r) => r.id !== id);
        pdfs.delete(id);
        writes.push({ method, path: p });
        status = 204;
      } else {
        status = 404;
        result = { detail: "Missing fixture route" };
      }
    } else {
      status = 404;
      result = { detail: "Missing" };
    }
    remember();
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(status === 204 ? "" : JSON.stringify(result));
  } catch {
    res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ detail: "Fixture error" }));
  }
}).listen(4185, "127.0.0.1");
