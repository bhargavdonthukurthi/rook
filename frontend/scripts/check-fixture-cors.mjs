/* global fetch, setTimeout */
// Check real local fixture preflights after adopting the existing Idempotency-Key contract.
import { spawn } from "node:child_process";
import { once } from "node:events";
import process from "node:process";
const fixtures = [
  ["identity", 4181],
  ["core", 4181],
  ["documents", 4183],
  ["workforce", 4184],
  ["time-finance", 4185],
];
for (const [name, port] of fixtures) {
  const child = spawn(process.execPath, [`e2e/${name}-server.mjs`], {
    stdio: "ignore",
  });
  try {
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        ready = (await fetch(`http://127.0.0.1:${port}/health`)).ok;
      } catch {
        /* local process startup */
      }
      if (ready) break;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    if (!ready) throw Error(`${name} fixture did not start`);
    const response = await fetch(
      `http://127.0.0.1:${port}/api/v1/organizations/21/documents`,
      {
        method: "OPTIONS",
        headers: {
          Origin: "http://127.0.0.1:4178",
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers":
            "authorization,content-type,idempotency-key",
        },
      },
    );
    const allowed = (
      response.headers.get("access-control-allow-headers") ?? ""
    ).toLowerCase();
    const accepted =
      response.ok && (allowed.includes("idempotency-key") || allowed === "*");
    console.log(
      `${name}: status=${response.status} allowed=${allowed} replay-header=${accepted ? "PASS" : "FAIL"}`,
    );
    if (!accepted) process.exitCode = 1;
  } finally {
    child.kill("SIGTERM");
    await once(child, "exit");
  }
}
