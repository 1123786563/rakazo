import { readBuiltinPromptSources } from "./prompt-source-version.js";

type BuiltinContent = Record<string, string>;

declare const __RAKAZO_BUILTIN_CONTENT__: BuiltinContent | undefined;

let sourceContent: BuiltinContent | undefined;

export function readBuiltinContent(): BuiltinContent {
  if (typeof __RAKAZO_BUILTIN_CONTENT__ !== "undefined") return __RAKAZO_BUILTIN_CONTENT__;

  sourceContent ??= readBuiltinPromptSources();
  return sourceContent;
}
