# EXP-01、07、12 联合补验　第二个登录会话能打开原报告吗

**通过，范围为合成用户和当前 Rakazo 的真实消息、工具、附件、登录和提醒接口。** 两轮各自迁移一次性 PostgreSQL 数据库。去掉动态身份后的[运行记录](delivery.json)逐字节一致，打开的[文件](../live/report.md)与独立恢复实验的同输入输出一致。未运行真正的跨设备操作系统推送。

## 问题、候选与可证伪条件

第一种假设是接到提醒即可认定某个 Run 的产物已交付。第二种是把提醒用于定位，再按当前身份读消息和文件。两次提交相同 nonce，第二次登录开启提醒流。成功要求收据同一、三份输入均被读取、两个日期差独立重算、附件只出现一次、本人下载正确、另一账号和匿名请求不能读。任一断言失败即中止。只收到完成提醒不能通过。

## 重做

使用与[真实消息试验](README.md)相同的测试库、模型和 Node 配置。需要仓库依赖、开发实例和离线权重。脚本只在一次性库中创建合成账号及会话，输出不含真实标识或凭据。

```sh
p=docs/super-agent/07-experiments
node "$p/postgres/shared.mjs" A node "$p/product/launch.mjs" delivery
```

[运行器](launch.mjs) · [具体实验](delivery.mjs) · [固定测试材料](../assistant/sources.json) · [提案](../dynamic/goal.prompt.ts) · [抽取](../dynamic/branch.prompt.ts)。依赖为 Node 26.15.1、pnpm 12.18.0、PostgreSQL 18.7、Pi 1.7.0、MLX 0.32.5、mlx-lm 0.32.2 和 Qwen2.5-0.5B-Instruct-4bit，温度 0。相同版本可复验内容，延迟不作性能结论。

## 一次委托的实测过程

1. 用 [runTrial](../../../../packages/testkit/src/evals/runner.ts#L463) 注册合成用户。第二次登录同一账号获得独立会话，另注册一个不同账号。用 computer/boot、takeover、uploadFile 和 release 放入三份 JSON。离线提供方为 EvalSandboxProvider。三个文件工具为测试账号明确放行，未接真实供应商。
2. 第二个会话打开 [notifications.subscribe](../../../../apps/api/src/routes/account.ts#L534) 的 SSE 响应。首次登录经模型连接配置送入一句“请比较甲、乙、丙最近的产品变化，整理一份报告，完成后站内通知我。” 同一 clientNonce 发两次，比较两份 Run 引用。procedures 统计外层用例操作，sendRequests 是内部实际提交次数。
3. 模型接口使用回环协议替身。一次真实 MLX 推理选择 A、B、C 并建议报告和通知。测试桥校验所选集合，按固定规则请求三个 read_file。每个实际工具返回的正文再各送一次独立 MLX 推理，严格比对原字段。日期排序、差值和报告格式均为确定性代码。Pi 执行一次 write_file 和一次 [attach_file](../../../../packages/adapters/src/runs/tools/run-tools-files.ts#L600)，服务端提交真实消息、文件和效果结果。
4. 首次检查误以为提醒包含 runId。实际收到 alert 后仍等到超时，已保留[初次失败](alert-control.json)。[ChatAlertSchema](../../../../packages/contracts/src/threads/thread.ts#L9) 只有会话定位和提醒信息。修正后的探针先核对 botId，再经第二次登录调用 threads.get，匹配 threadId、附件块所属 runId 和 artifactId。订阅在匹配到首个完成事件后中止，本实验没有据此推断全程只发出一次提醒。
5. 调用[真实下载路由](../../../../apps/api/src/content/artifact-routes.ts#L143)，对返回字节和独立报告重新比对。第二个用户即使带入本人得到的 ETag 也不能取回正文或获得缓存命中。

| 实测对象     | 结果                                                                 |
| ------------ | -------------------------------------------------------------------- |
| 发送与报告   | 两次请求，一个 Run，一份附件块，210 字节，日期差 7 天、8 天          |
| 第二登录会话 | 收到 completion，会话读取 200，文件下载 200，带 ETag 重读 304        |
| 另一账号     | 会话读取 404，带同一 ETag 和附件引用下载 404                         |
| 未登录       | 下载 401                                                             |
| 工具及推理   | 三读、一写、一附件，四次真实推理。历史和对象存储均由现有产品入口处理 |

## 设计影响

保留现有文件交付与会话登录边界。新目标通道只推送变更，授权重读之后才将结果绑定到目标、结果版本和字节摘要。禁止将聊天预览直接当作目标回执。还需独立验收新目标表、同一次产品运行中的审批与恢复、真实终端网络、推送、浏览器下载体验和 KVM。消息路由用进程内请求，未部署生产 Web 服务。本试验没有重跑 Mastra 或 Graphile，相关联合试验见[丢回执后恢复](../live/README.md)。
