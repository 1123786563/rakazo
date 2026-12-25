# Electron 宿主

复用 Web 路由、组件、消息投影、认证 API 和样式构建。现有[主进程](../../../apps/desktop/src/main)、[preload](../../../apps/desktop/src/preload/preload.cjs)和[本地栈](../../../apps/desktop/src/main/this-computer/native-stack.ts)负责操作系统边界。应用程序窗口关闭不触发 goals.command(stop)。连接远端时服务继续，本机服务随系统休眠或退出时不能承诺离线继续。下次启动重新鉴权、读取进度和核对租约。

## 最小桥契约

```ts
interface AssistantBridge {
  chooseFiles(): Promise<Array<{ handle: string; name: string; bytes: number }>>;
  saveArtifact(input: { artifactId: string; version: string }): Promise<"saved" | "cancelled">;
  focusGoal(input: { goalId: string }): Promise<void>;
  requestNotifications(): Promise<"granted" | "denied">;
}
```

桥是提案，只扩展现有原生能力缺项。renderer 只能提交窄请求，主进程校验 sender frame、允许的来源、schema、用户手势和当前账号。文件选择结果为短期句柄。原生保存对话框确认覆盖，规范化路径、权限和符号链接，流式写临时文件后验摘要再原子替换。取消、拒绝和断网不产生成功回执。系统通知只携带路由引用。深链重新授权，不能直接批准。

启用 contextIsolation、进程 sandbox 和 CSP，禁 nodeIntegration、任意 IPC、shell、raw path、长期密钥及外部窗口随意导航。本机能力必须单独授权。远端 ComputerTicket 不是本地文件权限，用户接管远端浏览器也不能自动授予操控本机的能力。系统权限缺失时退回 Web 文件和站内提醒。[已运行原型](../07-experiments/EXP-10.md)是独立 Electron 窗口，真实签名、升级及系统权限仍需发布验证。
