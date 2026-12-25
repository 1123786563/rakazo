import { defineConfig } from "@lingui/conf";
import { formatter } from "@lingui/format-po";

export default defineConfig({
  sourceLocale: "zh-CN",
  locales: ["zh-CN"],
  catalogs: [
    {
      path: "<rootDir>/locales/{locale}/messages",
      include: ["<rootDir>/main.tsx", "<rootDir>/workspace.tsx", "<rootDir>/summary.tsx"],
    },
  ],
  format: formatter({ lineNumbers: false }),
});
