# EXP-10 一个助手的跨端审批和交付

**ISSUES，2026 年 12 月 24 日。** Chrome 和 Electron 实际显示了同一份会话、进度和报告。React Native 组件树答复后，两个渲染器都收到了变更信号。批准使本机接收端记录一份报告，拒绝记录零份。直接把 Astryx 的 Web 按钮放进无 DOM 的原生测试环境会在挂载时出错。模拟器未能完成安装，真机未测。

**决策**　Web 和 Electron 复用同一份页面，Expo 保留原生控件。共用投影与命令语义。当前证据支持把 Astryx 和 StyleX 留作 Web 候选，首版继续使用 Rakazo 的消息、卡片和主题入口。[三端矩阵与责任划分](../05-platforms/shared-ui.md) · [组件版本、许可证、API、自托管与退出](../04-integrations/astryx-stylex.md)

## 假设和反例

用户把三份更新交给同一个助手，可以换端批准保存，再在其他端看到同一结果。若宽屏、窄屏和桌面显示不同报告，或拒绝、过期、重复答复产生额外写入，假设不成立。若无回执时页面显示成功，或撤权后仍可见内容，同样判失败。

| 候选                                               | 验证方式                                                                          | 判定                                                                                                    |
| -------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 原样例只在本地修改批准状态                         | 在空目录复制基线文件并构建，再补回合成输入                                        | 基线缺 `sources.json`，构建报 `UNRESOLVED_IMPORT`。补回后能显示，原页面的本地状态无法证明保存和跨端同步 |
| Web 和桌面共享 Astryx 与 StyleX，Expo 使用原生组件 | 同一轮使用本机 HTTP 服务、Chrome、Electron 和 RN 组件树，核对显示内容与接收端记录 | 实验范围内通过。系统弹窗由替身接管，无法据此确认设备体验                                                |
| 三端直接复用 Astryx 按钮                           | 将同一包的 `Button` 作为 Expo 入口打包，再在无 DOM 的 RN 组件环境中挂载           | Metro 能生成包。挂载触发 `ReferenceError: document is not defined`。不采用此直接复用路径                |

## 环境和输入

仓库基线为 `16b0fdafb452cc99d1d1a88a6212f21c837873c0`。隔离环境为 macOS 27.2.1 arm64，Node 26.15.1、Chrome 159.0.8154.113、Playwright 1.66.0、Electron 45.7.0。Web 使用 React 与 React DOM 19.3.1、Vite 8.4.6、Astryx Core、CLI、Neutral 0.7.33、StyleX 与 unplugin 0.19.2。移动端使用 Expo 58.1.2、React Native 0.88.2、Jest Expo 58.0.18、React Native Testing Library 14.1.1。[构建输出摘录](surfaces/evidence/build.json) · [包元数据](surfaces/evidence/registry.json)

[三条合成资料](surfaces/sources.json)分别为甲的离线阅读、乙的批量导出、丙的共享审批。会话请求和助手摘要固定，进度展开后显示已读取和核对的步骤。第 1 版报告的操作是保存到个人资料库，只有自己可见、免费、可移除。过期对照在客户端不知情时把版本和修订改为 2。

| 证据类别 | 边界                                                                                                                                                                                                 |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 实际调用 | Vite 生产构建、Astryx CLI、StyleX 编译、浏览器 DOM 与键盘、隔离 Electron 窗口、回环 HTTP 与 SSE、Expo 两个平台的 Hermes 导出、Jest Expo 组件渲染和按钮回调                                           |
| 替身     | 单报告内存服务代替登录、权限、持久化和资料库。权限开关产生 403，接收后隐去凭据产生未知。RN 用 Node 的 fetch 接真实回环 HTTP，并以测试替身接收 Alert 的按钮与回调。没有用真实模型、外部渠道或用户数据 |
| 推断     | 一个投影可以驱动两种呈现。原生入口值得保留。是否要引入第二套 Web 样式体系仍取决于现有页面的接入成本                                                                                                  |
| 尚未验证 | 物理设备、系统确认框、原生平台色、深链、前后台恢复、键盘与安全区、读屏、撤权后的多账户缓存和离线竞争。未运行 Rakazo Web 或桌面 E2E，未接生产 RPC、真实文件交付、assistant-ui 或 AG-UI 流             |

