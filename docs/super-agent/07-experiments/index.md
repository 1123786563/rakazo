# 十二组原型和反例

**新增 [PoC-09　A2UI 1.0](a2ui/README.md)**。独立验证进度、来源、普通选择、交错消息与旧版输入。对应 [ADR-022](../08-decisions/ADR-022.md) 和 E16，保留下面的原始 EXP 编号。

**先看实验边界。** 2026-12-24 以 Rakazo `16b0fdafb452cc99d1d1a88a6212f21c837873c0` 为起点。以下每行链接到假设、候选、版本、代码、输入、命令、通过和失败条件、观察与追查方法。所有实验位于文档子目录，临时依赖、试验构建与浏览器配置均在隔离目录。仅使用合成数据、公开包及本地开发资源。原始输出移除了账号、路径和临时端口等无关字段。JSON 复核比较结构、值和数组顺序，运行顺序本身非确定时另核对业务不变量。

PASS 表示列出的正例和反例得到预期结果。ISSUES 表示测到了影响采用范围的问题。未接通的平台、外部授权或生产流程保留为未验证。任何一项都不能单独批准上线。

| 实验                               | 判定与真实调用                                      | 关键观测和设计影响                                                                     | 替身或缺口                                                          | 直接证据                                                                                                                                                      |
| ---------------------------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [EXP-01 运行基线](EXP-01.md)       | PASS，离线测试和真实 PostgreSQL                     | 53 个文件 1,459 项通过。9 个篡改对照复跑被拒。保留已有短执行                           | 另有 13 文件 150 项，串行和常规隔离入口均通过。未测生产部署         | [逐文件计数](baseline/unit.json)、[变异](baseline/controls.json)、[串行](baseline/serial.json)、[集成](baseline/db.json)、[初次失败](baseline/diagnosis.json) |
| [EXP-02 三库桥接](EXP-02.md)       | PASS，Pi、Mastra、AG-UI、assistant-ui               | 正常路径各有一份回执，真实工具结果能到两版 React 树                                    | 模型传输和接收端为替身，未启动正式服务                              | [运行](bridge/exp-02.json)、[呈现](bridge/exp-03-07.json)                                                                                                     |
| [EXP-03 运行时对照](EXP-03.md)     | PASS，实际工具、工作流、事件编解码与重试            | 裸快照重试生效两次，Pi 与受限混合各一次。业务键只防重复效果，撤权后还需重新核权        | 角色和客户端用夹具，数据库另测                                      | [三路记录](bridge/exp-02.json)、[五路对照](authority/README.md)                                                                                               |
| [EXP-04 委派](EXP-04.md)           | ISSUES，两套本地 MLX 权重推理                       | 160 次路由样本每轮仅答对 1 或 2 道。明确读取优先代码，提案必须过权限和证据检查         | 五轮相同题目不扩充题库，非生产模型评价                              | [逐题汇总](assistant/scores.json)、[隔离抽取](dynamic/branch.jsonl)                                                                                           |
| [EXP-05 并行](EXP-05.md)           | PASS，串行、Promise、Worker                         | 同一工作分别有 1、3、3 个未完成分支，按来源归并后的文件相同。缺项不静默完成            | 固定来源和离线模型回放，无吞吐结论                                  | [进程记录](study/replay.json)、[动态分支](dynamic/result.json)                                                                                                |
| [EXP-06 恢复](EXP-06.md)           | PASS，SIGKILL、独立收件库、真实 PG 竞争             | 存档后不重复读，查单一次收敛，不能查时保持未知。数据库双认领一胜一败                   | 父进程重启执行器，PG 用最小父表。未切换生产主库                     | [动作序列](study/replay.json)、[锁与回执](postgres/result.json)                                                                                               |
| [EXP-07 重连](EXP-07.md)           | PASS，真实 React DOM、AG-UI                         | 两版 assistant-ui 均能拒过期答复、重复增量、跨域响应和迟到快照                         | 两个 jsdom 根模拟设备，未验生产推送                                 | [跨端记录](bridge/exp-03-07.json)                                                                                                                             |
| [EXP-08 电脑](EXP-08.md)           | ISSUES，SDK、CubeAPI、Rust 客体、桌面、真实附件工具 | 旧 PTY 分离后仍可输入，新建文件返回 403。独立桌面接管能撤销旧连接，附件回读正确        | SDK 环境与 Rakazo 桌面分段运行，未穿透真实 KVM                      | [客体](computer/evidence/envd.json)、[桌面](computer/evidence/screens.json)、[交付](computer/evidence/delivery.json)                                          |
| [EXP-09 连接器](EXP-09.md)         | ISSUES，独立网关、SDK、注册表和 Mastra 工具         | 上游 98 项通过。默认重试和幂等记录过期会重复写，首发限制为已批准的只读能力             | 两个 HTTP 网关共享 PG。OAuth 颁发端和提供方为合成，商业适用范围待核 | [执行](connector/observed.json)、[独立服务](connector/evidence/standalone.json)、[双网关](connector/evidence/gateways.json)                                   |
| [EXP-10 三端](EXP-10.md)           | ISSUES，真实 Chrome、Electron、Hermes 导出、RN 组件 | 7 个 Web 和桌面场景、两次原生答复和无 DOM 反例。锁定版本双插件顺序各通过 7 场景        | 系统弹窗替身，模拟器安装超时，未实测手机                            | [跨端记录](surfaces/evidence/native.json)、[混合构建](fusion/README.md)                                                                                       |
| [EXP-11 故障注入](EXP-11.md)       | PASS，真实进程、数据库以及五路重放                  | 阻断旧修订、错误摘要、失权和缺来源。无查单权时不推定已交付                             | 第三方网络中已在途的请求不可承诺撤回                                | [独立效果计数](authority/result.json)、[数据库](postgres/README.md)                                                                                           |
| [EXP-12 一次委托到报告](EXP-12.md) | PASS，限给定资料和独立本地收件                      | 一次目标、三条引用、重算 7 与 8 天、回读文件、一次收件。动态对照每种模式核验通过 10/24 | 未开放任意互联网目标、真实设备推送和生产供应商                      | [报告](assistant/example.md)、[动态模型](dynamic/README.md)                                                                                                   |

