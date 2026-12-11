import fs from "node:fs";
import path from "node:path";
import { it, expect } from "vitest";
import { Linter } from "eslint";
// @ts-expect-error local JavaScript rule module has no declaration
import policy, { STRICT_FEATURE_DIRS } from "../../eslint/policy.mjs";
const check = (
  code: string,
  filename = "src/features/_unlisted/page.tsx",
  options: { strictFeatureDirs?: string[] } = {},
) =>
  new Linter()
    .verify(
      code,
      [
        {
          files: ["**/*.{js,tsx}"],
          languageOptions: {
            ecmaVersion: 2022,
            sourceType: "module",
            parserOptions: { ecmaFeatures: { jsx: true } },
          },
          plugins: { local: policy },
          rules: { "local/feature-policy": ["error", options] },
        },
      ],
      { filename },
    )
    .map((message) => message.messageId);
it("rejects raw feature colors and direct transport without rejecting semantic tokens", () => {
  expect(
    check('const view = <div className="bg-red-500 text-[#123456]"/>'),
  ).toContain("color");
  expect(check('fetch("/api/clients")')).toContain("transport");
  expect(check('window.fetch("/api/clients")')).toContain("transport");
  expect(
    check('const view = <div className="bg-surface text-primary"/>'),
  ).toEqual([]);
});
it("rejects copied feature boundaries and two-decimal money shortcuts", () => {
  expect(
    check(
      'import Page from "../features/clients/page"',
      "src/layouts/page.tsx",
    ),
  ).toContain("boundary");
  expect(check("amount.toFixed(2)")).toContain("money");
  expect(check('import axios from "axios"')).toContain("transport");
});
const strict = { strictFeatureDirs: ["clients"] };
const strictCheck = (
  code: string,
  filename = "src/features/clients/page.tsx",
) => check(code, filename, strict);
it("covers every feature directory under src/features in STRICT_FEATURE_DIRS", () => {
  const featureDirs = fs
    .readdirSync(path.resolve(__dirname, "../features"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  expect(STRICT_FEATURE_DIRS).toEqual(expect.arrayContaining(featureDirs));
  expect(STRICT_FEATURE_DIRS).toContain("documents");
  expect(STRICT_FEATURE_DIRS).toContain("notifications");
  expect(STRICT_FEATURE_DIRS).toContain("suppliers");
  expect(
    check(
      `const view = <div className="rounded-xl shadow-xs z-10 bg-primary"><button/><table/></div>`,
    ),
  ).toEqual([]);
});
it("limits strict rules to allowlisted feature folders", () => {
  const code = "const view = <button />";
  expect(strictCheck(code)).toEqual(["rawElement"]);
  expect(strictCheck(code, "src/features/billing/page.tsx")).toEqual([]);
  expect(strictCheck(code, "src/design-system/controls.tsx")).toEqual([]);
  expect(strictCheck(code, "src/features/clients-archive/page.tsx")).toEqual(
    [],
  );
});
it("strict folders reject raw interactive and table elements", () => {
  for (const element of ["button", "input", "select", "textarea", "table"])
    expect(strictCheck(`const view = <${element} />`)).toEqual(["rawElement"]);
  expect(strictCheck("const view = <Button />")).toEqual([]);
  expect(strictCheck("const view = <DataTable />")).toEqual([]);
});
it("strict folders reject arbitrary type sizes, shape utilities and variable colours", () => {
  expect(strictCheck(`const v = <p className="text-[11px]" />`)).toContain(
    "arbitraryType",
  );
  expect(strictCheck(`const v = <p className="text-[0.7rem]" />`)).toContain(
    "arbitraryType",
  );
  for (const cls of [
    "rounded-xl",
    "rounded",
    "hover:rounded-lg",
    "shadow-xs",
    "shadow",
    "z-10",
    "z-[999]",
    "rounded-[10px]",
  ])
    expect(strictCheck(`const v = <div className="flex ${cls}" />`)).toContain(
      "shape",
    );
  expect(
    strictCheck(`const v = <div className={cn("flex", on && "rounded-lg")} />`),
  ).toContain("shape");
  expect(strictCheck(`const base = "rounded-lg border"`)).toContain("shape");
  for (const cls of ["bg-(--surface)", "text-(--brand)", "border-(--border)"])
    expect(strictCheck(`const v = <div className="${cls}" />`)).toContain(
      "variableColor",
    );
  // Allowed: tokens, *-none and ordinary strings.
  expect(
    strictCheck(
      `const v = <div className="bg-surface text-secondary border-border shadow-none rounded-none gap-2" title="Rounded corners z-index shadow" />`,
    ),
  ).toEqual([]);
  expect(strictCheck(`const label = "rounded"`)).toEqual([]);
});
it("strict folders reject legacy background utilities that resolve to text colours", () => {
  for (const cls of [
    "bg-primary",
    "bg-primary/10",
    "bg-muted",
    "hover:bg-primary/90",
    "border-primary",
    "border-primary/20",
  ])
    expect(strictCheck(`const v = <div className="${cls}" />`)).toContain(
      "legacyBackground",
    );
  expect(
    strictCheck(
      `const v = <div className="text-primary bg-brand-subtle bg-surface-muted text-muted border-border bg-muted-foreground" />`,
    ),
  ).toEqual([]);
  // Outside the allowlist the legacy classes are tolerated until the folder migrates.
  expect(
    check(`const v = <div className="bg-primary/10 border-primary" />`),
  ).toEqual([]);
});
it("strict folders reject toLocale*String, any toFixed and role=dialog markup", () => {
  expect(strictCheck("date.toLocaleDateString()")).toEqual(["localeDate"]);
  expect(strictCheck('date.toLocaleString("en-US")')).toEqual(["localeDate"]);
  expect(strictCheck("value.toFixed(1)")).toEqual(["toFixed"]);
  expect(strictCheck("value.toFixed(2)")).toEqual(["money"]);
  expect(strictCheck("value.toFixed()")).toEqual(["toFixed"]);
  expect(strictCheck(`const v = <div role="dialog" />`)).toEqual([
    "roleDialog",
  ]);
  expect(strictCheck(`const v = <div role="alertdialog" />`)).toEqual([
    "roleDialog",
  ]);
  expect(strictCheck(`const v = <div role="status" />`)).toEqual([]);
  // Not strict: only the pre-existing two-decimal money shortcut is reported.
  expect(check("date.toLocaleDateString()")).toEqual([]);
  expect(check("value.toFixed(1)")).toEqual([]);
  expect(check(`const v = <div role="dialog" />`)).toEqual([]);
});
it("strict folders reject direct PageHeader usage and ListHeader + Input flex wrappers", () => {
  expect(
    strictCheck('import { PageHeader } from "../../layouts/page-templates";'),
  ).toEqual(["directPageHeader"]);
  expect(
    strictCheck('const view = <PageHeader title="Suppliers" />;'),
  ).toEqual(["directPageHeader"]);
  expect(
    strictCheck(
      'import { ListPage } from "../../layouts/page-templates"; const view = <ListPage title="Clients" filters={<ListHeader objectLabel="Clients" title="All clients" />}><DataTable /></ListPage>;',
    ),
  ).toEqual([]);
  expect(
    strictCheck(
      'const view = <div className="flex flex-wrap items-center justify-between gap-4"><ListHeader title="Vendors" objectLabel="supplier" /><Input value="" /></div>;',
    ),
  ).toEqual(["listHeaderLayout"]);
  expect(
    strictCheck(
      'const view = <div><ListHeader title="Vendors" objectLabel="supplier" /><Input value="" /></div>;',
    ),
  ).toEqual(["listHeaderLayout"]);
  // Fragment with ListHeader + TabsList inside ListPage.filters stays allowed.
  expect(
    strictCheck(
      'const view = <ListPage title="Invoices" filters={<><ListHeader title="All" objectLabel="Invoices" /><TabsList /></>}><DataTable /></ListPage>;',
    ),
  ).toEqual([]);
});
it("enforces design-system primitives, token spacing, settings max-width, and public cross-feature barrels", () => {
  expect(
    check('import { Button } from "../../design-system/primitives/button";'),
  ).toEqual(["primitivesImport"]);
  expect(
    strictCheck('<div className="p-[13px] min-w-[200px]" />'),
  ).toEqual(["arbitrarySpacing"]);
  expect(strictCheck('<div className="space-y-6" />')).toEqual(["adHocStack"]);
  expect(
    check(
      '<div className="max-w-4xl" />',
      "src/features/settings/profile-page.tsx",
      { strictFeatureDirs: ["settings"] },
    ),
  ).toEqual(["settingsMaxWidth"]);
  expect(
    strictCheck(
      'import { helper } from "../documents/model";',
      "src/features/clients/page.tsx",
    ),
  ).toEqual(["crossFeatureImport"]);
  expect(
    strictCheck(
      'import { helper } from "../documents/public";',
      "src/features/clients/page.tsx",
    ),
  ).toEqual([]);
  expect(
    strictCheck(
      'import { helper } from "./model"; import { useOwnedAction } from "../../api/owned-action";',
      "src/features/clients/page.tsx",
    ),
  ).toEqual([]);
});
it("strict enforcement applies to nested sub-folders such as documents/templates", () => {
  const code = `const view = <div className="rounded-lg"><button /></div>`;
  const nested = new Linter().verify(
    code,
    [
      {
        files: ["**/*.tsx"],
        languageOptions: {
          ecmaVersion: 2022,
          sourceType: "module",
          parserOptions: { ecmaFeatures: { jsx: true } },
        },
        plugins: { local: policy },
        rules: { "local/feature-policy": "error" },
      },
    ],
    { filename: "src/features/documents/templates/page.tsx" },
  );
  expect(nested.map((message) => message.messageId)).toEqual(
    expect.arrayContaining(["rawElement", "shape"]),
  );
  expect(check(code)).toEqual([]);
  expect(
    check(code, "src/features/documents/templates/page.tsx", {
      strictFeatureDirs: ["documents/templates"],
    }),
  ).toEqual(expect.arrayContaining(["rawElement", "shape"]));
});
it("executes the installed jsx-a11y rule under ESLint 10", async () => {
  const a11y = (await import("eslint-plugin-jsx-a11y")).default;
  const messages = new Linter().verify('const image = <img src="logo.png" />', [
    {
      languageOptions: {
        ecmaVersion: 2022,
        parserOptions: { ecmaFeatures: { jsx: true } },
      },
      plugins: { "jsx-a11y": a11y },
      rules: { "jsx-a11y/alt-text": "error" },
    },
  ]);
  expect(messages.map((message) => message.ruleId)).toEqual([
    "jsx-a11y/alt-text",
  ]);
});
