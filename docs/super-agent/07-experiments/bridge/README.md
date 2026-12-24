# 复跑 Mastra、AG-UI 和 assistant-ui 实验

基线为 `a29605e4132b60d540d21d586c4d268e8b4e30ea`。记录日期为 2026 年 12 月 24 日。从仓库根目录执行以下命令。将 Node 26.15.1 放在 `PATH` 首位。实验直接依赖版本固定在 [package.json](package.json)。在首次安装后，npm 把传递依赖的版本记录在临时目录的锁文件中。

```sh
export PATH=/opt/homebrew/bin:$PATH
node --version
probe=docs/super-agent/07-experiments/bridge
scratch=.tmp/super-agent-design/bridge
mkdir -p "$scratch"
cp "$probe/package.json" "$probe/"*.mjs "$scratch/"
npm install --prefix "$scratch" --ignore-scripts --no-audit --no-fund
node "$scratch/mastra.mjs" > "$scratch/exp-02.json"
node "$scratch/assistant-ui.mjs" > "$scratch/exp-03-07.json"
diff -u "$probe/exp-02.json" "$scratch/exp-02.json"
diff -u "$probe/exp-03-07.json" "$scratch/exp-03-07.json"
```

依赖安装访问公开 npm。运行脚本使用本地模型、内存存储与注入的 fetch，无须模型账号、外部服务或 Rakazo API 进程。

## EXP-02 运行归属和中断重试

执行基线已有的 Pi 审批和检查点测试。两份测试共 21 项通过。

```sh
node_modules/.bin/vitest run \
  packages/adapters/src/runs/executor/executor-approval-pi.test.ts \
  packages/adapters/src/runs/executor/executor-computer-checkpoint.test.ts \
  --reporter=dot
```

[mastra.mjs](mastra.mjs) 用实际的 Mastra Agent 和 `createTool` 执行脚本模型发出的工具调用。两条分支均在工具已产生效果、上层步骤尚未完成时注入一次异常。

| 路径 | 恢复后的工具调用 | 外部效果 |
| --- | ---: | ---: |
| Mastra workflow 暂停、读取快照、恢复并重试 | 2 | 2 |
| Rakazo 持有运行，Mastra 执行一轮，接收方复用业务回执 | 2 | 1 |

查看 [EXP-02 JSON](exp-02.json)。Mastra 的 `InMemoryStore` 验证重新取得同一运行并继续的行为。接收方回执表是进程内模拟。Rakazo 基线跑的是另一组现有故障场景。跨进程崩溃、真实数据库和接收方丢失回执的恢复能力需要独立证据。

## EXP-03 和 EXP-07 事件、呈现和恢复读取

[ag-ui.mjs](ag-ui.mjs) 用发布版 AG-UI SDK 编码并解析 SSE。正常序列保留助手文本、工具参数和回执。重复一条合法增量产生“更新更新完成”，调换两条合法增量产生“完成更新”。

[assistant-ui.mjs](assistant-ui.mjs) 用实际 assistant-ui 和 React DOM 在 jsdom 渲染。两个独立根节点进入审批状态。设备 A 收到只有主题的变更信号后重新读取。设备 B 漏掉信号，模拟重连时读取同一个已提交版本。重复信号仍只有一张工具卡。权限撤销后的 403 清除设备 B 的内容。查看 [EXP-03/07 JSON](exp-03-07.json)。

设备、授权、通知和存储均由内存模拟。实验验证 SDK 的实际呈现和解析，覆盖跨设备同步的客户端做法。真实浏览器、Electron、Expo、代理网络和生产通知订阅保留为产品集成验证项。
