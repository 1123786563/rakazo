# 在 Chrome 复跑统一助手的消息通道

[PoC-01 适配器选择](../../02-technical-validation/assistant-ui-ag-ui.md)和[PoC-03 流式桥接](../../02-technical-validation/event-bridge.md)共用一次实验。只在临时目录运行。不要把原型当作授权服务。

## 复跑

在仓库根目录准备 Node 26.15.1、npm 11.21.3、桌面 Chrome 和可用的回环端口。记录环境为 macOS arm64、Chrome 159.0.8154.113。首次安装需要访问公开 npm。已有完整 npm 缓存时可以把 `npm_config_offline=true` 加在命令前。模型无需账号，实验也不需要数据库、产品服务或浏览器用户配置。

```sh
node docs/super-agent/07-experiments/transport/repeat.mjs
```

[入口](repeat.mjs)在 `.tmp/sa-audit/phase2/transport/` 下创建独占目录。首行打印目录名。依次安装主组合、对照组合、对照组合、主组合。每次都在空目录执行 `npm ci --ignore-scripts`，再清空进程环境，只保留 PATH、临时 HOME 和 TMPDIR。每个场景独占浏览器上下文、回环 HTTP 服务和文件日志。页面拒绝跨源请求。

[主锁文件](package-lock.json)记录公开 npm 发布包、完整性值和依赖。对照只在临时副本替换[三条锁记录](prior.json)并同步直接依赖。版本取自实际安装目录。主包与对照包的差异为 `@assistant-ui/react-ag-ui` 0.1.21 与 0.1.20、`@assistant-ui/core` 0.3.47 与 0.3.46、`@assistant-ui/generative-ui` 0.0.20 与 0.0.19。两组的 `@assistant-ui/react` 都是 0.16.0。

## 读结果

完成时脚本打印四个 24 和输出目录。24 是 8 个场景乘 3 条路径，同一场景的不同路径重复使用同一合成输入。负对照只有复现指定的错误才算实验通过。每轮的 `out/` 保留独立日志、两种主题的页面截图、结果和规范化记录。第一次执行结果与其余三次逐字节相同才写出汇总。可对照[归档结果](results.json)和[原始记录](trace.jsonl)。后者每行一条路径的一个场景，共 24 行。四份相同内容只保留一份。

```sh
p=docs/super-agent/07-experiments/transport
node "$p/check.mjs"
node --input-type=module - "$p/trace.jsonl" <<'JS'
import { readFileSync } from "node:fs";
for (const line of readFileSync(process.argv[2], "utf8").trim().split("\n")) {
  const r = JSON.parse(line);
  console.log(r.scenario, r.variant, r.dom.result?.answers ?? r.dom.firstEnd?.answers,
    r.subscriptions.flatMap(s => s.violations));
}
JS
```

[归档检查](check.mjs)只读本地文件。它核对源文件、首轮证据与四次运行的摘要，并逐项复核关键观测。它不安装依赖或驱动浏览器。完整重跑后可向它传入首行打印的临时目录。

| 字段                                          | 记录位置与含义                                                                                                                 |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `http`、`sse`、`received`、`dropped`          | 实际请求摘要、Chrome 接收的状态和内容类型、响应体解析后与发送帧逐项相符的数量、失败原因。硬断线只核对断线前 SDK 交付的帧和 DOM |
| `prompts`、`mastra`、`workflow`、`executions` | 离线模型收到的角色次序、真实 fullStream 的事件类型及相关字段、工作流暂停与恢复、工具执行回执                                   |
| `domain`、`journal`、`wire`                   | 领域事件、文件独立读回的事实和注入故障后送进 SSE 编码器的帧。协议元数据是实验自己加的                                          |
| `subscriptions`                               | 每次整页加载的 Hook 与 SDK 记录。包括接收次序、被挡住的包、回读原因和异常类型                                                  |
| `dom`、`download`                             | 逐阶段实际 DOM 文本、附件、回执、状态和按钮，以及每次下载都核对过的文件名、字节数和摘要                                        |

记录用请求顺序代替随机运行号，剔除本机路径、堆栈、随机消息号与时间。先校验协议与实际运行号一致，再做替换。文件里保留了重复与乱序的次序。没有比较处理耗时。正文分段和工具返回之间的等待由 DOM 观察控制，不代表真实网络时延。
