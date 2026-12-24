# Web

`apps/web/src/App.tsx` 表达路由和页面意图。Super Agent 页面由 assistant-ui 负责对话呈现，由 AG-UI hook 接收事件，由共享 projection reader 获取事实。页面不直接访问数据库、模型、连接器或沙箱。

Mira 风格布局使用侧栏、主聊天区和可收起详情区。窄屏时详情区进入 drawer。高级能力只在相关 Goal 出现，控件都带可读标签。
