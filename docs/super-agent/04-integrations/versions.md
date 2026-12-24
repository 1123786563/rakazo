# 候选技术身份与适用范围

核对日为 2026 年 12 月 24 日。以本机锁文件、实际安装包及实验结果为准。[npm 原始记录](../07-experiments/versions.json)含仓库、版本、发布时刻、最新标签、完整性、peer 与废弃状态。[可复查脚本](../07-experiments/versions.mjs)按精确版本读取 npm。下表中的维护信号是查询时快照，不代表长期支持。发布前重新验证完整性、授权与安全公告。版本变更须重跑对应对照。

| 项目与包 | 实测或基线 / 当日最新 | 许可、运行位置及实际 API | 维护与兼容结论 |
|---|---|---|---|
| Rakazo | 16b0fdafb4 及后续无产品差异的基线 | [仓库许可](../../../LICENSE)，[自托管](../../self-host.md)，threads.send、RunExecutor、通知 | 本地检出和活跃工作分支为依据，先复用 |
| [assistant-ui](assistant-ui.md) | `@assistant-ui/react` 0.15.46、0.16.0 / 0.16.0 | MIT，Web 自托管，useExternalStoreRuntime | 两版渲染均实测。建议使用已测 0.16.0 单版本，正式打包及旧卡片回归后启用 |
| [Mastra](mastra.md) | `@mastra/core` 1.91.0 / 1.91.0 | Apache-2.0，ee 与第三方另核。Agent、createTool、createWorkflow、suspend、resume 可本地运行 | `mastra` CLI 版本独立。只允许生成候选，重试不能转移写权 |
| [AG-UI](ag-ui.md) | `@ag-ui/core`、client、encoder 均 1.0.7 | MIT，本地 EventSchema、EventEncoder、HttpAgent | 依赖允许 Zod 3.25.18+ 或 4。流不是持久存储 |
| [TencentCloud/CubeSandbox](cubesandbox.md) | `@cubesandbox/sdk` 0.9.1 / 0.9.1，服务端同号标签不同提交 | Apache-2.0 及单列组件。Linux 节点可自托管，真实接口详见 EXP-08 | 发布活跃。客体文件和旧 PTY 有阻塞项，不能默认开启 |
| [oomol-lab/open-connector](open-connector.md) | 运行时源码 547ce63b / v1.13.0，SDK `@oomol-lab/connector` 1.3.0 | 运行时自定义商业限制，SDK MIT。自托管独立服务，OpenConnector | 运行时和 SDK 分开核对。网关去重期限不足以承担永久效果防重 |
| [Meta Astryx Design](astryx-stylex.md) | `@astryxdesign/core`、cli、theme-neutral 0.7.33 / 0.7.34 | MIT，Web 组件和 CLI 本地构建 | 验证基线不自动上浮。原生环境 direct mount 失败 |
| [StyleX](astryx-stylex.md) | `@stylexjs/stylex`、unplugin 0.19.2 / 0.19.2 | MIT，本地构建期编译 | 隔离 Vite 8.4.6 和[锁定版 8.4.4](../07-experiments/fusion/README.md) 均成功，仍需产品整站构建 |
| Web | React 与 react-dom 19.3.1，Vite 8.4.4 / 8.4.6 | MIT，Vite build 与 ReactDOM，站点可自托管 | 以工作区锁为准。React 19.2 与 19.3 联调结果一致 |
| [Electron](../05-platforms/electron.md) | 45.7.0 / 45.8.2 | MIT，BrowserWindow 与受限 preload，本地应用 | 已运行隔离窗口。正式升级、签名与系统权限未验 |
| [Expo 与 React Native](../05-platforms/mobile.md) | expo 58.1.2 / 58.1.5，expo-router 58.0.35 / 58.1.2，RN 0.88.2 / 0.89.1 | MIT，原生应用可本地构建，系统推送依赖平台。Expo 原生路由和 Alert | 按 Expo 兼容组合锁定。Hermes 两平台导出与组件回调可用，暂不能据此认证真机 |

完整 API 和版本出处见每行专题。可自托管指本模块可在自己的环境中构建或运行。上游 OAuth、应用分发、商业模型和系统推送仍有各自账号、网络与服务条件。Mira 是本机交互样本，未复制其代码、品牌或资源，未核实其内部服务端授权。
