import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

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
      "apps/cms/**",
      "packages/company-model/scripts/**",
      "scripts/*.mjs",
      "!scripts/development-*.mjs",
      "!scripts/dev-check.mjs",
      "!scripts/review-slice.mjs",
      "!scripts/slice-context.mjs",
      "!scripts/measure-phase.mjs",
      "!scripts/benchmark-vitest.mjs",
      "!scripts/configure-development-tools.mjs",
      "packages/company-model/src/generated.ts",
      "eslint.config.js",
    ],
  },
  eslint.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,
  {
    files: [
      "scripts/development-*.mjs",
      "scripts/dev-check.mjs",
      "scripts/review-slice.mjs",
      "scripts/slice-context.mjs",
      "scripts/measure-phase.mjs",
      "scripts/benchmark-vitest.mjs",
      "scripts/configure-development-tools.mjs",
    ],
    ...tseslint.configs.disableTypeChecked,
    languageOptions: {
      parserOptions: { project: false },
      globals: { process: "readonly", performance: "readonly" },
    },
    rules: {
      ...tseslint.configs.disableTypeChecked.rules,
      "no-console": "error",
    },
  },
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
