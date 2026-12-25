# PoC-09　从 Pi 到跨端 A2UI 卡片

2026 年 12 月 25 日，隔离原型通过所列用例，生产集成待验。[架构](../../03-architecture/generative-ui.md) · [结论与取舍](../../08-decisions/ADR-022.md) · [排期](../../08-planning/a2ui.md)

## 假设和判据

用同一份[三家公司合成材料](../assistant/sources.json)构造两次进度。第一帧 1/3，下一帧 2/3 并出现普通格式问题。用户选“对比表”，重载后不应再次出现按钮。撤权清除所有旧内容。首帧缺失必须保留已授权正文并撤下可交互区。比较官方消息转换、显式按原消息绑定和原生目录。若串到其他消息、重复写入、需要未声明网络访问、渲染敏感操作或撤权后仍可见，方案失败。

## 环境与复跑

使用仓库的 Node 26.15.1、pnpm 12.18.0、已安装的工作区依赖、系统 Chrome 和桌面包提供的 Electron。测试入口只打开独立合成窗口，未启动正式产品、服务器、Docker 或数据库。

```sh
export PATH=/opt/homebrew/bin:$PATH
a=docs/super-agent/07-experiments/a2ui
node --import tsx "$a/check.mjs"
node --import tsx "$a/model.mjs"
bash "$a/reproduce.sh"
```

前两项离线重验摘要、源码指纹、反例、Pi 与已录制模型输出。第三项用 [Web 锁](package-lock.json) 和 [原生锁](native-lock.json) 在新 `.tmp/a2ui-probe.*` 安装依赖，执行 SSE、SSR、Chrome、Electron 和原生组件实验，日志留在打印的临时路径。首次安装需要 npm 公共仓库或本机缓存。不修改根依赖。初次验证与新目录复跑均执行通过。独立重做真实推理需要已有本地 MLX 权重和[模型环境](../alternatives/model.mjs)，运行 `HF_HUB_OFFLINE=1 node --import tsx "$a/model.mjs" --live`。缺少权重只做录制回放，两者分开计。

| 实验层         | 实际输入与原始证据                                                                               | 观察                                                                                                                                                                  |
| -------------- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 真实 Pi 与 MLX | [4 条中英输入](layout.prompt.ts) · [原始输出、token、权重摘要](model.json)                       | Qwen3-4B-Instruct-2507-4bit，温度 0。3 条命中，单问进度返回空列表。未加载企业 SDK。小样本不能估算准确率                                                               |
| 协议           | [wire.mjs](wire.mjs) · [输入](evidence/mobile.json) · [输出](evidence/results.json)              | 使用首条真实提案的录制结果。AG-UI 1.0.7 的 EventSchema、EventEncoder、HttpAgent 消费模拟 fetch 返回的 SSE，2,583 字节、每片 13 字节、7 个事件、1 个活动。正式网络未测 |
| 兼容对照       | [integration.mjs](integration.mjs) · [归属对照](evidence/results.json)                           | 官方转换器将活动变为 present，SSR 出现文本和按钮。仅有活动时结果为空。在第二条助手消息后投放会挂错位置。按授权目标定位回到 owner1。旧 v0.9 样本只验证标题渲染         |
| Web 与桌面     | [Chrome](evidence/screens.json) · [Electron](evidence/electron.json) · [浏览器脚本](browser.mjs) | Chrome 159.0.8154.113 亮色 536 和暗色 375，Electron 45.7.0 沙箱隔离窗口。鼠标或键盘操作，均只产生一次命令，重装保留选择，撤权清屏，页面请求数零                       |
| 原生           | [测试](native.probe.js) · [Jest 输出](evidence/native.txt)                                       | Expo 58.1.2、React Native 0.88.2、Testing Library 14.1.1。按同一份活动恢复树，点击“摘要”，核对组件回调并撤权。没有启动手机或原生网络写入                              |
| 安全           | [46 项反例](negative.mjs) · [内存事务](decision.mjs) · [记录](evidence/results.json)             | 伪审批、跨域、链接、旧版本、改选、一次答复后另一设备提交等均未新增命令。相同请求重放原凭据通过，撤权后重放被拒。模拟顺序竞争，未证明实际并发                          |

[亮色截图](evidence/screen/light.png) · [窄屏暗色](evidence/screen/dark.png) · [桌面截图](evidence/screen/electron.png) · [校验摘要](evidence/checksums.json)

## 接入判断

`@a2ui/web_core@0.19.1` 提供 MessageProcessor、basicCatalog 与 ActionMessageSchema，`@a2ui/react@0.17.3` 提供 A2uiSurface，二者为 Apache-2.0，使用本地目录，无托管服务依赖。[上游代码](https://github.com/a2ui-project/a2ui) · [协议入口](https://a2ui.org/) · [AG-UI 生成式界面约定](https://docs.ag-ui.com/concepts/generative-ui-specs)。锁内 Web Core 依赖 Zod 3，业务入口使用 Zod 4，跨包只传 JSON。不得把两个主版本的 schema 实例互传或强制覆盖主版本。身份和版本以[锁定清单](package.json)与安装包元数据为准。

首选 assistant-ui 0.16.0 的 external store 与按名数据块。官方 `@assistant-ui/react-ag-ui@0.1.21` 和 `@assistant-ui/generative-ui@0.0.20` 用作对照。Web 与桌面由 [client.jsx](client.jsx) 实际挂载 React 渲染器。移动端复用[同一份结构校验](profile.mjs)，不引用 Web SDK。示例主题只模拟语义色，[Astryx 与 StyleX 组合实验](../../02-technical-validation/astryx-stylex.md)另验，未在本窗口验证正式产品主题。

**尚待签收**　正式候选需通过 E16 和原 MVP。重点是授权快照与流序号、双设备同问题并发、撤权后旧读取、移动真机和实际构建。拒绝用例与原型快照都不能替代这些证据。未修改产品提示或工具描述，未跑正式提示对比评测。

## 混合版本的真实输入检查

运行 `node --import tsx docs/super-agent/07-experiments/a2ui/compat.mjs`。直接调用仓库中实际的 threadsRpc.threads.answer 输入 Schema。普通选择可通过，附加顶层目标会被丢弃。旧端拒绝互斥的 answer.surface 形状，新契约接受它并拒绝八个不合法组合。见[结果](evidence/compat.json)与[实施契约](../../05-contracts/api.md)。只执行输入解析，没有连接产品数据库。
