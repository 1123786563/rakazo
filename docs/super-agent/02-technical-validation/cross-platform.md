# PoC-07　桌面退出后，谁接手同一份任务

**结论**　跨会话审批和取件可行。三端共用服务端任务与文件授权。依赖本地目录时应等待该设备恢复。移动 Safari 和 React Native 组件已经分开验证，原生真机仍待签收。

[搭建与命令](../07-experiments/handoff/README.md) · [真实应用启动](../07-experiments/handoff/boot.mjs) · [客户端驱动](../07-experiments/handoff/journey.mjs) · [代理与信号](../07-experiments/handoff/gateway.mjs) · [离线进程](../07-experiments/handoff/device-main.cjs) · [模型任务](super-agent.md)

## 输入、判据与复跑

在临时数据库里为同一个合成用户创建三个独立登录会话，再创建隔离用户。使用三份不含私人信息的[输入](../07-experiments/assistant/sources.json)。桌面提交两次相同请求，Web 必须看到同一任务。桌面进程在任务运行中退出。移动会话决定是否为演练客户加备注。Web 仍须能打开唯一报告。跨用户审批、旧效果号、重复确认、带正确缓存标识的越权下载，任意一个成功即失败。离线对照另用临时文件与真实 Electron 进程。

```sh
h=docs/super-agent/07-experiments/handoff
node "$h/audit.mjs"
node "$h/offline.mjs"
# 首次准备步骤见搭建说明。以下命令会新建和删除一次性库
node docs/super-agent/07-experiments/postgres/shared.mjs A node "$h/launch.mjs" --fault --deny
```

## 同一任务的一次实测

取自 [iPhone 17e 模拟器 Safari 记录](../07-experiments/handoff/evidence/ios.json)。以试验起点计时。Electron 45.7.0、Chrome 159.0.8154.113、iOS 27.2。移动会话从独立入口读服务端，未导入桌面缓存。

| 经过时间           | 用户操作和服务端结果                                                  | 可复查证据                                                                                                               |
| ------------------ | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| 0.650 秒           | 桌面发出的委托进入首个 Run。重复提交复用该 Run                        | [桌面画面](../07-experiments/handoff/evidence/desktop.png)                                                               |
| 6.060 秒           | Web 加入，重读同一会话                                                | [Web 进度与结果](../07-experiments/handoff/evidence/web-light.png)                                                       |
| 6.417 秒           | Electron 进程退出，服务器仍有活动运行                                 | 记录中 desktopExitMs 和 activeAtExit                                                                                     |
| 9.005 至 25.901 秒 | 两个子运行读取三份材料，交叠 11.748 秒，只有 C 补读一次               | 记录中 runs 和 reads                                                                                                     |
| 移动确认前         | 同一用户在手机查看进度，接收端效果数为零。跨账户请求 404，旧效果 409  | [审批画面](../07-experiments/handoff/evidence/approval.png)                                                              |
| 等待 112.506 秒    | 操作者按允许，原 Run 从 waiting_input 恢复，旧决定重放 409            | 记录中 pendingAt、approvedAt、replay                                                                                     |
| 160.343 秒以内     | Web 和手机读取同一 artifactId，395 字节，二者摘要相同，接收端生效一次 | [手机取件](../07-experiments/handoff/evidence/report.png) · [报告原件](../07-experiments/handoff/evidence/report.md.txt) |

其余四轮用 Expo 58.1.2、React Native 0.88.2 的[测试组件](../07-experiments/handoff/mobile.probe.js)触发 Alert 回调，共两轮允许、两轮拒绝。拒绝只影响备注。取件端每轮均为本人 200、本人缓存 304、其他用户 404、匿名 401。[五轮及八项反例](../07-experiments/handoff/evidence/check.json)复核通过。设备首次打开链接提示超时，重新进入 Safari 已能看到原任务，未再次提交。原生安装曾两次报告 `Artifact transfer finalize timed out`，没有可用 Android 模拟设备。原生包冷启动、推送跳转和真实弱网均保留为缺口。

## 桌面本地资源的对照

[两次进程启动和条件提交](../07-experiments/handoff/offline.mjs)得到[相同结果](../07-experiments/handoff/evidence/offline.json)。桌面退出后本地端点返回 ECONNREFUSED，步骤进入 waiting_resource。重启后旧授权 403，用户重授后若文件版本变化返回 412，转 waiting_input。确认新版后读取 200。重复结算两次影响行数为 1、0。产品应只暂停需要该目录的步骤，禁止把目录路径交给远端沙箱，禁止隐式改用另一设备。无本地依赖的步骤继续运行。

这一对照使用 SQLite 保存单个试验步骤。正式状态仍由 PostgreSQL 持有。三端实验用回环代理隔离登录身份和发出空信号。独立的[正式订阅试验](../07-experiments/product/delivery.md)才走 notifications.subscribe。完整产品必须在同一真实会话打通原生安装、窄主题信号、前后台重新授权、过期审批拒绝及下载，再由负责人签收。
