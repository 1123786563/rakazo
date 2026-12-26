# 依赖身份、锁定版本和本轮复核

首版使用仓库内的 Pi 和 Rakazo。表中包含候选库和独立实验的实装版本。产品依赖边界见 [ADR-021](../08-decisions/ADR-021.md)，企业 SDK 不随首版安装。

候选身份与 API 在 [初次核对明细](../04-integrations/versions.md)。[再次查询的登记记录](../07-experiments/patch/registry.json) 覆盖 19 项。时间为 2026-12-24 18:53 UTC，即上海 2026-12-25 02:53。[六个新包的版本、许可和完整性](../07-experiments/patch/packages.json) 取自 npm。发布日期只能说明当时维护情况，不能代替兼容性和产品支持承诺。

| 组件                   | 实际使用和维护依据                                                                                                                                                                      | 许可、自托管与选择                                                                          |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Rakazo                 | [工程清单](../01-research/rakazo-architecture.md) 冻结 884741e882。基线 PostgreSQL 18.7、Prisma 7.10.1、pg 8.23.1                                                                       | 按 [仓库许可](../../../LICENSE)。兼容现有 [自托管](../../self-host.md)，不要求托管厂商      |
| Mastra（企业兼容实验） | 精确为 `@mastra/core@1.91.0`。Agent、createTool、createStep、createWorkflow、suspend 和 resume 见 [应用试验](../04-integrations/mastra.md)。不能把 CLI 的版本当 core                    | core 为 Apache-2.0，企业与第三方单核。首版不安装。仅独立企业兼容实验使用                    |
| assistant-ui           | `@assistant-ui/react@0.16.0`，已测 0.15.46。`@assistant-ui/react-ag-ui@0.1.21` 与 0.1.20 对照，依赖 [实装记录](../07-experiments/transport/results.json)                                | MIT，DOM 页面自托管。useExternalStoreRuntime 用于已授权消息。原生端不引入 DOM               |
| AG-UI                  | `@ag-ui/core`、`@ag-ui/client`、`@ag-ui/encoder` 的基线 1.0.7，注册表 1.0.8 补丁另测。EventSchema、EventEncoder 和 HttpAgent                                                            | MIT，可本机运行。版本配套固定。展示协议不承担持久恢复                                       |
| Computer Use           | [TencentCloud/CubeSandbox](https://github.com/TencentCloud/CubeSandbox)，`@cubesandbox/sdk@0.9.1`，SDK 提交 0313a2b9、服务标签 b8cf6d32。`Sandbox.create`、connect、pause、kill 和 list | Apache-2.0，镜像内组件另核。在 Linux 支持的隔离节点自托管，真实生产控制待签收               |
| Open Connector         | [oomol-lab/open-connector](https://github.com/oomol-lab/open-connector) 运行时主分支 547ce63b，发布版 v1.13.0 的源码另测。`@oomol-lab/connector@1.3.0` 的 `OpenConnector` 客户端        | 服务端为带附加条件的 Apache 2.0，SDK 为 MIT。自托管须满足运行时条款。真实供应商须单独授权   |
| Astryx Design          | Meta Astryx Design 的 `@astryxdesign/core`、`@astryxdesign/theme-neutral`、`@astryxdesign/cli`。0.7.33 构建与组件测试，0.7.34 补丁对照，登记标签 0.7.35                                 | MIT，Web 构建本地。限定页面作用域。原生端只共享语义映射                                     |
| StyleX                 | `@stylexjs/stylex`、`@stylexjs/unplugin` 0.19.2，构建期插件，独立 Vite 对照                                                                                                             | MIT，静态资产自托管。缺编译器的运行时负例会失败                                             |
| Web 和桌面             | React 19.3.1，Vite 8.4.4，Electron 45.7.0。标签分别为 19.3.1、8.4.6、45.8.2                                                                                                             | MIT，按当前项目锁构建。Electron 复用 Web，在 preload 限制本机能力，不因补丁更新而更换主工程 |
| Mobile                 | Expo 58.1.2，expo-router 58.0.35，React Native 0.88.2。登记标签 58.1.5、58.1.2、0.89.1                                                                                                  | MIT，保留 Expo 已验证的组合，可本地构建。原生通知、签名与分发仍依赖系统平台                 |

[完整依赖与工作区](../01-research/evidence/workspace.tsv) · [SDK 补丁对照](../07-experiments/patch/README.md) · [三端正式接入边界](../04-platforms/shared-components.md)。本轮没有修改根依赖、生产锁文件或供应商配置。

## 第一阶段追加 A2UI

[锁定版本和来源](../07-experiments/a2ui/package-lock.json)及[可执行验证](../07-experiments/a2ui/README.md)。2026 年 12 月 25 日核对 [a2ui-project/a2ui](https://github.com/a2ui-project/a2ui)。@a2ui/web_core 0.19.1 与 @a2ui/react 0.17.3 均为 Apache-2.0，安装包带 LICENSE 和 CHANGELOG。核对期有发布维护，发行节奏与协议版本独立，不推断长期兼容保证。首版使用 A2UI 1.0 载荷和本地目录。Web Core 解析层的 Zod 3 与根 Zod 4 通过 JSON 隔离，不依赖托管账号。Expo 只复用契约和原生映射。
