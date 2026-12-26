# 复跑一个助手的审批、执行与跨端恢复

实测日期为 2026 年 12 月 24 日，Rakazo 基线为 `16b0fdafb452cc99d1d1a88a6212f21c837873c0`。这个隔离原型检查行为，不比较耗时。它没有改动产品、根依赖、数据库或 Always-on 台账。

[EXP-02 运行与副作用](../EXP-02.md) · [EXP-03 事件与并行](../EXP-03.md) · [EXP-07 呈现与恢复](../EXP-07.md)

## 运行

在已安装仓库依赖的根目录，用 Node 26.15.1、npm 11.21.3 和仓库的 `tsx` 执行。首次 `npm ci` 从公开 npm 下载锁定的发布包。其余实验使用脚本模型与注入的传输，无须 API 进程、数据库、模型账户、密钥或外发。每次使用独立目录，避免覆盖另一次实验。

```sh
set -eu
probe=docs/super-agent/07-experiments/bridge
mkdir -p .tmp/sa-audit/bridge
scratch=$(mktemp -d .tmp/sa-audit/bridge/run.XXXXXXXX)
cp "$probe/"*.mjs "$probe/package.json" "$probe/package-lock.json" "$scratch/"
npm ci --prefix "$scratch" --ignore-scripts --no-audit --no-fund --maxsockets=2
env -i PATH="$PATH" HOME="$PWD/$scratch" TMPDIR="$PWD/$scratch" node --import tsx "$scratch/run.mjs"
node "$probe/../verify-json.mjs" "$probe/exp-02.json" "$scratch/exp-02.json"
node "$probe/../verify-json.mjs" "$probe/exp-03-07.json" "$scratch/exp-03-07.json"
```

[主程序](run.mjs)按顺序运行所有正反例。应看到 `PASS EXP-02 EXP-03 EXP-07`，两次 JSON 比对一致。若执行提前退出，以进程退出码和本次生成的两份文件为准。不要将上一次的文件当成本次结果。

## 证据与边界

| 文件                              | 实际调用                                                                                         | 实验代替的部分                                                                                   |
| --------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| [运行记录](exp-02.json)           | [PiAgentRuntime 与审批函数](rakazo.mjs)、[Mastra Agent、工具、工作流及其存储](mastra.mjs)        | 模型只转发合成输入并取工具返回的摘要。存储行、接收端和回执用内存表示。                           |
| [事件和呈现记录](exp-03-07.json)  | [EventSchema、EventEncoder、HttpAgent](ag-ui.mjs) 和 [React DOM、assistant-ui](assistant-ui.mjs) | 流数据以 13 字节分块送入注入的 fetch。设备是 jsdom 中两个 React 根，权限、命令和信号由夹具提供。 |
| [发布记录](registry-checked.json) | [核对脚本](review-versions.mjs)比对 npm 元数据、本地包名、版本和锁文件完整性字段                 | 复查日的 `latest` 可变化。实际运行版本由[锁文件](package-lock.json)固定。                        |
| [基线回归](pi-baseline.txt)       | 现有两个 Vitest 文件，已去掉机器路径、时间和耗时                                                 | 其中一份替换了 Pi Agent。独立的 `piTurn` 则直接运行 Pi Agent，只有模型传输和工具后端为替身。     |

同一份 [package.json](package.json) 锁定 `@assistant-ui/react@0.15.46`，用 npm 别名 `assistant-ui-react-next` 安装同一包的 `0.16.0`。两者共享 React 19.2.0 和 `@assistant-ui/core@0.3.46`。这是同一传递依赖组合下的兼容性检查。

## 独立复核

从上节同一 shell 执行。版本复核访问公开 npm。记录中的时间与最新标签会随复查变化。回归只执行两份已有测试，不启动端到端套件。

```sh
node "$scratch/review-versions.mjs" > "$scratch/registry-checked.json"
env -i PATH="$PATH" HOME="$PWD/$scratch" TMPDIR="$PWD/$scratch" NO_COLOR=1 \
  node_modules/.bin/vitest run --maxWorkers=2 --no-cache --reporter=verbose \
  packages/adapters/src/runs/executor/executor-approval-pi.test.ts \
  packages/adapters/src/runs/executor/executor-computer-checkpoint.test.ts
```

## 用 Web 实际版本交叉复跑

[版本与结果摘要](react-compat.json)由 [compare-react.mjs](compare-react.mjs)读取两套实际安装包，再逐字节比较两份结果。只有新版依赖和原实验依赖各自在自己的目录完成运行后才能比较。当前 Web 钉住 React 和 React DOM 19.3.1。以下命令接着首节运行。

```sh
host=$(mktemp -d .tmp/sa-audit/bridge/web.XXXXXXXX)
cp "$probe/"*.mjs "$probe/package.json" "$probe/package-lock.json" "$host/"
react=$(node -p 'require("./apps/web/package.json").dependencies.react')
dom=$(node -p 'require("./apps/web/package.json").dependencies["react-dom"]')
npm install --prefix "$host" --save-exact --ignore-scripts --no-audit --no-fund --maxsockets=2 "react@$react" "react-dom@$dom"
env -i PATH="$PATH" HOME="$PWD/$host" TMPDIR="$PWD/$host" node --import tsx "$host/run.mjs"
node "$probe/compare-react.mjs" "$scratch" "$host"
```

## 实验中修正的问题

一次复跑在进入工作流前以退出码 13 结束。注册函数用了 `async`，返回的 Workflow 带有用于连接步骤的 `.then` 方法，Promise 会把它当成可等待对象。改为[同步返回](mastra.mjs#L76)后，同一暂停步骤恢复为 `success`。另一次取消试验中，调用 `cancel()` 后立即放行工具，仍发生一次写入。这条反例保留在 `cancellation.race`，详见 [EXP-02](../EXP-02.md)。
