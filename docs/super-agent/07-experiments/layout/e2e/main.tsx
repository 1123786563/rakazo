import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import { resolveAppearance, resolveAppearancePreference } from "@rakazo/ui-tokens";
import { Button } from "@rakazo/ui-web/components/ui/button";
import { Input } from "@rakazo/ui-web/components/ui/input";
import { createRoot } from "react-dom/client";
import { messages } from "./locales/zh-CN/messages";

i18n.loadAndActivate({ locale: "zh-CN", messages });
const host = document.getElementById("app");
if (!host) throw Error("missing mount");
const root = createRoot(host);
const probe = new URLSearchParams(location.search).get("controls");
if (probe !== "late" && probe !== "alone" && probe !== "frame" && probe !== "no-reset")
  await import("./layers.css");
await import("./host.css");
document.documentElement.dataset.theme = resolveAppearance(
  resolveAppearancePreference(),
  matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
);

// Same application controls, even in the host-only build path.
function Controls() {
  return (
    <article aria-label={t`样式对照`}>
      <h2>{t`个人资料库`}</h2>
      <p>{t`待处理`}</p>
      <Input aria-label={t`查找`} placeholder={t`查找`} />
      <Button>{t`打开报告`}</Button>
      <Button variant="outline">{t`查看来源`}</Button>
    </article>
  );
}

if (probe === "alone") {
  root.render(<Controls />);
} else if (probe === "frame") {
  root.render(
    <>
      <Controls />
      <iframe title={t`独立文档`} src="/" width="100%" height="540" />
    </>,
  );
} else {
  const { Workspace } = await import("./workspace");
  if (probe !== "no-reset") await import("@astryxdesign/core/reset.css");
  root.render(<Workspace>{probe ? <Controls /> : null}</Workspace>);
}
