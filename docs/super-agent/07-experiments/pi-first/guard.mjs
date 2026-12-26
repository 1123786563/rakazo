import { registerHooks } from "node:module";

const vendor = /(?:^|[/\\])(?:@mastra[/\\]|mastra(?:$|[/\\]))/i;
export function forbidSdk() {
  let attempts = 0;
  registerHooks({
    resolve(id, context, next) {
      if (!vendor.test(id)) {
        const answer = next(id, context);
        if (!vendor.test(answer.url)) return answer;
      }
      attempts++;
      throw Error("Enterprise SDK requested in native mode");
    },
  });
  return () => attempts;
}
