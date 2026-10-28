import { readFileSync, writeFileSync } from "node:fs";
import { format } from "prettier";
import { fileURLToPath, URL } from "node:url";
const root = new URL("../", import.meta.url);
const snapshot = JSON.parse(
  readFileSync(new URL("openapi.snapshot.json", root), "utf8"),
);
function type(schema) {
  if (!schema || Object.keys(schema).length === 0) return "unknown";
  if (schema.$ref) return schema.$ref.split("/").at(-1);
  if (schema.enum)
    return schema.enum.map((value) => JSON.stringify(value)).join(" | ");
  if (schema.anyOf || schema.oneOf)
    return (schema.anyOf ?? schema.oneOf).map(type).join(" | ");
  if (schema.allOf) return schema.allOf.map(type).join(" & ");
  if (schema.type === "null") return "null";
  if (schema.type === "array") return `(${type(schema.items)})[]`;
  if (schema.type === "integer" || schema.type === "number") return "number";
  if (schema.type === "string") return "string";
  if (schema.type === "boolean") return "boolean";
  if (schema.properties)
    return `{ ${Object.entries(schema.properties)
      .map(
        ([key, value]) =>
          `${JSON.stringify(key)}${schema.required?.includes(key) ? "" : "?"}: ${type(value)}`,
      )
      .join("; ")} }`;
  if (schema.type === "object")
    return `Record<string, ${typeof schema.additionalProperties === "object" ? type(schema.additionalProperties) : "unknown"}>`;
  return "unknown";
}
const output =
  "// Generated from frontend/openapi.snapshot.json by scripts/generate-api.mjs. Do not edit.\n" +
  Object.entries(snapshot.components.schemas)
    .map(([name, schema]) => `export type ${name} = ${type(schema)};`)
    .join("\n") +
  "\n";
const formatted = await format(output, { parser: "typescript" });
writeFileSync(fileURLToPath(new URL("src/api/generated.ts", root)), formatted);
