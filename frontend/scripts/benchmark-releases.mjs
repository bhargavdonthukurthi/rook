// Reproducible local anonymous release samples. No real backend account or writes.
/* global window, addEventListener, performance, PerformanceObserver, navigator, document, localStorage, caches, location */
import process from "node:process";
import { createHash } from "node:crypto";
import { URL } from "node:url";
import { chromium } from "@playwright/test";
import { createServer } from "node:http";
import { readFile, stat, mkdir, writeFile } from "node:fs/promises";
import { resolve, extname, sep } from "node:path";
import os from "node:os";
const repo = resolve("..");
const out = resolve(
  process.env.SOLOHQ_BENCHMARK_OUT ??
    "../.superpowers/sdd/2026-10-10-solohq-react-migration/artifacts/task10/benchmark",
);
await mkdir(out, { recursive: true });
const types = {
  ".html": "text/html",
  ".js": "application/javascript",
  ".mjs": "application/javascript",
  ".css": "text/css",
  ".wasm": "application/wasm",
  ".json": "application/json",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};
function server(rootFor, port) {
  const app = createServer(async (req, res) => {
    try {
      const pathname = decodeURIComponent(
        new URL(req.url, "http://localhost").pathname,
      );
      const root = rootFor();
      let file = resolve(root, `.${pathname}`);
      if (file !== root && !file.startsWith(root + sep)) throw Error();
      try {
        if (!(await stat(file)).isFile()) file = resolve(root, "index.html");
      } catch {
        file = resolve(root, "index.html");
      }
      const body = await readFile(file);
      res.writeHead(200, {
        "Content-Type": types[extname(file)] ?? "application/octet-stream",
        "Cache-Control":
          extname(file) === ".html" ? "no-store" : "public,max-age=3600",
        "Content-Length": body.length,
      });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  return new Promise((r) => app.listen(port, "127.0.0.1", () => r(app)));
}
const flutter = resolve(repo, "build/web"),
  react = resolve("dist-integration");
let rollbackRoot = flutter;
const servers = await Promise.all([
  server(() => flutter, 4190),
  server(() => react, 4191),
  server(() => rollbackRoot, 4193),
]);
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.SOLOHQ_CHROMIUM_PATH,
});
const runs = [];
const vendorURLs = [
  "https://www.gstatic.com/firebasejs/11.9.1/firebase-app.js",
  "https://www.gstatic.com/firebasejs/11.9.1/firebase-auth.js",
];
const vendorBodies = new Map();
const vendorJobs = [];
const networkPolicy = {
  urlPatterns: [
    ...vendorURLs.map((urlPattern) => ({ urlPattern, block: false })),
    ...[4190, 4191, 4193].map((port) => ({
      urlPattern: `http://127.0.0.1:${port}/*`,
      block: false,
    })),
  ],
  urls: ["https://*", "http://*"],
};
let diagnosticPage;
const diagnostics = [];
try {
  for (let run = 1; run <= 10; run++) {
    for (const framework of run % 2
      ? ["flutter", "react"]
      : ["react", "flutter"]) {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        locale: "en-US",
        timezoneId: "UTC",
        reducedMotion: "reduce",
      });
      const blockedExternal = [];
      const page = await context.newPage();
      diagnosticPage = page;
      page.on("pageerror", (error) =>
        diagnostics.push({ framework, run, error: String(error) }),
      );
      page.on("requestfailed", (request) =>
        diagnostics.push({
          framework,
          run,
          url: request.url().split("?")[0],
          failure: request.failure(),
        }),
      );
      page.on("response", (response) => {
        if (vendorURLs.includes(response.url()))
          vendorJobs.push(
            (async () => {
              const bytes = await response.body();
              vendorBodies.set(response.url(), {
                url: response.url(),
                method: response.request().method(),
                status: response.status(),
                decodedBodyBytes: bytes.length,
                sha256: createHash("sha256").update(bytes).digest("hex"),
              });
            })(),
          );
      });
      page.on("request", (request) => {
        const url = new URL(request.url());
        if (!["127.0.0.1", "localhost", ""].includes(url.hostname))
          blockedExternal.push(url.origin);
      });
      const network = await context.newCDPSession(page);
      const requestMeta = new Map();
      const networkTransfers = [];
      let currentMode = "";
      network.on("Network.requestWillBeSent", (event) =>
        requestMeta.set(event.requestId, {
          url: event.request.url,
          method: event.request.method,
          type: event.type,
          mode: currentMode,
        }),
      );
      network.on("Network.responseReceived", (event) => {
        const meta = requestMeta.get(event.requestId);
        if (meta)
          Object.assign(meta, {
            status: event.response.status,
            fromDiskCache: event.response.fromDiskCache,
            fromServiceWorker: event.response.fromServiceWorker,
            timingAllowOrigin:
              event.response.headers["timing-allow-origin"] ??
              event.response.headers["Timing-Allow-Origin"] ??
              null,
          });
      });
      network.on("Network.loadingFinished", (event) => {
        const meta = requestMeta.get(event.requestId);
        if (meta)
          networkTransfers.push({
            ...meta,
            encodedDataLength: event.encodedDataLength,
          });
      });
      await network.send("Network.enable");
      await network.send("Network.setBlockedURLs", networkPolicy);
      await page.addInitScript(() => {
        window.__metrics = { lcp: null, cls: 0, firstFrame: null };
        addEventListener(
          "flutter-first-frame",
          () => (window.__metrics.firstFrame = performance.now()),
          { once: true },
        );
        new PerformanceObserver((list) => {
          for (const e of list.getEntries()) window.__metrics.lcp = e.startTime;
        }).observe({ type: "largest-contentful-paint", buffered: true });
        new PerformanceObserver((list) => {
          for (const e of list.getEntries())
            if (!e.hadRecentInput) window.__metrics.cls += e.value;
        }).observe({ type: "layout-shift", buffered: true });
      });
      for (const mode of ["cold", "warm"]) {
        currentMode = mode;
        const url =
          framework === "flutter"
            ? "http://127.0.0.1:4190/"
            : "http://127.0.0.1:4191/login";
        if (mode === "cold") await page.goto(url);
        else await page.reload();
        if (framework === "flutter")
          await page.waitForFunction(
            () => window.__metrics.firstFrame !== null,
            undefined,
            { timeout: 60000 },
          );
        else
          await page
            .getByRole("heading", { name: "Sign in to SoloHQ" })
            .waitFor();
        if (framework === "flutter") {
          const placeholder = page.locator("flt-semantics-placeholder");
          if (await placeholder.count())
            await placeholder.evaluate((element) => element.click());
          await page
            .getByRole("textbox", { name: /Email Address/i })
            .waitFor({ timeout: 20000 });
        }
        if (!(await page.getByRole("button", { name: "Continue with Google" }).isEnabled()))
          throw new Error(`${framework} Google configuration is unavailable; comparison rejected`);
        const readyConfirmedMs = await page.evaluate(() => performance.now());
        await page.waitForTimeout(2000);
        const cdp = await context.newCDPSession(page);
        await cdp.send("Performance.enable");
        const perf = await cdp.send("Performance.getMetrics");
        const cdpMetrics = Object.fromEntries(
          perf.metrics.map((m) => [m.name, m.value]),
        );
        await cdp.detach();
        const sample = await page.evaluate(() => ({
          metrics: window.__metrics,
          navigation: performance.getEntriesByType("navigation")[0].toJSON(),
          resources: performance.getEntriesByType("resource").map((e) => ({
            name: e.name,
            initiatorType: e.initiatorType,
            transferSize: e.transferSize,
            encodedBodySize: e.encodedBodySize,
            duration: e.duration,
          })),
          jsHeapUsed: performance.memory?.usedJSHeapSize ?? null,
          serviceWorkerControlled: Boolean(navigator.serviceWorker.controller),
        }));
        runs.push({
          framework,
          run,
          mode,
          ...sample,
          cdpMetrics,
          blockedExternal,
          readyConfirmedMs,
          networkTransfers: networkTransfers.filter(
            (item) => item.mode === mode,
          ),
        });
        if (run === 1 && mode === "cold")
          await page.screenshot({
            path: resolve(out, `${framework}-login.png`),
          });
      }
      await context.close();
    }
  }
  // Same-origin artifact/deep-link/cache/SW rehearsal. This server's root changes only in this process.
  const context = await browser.newContext();
  const page = await context.newPage();
  const rollbackNetwork = await context.newCDPSession(page);
  await rollbackNetwork.send("Network.enable");
  await rollbackNetwork.send("Network.setBlockedURLs", networkPolicy);
  await page.goto("http://127.0.0.1:4193/");
  await page.waitForFunction(() => document.querySelector("flutter-view"), {
    timeout: 60000,
  });
  await page.evaluate(() =>
    localStorage.setItem("rollback-preserve", "local-fixture"),
  );
  const before = await page.evaluate(async () => ({
    registrations: (await navigator.serviceWorker.getRegistrations()).length,
    caches: await caches.keys(),
  }));
  // Explicit local cache policy for replacement rehearsal; this is not a deployed switch.
  await page.evaluate(async () => {
    for (const r of await navigator.serviceWorker.getRegistrations())
      await r.unregister();
    for (const key of await caches.keys()) await caches.delete(key);
  });
  rollbackRoot = react;
  await page.goto("http://127.0.0.1:4193/org/21/dashboard");
  await page.getByRole("heading", { name: "Sign in to SoloHQ" }).waitFor();
  const reactState = await page.evaluate(() => ({
    url: location.pathname + location.search,
    preserved: localStorage.getItem("rollback-preserve"),
    controlled: Boolean(navigator.serviceWorker.controller),
  }));
  rollbackRoot = flutter;
  await page.goto("http://127.0.0.1:4193/org/21/dashboard");
  await page.waitForFunction(() => document.querySelector("flutter-view"), {
    timeout: 60000,
  });
  const after = await page.evaluate(() => ({
    path: location.pathname,
    preserved: localStorage.getItem("rollback-preserve"),
    controlled: Boolean(navigator.serviceWorker.controller),
  }));
  await writeFile(
    resolve(out, "rollback.json"),
    JSON.stringify(
      {
        method:
          "Local process-only static artifact root switch, no deployment/backend/schema changes; HTML no-store; explicit old SW unregistration/cache clearing before React",
        before,
        reactState,
        after,
      },
      null,
      2,
    ),
  );
  await context.close();
  await Promise.all(vendorJobs);
  await writeFile(
    resolve(out, "vendor-assets.json"),
    JSON.stringify(
      {
        source:
          "firebase_core_web2.24.1 SDK11.9.1; app/auth vendor JavaScript GET only; actualCDN startup dependency; other external HTTP/HTTPS blocked viaCDP without disabling browser cache",
        assets: [...vendorBodies.values()],
        diagnostics,
      },
      null,
      2,
    ),
  );
  const reactHTML = await readFile(resolve(react, "index.html"), "utf8");
  const entry = reactHTML.match(/src="(\/assets\/index-[^"]+\.js)"/)[1];
  await writeFile(
    resolve(out, "artifact-hashes.json"),
    JSON.stringify(
      {
        publicFirebaseConfiguration: JSON.parse(await readFile(resolve(react, "benchmark-public-config.json"), "utf8")),
        reactEntry: entry,
        reactEntrySHA256: createHash("sha256")
          .update(await readFile(resolve(react, `.` + entry)))
          .digest("hex"),
        reactHTMLSHA256: createHash("sha256").update(reactHTML).digest("hex"),
        flutterMainSHA256: createHash("sha256")
          .update(await readFile(resolve(flutter, "main.dart.js")))
          .digest("hex"),
        flutterResolvedLockSHA256: createHash("sha256")
          .update(
            await readFile(
              resolve(
                repo,
                ".superpowers/sdd/2026-10-10-solohq-react-migration/artifacts/task10/flutter-build-context/resolved-pubspec.lock",
              ),
            ),
          )
          .digest("hex"),
      },
      null,
      2,
    ),
  );
  await writeFile(
    resolve(out, "samples.json"),
    JSON.stringify(
      {
        browser: browser.version(),
        node: process.version,
        host: {
          platform: os.platform(),
          arch: os.arch(),
          release: os.release(),
          cpu: os.cpus()[0]?.model,
        },
        method:
          "10 fresh contexts per framework, alternating framework order, each cold + warm reload; same Chromium/viewport/locale/timezone/local uncompressed static HTTP servers/hardware; exact Firebase11.9.1 public CDN vendor JS permitted for unchanged Flutter bootstrap, other external endpoints blocked; CDN variability retained; no CPU/network throttle; 2s post-ready settle; equivalent anonymous login/no business records; Flutter semantics enabled after frame and Email Address field verified (no INP claim); configured React release and audited unchanged Flutter release",
        limitations: [
          "Anonymous routes only; no authenticated cross-framework parity or real API latency",
          "Initial load = navigation.loadEventEnd; separate Flutter first-frame recorded but never compared to React LCP",
          "Canvas Flutter LCP may be absent; INP N/A without equivalent interactions",
          "JS heap only; WASM/image/GPU/browser process memory excluded",
          "Local static responses are uncompressed; exact pinned Firebase SDK CDN uses its real compression/cache/network. CDP Script encodedDataLength includes headers; cross-origin ResourceTiming may be redacted to0 and is not interpreted as zero bytes. Page/CDP transfer excludes separate service-worker precache target traffic. No production CDN comparison.",
        ],
        runs,
      },
      null,
      2,
    ),
  );
  const distributions = {};
  for (const framework of ["flutter", "react"])
    for (const mode of ["cold", "warm"]) {
      const group = runs.filter(
        (r) => r.framework === framework && r.mode === mode,
      );
      distributions[`${framework}-${mode}`] = {
        initialLoadMs: group.map((r) => r.navigation.loadEventEnd),
        lcpMs: group.map((r) => r.metrics.lcp),
        cls: group.map((r) => r.metrics.cls),
        jsTransferBytes: group.map((r) =>
          r.networkTransfers
            .filter((item) => item.type === "Script")
            .reduce((total, item) => total + item.encodedDataLength, 0),
        ),
        readyConfirmedMs: group.map((r) => r.readyConfirmedMs),
        jsHeapUsed: group.map(
          (r) => r.cdpMetrics.JSHeapUsedSize ?? r.jsHeapUsed,
        ),
        inp: null,
        apiLatency: null,
        flutterFirstFrameDiagnostic:
          framework === "flutter"
            ? group.map((r) => r.metrics.firstFrame)
            : null,
      };
    }
  await writeFile(
    resolve(out, "distributions.json"),
    JSON.stringify(distributions, null, 2),
  );
  console.log(JSON.stringify(distributions, null, 2));
} catch (error) {
  if (diagnosticPage && !diagnosticPage.isClosed()) {
    await diagnosticPage.screenshot({ path: resolve(out, "failure.png") });
    await writeFile(
      resolve(out, "failure-page.html"),
      await diagnosticPage.content(),
    );
  }
  await writeFile(
    resolve(out, "failed-attempt.json"),
    JSON.stringify({ error: String(error), runs, diagnostics }, null, 2),
  );
  throw error;
} finally {
  await browser.close();
  await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
}
