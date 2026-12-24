import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { tsImport } from "tsx/esm/api";

// 以真实 API 使用方的依赖映射加载工作区包，研究目录不声明产品依赖。
const workspace = createRequire(new URL("../../../apps/api/package.json", import.meta.url));
export function fromWorkspace(name) {
  return tsImport(pathToFileURL(workspace.resolve(name)).href, import.meta.url);
}

// attach_file 未公开导出，隔离探针和包内单测同样直接试调用这个函数。
export function attachmentTool() {
  const entry = pathToFileURL(workspace.resolve("@rakazo/adapters"));
  return tsImport(new URL("./runs/tools/run-tools-files.ts", entry).href, import.meta.url);
}
