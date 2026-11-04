// All required release/provenance inputs are validated before servers, browser or sampling.
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
export async function preflightBenchmarkInputs({
  flutter,
  react,
  contextPath,
  lockPath,
}) {
  if (!contextPath)
    throw Error(
      "Set SOLOHQ_FLUTTER_CONTEXT to the JSON context produced for this exact Flutter build",
    );
  if (!lockPath)
    throw Error(
      "Set SOLOHQ_FLUTTER_RESOLVED_LOCK to that build's captured resolved lock",
    );
  const contextBytes = await readFile(resolve(contextPath));
  const context = JSON.parse(contextBytes);
  for (const field of ["flutterMainSHA256", "flutterResolvedLockSHA256"])
    if (
      typeof context[field] !== "string" ||
      !/^[a-f0-9]{64}$/.test(context[field])
    )
      throw Error(`Invalid build-context SHA256: ${field}`);
  const flutterMainSHA256 = sha256(
    await readFile(resolve(flutter, "main.dart.js")),
  );
  if (flutterMainSHA256 !== context.flutterMainSHA256)
    throw Error(
      "Flutter artifact does not match the supplied build context; capture a new context with the new build, do not reuse historical provenance",
    );
  const flutterResolvedLockSHA256 = sha256(await readFile(resolve(lockPath)));
  if (flutterResolvedLockSHA256 !== context.flutterResolvedLockSHA256)
    throw Error(
      "Flutter resolved lock does not match the supplied build context",
    );
  await readFile(resolve(flutter, "index.html"));
  const reactHTML = await readFile(resolve(react, "index.html"), "utf8");
  const entry = reactHTML.match(/src="(\/assets\/index-[^"]+\.js)"/)?.[1];
  if (!entry) throw Error("Missing configured React entry script");
  const publicFirebaseConfiguration = JSON.parse(
    await readFile(resolve(react, "benchmark-public-config.json"), "utf8"),
  );
  for (const field of ["apiKey", "authDomain", "projectId", "appId"])
    if (
      typeof publicFirebaseConfiguration.options?.[field] !== "string" ||
      !publicFirebaseConfiguration.options[field]
    )
      throw Error(`Missing public Firebase configuration: ${field}`);
  return {
    publicFirebaseConfiguration,
    reactEntry: entry,
    reactEntrySHA256: sha256(await readFile(resolve(react, `.${entry}`))),
    reactHTMLSHA256: sha256(reactHTML),
    flutterMainSHA256,
    flutterResolvedLockSHA256,
    flutterBuildContext: {
      contextPath: resolve(contextPath),
      contextSHA256: sha256(contextBytes),
      resolvedLockPath: resolve(lockPath),
      context,
    },
  };
}
