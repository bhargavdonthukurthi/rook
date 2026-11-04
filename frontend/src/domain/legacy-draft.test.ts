import { expect, test } from "vitest";
import { readFlutterDraft, flutterDraftKey } from "./legacy-draft";
import { draftToJson, documentDraft } from "./document";
const scope = { userId: 7, orgId: 21, kind: "invoice" as const, documentId: 8 };
const doc = () => ({
  ...draftToJson(
    documentDraft({
      id: 8,
      orgId: 21,
      kind: "invoice",
      issueDate: "2026-10-10",
      notes: "Private unsaved work",
      currencyCode: "KWD",
    }),
  ),
  issue_date: "2026-10-10T00:00:00.000",
  due_date: "2026-11-10T00:00:00.000Z",
});
function storage(d: unknown = doc()) {
  const raw = JSON.stringify(
    JSON.stringify({
      saved_at: "2026-10-11T10:00:00.000Z",
      base_updated_at: "old",
      doc: d,
    }),
  );
  return {
    raw,
    getItem: (key: string) =>
      key === "flutter.invoice_draft:21:8" ? raw : null,
  };
}
test("reads exact double JSON SharedPreferences envelope only after explicit attestation/current context, preserves date prefix and unknown metadata", () => {
  const s = storage({ ...doc(), meta_json: { unknown: { keep: 1 } } });
  expect(flutterDraftKey(scope)).toBe("flutter.invoice_draft:21:8");
  expect(readFlutterDraft(s, scope, false, () => true).status).toBe(
    "unconfirmed",
  );
  expect(readFlutterDraft(s, scope, true, () => false).status).toBe("inactive");
  const result = readFlutterDraft(s, scope, true, () => true);
  expect(result.status).toBe("ready");
  if (result.status === "ready") {
    expect(result.entry.draft.issueDate).toBe("2026-10-10");
    expect(result.entry.draft.dueDate).toBe("2026-11-10");
    expect(result.entry.draft.metaJson).toEqual({ unknown: { keep: 1 } });
    expect(result.entry.baseUpdatedAt).toBe("old");
  }
  expect(s.getItem(flutterDraftKey(scope))).toBe(s.raw);
});
test.each([
  { org_id: 22 },
  { id: 9 },
  { kind: "quote" },
  { issue_date: "2026-02-30T00:00:00.000" },
  { issue_date: "garbage" },
  { items: [{ quantity: "bad" }] },
])("rejects foreign identity or malformed data %j", (patch) => {
  expect(
    readFlutterDraft(storage({ ...doc(), ...patch }), scope, true, () => true)
      .status,
  ).toBe("corrupt");
});
test("missing, blocked, oversized and linked-workflow legacy storage never adopts data", () => {
  expect(
    readFlutterDraft({ getItem: () => null }, scope, true, () => true).status,
  ).toBe("missing");
  expect(
    readFlutterDraft(
      {
        getItem: () => {
          throw Error("blocked");
        },
      },
      scope,
      true,
      () => true,
    ).status,
  ).toBe("unavailable");
  expect(
    readFlutterDraft(
      { getItem: () => "x".repeat(1_048_577) },
      scope,
      true,
      () => true,
    ).status,
  ).toBe("corrupt");
  expect(
    readFlutterDraft(
      storage(),
      { ...scope, workflowSource: "quote:8" },
      true,
      () => true,
    ).status,
  ).toBe("inactive");
});

test("quote/new uses its exact independent source key and rejects invoice payload", () => {
  const quoteScope = { ...scope, kind: "quote" as const, documentId: null };
  const raw = JSON.stringify(
    JSON.stringify({
      saved_at: "2026-10-11T00:00:00.000Z",
      base_updated_at: null,
      doc: { ...doc(), id: null, kind: "quote" },
    }),
  );
  const source = {
    getItem: (key: string) =>
      key === "flutter.quote_draft:21:new" ? raw : null,
  };
  expect(readFlutterDraft(source, quoteScope, true, () => true).status).toBe(
    "ready",
  );
  expect(
    readFlutterDraft(
      source,
      { ...quoteScope, kind: "invoice" },
      true,
      () => true,
    ).status,
  ).toBe("missing");
});
