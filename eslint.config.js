import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactPlugin from "eslint-plugin-react";
import reactHooksPlugin from "eslint-plugin-react-hooks";
import reactRefreshPlugin from "eslint-plugin-react-refresh";
import prettierConfig from "eslint-config-prettier";
import prettierPlugin from "eslint-plugin-prettier";

export default tseslint.config(
  // Only the frontend is linted. The Rust side has cargo, and scripts/ are plain Node.
  {
    ignores: [
      "dist/**",
      "node_modules/**",
      "src-tauri/**",
      "scripts/**",
      "release-*/**",
      "gumroad/**",
      "docs/**",
      "design/**",
      ".claude/**",
      ".github/**",
      ".impeccable/**",
      "*.config.js",
      "*.config.ts",
    ],
  },

  // Base configurations
  js.configs.recommended,
  ...tseslint.configs.recommended,

  // React and TypeScript configuration
  {
    files: ["src/**/*.{ts,tsx}"],
    plugins: {
      react: reactPlugin,
      "react-hooks": reactHooksPlugin,
      "react-refresh": reactRefreshPlugin,
      prettier: prettierPlugin,
    },
    settings: {
      react: {
        version: "detect",
      },
    },
    rules: {
      // React rules
      ...reactPlugin.configs.recommended.rules,
      ...reactPlugin.configs["jsx-runtime"].rules,
      ...reactHooksPlugin.configs.recommended.rules,
      "react-refresh/only-export-components": ["warn", { allowConstantExport: true }],
      "react/prop-types": "off", // Using TypeScript for prop validation
      // The UI copy is full of contractions ("Couldn't ..."), and an unescaped apostrophe is valid JSX.
      "react/no-unescaped-entities": "off",

      // These three come from the React Compiler checks that react-hooks 7 bundles into "recommended".
      // Saga doesn't use the compiler and has a number of deliberate ref reads and effect-driven
      // state resets, so they stay visible as warnings without blocking a commit.
      "react-hooks/refs": "warn",
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/immutability": "warn",

      // TypeScript rules
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/explicit-function-return-type": "off",
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
        },
      ],

      "no-console": "warn",

      // Formatting is Prettier's job (.prettierrc), so a formatting difference is a lint error and
      // `eslint --fix` applies it. The core style rules (semi, quotes, comma-dangle and so on) are
      // switched off below because they would contradict it.
      "prettier/prettier": "error",
    },
  },

  // Turns off the stylistic rules that Prettier owns. Keep this last.
  prettierConfig,
);
