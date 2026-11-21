import js from "@eslint/js";
import tseslint from "typescript-eslint";
import hooks from "eslint-plugin-react-hooks";
import a11y from "eslint-plugin-jsx-a11y";
import policy from "./eslint/policy.mjs";
export default tseslint.config(
  {
    ignores: [
      "node_modules/**",
      "dist/**",
      "dist*/**",
      "dist-retail/**",
      "dist-integration/**",
      "dist-identity/**",
      "dist-core/**",
      "dist-engines/**",
      "storybook-static/**",
      "playwright-report/**",
      "test-results/**",
      "public/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      globals: {
        window: "readonly",
        document: "readonly",
        localStorage: "readonly",
        matchMedia: "readonly",
        URLSearchParams: "readonly",
        ResizeObserver: "readonly",
        console: "readonly",
        process: "readonly",
      },
    },
    plugins: { "react-hooks": hooks, "jsx-a11y": a11y, local: policy },
    rules: {
      ...hooks.configs.recommended.rules,
      ...a11y.configs.recommended.rules,
      "local/feature-policy": "error",
      "react-hooks/incompatible-library": "off",
    },
  },
  {
    // These named wide-table regions need keyboard scrolling, including when all form controls are locked.
    // Axe mobile regression covers them; retain enforcement for every other noninteractive role.
    files: [
      "src/design-system/data-table.tsx",
      "src/features/documents/table-editor.tsx",
      "src/features/documents/table-view.tsx",
      "src/features/documents/table-import-dialog.tsx",
    ],
    rules: {
      "jsx-a11y/no-noninteractive-tabindex": [
        "error",
        { roles: ["tabpanel", "region"] },
      ],
    },
  },
  {
    files: ["**/*.mjs"],
    languageOptions: { globals: { console: "readonly" } },
  },
);
