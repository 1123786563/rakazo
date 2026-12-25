# EXP-10 增补　按 Rakazo 锁定版本构建一个真实消息部件

**判定为限域通过。** 两轮分别将 StyleX 放在现有 React、Babel 宏、Lingui 和 Tailwind 插件链前后。两种顺序都显示一份消息摘要，7 个交互场景的结构化记录相同。移除 StyleX 插件后，构建仍成功，但样例的 76rem 和 36% 布局声明丢失。仅检查打包退出码会漏掉这个错误。

## 方案和可证伪条件

在[原会话](../surfaces/main.tsx)中仅替换助手摘要，保留唯一的授权按钮和提交路径。[新部件](summary.tsx)先经 Lingui 词典还原本地示例文案，用 AG-UI EventSchema 验证一个合成文本事件，再经 assistant-ui 的 useExternalStoreRuntime 和 MessagePrimitive 交给 Astryx Text。真实回复属于用户内容，生产代码不应将其作为翻译键。这里的静态摘要专为检查宏生成而设。

[构建器](build.mjs)使用仓库安装的 Vite 8.4.4、React 19.3.1、plugin-react 6.3.1、rolldown/plugin-babel 0.3.2、Lingui 6.13.0 与 Tailwind 4.3.5。样例依赖为 Astryx 0.7.33、StyleX 0.19.2、AG-UI 1.0.7 和 assistant-ui 0.16.0。Vite 对 React 与 React DOM 去重。没有更改产品配置或安装第二套产品依赖。

若任一已启用路径缺少编译样式、宏文案、消息部件，授权按钮异常，出现二次保存、未授权内容、跨源请求、横向溢出或两种顺序行为不同，都判失败。若禁用对照也生成目标布局，现有检查就不能证明插件必要性，须重新设计对照。

## 复跑

先依照[界面实验](../EXP-10.md)和[桥接实验](../bridge/README.md)安装各自依赖。第一个参数为含 npm 依赖的 Web probe 绝对目录，第二个参数为桥接 scratch 绝对目录。根目录执行，每次选择新的输出目录。

```sh
set -eu
d=docs/super-agent/07-experiments/fusion
mkdir -p .tmp/sa-audit
out=$(mktemp -d .tmp/sa-audit/fusion-check.XXXXXXXX)
bash "$d/check.sh" "$WORK/probe" "$PWD/$scratch" > "$out/one"
bash "$d/check.sh" "$WORK/probe" "$PWD/$scratch" > "$out/two"
python3 "$d/summarize.py" "$(head -1 "$out/one")" "$(head -1 "$out/two")" > "$out/result.json"
node "$d/../verify-json.mjs" "$d/result.json" "$out/result.json"
```

[脚本](check.sh)复用同版本 Chrome、Electron 及[回环服务](../surfaces/fixture.mjs)。[比较器](summarize.py)对完整有序交互记录比较，两轮四组记录的规范化摘要一致。详见[实际记录](result.json)。过期批准后先拒绝旧版，只有第二版经用户再次确认后产生一份保存。未知状态有一次实际受理，界面保持待核对。禁用对照只检查产物，不假定页面仍可使用。

## 首轮失败与结论

首次构建的生产宏只留下消息 id，直接访问描述符的 message 得到 undefined。同时只导入 utilities.css 时 min-w-0 未出现在产物里。改为显式加载合成词典并调用 i18n._，在仅有工具类的对照中使用明确的零像素值。源码格式化又令初版替换器未命中，随后让它容忍包裹空白并保留未命中即失败的保护。三项调整后完成第二次全量复跑。

推荐先将 StyleX 放在插件链前，在单独页面按需加载。选择顺序依据是沿用已验证的样例，未观察到顺序优势。保留已有应用主题和组件作为退出路径。主块超过 500 kB，实验没有测整站包增量、产品 PWA、线上 CSP、真实翻译目录、系统阅读器或原生设备。正式启用仍须完成 I、F 两线的产品集成。

## 在相同依赖下替换 Astryx 补丁

2026-12-25 上海时间。仅将 Astryx 的三个直接依赖改为 0.7.34，插件顺序和 UI 脚本保持原样。用同一个桥接目录，两轮各跑三个构建。启用的四组交互摘要与原先 0.7.33 相同。禁用对照仍然丢失所需布局。CLI 随包安装，未运行 doctor。主项目依赖没有变化。[结果与完整性](patch.json)记录两个 Web 包与 CLI 的实际版本。比较适用于这七种交互，未验证全部组件。

```sh
set -eu
lab="$PWD/docs/super-agent/07-experiments"
ui=$(mktemp -d "$PWD/.tmp/sa-audit/astryx-patch.XXXXXXXX")
cp "$lab/surfaces/package.json" "$ui/"
(cd "$ui" && npm install --prefix . --ignore-scripts --no-audit --no-fund --save-exact @astryxdesign/core@0.7.34 @astryxdesign/cli@0.7.34 @astryxdesign/theme-neutral@0.7.34)
for name in one two
do
  bash "$lab/fusion/check.sh" "$ui" "$PWD/$scratch" > "$ui/$name"
done
python3 "$lab/fusion/summarize.py" "$(head -1 "$ui/one")" "$(head -1 "$ui/two")"
```
