# 试点凭据怎样交给技术负责人

四人试点先核对 [TASK-3025](../09-tasks/D02/TASK-3025.md) 的真实重启记录，再分别复核 [TASK-3014](../09-tasks/D04/TASK-3014.md) 的批准回执和 [TASK-3015](../09-tasks/D05/TASK-3015.md) 的拒绝回执。最后由 [TASK-3016](../09-tasks/D03/TASK-3016.md) 确认两条记录属于同一候选构建。现有的[七轮同机交互](../07-experiments/handoff/README.md)和[四轮 API 重启](../07-experiments/handoff/api-restart.md)只提供实验依据。当前没有两台实体设备的签收记录。

[校验器](pilot.mjs)是签收前的辅助工具。使用标准 Ed25519 验签演示如何从独立渠道给出签名者公钥。该封装可替换为团队已有的可信发布系统。不能靠填写 physical、判断两个字符串不同或持有自建签名来证明设备真实。TL 必须见证构建来源、设备实物、登录切换、事件发生顺序和销毁结果，在发布系统另行作出决定。

## 操作顺序

1. 选择不可变候选，锁定同一组桌面与移动制品、服务器和 [三份材料](../07-experiments/assistant/sources.json)。每种决定使用全新委托和批准效果号。只在合成环境执行。
2. 人工观察桌面发起、两组各自调用工具、桌面退出、另一台实体设备重连、首份子结果入库后汇合进程中断、恢复、审批或拒绝、他人账户无法读取、本人取件和资源清理。逐条比对真实服务端、接收方和文件记录。
3. 从受信测试系统导出使用不透明摘要的 allow.json 和 deny.json。回执 schema 为 2，字段见 [receipt](pilot.mjs)。两份都需记录 runtime 的 planner 和 executor 为 pi、orchestrator 为 rakazo、enterpriseSdkInstalled 为 false、enterpriseSdkLoads 为 0。TL 核对干净的生产依赖树、构建清单和运行时模块记录。独立对照实验不进入候选制品。candidate 是整组版本摘要，desktop.build 和 peer.build 分别对应平台二进制。两个分支的 start 和 end 以同一服务器的单调事件时间表示。station、session、user、goal、action 等仅为本次作用域的非敏感摘要。不要输入账号、真实用户材料、令牌或裸设备标识。
4. 只对该固定用例保存两个下载原件 allow.md、deny.md。与[预期报告](../07-experiments/handoff/evidence/report.md.txt)逐字节比较。manifest.json 取 schema 为 1、candidate 为预期版本、allow 与 deny 为对应 JSON 原始字节的 SHA-256 十六进制摘要。由可信系统使用其既定密钥对 manifest 原始字节签名，manifest.sig 为二进制签名。材料在仓库外保留。
5. 从独立渠道取得受信公钥和候选摘要。运行下面的复核命令。缺证退出 2，内容、版本、签名或权限不符退出 3。退出 0 的 CONSISTENT 只说明可交人工复核。生产状态始终为 NOT_VERIFIED。

```sh
p=docs/super-agent/10-acceptance
node "$p/pilot.mjs" --self-test
node "$p/pilot.mjs"
# 以下变量均指向测试系统提供的独立输入，只有具备候选凭据时运行
node "$p/pilot.mjs" "$RECEIPT_DIR" "$WITNESS_PUBLIC_KEY" "$CANDIDATE_SHA256"
```

## 已执行的对照

[自测结果](pilot-result.json)使用进程内的临时密钥，仅构造一对合成回执。35 个反例包括旧版回执、错误运行时、企业 SDK 混入制品或运行路径、同设备、模拟器标记、不同构建、相同会话、重复任务、无并行交集、重复动作、报告内容不符、观察者变化和签名不符。缺件和无效目录已单独实跑。自测不输出私钥或可当作实机的合格样本。
