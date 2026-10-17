// Only already-tracked PUBLIC web Firebase client settings; never signs in.
import process from "node:process";
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
const dart = await readFile("../lib/firebase_options.dart", "utf8");
const web = dart.match(
  /static const FirebaseOptions web = FirebaseOptions\(([\s\S]*?)\n {2}\);/,
)[1];
const mapping = {
  apiKey: "VITE_FIREBASE_API_KEY",
  authDomain: "VITE_FIREBASE_AUTH_DOMAIN",
  projectId: "VITE_FIREBASE_PROJECT_ID",
  appId: "VITE_FIREBASE_APP_ID",
};
const env = { ...process.env, VITE_API_BASE_URL: "http://127.0.0.1:4182" };
const options = {};
for (const [field, variable] of Object.entries(mapping)) {
  const value = web.match(new RegExp(`${field}: '([^']+)'`))?.[1];
  if (!value) throw Error(`Missing public Flutter web option ${field}`);
  options[field] = value;
  env[variable] = value;
}
const built = spawnSync("pnpm", ["build", "--outDir", "dist-integration"], {
  env,
  stdio: "inherit",
});
if (built.status !== 0) process.exit(built.status ?? 1);
await writeFile(
  "dist-integration/benchmark-public-config.json",
  JSON.stringify(
    {
      source: "lib/firebase_options.dart web",
      sourceSHA256: createHash("sha256").update(dart).digest("hex"),
      options,
      scope:
        "Same four public Firebase web options; enabled login control only, no provider interaction; React SDK remains lazy",
    },
    null,
    2,
  ),
);
