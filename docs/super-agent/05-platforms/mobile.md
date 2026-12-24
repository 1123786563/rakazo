# Mobile

Expo 使用 `apps/mobile/app/_layout.tsx` 和原生 screen。导航、header item、Button、Menu、Alert、Picker、Switch、键盘和权限采用原生控件。移动端收到无内容 signal 后在前台和重连时重新授权读取 projection。无法显示桌面高级内容时提供安全降级和明确状态。


## Mira-derived mobile behavior

移动端保持协调助手为唯一任务入口，使用原生导航、header action、sheet、alert、picker、switch 和菜单。会话详情使用分层页面，桌面端的全景和文件面板在移动端降级为可筛选列表。

- 收件箱、待审批、运行中、失败和已完成使用原生标签或分段控件。
- 运行操作使用明确的暂停、继续、停止和重试按钮。停止前展示在途外部动作数量和 uncertain 风险。
- AG-UI 事件只更新本地投影缓存。前台、重连和收到无内容 signal 后重新授权读取，客户端不轮询。
- 远程电脑接管必须展示当前控制者、sandboxRef、过期时间和交接状态。没有可用桌面或沙箱时降级为计划和日志查看。
