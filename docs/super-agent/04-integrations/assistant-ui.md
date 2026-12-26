# assistant-ui 读取主助手的授权视图

**第一阶段增补**　卡片路径遵循 [ADR-022](../08-decisions/ADR-022.md) 与 [PoC-09](../07-experiments/a2ui/README.md)。普通文字和工具流保留原有守卫。受控活动先按消息身份匹配，禁止直接依赖相邻顺序。

主助手只保留一个对话入口。用户可以在会话里看进度、核对待批准的具体版本，再到另一端继续。建议 Web 与 Electron 在这一页按需加载 assistant-ui，沿用现有消息卡片和服务端命令。Expo 共用投影和动作，保留原生交互。

## 版本与实测范围

2026 年 12 月 24 日在 Rakazo `16b0fdafb452cc99d1d1a88a6212f21c837873c0` 实测 [`@assistant-ui/react@0.15.46`](https://registry.npmjs.org/@assistant-ui/react/0.15.46) 和 [`0.16.0`](https://registry.npmjs.org/@assistant-ui/react/0.16.0)。查询时 npm 最新标签为 0.16.0。两版采用 MIT，React 与 React DOM 同级约束均为 `^18 || ^19`。[发布包记录](../07-experiments/bridge/registry-checked.json) · [外部状态接口](https://www.assistant-ui.com/docs/runtimes/custom/external-store) · [源码](https://github.com/assistant-ui/assistant-ui/tree/main/packages/react)

[实验](../07-experiments/EXP-07.md)用 0.15.46 作为基线，以 npm 别名加载 0.16.0。两版共用 `@assistant-ui/core@0.3.46`。先用 React 19.2.0 运行，再以 [Web 锁定的 React 19.3.1](../../../apps/web/package.json#L46) 复跑，结果相同。采用哪个版本仍需核对正式页面的打包与可访问性，生产只需安装一版。此路径使用外部状态，不需托管会话。

## 接入与类型映射

服务端输出 [GoalView 与 Wait](../always-on/interfaces.md#客户端可见投影) 的可见子集、会话消息及其修订。客户端按服务器、登录实例、空间和目标隔离缓存。长整型修订用十进制字符串传输，比较时保留整数精度。先核对身份，再比较版本。版本与事件游标分别管理。

| 来源与约束                    | assistant-ui 接点                                                                                                   | 交互与回写                                                                                                          |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| 已授权消息列表                | `useExternalStoreRuntime({messages, convertMessage, isRunning, onNew})`，用 `AssistantRuntimeProvider` 包裹当前线程 | 传入新快照。简化消息由 `convertMessage` 生成 `ThreadMessageLike`，保留稳定 `id` 和 `role`                           |
| 可见文本及临时增量            | `ThreadPrimitive.Messages`、`MessagePrimitive.Root`、`MessagePrimitive.Parts` 和 `{type:"text",text}`               | 按消息号替换当前版本。重连不把旧缓存再次追加到正文                                                                  |
| 工具和可见结果                | `{type:"tool-call",toolCallId,toolName,args,result}` 接 `tools.Fallback` 或专用卡片                                 | [按调用号关联](../07-experiments/bridge/assistant-ui.mjs#L12)。卡片只显示业务名称和可验证结果。缺回执时禁止显示成功 |
| 待答 `Wait.kind = "approval"` | 待答卡引用消息、动作、预览和审批版本                                                                                | 只发送命令号、目标、运行、待答引用、版本、预览摘要和决定。服务端校验权限、时限、预算和冻结版本                      |
| 任务运行或停止                | `isRunning` 与 `onCancel`                                                                                           | 每次停止指向明确的 Run 或目标。收到授权状态后再更新终态，等待查单的效果保持可见                                     |
| 新输入、补充说明或重试        | `onNew` 或现有业务命令                                                                                              | 发送意图并携带命令号。相同命令重传取原收据，拒绝旧版本的新决定。禁止由渲染回调直接启动第二个模型                    |
| 附件、产物与引用              | 沿用现有卡片和受控打开入口                                                                                          | 只显示已授权标题。打开时复验可见性，不把永久下载地址写入流或本地缓存                                                |

只有表中的消息、工具、等待、点击和取消后呈现完成了隔离实验。真实发送、`onCancel` 绑定、附件和业务授权还需开发。工具显示参数来自 [AG-UI 的公开投影](ag-ui.md)，最终操作依据仍是授权读取。

## 多端读取与故障处理

- **Web 与 Electron** 在[消息视图](../../../apps/web/src/pages/shell/chat/message-view.tsx)和[现有卡片](../../../apps/web/src/pages/shell/chat/message-cards.tsx)旁接入受控线程，共用[会话刷新](../../../apps/web/src/pages/shell/chat/use-thread-sync.ts#L298)。只在单个组件树挂一个当前线程运行时。更换登录实例时卸载旧树，取消在途读取，清除该范围缓存。不能把关窗当成取消服务端任务。
- **Expo** 沿用[原生会话同步](../../../apps/mobile/lib/thread/thread-sync.ts#L40)。前台、重连或点击通知后先重新授权读取。审批使用原生控件。能力不足时仍可看安全摘要，需其他设备接管的动作不在本机执行。
- **恢复** 复用 Always-on [修订选择](../always-on/08-tasks/sync/TASK-0005.md)和[触发合并](../always-on/08-tasks/sync/TASK-0038.md)的计划。提交后无内容信号只触发一次有界读取。不轮询。409 重新获取待答状态，403 先清空再丢弃旧登录代的回包，网络失败保留允许离线展示的部分并禁用高风险操作。

## 证据与缺口

[设备原始记录](../07-experiments/bridge/exp-03-07.json)中，B 真实点击后 A 的旧操作得到模拟 409。B 漏信号后在重连读取时采纳 `9007199254740993`，只显示一份回执。403 后清空，先前发出的读取被丢弃。两个并行分支同名调用仍显示各自结果。

实际执行了 React DOM 和 assistant-ui。设备是 jsdom 根，命令、权限、通知和持久层为内存替身。原型的按钮只验证事件与状态，没有引入产品文案或视觉规范变更。真实浏览器、Electron 生命周期、Expo 操作、屏幕阅读器、掉线缓存及多实例同时审批仍待验证。
