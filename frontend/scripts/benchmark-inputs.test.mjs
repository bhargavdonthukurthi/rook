import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  chmod,
  rm,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import process from "node:process";
const hash = (value) => createHash("sha256").update(value).digest("hex");
async function fixture(run) {
  const root = await mkdtemp(join(tmpdir(), "solohq-clean-benchmark-"));
  try {
    const flutter = join(root, "flutter"),
      react = join(root, "react"),
      provenance = join(root, "provenance");
    await Promise.all([
      mkdir(flutter),
      mkdir(join(react, "assets"), { recursive: true }),
      mkdir(provenance),
    ]);
    await writeFile(join(flutter, "index.html"), "Flutter test fixture");
    await writeFile(join(flutter, "main.dart.js"), "compiled-flutter-fixture");
    await writeFile(
      join(react, "index.html"),
      '<script src="/assets/index-test.js"></script>',
    );
    await writeFile(
      join(react, "assets/index-test.js"),
      "compiled-react-fixture",
    );
    await writeFile(
      join(react, "benchmark-public-config.json"),
      JSON.stringify({
        options: {
          apiKey: "public",
          authDomain: "example.test",
          projectId: "fixture",
          appId: "fixture",
        },
      }),
    );
    const lockPath = join(provenance, "resolved-pubspec.lock"),
      contextPath = join(provenance, "context.json");
    await writeFile(lockPath, "actual-compiled-lock-fixture");
    const context = {
      flutterMainSHA256: hash("compiled-flutter-fixture"),
      flutterResolvedLockSHA256: hash("actual-compiled-lock-fixture"),
      source: "synthetic clean-input test",
    };
    await writeFile(contextPath, JSON.stringify(context));
    await run({ root, flutter, react, lockPath, contextPath, context });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
test("sampler rejects missing provenance before output/server/browser work", async () =>
  fixture(async ({ root }) => {
    const out = join(root, "output");
    const result = spawnSync(
      process.execPath,
      [resolve("scripts/benchmark-releases.mjs")],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          SOLOHQ_FLUTTER_CONTEXT: "",
          SOLOHQ_FLUTTER_RESOLVED_LOCK: "",
          SOLOHQ_BENCHMARK_OUT: out,
          SOLOHQ_CHROMIUM_PATH: join(root, "no-browser"),
        },
        encoding: "utf8",
        timeout: 5000,
      },
    );
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /SOLOHQ_FLUTTER_CONTEXT/);
    await assert.rejects(stat(out), { code: "ENOENT" });
  }));
test("clean paths outside plan scratch accept exact current artifact and lock context", async () =>
  fixture(async (input) => {
    const { preflightBenchmarkInputs } = await import("./benchmark-inputs.mjs");
    const checked = await preflightBenchmarkInputs(input);
    assert.equal(checked.flutterMainSHA256, input.context.flutterMainSHA256);
    assert.equal(
      checked.flutterResolvedLockSHA256,
      input.context.flutterResolvedLockSHA256,
    );
    assert.equal(checked.flutterBuildContext.contextPath, input.contextPath);
  }));
test("historical context refuses a newly compiled Flutter artifact", async () =>
  fixture(async (input) => {
    const { preflightBenchmarkInputs } = await import("./benchmark-inputs.mjs");
    await writeFile(join(input.flutter, "main.dart.js"), "different-new-build");
    await assert.rejects(
      preflightBenchmarkInputs(input),
      /Flutter artifact does not match/,
    );
  }));
test("current artifact cannot be paired with an unrelated historical lock", async () =>
  fixture(async (input) => {
    const { preflightBenchmarkInputs } = await import("./benchmark-inputs.mjs");
    await writeFile(input.lockPath, "unrelated-lock");
    await assert.rejects(
      preflightBenchmarkInputs(input),
      /resolved lock does not match/,
    );
  }));
test("missing public React config fails in preflight", async () =>
  fixture(async (input) => {
    const { preflightBenchmarkInputs } = await import("./benchmark-inputs.mjs");
    await rm(join(input.react, "benchmark-public-config.json"));
    await assert.rejects(
      preflightBenchmarkInputs(input),
      /benchmark-public-config/,
    );
  }));
test("malformed context cannot silently become provenance", async () =>
  fixture(async (input) => {
    const { preflightBenchmarkInputs } = await import("./benchmark-inputs.mjs");
    await writeFile(
      input.contextPath,
      JSON.stringify({ flutterMainSHA256: "unvalidated" }),
    );
    await assert.rejects(preflightBenchmarkInputs(input), /SHA256/);
  }));

async function compileFixture(input, body, extraEnv = {}) {
  const cwd = join(input.root, "frontend");
  await mkdir(cwd);
  const compiler = join(input.root, "compiler.sh");
  await writeFile(compiler, `#!/bin/sh\n${body}\n`);
  await chmod(compiler, 0o755);
  const contextOut = join(input.root, "current-build-context");
  const result = spawnSync(
    process.execPath,
    [resolve("scripts/build-flutter-benchmark.mjs")],
    {
      cwd,
      env: {
        ...process.env,
        SOLOHQ_FLUTTER_BIN: compiler,
        SOLOHQ_FLUTTER_CONTEXT_OUT: contextOut,
        ...extraEnv,
      },
      encoding: "utf8",
      timeout: 5000,
    },
  );
  return { result, contextOut, compiler };
}
test("build wrapper captures the successful compiler invocation's own current lock/artifact pair", async () =>
  fixture(async (input) => {
    const { result, contextOut } = await compileFixture(
      input,
      "mkdir -p build/web\nprintf '%s' current-compiled-main > build/web/main.dart.js\nprintf '%s' current-resolved-lock > pubspec.lock",
    );
    assert.equal(result.status, 0, result.stderr);
    const captured = JSON.parse(
      await readFile(join(contextOut, "context.json"), "utf8"),
    );
    assert.equal(captured.flutterMainSHA256, hash("current-compiled-main"));
    assert.equal(
      captured.flutterResolvedLockSHA256,
      hash("current-resolved-lock"),
    );
    assert.equal(
      await readFile(join(contextOut, "resolved-pubspec.lock"), "utf8"),
      "current-resolved-lock",
    );
    assert.match(captured.source, /after compiler success/);
  }));
test("failed compiler cannot emit a valid-looking provenance pair", async () =>
  fixture(async (input) => {
    const { result, contextOut } = await compileFixture(input, "exit 9");
    assert.notEqual(result.status, 0);
    await assert.rejects(stat(join(contextOut, "context.json")), {
      code: "ENOENT",
    });
    await assert.rejects(stat(join(contextOut, "resolved-pubspec.lock")), {
      code: "ENOENT",
    });
  }));
test("build wrapper refuses overwriting a historical context before invoking compiler", async () =>
  fixture(async (input) => {
    const contextOut = join(input.root, "current-build-context");
    await mkdir(contextOut);
    await writeFile(join(contextOut, "context.json"), "retained-history");
    const { result } = await compileFixture(input, "touch compiler-was-run");
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Refusing to overwrite/);
    await assert.rejects(stat(join(input.root, "compiler-was-run")), {
      code: "ENOENT",
    });
    assert.equal(
      await readFile(join(contextOut, "context.json"), "utf8"),
      "retained-history",
    );
  }));

test("resolved-lock input is explicit rather than inferred from repository or archive", async () =>
  fixture(async (input) => {
    const { preflightBenchmarkInputs } = await import("./benchmark-inputs.mjs");
    await assert.rejects(
      preflightBenchmarkInputs({ ...input, lockPath: "" }),
      /SOLOHQ_FLUTTER_RESOLVED_LOCK/,
    );
  }));
