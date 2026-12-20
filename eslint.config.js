import js from "@eslint/js";
import ts from "typescript-eslint";
import vue from "eslint-plugin-vue";
import globals from "globals";
export default ts.config(
  {
    ignores: [
      "**/dist/**",
      "node_modules/**",
      "test-results/**",
      "playwright-report/**",
      ".data/**",
      ".data-restore*/**",
      ".backups/**",
      // 审计留存的 Playwright 复现脚本不是产品代码，按证据原样保留。
      "docs/audits/**",
    ],
  },
  js.configs.recommended,
  ...ts.configs.recommended,
  ...vue.configs["flat/essential"],
  {
    files: ["apps/web/public/*.js"],
    languageOptions: {
      globals: {
        AudioWorkletProcessor: "readonly",
        sampleRate: "readonly",
        registerProcessor: "readonly",
      },
    },
  },
  {
    files: ["**/*.vue"],
    languageOptions: {
      parserOptions: { parser: ts.parser },
      globals: globals.browser,
    },
    rules: { "no-undef": "off", "vue/multi-word-component-names": "off" },
  },
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
  {
    files: ["scripts/**/*.mjs", "*.js"],
    // 巡检脚本同时跑在 Node 和浏览器页面上下文里，两类全局都要声明。
    languageOptions: {
      globals: { ...globals.node, ...globals.browser, fetch: "readonly" },
    },
  },
);