## 怎样复查

1. 在仓库根运行 `node docs/super-agent/11-acceptance/run.mjs all`。它会执行部分原型并检查其他实验的存档，逐项说明范围。用 `--production` 尝试签发生产结论会被拒绝。
2. 新跑模型按 [EXP-04](EXP-04.md) 和[动态模型](dynamic/README.md)准备权重。框架按[桥接](bridge/README.md)安装独立锁文件，再跑[授权](authority/README.md)。这几组试验分开测量推理、状态和效果。
3. 数据竞争见[真实 PostgreSQL 试验](postgres/README.md)。没有可用开发库时只读归档，禁止尝试其他数据库。电脑、连接器和 UI 各自有独立复跑脚本，分别见[电脑](computer/README.md)、[网关](connector/README.md)和[三端](EXP-10.md)。
4. 新结果先与[证据账](../08-decisions/verification.tsv)比对。出错保留失败条件与对照，禁止把一次成功覆盖成所有轮次成功。[故障矩阵](../11-acceptance/fault-injection.md)规定对用户结果的检查方法。

## 第三轮联合补验

[同一次真实推理到交付](live/README.md)补齐了跨原型边界。两轮均由真实 MLX 与 Mastra 提案，Pi 工具触发三个独立模型上下文，附带真实 PostgreSQL、Graphile、Rakazo 附件、AG-UI 和 assistant-ui 的调用。收件进程提交后强制退出，后备任务只核对且没有重发。见[结果](live/result.json)和[可打开的报告](live/report.md)。三条来源、模型选定范围、工具与通知目标有明确约束，不能当作开放任务或三端生产认证。

## 产品入口与发布版本

[产品 RPC 复跑](product/README.md)用合成用户经 models.connect、threads.send、Pi、remember 和 threads.get 走真实应用。两次提交回到同一个 Run。禁止保存与明确保存两个输入模型均输出 SAVE，负例依靠预设权限拒绝。该结果加强了 EXP-04 的限制。另将[网关固定到发布标签](connector/evidence/tag.json)，两个副本跨进程回读、撤销测试及 98 项上游回归均连续两轮通过。公开目录有一项数量差异，不能把应用数作为稳定能力契约。

## 同一账号的实际双会话

[生产代码入口补验](product/delivery.md)经真实通知订阅、两次提交及文件读回。已有聊天完成提醒允许携带标题与预览，不含 runId。第二会话用 threadId 定位，授权重读后才确认为同一 Run 的附件，换账号下载返回 404。设计新增的目标变更只送无正文信号，避免沿用聊天提醒的内容负载。

## 双会话批准与拒绝

[两轮真实接口并发答复](product/approval.md)各有一个 200 和一个 409。第一轮拒绝先提交，合成接收端零份。第二轮批准先提交，接收端一份。每次以服务器重新读取的决定为准，不能凭客户端最后一次点击判断效果。

## 12 月 25 日新增的交叉验证

[自主查找资料](product/discovery.md)验证 EXP-04 与 EXP-12 的能力边界。[本地授权服务](connector/issuer.md)验证 EXP-09 真实签发、轮换和撤销。实验编号与原来一致。首组三家公司能完成，留出组仍有误追问。真实外部服务和真机验收仍缺失。