## 复跑

在仓库根目录执行下列命令。需要可用的 Node、npm、Chrome 或 Playwright Chromium，以及现有桌面依赖中的 Electron。可用 `ELECTRON_BIN` 指定本机 Electron。依赖从 npm 或本地缓存安装，直接依赖版本固定，传递依赖按当次解析。脚本仅在忽略目录 `.tmp/sa-audit/ui/` 下新建实验副本，不启动产品服务。

```sh
sh docs/super-agent/07-experiments/surfaces/reproduce.sh
```

[复跑脚本](surfaces/reproduce.sh) 复制同一份 [state.mjs](surfaces/state.mjs) 给两套渲染器，串行执行下列步骤。最后输出本次记录目录。任何断言失败都应核对退出码和本轮记录，不能沿用旧截图。

1. 执行 `npm run build`、`npm run inspect` 和 `astryx doctor --built ../source`。检查 [Vite 插件](surfaces/vite.config.mjs)、[页面](surfaces/main.tsx) 和资源。单独对 dist 执行 doctor 会跳过 JSX。
2. 执行 [probe-theme.mjs](surfaces/probe-theme.mjs) 和 [replay.mjs](surfaces/replay.mjs)。每个场景使用独立的[内存接收端](surfaces/fixture.mjs)，读取页面文本、按钮、主题、横向溢出和写入。桌面由[最小窗口](surfaces/shell.cjs)加载同一份 dist。没有使用产品安装包。
3. 在原生副本执行 `expo export --platform ios --platform android --max-workers 1`，再通过 `expo export:embed` 打包 [Web 控件对照](surfaces/native/dom-control.js)。[负对照](surfaces/native/dom.probe.js)要求无 DOM 时出现上述异常。若上游改变行为，应重新判定兼容性。
4. [联动脚本](surfaces/native-run.mjs)先打开 Chrome 和 Electron，再挂载[原生会话](surfaces/native/index.js)。[宿主机探针](surfaces/native/host.probe.js)展开进度、打开报告、核对三项内容、返回并触发批准或拒绝。每轮只允许一个答复请求，两个观察端都必须撤下已处理按钮，结果与接收端写入数一致。

要单独复查缺文件的基线，可在上述脚本输出的实验目录下创建另一份副本。以下命令在仓库根执行，`WORK` 指向本轮包含 probe 的目录。构建预期失败。

```sh
test -d "${WORK:?}/probe/node_modules" && mkdir -p "$WORK/baseline"
git archive 16b0fdafb452cc99d1d1a88a6212f21c837873c0:docs/super-agent/07-experiments/surfaces | tar -x -C "$WORK/baseline"
ln -s ../probe/node_modules "$WORK/baseline/node_modules"
(cd "$WORK/baseline" && npm run build)
```

## 观测和证据

