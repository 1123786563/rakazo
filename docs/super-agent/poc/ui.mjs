import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { transformSync } from "@babel/core";
import { build } from "esbuild";

const dir = mkdtempSync("layout-");
try {
  const path = dir + "/sample.tsx";
  execFileSync("node_modules/.bin/astryx", ["template", "ai-chat", "--type", "page", path]);
  const { metadata, code } = transformSync(
    "import * as stylex from '@stylexjs/stylex'; export const styles=stylex.create({preview:{flexGrow:1,minWidth:0}})",
    { filename: "preview.js", plugins: [["@stylexjs/babel-plugin", { dev: false }]] },
  );
  assert(metadata.stylex.length);
  const result = await build({
    stdin: {
      contents:
        "import '@astryxdesign/core/reset.css';import '@astryxdesign/core/astryx.css';export {default as Shell} from './" +
        path +
        "';export {useAgUiRuntime} from '@assistant-ui/react-ag-ui';" +
        code,
      resolveDir: process.cwd(),
    },
    bundle: true,
    minify: true,
    write: false,
    outdir: dir,
  });
  console.log(
    "StyleX rules",
    metadata.stylex.length,
    "browser bytes",
    result.outputFiles.map((x) => x.contents.length),
  );
} finally {
  rmSync(dir, { recursive: true });
}
