// Compile and capture the actual resolved lock/artifact pair in one invocation. No app source is patched.
import process from "node:process";
import { spawnSync } from "node:child_process";
import { readFile, writeFile, mkdir, access } from "node:fs/promises";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
const out = process.env.SOLOHQ_FLUTTER_CONTEXT_OUT;
if (!out)
  throw Error("Set SOLOHQ_FLUTTER_CONTEXT_OUT to a fresh context directory");
const dir = resolve(out),
  contextPath = resolve(dir, "context.json"),
  lockPath = resolve(dir, "resolved-pubspec.lock");
for (const path of [contextPath, lockPath]) {
  let exists = false;
  try {
    await access(path);
    exists = true;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (exists) throw Error(`Refusing to overwrite existing provenance: ${path}`);
}
await mkdir(dir, { recursive: true });
const executable = process.env.SOLOHQ_FLUTTER_BIN ?? "flutter";
const args = [
  "build",
  "web",
  "--release",
  "--no-web-resources-cdn",
  "--dart-define=ROOK_API_URL=http://127.0.0.1:4182",
];
const built = spawnSync(executable, args, {
  cwd: resolve(".."),
  stdio: "inherit",
});
if (built.status !== 0)
  throw Error(
    `Flutter build failed; no provenance captured (${built.status ?? built.error})`,
  );
const main = await readFile("../build/web/main.dart.js"),
  lock = await readFile("../pubspec.lock");
const hash = (value) => createHash("sha256").update(value).digest("hex");
await writeFile(lockPath, lock);
await writeFile(
  contextPath,
  JSON.stringify(
    {
      schemaVersion: 1,
      source:
        "Successful build-flutter-benchmark.mjs invocation; captured after compiler success and before any lock restoration",
      command: [executable, ...args],
      flutterMainSHA256: hash(main),
      flutterResolvedLockSHA256: hash(lock),
    },
    null,
    2,
  ),
);
console.log(
  JSON.stringify(
    {
      contextPath,
      lockPath,
      scope:
        "Use this context with its exact compiled artifact; generated dependency changes require normal local diff review",
    },
    null,
    2,
  ),
);
