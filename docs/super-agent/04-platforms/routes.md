# 主助手三端路由清单

用户点开通知时应回到原私聊，读到当前有权查看的任务。关掉详情应能回到刚才的消息和草稿。下面按用户动作列出接入点。**现有**表示基线 `884741e8` 已有入口，**拟增**是本轮路由设计。[PoC-06](../07-experiments/layout/README.md) 只在回环地址的根页面切换视图，没有注册产品路由。

## 现有入口

Web 路径来自 [App](../../../apps/web/src/App.tsx#L551)。Electron 在应用窗口加载同一 Web 页面。表中的“同页”指窗口内导航。可从操作系统直接打开的地址另列在下节。Expo 的 `(settings)` 是文件分组，实际路径省略组名。

| 动作                       | Web                                                                                                                                                       | Electron                                   | Expo / React Native                                                                                                                                                                                           |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 在空间里找主助手           | `/app` 的[会话侧栏](../../../apps/web/src/pages/shell/sidebar/shell-sidebar.tsx)，列表内搜索                                                              | 同页，恢复窗口后按当前空间重读             | [首页](../../../apps/mobile/app/index.tsx) `/`，另有 [`/search`](../../../apps/mobile/app/search.tsx)                                                                                                         |
| 交代任务或跳到消息         | [私聊](../../../apps/web/src/pages/Shell.tsx) `/app/:botId`，可用 [`?m=:messageId`](../../../apps/web/src/pages/shell/chat/use-message-jump.ts#L196) 定位 | 同页，可由已校验的助手深链进入             | [`/thread`](../../../apps/mobile/app/thread.tsx#L56) 带 `botId`，按需解析 `spaceId`，沿用[通知定位](../../../apps/mobile/lib/notifications/notification-open.ts#L53)                                          |
| 浏览群聊                   | `/app/g/:groupId`                                                                                                                                         | 同页                                       | [`/group-thread`](../../../apps/mobile/app/group-thread.tsx)。本轮主助手的私有目标只在私聊发起                                                                                                                |
| 查看已有定时安排           | [右栏](../../../apps/web/src/pages/shell/right-panel-state.ts) 的 routines、routine，现有 `?routine=:routineId`                                           | 同页。关窗不等于停止安排                   | [`/routines`](../../../apps/mobile/app/routines.tsx#L29) 带 `botId`，[`/routine`](../../../apps/mobile/app/routine.tsx#L71) 编辑，[`/routine-runs`](../../../apps/mobile/app/routine-runs.tsx) 查看历史       |
| 查看产物                   | `/app/artifacts`、`/app/artifacts/:artifactId`，消息内的文件沿用原下载授权                                                                                | 同页。另存到磁盘须由用户选择位置           | [`/artifacts`](../../../apps/mobile/app/artifacts.tsx#L57) 可按 `botId` 筛选，[`/artifact`](../../../apps/mobile/app/artifact.tsx#L67) 取 `artifactId`。只有产物引用可进入该页                                |
| 打开助手电脑               | [Shell 的 ComputerPanel](../../../apps/web/src/pages/shell/computers/computer-panel.tsx)，独立于持久化的 panel 枚举                                       | 同页。宿主文件、键盘和剪贴板仍各自授权     | [`/computer`](../../../apps/mobile/app/computer.tsx#L86) 接受 `botId`。现有页含启动逻辑，任务快照不可直接跳转触发启动                                                                                         |
| 管理连接、技能和模型       | 私聊的 [`?integrations`、`?skills`、`?settings=models`](../../../apps/web/src/pages/shell/shell-overlay-url.ts#L55)                                       | 同页。外部授权走受控回调                   | [`/integrations`](../../../apps/mobile/app/%28settings%29/integrations.tsx)、[`/skills`](../../../apps/mobile/app/%28settings%29/skills.tsx)、[`/models`](../../../apps/mobile/app/%28settings%29/models.tsx) |
| 管理确认规则、记忆和保管库 | `?settings=confirmations`、`?settings=memory`、`?settings=vault`                                                                                          | 同页。规则设置不能替用户批准正在等待的动作 | [`/approvals`](../../../apps/mobile/app/%28settings%29/approvals.tsx)、[`/memory`](../../../apps/mobile/app/%28settings%29/memory.tsx)、[`/vault`](../../../apps/mobile/app/%28settings%29/vault.tsx)         |
| 切换外观                   | `?settings=general`，读 [AppearancePreference](../../../packages/ui-tokens/src/index.ts#L484)                                                             | 同页，跟随系统时读取宿主主题               | [`/general`](../../../apps/mobile/app/%28settings%29/general.tsx) 和[原生外观](../../../apps/mobile/lib/appearance/appearance.ts#L49)                                                                         |

## 拟增目标定位

[桌面深链任务书](../always-on/08-tasks/sync/TASK-0077.md#L57)给出本站 `/goals/:goalId` 样例。建议把它用作授权解析入口。当前 [parseDeepLink](../../../apps/desktop/src/main/windows/deep-link.ts#L42) 接受 `rakazo://app/:botId`，再由 [resolveDeepLinkTarget](../../../apps/desktop/src/main/windows/deep-link.ts#L121) 定位到当前服务器的 `/app/:botId`。它会保留查询和片段。现有解析器没有为目标建立白名单。

| 用户位置                       | Web 与 Electron 共用页面                                                   | Expo 原生入口                                              | 载入与退出规则                                                                                             |
| ------------------------------ | -------------------------------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 待我处理、需核对、进行中、最近 | 私聊侧栏增加目标分组，收起时正文扩宽                                       | 首页分组，窄屏推入私聊                                     | `goals.list` 分页。收到无正文信号后重读首屏，按目标去重                                                    |
| 消息里的目标                   | 本站解析入口成功后回 `/app/:botId`，按授权投影打开目标详情，保留原消息锚点 | `/thread` 后压入拟增的 `/goals/:goalId` 原生页             | `goals.get` 核对归属、当前修订和权限。路由只定位，不能形成写命令                                           |
| 进度、步骤和历史               | 详情中按需展开 `goals.history`，详情和电脑共用一个位置                     | 详情内短列表，长历史单独推入                               | 历史游标独立于消息游标。返回后保留原滚动位置。切换身份立即清理                                             |
| 答复、停止或调整范围           | 由当前任务打开展示冻结版本的对话框                                         | 原生 sheet 看影响，Alert 确认，取消保持未决                | 没有批准链接。答复走 `goals.answer`，停止走 `goals.command`，改范围走 `goals.revise`。过期先重读再征求确认 |
| 交付与查单                     | 从已授权的结果卡进入现有产物或受控附件入口                                 | 授权预览或系统分享。没有文件权限时只显示可见摘要           | 已读用 `goals.markRead`，回执未知时用 `goals.review`。缺回执不重发。关闭详情不更改交付状态                 |
| 电脑预览                       | 任务内只读模式。切换至电脑关闭详情正文，返回再恢复                         | 在目标页显示只读摘要和时间。策略或精度不允许时留在只读模式 | 单独授予查看和控制权。没有有效会话票时不创建连接。失权撤下画面，进入后台释放输入权                         |

## 返回和拒绝路径

1. 通知点击先核对服务器、当前登录代、空间及目标标识。只允许已登记定位字段。跨主机、额外命令参数、授权票或格式错误均忽略。禁止把查询串透传给写接口。保持已有登录流程，身份未确认时不闪现旧内容。
2. 已授权后再选择展示方式。宽屏在原消息边打开详情，中屏用抽屉，窄屏用全屏视图。先关闭最上层对话框，再回到其触发项。原生系统返回逐级退栈。详情重开必须回读，禁止恢复旧批准弹窗、下载地址或控制票。
3. 403 清空会话相关内容、对话框、草稿和预览。版本冲突撤下旧按钮，明确提示需要重新核对。断线时可保留允许离线阅读的摘要，禁用写入。重新聚焦、前台恢复或重连后补读，拒收旧登录代的迟到结果。

以上目标命令沿用 [Always-on 契约](../always-on/interfaces.md)。[组件分工](shared-components.md)区分实测、已有能力和设计约束。没有验证系统深链、推送唤醒、真机返回手势或正式路由变更。
