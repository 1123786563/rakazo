# 一句委托、两个真实子运行和三个独立会话

**本轮默认使用 Pi。** [新入口与实测](../pi-first/README.md)用 Pi 选择材料，Rakazo 分成两组。下列图像和七轮早期归档来自 Mastra 提案对照。原样重跑历史路线时给 launch.mjs 加 `--legacy-mastra`，旧的来源选择对照另加 `--sources`。只有旧路线需要 bridge 目录。

本试验适用于 PoC-07 与 PoC-08。从桌面发出一句话后，服务端创建两个独立的子任务。移动会话批准或拒绝合成客户备注，Web 打开报告。可核对[眼前的报告原件](evidence/report.md.txt)、[手机审批画面](evidence/approval.png)、[手机报告](evidence/report.png)、[Web 浅色](evidence/web-light.png)与[深色](evidence/web-dark.png)。文件按字节保存，后缀 .txt 防止格式化工具调整 Markdown 表格间距。

## 复查已经保存的记录

从仓库根运行下面两条只读命令。`audit.mjs` 保留旧五轮和八种反例的输出格式。它从模型原始提案重新分组，独立核对每个读取者的选择、失败重试、抽取、审批时序、计量和用户看见的行数。不同读取者之间允许交错。两份[中断记录](restart-check.mjs)也复用这条检查。

```sh
h=docs/super-agent/07-experiments/handoff
node "$h/audit.mjs"
node "$h/challenge.mjs"
```

