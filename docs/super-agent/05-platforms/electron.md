# Electron

Electron 复用 Web bundle。宿主负责窗口、深链、本机栈启动和受控附件打开。`apps/desktop/src/main/this-computer/native-stack.ts` 继续管理本地服务生命周期，Super Agent 不能通过 renderer 获得任意 shell 通道或长期 token。
