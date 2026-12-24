# EXP-02、04、06、12 联合试验　真实模型到一次收件

**PASS，范围限本机、明确选定的三份资料、站内测试收件。** 两轮新进程、新数据库的[输出](result.json)和[报告](report.md)逐字节一致。另有两种拒绝路径。首次尝试时 Python 文件与 mlx 包同名导致循环导入，重命名后才执行成功。没有连接外部模型、真实账户或客户数据。

## 为什么要把这些环节一起跑

前面的独立试验分别使用脚本模型、已录提案、固定报告或内存效果行。这里检查一个目标能否在一个进程树里穿过提案、真实运行循环、三个隔离上下文、内容核验、持久化、丢回执、后备接管以及 UI 呈现。对照项为没有明确对象的请求、范围不匹配的提案、同一恢复作业执行两次、同一流渲染两次。任何额外读取、重发、错误天数或重复卡片都导致失败。

## 实际路径

1. [主程序](start.mjs)使用 [PiAgentRuntime](../bridge/rakazo.mjs) 相同的模型传输扩展点。用户指令为“请比较甲、乙、丙最近的产品变化，整理一份报告，完成后站内通知我。” 模型传输适配器取得真实用户文本，调用 Mastra Agent.generate，后者经本地 v3 模型接口启动 [MLX](local_inference.py)。没有从预测文件读取答案。原始提案包含 A、B、C 和报告、通知两个布尔值。
2. 协议桥把模型 JSON 作为唯一允许的 propose_plan 调用参数，Pi 解析、调用工具并收到结果。选择哪个工具是桥的固定策略。空选择和对象不符在调用分支前拒绝，计数为零。对本例的已选范围和允许生成、站内通知由合成上下文给出。模型不得自行扩权。
3. 使用共享 layers 函数校验依赖。每份资料使用一个独立 Mastra Agent 和一个短生命周期的本机推理进程。输入只含该份日期和更新。三个进程均已派发并等待返回，峰值 3 表示并发未完成数，不代表 GPU 同时执行。严格比较模型输出与原记录，按日期排序并重算天数。新报告包含三条来源及 7、8 两个间隔。
4. 实际调用 Rakazo 的 attach_file 和 LocalArtifactStore，使用最小数据库适配器保存附件行。第二条 PostgreSQL 连接收到提交后的无内容 NOTIFY，重新打开文件校验摘要。该适配器不是完整 Prisma、授权表或生产通知路由。
5. 在同一 PostgreSQL 事务内写入 sending 和 Graphile 键控后备作业。提交后立即启动[独立收件进程](receiver.mjs)。它核对报告字节，记录请求与效果，提交 SQLite 后以 SIGKILL 退出，无回执可交还。两秒的试验超时后使用真实 Graphile runOnce 查原收据。再次运行没有工作。只调用一次恢复处理器，实际请求 1、生效 1、等待期间模型推理 0。
6. 固定渲染已核验的工具摘要，调用真实 AG-UI EventSchema、EventEncoder、HttpAgent 和 assistant-ui 0.16.0。重复播放相同流仍只看到一张收据卡。渲染使用 jsdom，传输是注入的 SSE，不计为真实浏览器或移动设备。

## 环境与复跑

Node 26.15.1、PostgreSQL 18.7、Graphile Worker 0.18.1、pg 8.23.1、Pi 1.7.0、Mastra Core 1.91.0、AG-UI 1.0.7、React 19.2.0、MLX 0.32.5、mlx-lm 0.32.2。权重为与[动态试验](../dynamic/README.md)相同的 Qwen2.5-0.5B-Instruct-4bit，禁联网、温度 0、上限 90 token。每轮实际生成 5 次，含 1 次缺对象反例、1 次正常计划和 3 次子材料提取。按[桥接说明](../bridge/README.md)设置 scratch，准备本地权重和已运行的共享开发实例。

```sh
set -eu
p=docs/super-agent/07-experiments
mkdir -p .tmp/sa-audit
out=$(mktemp -d .tmp/sa-audit/check-live.XXXXXXXX)
bash "$p/live/prepare.sh" "$scratch" > "$out/trace"
run=$(sed -n 's/^PASS live //p' "$out/trace")
test -n "$run"
node "$p/verify-json.mjs" "$p/live/result.json" "$run/result.json"
cmp "$p/live/report.md" "$run/report.md"
```

[入口](prepare.sh)只在忽略目录创建副本并复用锁定依赖。数据库由[共享运行器](../postgres/shared.mjs)创建一次性库并回收。原始报告和收件库只含测试内容。真实业务部署使用任务表和授权服务，不能直接使用这里的两个简化表。

## 设计影响

对于结构化资料，单一助手和确定性分支即可交付。多模型分支是受限可选项，三份资料分别经过三个模型并未证明比直接读取更好。保留单一派发方可以在接收进程崩溃后直接核对，而不用模型重新决定是否发送。这个样本不涵盖自由网页检索、模型自行选择任意工具、跨模型成果质量、分布式供应商、服务全停和手机系统通知。绝不能从一次合成任务推导开放世界任务完成率。