| 场景                 | 实际观察                                                                                                                                                                                | 记录                                                                                                                                                                                                                                           |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 主题与会话           | Chrome 1280 × 840 显示三栏。键盘 Enter 展开进度。标题颜色随主题改变。390 × 844 改为单页，返回时保留进度。采样画面均无页面级横向溢出                                                     | [宽屏浅色](surfaces/evidence/wide-light.png) · [宽屏深色](surfaces/evidence/wide-dark.png) · [窄屏浅色](surfaces/evidence/narrow-light.png) · [窄屏报告](surfaces/evidence/narrow-report.png) · [窄屏保存](surfaces/evidence/narrow-saved.png) |
| 桌面主题             | 初始宿主为深色，自动化页却是浅色。清除 Playwright 的媒体覆盖后，宿主与渲染器同为深色，切到浅色后又同时变更。强制浅色可重现不一致                                                        | [逐次读值](surfaces/evidence/electron-theme.jsonl) · [桌面深色](surfaces/evidence/electron-dark.png) · [桌面浅色](surfaces/evidence/electron-light.png)                                                                                        |
| 桌面审批及重开       | Electron 45.7.0 开启 sandbox、contextIsolation，关闭 nodeIntegration，渲染器不能直接取到 require 和 process。桌面批准写一份，拒绝零份。浏览器同步结果，重复信号后桌面重载只看到一份结果 | [浏览器与桌面交互](surfaces/evidence/interactions.json) 的 electron-approve、electron-reject                                                                                                                                                   |
| 过期、重复、失权     | 第 1 版迟到返回 409，写零份。页面改显第 2 版，重新同意只写第 2 版。重复批准返回 409，仍只有一份。撤权后读写都返回 403，页面清空会话、报告和旧按钮                                       | 同一记录中的 stale、narrow-approve、revoked                                                                                                                                                                                                    |
| 回执不明             | 接收端写入一份，服务只返回未知状态。页面不显示成功，不提供再次批准按钮                                                                                                                  | 同一记录中的 uncertain                                                                                                                                                                                                                         |
| 移动端交互与跨端结果 | RN 组件树分别允许和拒绝。两轮各收到一个答复请求，每条 `goal.changed` 有两个在线观察端。两端回读结果均与原生组件一致，接收端分别写一份和零份                                             | [跨端请求、显示文案与写入](surfaces/evidence/native.json)                                                                                                                                                                                      |
| 原生边界             | 两份 Hermes 包均生成。Web 按钮在无 DOM 组件环境下访问 `useAnnounceRenderedText` 中的 document。改用 RN 组件后能挂载、按下按钮并回读                                                     | [Metro 清单](surfaces/evidence/native-export.json) · [构建与反例](surfaces/evidence/build.json)                                                                                                                                                |

## 独立重放

从交付目录复制源文件到新的空目录，重新安装两组依赖，将上述脚本从头运行到退出码 0。两个完整轮次都通过 7 个 Web 与 Electron 场景、2 个 RN 组件答复和 1 个直接复用 Web 按钮的负对照。两轮交互记录、三端答复和 Electron 主题读值各自的 SHA-256 一致。重新打包的文件名和部分截图像素有差异，不据此主张逐字节相同。两次从基线构建均复现缺资料错误。[重放摘要、原始输出摘录与设备限制](surfaces/evidence/replay.json)

## 问题和后续验收

- T3 设备面板能打开 iOS 27.2 模拟器。绑定工具安装 Expo Go 58.0.9 时发生 `Artifact transfer finalize timed out`，查看诊断后重试仍失败。停止设备操作。没有模拟器截图，没有把浏览器窄屏算作手机实测。Android 只做了构建。
- 源码诊断对布局里的 `stylex.create` 给出一条优先使用组件属性的提示。Vite 报告主块超过 500 kB。此处是独立样例，无法给出相对产品的体积或速度结论。
- 接收端只为一份报告保存内存记录。重新打开的是页面，服务进程没有重启。版本防重不能证明跨进程幂等。未知由故障开关注入，没有模拟真实网络断连。正式开发需要接入 [Always-on 审批与多端恢复](../always-on/interfaces.md#三端同步与降级)，重做同一批准被两端抢答、重启后找回凭据、撤权清理和真机系统确认。

## 仓库锁定版补验

[混合构建](fusion/README.md)增加了真实的 assistant-ui 摘要、AG-UI 文本 schema 和 Web 现有编译插件。在 Vite 8.4.4 下两种插件顺序各通过七个交互场景，移除 StyleX 的对照缺失布局样式。原表描述第一组试验，新增对照仍未接入真实用户会话或认证设备。
