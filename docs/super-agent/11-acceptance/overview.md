# 联合验收

每条旅程必须同时记录用户可见结果、数据库投影、审批状态、接收端副作用计数和故障注入结果。日志数量不能替代接收端效果计数。

- [`coordination.md`](coordination.md)　单一协调助手安排研究、澄清、审批和交付
- [`recovery.md`](recovery.md)　崩溃、重启、接管和 uncertain
- [`sync.md`](sync.md)　三端无内容 signal 和 projection 收敛
- [`web-electron.md`](web-electron.md)　Web 与 Electron 主要路径
- [`mobile.md`](mobile.md)　Expo 原生交互和降级
- [`integrations.md`](integrations.md)　CubeSandbox 与 Open Connector 真实环境证据


## Mira-derived acceptance additions

- 新会话选择失效目录时显示重试，并可改选文件夹、Git 克隆、分支和 worktree，发送前不能执行电脑或文件动作。
- 只读运行发送后立即显示 running，停止后显示 cancelled 或 stopped 以及保留的统计和 retry/resume 入口。
- 命令 proposal 和执行结果分开验证，客户端必须能看到 proposal、审批状态、执行状态和 receipt。
- 协调助手、成员助手、事项、目标、自动化、连接器目录和全景页面都从同一套 projection 读取，跨页面状态一致。
- 自动化详情必须能回读 cron、工作区、结果投递、运行历史和失败记录。停机错过触发是否补跑要有明确策略和测试结果。
- 连接器目录必须区分 installed、connected、enabled 和 approval-required，不能把“连接”按钮当成授权已完成。
