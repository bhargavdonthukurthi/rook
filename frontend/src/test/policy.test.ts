import { it, expect } from "vitest";
import { Linter } from "eslint";
// @ts-expect-error local JavaScript rule module has no declaration
import policy from "../../eslint/policy.mjs";
const check = (code: string, filename = "src/features/clients/page.tsx") =>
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
          rules: { "local/feature-policy": "error" },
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
