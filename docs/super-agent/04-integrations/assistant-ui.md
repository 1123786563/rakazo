# assistant-ui 消息渲染

首版在 Rakazo 的 Web、Electron 和 Expo 保留现有消息视图。assistant-ui 是 Web 或 Electron 需要替代部分聊天呈现时的候选。它可以读取同一份 Rakazo 会话投影，复用现有消息卡片和操作命令。Expo 渲染同一 DTO 对应的原生控件。

2026 年 12 月 24 日验证 `@assistant-ui/react@0.15.46`。发布包为 MIT，支持 React 18 或 19。实验用 React 19.2.0，接入 `AssistantRuntimeProvider`、`useExternalStoreRuntime` 和消息 primitives。适配用 `convertMessage` 归一化由 Rakazo 投影得到的消息。直接把简化消息当作完整 `ThreadMessage` 会因缺少运行时元数据而失败。 [发布包](https://www.npmjs.com/package/@assistant-ui/react/v/0.15.46) · [External Store Runtime](https://www.assistant-ui.com/docs/runtimes/custom/external-store) · [源码仓库](https://github.com/assistant-ui/assistant-ui/tree/main/packages/react)

实验在 jsdom 中挂载两个独立的 React DOM 根。两台模拟设备先显示“等待批准”。写入版本 2 后设备 A 收到只含主题的变更信号，重新读取并渲染工具回执。设备 B 漏掉该信号，重连后通过授权读取恢复为同一视图。重复信号后页面仍只有一张工具卡。撤销设备 B 权限后，下一次读取收到 403 并清掉已显示内容。 [实验和原始输出](../07-experiments/bridge/README.md)

保留 Rakazo 的稳定消息 ID、附件、引用、批准状态和可见性规则。前端把发送和批准提交现有命令，由服务端鉴权后更新状态。失去授权时清除对应查询缓存及呈现。真实浏览器、Electron、Expo 的交互和无障碍需要在产品接入时验证。实验只覆盖浏览器 DOM 运行时的文本和工具卡，并用内存实现模拟授权读取。 [Web 消息视图](../../../apps/web/src/pages/shell/chat/message-view.tsx) · [现有卡片](../../../apps/web/src/pages/shell/chat/message-cards.tsx) · [移动端会话同步](../../../apps/mobile/lib/thread/thread-sync.ts)