[补验](../../02-technical-validation/super-agent.md#补验报告本身)包含一份 [iOS 原生探针记录](evidence/ios-native.json)和 18 个受控错误。记录只保留合成读写、相对时间、判定字段和摘要。移除设备标识、进程号与本机路径，以 `reportSha256` 代替重复正文。反例在内存中逐个构造，要求命中指定断言。历史网页结果与新增原生记录分别核对各自的报告版本。

需要重测进程生命周期时单独运行 `node "$h/offline.mjs"`。它会打开两次仅用于本实验的 Electron 主进程，退出后移除测试目录。

## 重新运行模型、产品 API 和界面

需要已安装当前工作区依赖的 Apple Silicon 开发机、可执行的 Chrome 或 Playwright Chromium、Electron 和已就绪的共享开发 PostgreSQL。入口[检查本机端口、容器和临时库](../postgres/shared.mjs)。不会启动、创建或重启数据库容器。以下命令在首次使用时只向忽略目录添加依赖。模型下载约 2.1 GiB，运行时仅在本机推理。Python 环境须有 mlx 0.32.5 和 mlx-lm 0.32.2。

```sh
set -eu
export PATH=/opt/homebrew/bin:$PATH
p=docs/super-agent/07-experiments
d=.tmp/sa-audit
mkdir -p "$d/bridge" "$d/ui/probe" "$d/ui/mobile" "$d/phase2"
if test "${LEGACY_COMPARISON:-0}" = 1 && ! test -d "$d/bridge/node_modules"; then
  cp "$p/bridge/package.json" "$p/bridge/package-lock.json" "$d/bridge/"
  npm ci --prefix "$d/bridge" --ignore-scripts --no-audit --no-fund
fi
for pair in "surfaces probe" "surfaces/native mobile"; do
  set -- $pair
  if ! test -d "$d/ui/$2/node_modules"; then
    cp "$p/$1/package.json" "$d/ui/$2/"
    npm install --prefix "$d/ui/$2" --ignore-scripts --no-audit --no-fund
  fi
done
weights="$d/open/Qwen3-4B-Instruct-2507-4bit"
test -d "$weights" || python3 "$p/product/fetch-weights.py" "$weights"
node "$p/postgres/shared.mjs" A node "$p/handoff/launch.mjs" --fault > "$d/phase2/pass.json"
node "$p/postgres/shared.mjs" A node "$p/handoff/launch.mjs" --deny > "$d/phase2/deny.json"
node "$p/handoff/audit.mjs" "$d/phase2/pass.json" "$d/phase2/deny.json"
```

默认批准。加 `--deny` 拒绝。加 `--fault` 让一次 C.json 读取失败。每次新建独立库、测试账户和应用，耗时受机器负载与首次加载影响。不要并发启动需要同一个截图目录的两轮。需要在 iOS 模拟器操作时再使用下列命令。

```sh
p=docs/super-agent/07-experiments
node "$p/postgres/shared.mjs" A node "$p/handoff/launch.mjs" --fault --ios-web
```

[设备入口](journey.mjs)在待审批时写出 `.tmp/sa-audit/phase2/ios/mobile-url`，只允许回环访问。只在当前测试模拟器的 Safari 打开这一临时链接。选「允许添加」，等到「报告已交付，已添加备注」后选「打开对比报告」。五分钟未批准或未打开报告都按失败处理。链接仅映射当次合成会话，结束即删除。不要把它存入文档、日志或提交。iOS 模拟器上第一次打开链接返回超时，设备提示可能已送达。单独打开 Safari 后看到的就是待批流程，未重复发送委托。

## 真实部分与试验边界

| 层                        | 实际运行                                                                                                                                               | 仍由试验控制                                                                                                                                                                              |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [启动与授权](boot.mjs)    | 真实迁移、createApp、三个不同登录会话、另一个账号、模型连接、上传、审批规则、Pi、PostgreSQL                                                            | 内存唤醒驱动，EvalSandboxProvider 和 EvalServices。没有真实 CRM 数据                                                                                                                      |
| [计划与读取](planner.mjs) | 旧组由 Mastra Core 1.91.0 驱动。当前默认由 Pi 调用两个独立常驻 MLX 进程。提供方输入含实际任务和当前分支的资料。推理返回来源选择、读取动作和字段        | 合成目标与预授权目录固定。模型只看到裁剪后的上下文。服务端限制两条并行路径、检查覆盖和计算天数。没有让模型任意执行                                                                        |
| [产品模型传输](start.mjs) | Pi 经实际回环 HTTP 和 SSE 请求，调用 run_subagent、read_file、write_file、attach_file，再发出一项审批请求                                              | startModelEmulator 翻译受限动作，识别固定实验角色。汇总条件、写入、附加、请求备注、阶段话术由代码指定。返回消息集合在适配器内存中，重启测试独立进行                                       |
| [跨端](gateway.mjs)       | Electron 进程、Chrome、RN 测试组件或 iOS Safari 分别访问局域回环 HTTP。重新授权读 threads.get、threads.answer 与实际文件路由。不同角色使用独立登录凭据 | 轻量代理为各端绑定一次性凭据，遇到关键动作才发空信号。复用 Hono 进程内请求。没有部署完整前端、移动原生包或操作系统推送。真实 notifications.subscribe 见[独立回归](../product/delivery.md) |
| [客户端](client.html)     | 桌面提交，Chrome 进度，桌面退出，审批后重载，打开端点下载的字节。手机在另一回合看到同一文件                                                            | 独立单页用于交互核验。React Native [组件试验](mobile.probe.js)用 Jest 触发 Alert 回调。原生对话框、触觉、读屏与真机手势另验                                                               |

[模型输入](team.prompt.ts) · [固定测试材料](../assistant/sources.json) · [权重修订与哈希](../product/weights.json) · [原始失败](evidence/initial-failure.txt) · [结构化复核](evidence/check.json)。

## 防止把替身结果当成产品能力

试验只允许当前合成任务。登录口令、URL 和证书不进入记录。API 创建的用户、Bot、Thread、Task、Run、Attempt、Message、Artifact 和授权结果来自一次性库。审计器用系统视角核对运行，实际客户端读取始终走登录身份。主进程重启会丢失试验中的合并集合。生产必须按计划版本和步骤结果回读，禁止把这段集合复制到常驻进程。

[离线测试](offline.mjs)和[桌面进程](device-main.cjs)另用精简的单文件授权演示。仅测试进程失联、授权轮换、版本变化和幂等结算。SQLite 只记录这一个测试步骤，对应的正式状态由 PostgreSQL 所有。没有授予本机用户目录权限，没有证明生产 Native Bridge 已完成。

## 扩展实验　首份结果落库后强制终止汇总进程

```sh
p=docs/super-agent/07-experiments
h="$p/handoff"
node "$h/restart-check.mjs"
node "$h/audit.mjs" "$h/evidence/kill-deny.json" "$h/evidence/kill-first.json"
node "$p/postgres/shared.mjs" A node "$h/launch.mjs" --crash-join --fault
node "$p/postgres/shared.mjs" A node "$h/launch.mjs" --crash-join --fault --deny
```

加 `--crash-join` 后，[分派入口](start.mjs)绕过默认内存集合。[独立子进程](collector.mjs)在同一一次性 PostgreSQL 的 handoff_lab 模式内保存对应的任务、图版和读者数据。试验模式用迁移身份建立，处理回传时只给应用角色所需的列权限。首条事务提交、释放连接、进程不回传响应而自行触发 SIGKILL。新进程重送第一条，同时验证同键异内容和过期版。第二位读者的同一份数据由两个独立进程同时提交。任务行锁和条件更新保护一次性汇合。正式结构以[四表方案](../../05-contracts/database.md)为准，不能将试验专用表加入产品。

[批准](evidence/kill-first.json)与[拒绝](evidence/kill-deny.json)各一轮。两轮均识别 duplicate、conflict、stale，第二份各出现一个 joined 和一个 duplicate。两条提交、单次合并、一次写文件、一次附加。审批接收效果分别是 1 和 0。[专用复核](restart-check.mjs)拒绝六类破坏，另以[通用复核](audit.mjs)检查三端和报告的原始字节。[故障记录](evidence/restart.json)和[原始计时](evidence/restart-journey.json)与原五轮分开。

本试验固定一个任务和一个图版，调用桥保留传输与读者上下文。只杀掉负责落库与合并的独立进程。计时器强制终止不会被算作通过，重放必须读到已提交的第一条。尚缺第二条提交到实际发起附件写入之间崩溃的同链验证，产品必须在该事务保存下一步及后备作业。

## 新增的整进程故障点

[四轮应用进程重启](api-restart.md)在原流程进入待审批状态后终止 createApp 所在进程。新进程重新打开同一数据库和工作区，分别完成批准和拒绝。旧设备登录从测试控制器传回，未传递任务、审批或附件标识。原交互轮次和此次无界面故障注入分开统计。

[主运行和两个子运行同时取消](interrupt.md)在两套临时库分别重做。运行历史保留一条 pending 消息。Web 和移动共用的选择器在取消后都不再将它列为可答，实际提交旧答案返回 409。另一账号用相同 clientNonce 继续完成并下载自己的文件。

[分组补验](partition/README.md)分清“最多两组”和“必须两组”，并比较只返回文件列表。提供正反两批 72 份推理记录和新库中的批准、拒绝、原路径回归。该批与首轮七次各自统计。
