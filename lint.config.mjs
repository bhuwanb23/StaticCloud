import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/coverage/**",
      "**/node_modules/**",
      "experiments/**",
      "release/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{js,mjs,ts,tsx}"],
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.browser,
      },
    },
    plugins: {
      "react-hooks": reactHooks,
    },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
  {
    // Test/E2E/QA-runner code legitimately trafficks in untyped JSON
    // payloads and page.evaluate results; keep the strict rule for
    // product code only.
    files: ["**/*.test.{ts,tsx}", "e2e/**/*.ts", "scripts/qa/**/*.mjs"],
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
    },
  },
  {
    // k6 scripts run inside the k6 runtime, which provides __ENV.
    files: ["scripts/qa/**/*.k6.js"],
    languageOptions: {
      globals: {
        __ENV: "readonly",
      },
    },
  },
);
