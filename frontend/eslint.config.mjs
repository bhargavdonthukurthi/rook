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
    files: ["**/*.mjs"],
    languageOptions: { globals: { console: "readonly" } },
  },
);
