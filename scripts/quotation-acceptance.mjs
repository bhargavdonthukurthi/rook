import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FRONTEND_DIR = path.join(ROOT, "frontend");
const RUST_BIN = path.join(ROOT, "rust_api", "target", "debug", "rust_api");
const require = createRequire(path.join(FRONTEND_DIR, "package.json"));
const { chromium } = require("@playwright/test");
const API_PORT = process.env.QUOTE_ACCEPTANCE_API_PORT ?? "18082";
const APP_PORT = process.env.QUOTE_ACCEPTANCE_APP_PORT ?? "13001";
const API_BASE = `http://127.0.0.1:${API_PORT}`;
const APP_BASE = `http://127.0.0.1:${APP_PORT}`;
const ARTIFACT_DIR = path.resolve(
  process.env.QUOTE_ACCEPTANCE_ARTIFACT_DIR ??
    path.join(os.tmpdir(), `rook-quotation-acceptance-${Date.now()}`),
);

function hashPassword(password, tempDir) {
  const projectDir = path.join(tempDir, "hash-password");
  fs.mkdirSync(path.join(projectDir, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(projectDir, "Cargo.toml"),
    '[package]\nname = "acceptance-password-hash"\nversion = "0.1.0"\nedition = "2024"\n\n[dependencies]\nbcrypt = "0.17"\n',
  );
  fs.writeFileSync(
    path.join(projectDir, "src", "main.rs"),
    'fn main() { let password = std::env::var("ACCEPTANCE_PASSWORD").expect("password missing"); println!("{}", bcrypt::hash(password, 4).expect("bcrypt failed")); }\n',
  );
  return execFileSync(
    "cargo",
    [
      "run",
      "--quiet",
      "--offline",
      "--manifest-path",
      path.join(projectDir, "Cargo.toml"),
    ],
    {
      cwd: ROOT,
      encoding: "utf8",
      env: {
        ...process.env,
        ACCEPTANCE_PASSWORD: password,
        CARGO_TARGET_DIR: path.join(ROOT, "rust_api", "target"),
      },
    },
  ).trim();
}

async function waitForHttp(url, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok || response.status < 500) return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function main() {
  if (!fs.existsSync(RUST_BIN)) {
    throw new Error(`Build the API first: ${RUST_BIN}`);
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "rook-quotation-"));
  const dbPath = path.join(tempDir, "acceptance.db");
  const password = randomBytes(32).toString("base64url");
  const passwordHash = hashPassword(password, tempDir);
  fs.mkdirSync(ARTIFACT_DIR, { recursive: true });

  const backend = spawn(RUST_BIN, [], {
    cwd: tempDir,
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: API_PORT,
      ENVIRONMENT: "development",
      TURSO_DATABASE_URL: `file:${dbPath}`,
      TURSO_AUTH_TOKEN: "",
      TURSO_SYNC_URL: "",
      AXIOM_API_TOKEN: "",
      RESEND_API_KEY: "",
      POSTMARK_SERVER_TOKEN: "",
      JWT_SECRET: randomBytes(48).toString("base64url"),
      PII_ENCRYPTION_KEY: randomBytes(32).toString("base64url").padEnd(44, "="),
      AUDIT_SIGNING_KEY: randomBytes(48).toString("hex"),
      CORS_ORIGINS: APP_BASE,
      PUBLIC_APP_URL: APP_BASE,
    },
    stdio: "ignore",
  });
  const vite = spawn(
    "pnpm",
    ["exec", "vite", "--host", "127.0.0.1", "--port", APP_PORT, "--strictPort"],
    {
      cwd: FRONTEND_DIR,
      env: { ...process.env, VITE_API_BASE_URL: API_BASE },
      stdio: "ignore",
    },
  );

  let browser;
  let page;
  try {
    await Promise.all([
      waitForHttp(`${API_BASE}/ready`),
      waitForHttp(APP_BASE),
    ]);
    execFileSync(
      "python3",
      [
        "-c",
        `import sqlite3, sys
conn = sqlite3.connect(sys.argv[1])
conn.execute("INSERT INTO users (id, username, email, display_name, password_hash, status) VALUES (1, 'acceptance-owner', 'owner@example.invalid', 'Acceptance Owner', ?, 'active')", (sys.argv[2],))
conn.execute("INSERT INTO orgs (id, slug, name, email, currency, status) VALUES (1, 'acceptance-org', 'Acceptance Org', 'sales@example.invalid', 'AED', 'active')")
conn.execute("INSERT INTO org_members (org_id, user_id, role) VALUES (1, 1, 'owner')")
for module in ('team', 'quotes', 'invoices', 'clients'):
    conn.execute("INSERT OR REPLACE INTO org_modules (org_id, module_id, enabled) VALUES (1, ?, 1)", (module,))
conn.execute("INSERT INTO clients (id, org_id, name, email) VALUES (1, 1, 'Acceptance Client', 'buyer@example.invalid')")
conn.commit()
conn.close()`,
        dbPath,
        passwordHash,
      ],
      { stdio: "ignore" },
    );

    const browserOptions = { headless: true };
    if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE) {
      browserOptions.executablePath =
        process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
    }
    browser = await chromium.launch(browserOptions);
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
    });
    page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    await page.goto(`${APP_BASE}/login`, { waitUntil: "networkidle" });
    await page.getByLabel("Email or username").fill("owner@example.invalid");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL(/\/org\/1/, { timeout: 15000 });

    await page.goto(`${APP_BASE}/org/1/settings/general`, {
      waitUntil: "networkidle",
    });
    await page
      .getByRole("heading", { name: "Quotation Internal Approval Policy" })
      .scrollIntoViewIfNeeded();
    await page
      .getByLabel("Require internal approval for high-value quotations")
      .check();
    await page.getByLabel(/Value threshold/).fill("500");
    await page.getByRole("button", { name: "Save approval policy" }).click();
    await page
      .getByText("Quotation approval policy saved.")
      .waitFor({ timeout: 10000 });
    await page.screenshot({
      path: path.join(ARTIFACT_DIR, "accept_settings_policy_desktop.png"),
      fullPage: true,
    });

    await page.goto(`${APP_BASE}/org/1/quotes/new`, {
      waitUntil: "networkidle",
    });
    await page.getByLabel(/^Client name/).fill("Acceptance Client");
    await page.getByLabel("Item 1 description").fill("Acceptance services");
    await page.getByLabel("Item 1 rate").fill("1500");
    await page.getByRole("button", { name: "Save draft" }).first().click();
    await page.getByText("Document saved.").waitFor({ timeout: 15000 });

    await page.goto(`${APP_BASE}/org/1/quotes/1`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Issue quotation" }).click();
    await page.getByText("Quotation issued.").waitFor({ timeout: 10000 });
    await page.getByRole("button", { name: "Submit for approval" }).click();
    await page.getByRole("button", { name: "Confirm status change" }).click();
    await page
      .getByRole("button", { name: "Internal approve" })
      .waitFor({ timeout: 10000 });
    await page.getByRole("button", { name: "Internal approve" }).click();
    await page
      .getByText("Internal approval recorded.")
      .waitFor({ timeout: 10000 });
    await page.getByRole("button", { name: "Issue quotation" }).click();
    await page.getByText("Quotation issued.").waitFor({ timeout: 10000 });

    await page.getByLabel("Commercial stage").click();
    await page.getByRole("option", { name: "Under negotiation" }).click();
    await page.getByLabel("Assigned owner").click();
    await page.getByRole("option", { name: /Acceptance Owner/ }).click();
    const followUpInput = page.locator("#quote-next-follow-up");
    await followUpInput.waitFor({ timeout: 10000 });
    const hasLabel = await followUpInput.evaluate(
      (element) =>
        (element.labels?.length ?? 0) > 0 ||
        Boolean(element.getAttribute("aria-label")),
    );
    if (!hasLabel)
      throw new Error("Follow-up date input has no programmatic label");
    await followUpInput.fill("2020-01-15");
    await page
      .getByPlaceholder(/Private commercial context/)
      .fill("Acceptance note.");
    await page.getByRole("button", { name: "Save commercial details" }).click();
    await page
      .getByText("Commercial details updated.")
      .waitFor({ timeout: 10000 });
    await page.getByText(/Follow-up overdue/).waitFor({ timeout: 10000 });
    await page.screenshot({
      path: path.join(
        ARTIFACT_DIR,
        "accept_quote_commercial_overdue_desktop.png",
      ),
      fullPage: true,
    });

    await page.setViewportSize({ width: 375, height: 812 });
    const detailMobileOverflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
    );
    await page.screenshot({
      path: path.join(ARTIFACT_DIR, "accept_quote_commercial_mobile.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 1280, height: 800 });

    await page.goto(`${APP_BASE}/org/1/quotes/new`, {
      waitUntil: "networkidle",
    });
    await page.getByLabel(/^Client name/).fill("Acceptance Client");
    await page
      .getByLabel("Item 1 description")
      .fill("Withdrawn acceptance quote");
    await page.getByLabel("Item 1 rate").fill("300");
    await page.getByRole("button", { name: "Save draft" }).first().click();
    await page.getByText("Document saved.").waitFor({ timeout: 15000 });
    await page.goto(`${APP_BASE}/org/1/quotes/2`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Issue quotation" }).click();
    await page.getByText("Quotation issued.").waitFor({ timeout: 10000 });
    await page.getByRole("button", { name: "Withdraw" }).click();
    const withdrawal = page.getByRole("dialog");
    await withdrawal
      .getByLabel("Withdrawal reason")
      .fill("Acceptance withdrawal");
    await withdrawal
      .getByRole("button", { name: "Withdraw quotation" })
      .click();
    await page.getByText("Quotation withdrawn.").waitFor({ timeout: 10000 });

    await page.goto(`${APP_BASE}/org/1/quotes/1`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Record decision" }).click();
    const decision = page.getByRole("dialog", {
      name: "Record manual customer decision",
    });
    await decision.getByLabel("Decision source").click();
    await page.getByRole("option", { name: "WhatsApp" }).click();
    await decision
      .getByLabel("Customer contact name")
      .fill("Acceptance Customer");
    await decision
      .getByLabel("Notes / PO # / Summary")
      .fill("Approved for acceptance");
    await decision.getByRole("button", { name: "Record decision" }).click();
    await page
      .getByText("Manual customer decision recorded.")
      .waitFor({ timeout: 10000 });
    await page.getByRole("tab", { name: "Revisions" }).click();
    await page
      .getByText("Status Transition History")
      .waitFor({ timeout: 10000 });
    await page.getByText(/Manual \(whatsapp\)/).waitFor({ timeout: 10000 });
    await page.screenshot({
      path: path.join(ARTIFACT_DIR, "accept_quote_transitions_desktop.png"),
      fullPage: true,
    });

    await page.goto(`${APP_BASE}/org/1/quotes`, { waitUntil: "networkidle" });
    await page
      .getByText("Under negotiation")
      .first()
      .waitFor({ timeout: 10000 });
    await page.getByText("Active pipeline").waitFor({ timeout: 10000 });
    await page.getByRole("button", { name: "Kanban pipeline" }).click();
    await page.getByTestId("quote-kanban-board").waitFor({ timeout: 10000 });
    const kanbanDesktopOverflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
    );
    await page.screenshot({
      path: path.join(ARTIFACT_DIR, "accept_kanban_desktop.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 375, height: 812 });
    const kanbanMobileOverflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
    );
    await page.screenshot({
      path: path.join(ARTIFACT_DIR, "accept_kanban_mobile.png"),
      fullPage: true,
    });

    if (
      detailMobileOverflow ||
      kanbanDesktopOverflow ||
      kanbanMobileOverflow ||
      pageErrors.length > 0
    ) {
      throw new Error(
        `Acceptance failed: ${JSON.stringify({
          detailMobileOverflow,
          kanbanDesktopOverflow,
          kanbanMobileOverflow,
          pageErrors,
        })}`,
      );
    }
    console.log(
      JSON.stringify(
        {
          ok: true,
          detailMobileOverflow,
          kanbanDesktopOverflow,
          kanbanMobileOverflow,
          pageErrors,
          artifacts: ARTIFACT_DIR,
        },
        null,
        2,
      ),
    );
  } finally {
    if (browser) await browser.close();
    vite.kill("SIGTERM");
    backend.kill("SIGTERM");
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
