import eslint from "@eslint/js";
import tseslint from "typescript-eslint";
import { developmentScriptPatterns } from "./scripts/development-lib.mjs";

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/coverage/**",
      "**/node_modules/**",
      "**/.next/**",
      "**/.eve/**",
      "**/.output/**",
      ".claude/**",
      ".codex/**",
      ".worktrees/**",
      "var/**",
      ".lantern-dev/**",
      ".turbo/**",
      "vendor/**",
      "apps/cms/test/**",
      "apps/cms/*.ts",
      "apps/cms/*.js",
      "apps/cms/*.mjs",
      "apps/cms/src/payload-types.ts",
      "apps/cms/src/migrations/**",
      "packages/company-model/scripts/**",
      "scripts/*.mjs",
      ...developmentScriptPatterns.map((pattern) => `!${pattern}`),
      "packages/company-model/src/generated.ts",
      "eslint.config.js",
    ],
  },
  eslint.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        project: ["./tsconfig.lint.json"],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/consistent-type-definitions": "off",
      "@typescript-eslint/array-type": "off",
      "@typescript-eslint/no-confusing-void-expression": "off",
    },
  },
  {
    files: ["apps/cms/src/**/*.{ts,tsx}"],
    languageOptions: {
      parserOptions: { project: ["./apps/cms/tsconfig.json"] },
    },
  },
  {
    files: developmentScriptPatterns,
    ...tseslint.configs.disableTypeChecked,
    languageOptions: {
      parserOptions: { project: false },
      globals: {
        process: "readonly",
        performance: "readonly",
        URL: "readonly",
      },
    },
    rules: {
      ...tseslint.configs.disableTypeChecked.rules,
      "no-console": "error",
    },
  },
  {
    files: ["**/test/**"],
    rules: {
      "@typescript-eslint/no-base-to-string": "off",
      "@typescript-eslint/no-empty-function": "off",
      "@typescript-eslint/no-non-null-assertion": "off",
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
      "@typescript-eslint/await-thenable": "off",
      "@typescript-eslint/no-unnecessary-type-assertion": "off",
      "@typescript-eslint/require-await": "off",
      "@typescript-eslint/no-deprecated": "off",
    },
  },
);
