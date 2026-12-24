# Electron

Electron 复用 Web bundle。宿主负责窗口、深链、本机栈启动和受控附件打开。`apps/desktop/src/main/this-computer/native-stack.ts` 继续管理本地服务生命周期，Super Agent 不能通过 renderer 获得任意 shell 通道或长期 token。


## Mira-derived Electron behavior

Electron 复用 Web 的三栏布局，保留工作区、文件、Git、记忆和本机应用入口。创建会话时可选择本地目录、检出分支和 worktree。宿主只提供经过授权的本机能力，不能把 renderer 的普通聊天输入升级为任意 shell 权限。

- 本机运行上下文由主进程创建并返回受限 `sandboxRef`，renderer 只看到稳定引用和能力标签。
- 停止、关闭窗口和重启都先向服务端写入 cancel 或 checkpoint，再恢复 projection。窗口消失不等于 Run 已完成。
- 自动化详情显示 schedule、运行记录、结果投递和工作区，但创建、暂停、恢复和立即运行都必须经过后端授权和幂等检查。
