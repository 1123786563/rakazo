import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";

// The prior fixture embeds an uncompiled fallback. Keep its message, event and runtime.
const source = readFileSync("summary.tsx", "utf8");
const cooked = source
  .replace("import { setupI18n }", "import { i18n }")
  .replace(/const i18n = setupI18n\([\s\S]*?\n}\);/, "");
assert(!cooked.includes("setupI18n") && cooked.includes("i18n._(content)"));
writeFileSync("summary.tsx", cooked);
