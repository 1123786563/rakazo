# Web

`apps/web/src/App.tsx` 表达路由和页面意图。Super Agent 页面由 assistant-ui 负责对话呈现，由 AG-UI hook 接收事件，由共享 projection reader 获取事实。页面不直接访问数据库、模型、连接器或沙箱。

Mira 风格布局使用侧栏、主聊天区和可收起详情区。窄屏时详情区进入 drawer。高级能力只在相关 Goal 出现，控件都带可读标签。


## Mira-derived web layout

Web 首屏采用三栏弹性布局。左侧是可收起导航与会话/工作区列表，中间是 assistant-ui 对话流，右侧是按 Goal 打开的详情、收件箱或全景面板。宽度不足时右侧进入 drawer，导航保持可返回。

- 对话流渲染 `RunProjection`，展示运行状态、计划步骤、命令 proposal、审批卡、receipt、失败原因和 retry/resume/cancel 操作。
- 右侧详情不持有事实。它通过 projection reader 读取事项、目标、工作区、自动化、连接器和全景数据。
- 连接器目录使用服务端 descriptor 渲染分类、连接/安装/启用状态，客户端不写供应商名称判断。
- assistant-ui 的 thread/message id 映射到 Rakazo 的 `conversationId`、`runId` 和 `eventCursor`，AG-UI SSE 只传递增量，重连后按 cursor 重读 projection。
