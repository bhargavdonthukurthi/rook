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
const API_PORT = process.env.EMAIL_ACCEPTANCE_API_PORT ?? "18083";
const APP_PORT = process.env.EMAIL_ACCEPTANCE_APP_PORT ?? "13002";
const API_BASE = `http://127.0.0.1:${API_PORT}`;
const APP_BASE = `http://127.0.0.1:${APP_PORT}`;
const ARTIFACT_DIR = path.resolve(
  process.env.EMAIL_ACCEPTANCE_ARTIFACT_DIR ??
    path.join(os.tmpdir(), `rook-email-acceptance-${Date.now()}`),
);

function hashPassword(password, tempDir) {
  const projectDir = path.join(tempDir, "hash-password");
  fs.mkdirSync(path.join(projectDir, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(projectDir, "Cargo.toml"),
    '[package]\nname="acceptance-password-hash"\nversion="0.1.0"\nedition="2024"\n\n[dependencies]\nbcrypt="0.17"\n',
  );
  fs.writeFileSync(
    path.join(projectDir, "src", "main.rs"),
    'fn main(){let p=std::env::var("ACCEPTANCE_PASSWORD").unwrap();println!("{}",bcrypt::hash(p,4).unwrap());}\n',
  );
  return execFileSync(
    "cargo",
    ["run", "--quiet", "--offline", "--manifest-path", path.join(projectDir, "Cargo.toml")],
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

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "rook-email-"));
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
    await Promise.all([waitForHttp(`${API_BASE}/ready`), waitForHttp(APP_BASE)]);
    execFileSync(
      "python3",
      [
        "-c",
        `import sqlite3,sys
conn=sqlite3.connect(sys.argv[1])
conn.execute("INSERT INTO users (id,username,email,display_name,password_hash,status) VALUES (1,'email-owner','email-owner@example.invalid','Email Owner',?,'active')",(sys.argv[2],))
conn.execute("INSERT INTO orgs (id,slug,name,email,currency,status) VALUES (1,'email-org','Acceptance Business','support@example.invalid','AED','active')")
conn.execute("INSERT INTO org_members (org_id,user_id,role) VALUES (1,1,'owner')")
for m in ('team','quotes','invoices','clients'):
 conn.execute("INSERT OR REPLACE INTO org_modules (org_id,module_id,enabled) VALUES (1,?,1)",(m,))
conn.execute("INSERT INTO clients (id,org_id,name,email) VALUES (1,1,'Email Customer','customer@example.invalid')")
conn.commit()
conn.close()`,
        dbPath,
        passwordHash,
      ],
      { stdio: "ignore" },
    );

    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    await page.goto(`${APP_BASE}/login`, { waitUntil: "networkidle" });
    await page.getByLabel("Email or username").fill("email-owner@example.invalid");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL(/\/org\/1/, { timeout: 15000 });

    await page.goto(`${APP_BASE}/org/1/settings/email`, { waitUntil: "networkidle" });
    await page.getByLabel("Purpose-specific sender identities").waitFor({ timeout: 10000 }).catch(() => {});
    await page.screenshot({
      path: path.join(ARTIFACT_DIR, "email_settings_desktop.png"),
      fullPage: true,
    });

    await page.goto(`${APP_BASE}/org/1/settings/email_templates`, {
      waitUntil: "networkidle",
    });
    await page.getByRole("button", { name: /Quotation issued/i }).click();
    await page.getByRole("button", { name: "Preview" }).click();
    await page.getByTitle("Email template preview").waitFor({ timeout: 10000 });
    await page.screenshot({
      path: path.join(ARTIFACT_DIR, "email_templates_desktop.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 375, height: 812 });
    await page.screenshot({
      path: path.join(ARTIFACT_DIR, "email_templates_mobile.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 1280, height: 800 });

    await page.goto(`${APP_BASE}/org/1/quotes/new`, { waitUntil: "networkidle" });
    await page.getByLabel(/^Client name/).fill("Email Customer");
    await page.getByLabel("Item 1 description").fill("Email acceptance services");
    await page.getByLabel("Item 1 rate").fill("1250");
    await page.getByRole("button", { name: "Save draft" }).first().click();
    await page.getByText("Document saved.").waitFor({ timeout: 15000 });

    await page.goto(`${APP_BASE}/org/1/quotes/1/compose-email`, {
      waitUntil: "networkidle",
    });
    await page.getByRole("button", { name: "Generate preview" }).click();
    await page.getByTitle("Email preview").waitFor({ timeout: 10000 });
    await page.screenshot({
      path: path.join(ARTIFACT_DIR, "email_composer_desktop.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 375, height: 812 });
    await page.getByRole("button", { name: "Mobile" }).click();
    await page.screenshot({
      path: path.join(ARTIFACT_DIR, "email_composer_mobile.png"),
      fullPage: true,
    });
    const mobileOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );

    if (mobileOverflow || pageErrors.length > 0) {
      throw new Error(
        `Email acceptance failed: ${JSON.stringify({ mobileOverflow, pageErrors })}`,
      );
    }
    console.log(
      JSON.stringify(
        { ok: true, mobileOverflow, pageErrors, artifacts: ARTIFACT_DIR },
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
