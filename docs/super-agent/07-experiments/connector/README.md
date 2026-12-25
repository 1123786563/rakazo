# 复跑 EXP-09

[实验结论与证据边界](../EXP-09.md) · [接入决策](../../04-integrations/open-connector.md)

从仓库根目录使用 Bash、Node 26.15.1 和仓库已有依赖。真实注册表由项目的 `tsx` 加载。准备阶段会下载公开源码与 npm 包。上游测试可能重建生成目录，须使用独立检出。探针只使用合成账号、进程内请求、回环 HTTP 和临时 SQLite。没有真实的 OAuth 账号、订阅或外发目标。

## 准备

```bash
set -euo pipefail
experiments="$PWD/docs/super-agent/07-experiments"
mkdir -p .tmp/sa-audit/providers
assets="$(mktemp -d "$PWD/.tmp/sa-audit/providers/build09.XXXXXXXX")"
source_dir="$assets/connector/upstream"
sdk="$assets/connector/sdk"
bridge="$assets/bridge"
mkdir -p "$sdk" "$bridge"
git init -q "$source_dir"
git -C "$source_dir" fetch --depth=1 https://github.com/oomol-lab/open-connector.git 547ce63b89c22b91f08e98742d0bb8e3e7278e1b
git -C "$source_dir" checkout -q --detach FETCH_HEAD
npm ci --prefix "$source_dir" --ignore-scripts --no-audit --no-fund
npm --prefix "$source_dir" run generate:catalog
npm install --prefix "$sdk" --ignore-scripts --no-audit --no-fund --save-exact @oomol-lab/connector@1.3.0
npm install --prefix "$bridge" --ignore-scripts --no-audit --no-fund --save-exact @mastra/core@1.91.0 zod@4.3.6
```

也可复用已有的隔离 Mastra 实验目录。脚本检查主包版本。SDK 的 npm 完整性和源码提交见[版本记录](evidence/versions.json)。上游运行时的依赖由其锁文件约束。

## 执行

```bash
bash "$experiments/connector/replay.sh" "$assets" "$bridge"
```

[复跑脚本](replay.sh)生成一个新的 `exp09.` 目录。检查以下文件，脚本遇到断言失败即退出。

| 记录                                             | 运行路径                                                                                                                                                                                                       |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [standalone.json](evidence/standalone.json)      | [官方服务入口](standalone.mjs)仅监听 `127.0.0.1`。两个独立进程按顺序使用同一临时 SQLite，检查官方目录、管理权限、重启和撤销。                                                                                  |
| [http.json 的本次副本](observed.json)            | [SDK 原探针](probe.mjs)和[本地 HTTP 与工具对照](http.mjs)。运行时先在进程内执行，再只监听 `127.0.0.1`。关闭后在同一进程重开 SQLite。只修改一条合成回执的期限。经真实 Mastra 和 Rakazo 注册表重放本地批准记录。 |
| [refresh.json](evidence/refresh.json)            | [凭据刷新](refresh.mjs)。用内存 SQLite 和真实解析器并发访问同一授权。令牌服务替身只接受预定的合成请求。                                                                                                        |
| [webhook.json](evidence/webhook.json)            | [回调验签](webhook.mjs)。真实 Trigger 路由处理本地签名，订阅 API 为替身。单独的 SQLite 表负责去重并检出同一投递号的内容冲突。                                                                                  |
| [upstream.log 的本次副本](evidence/upstream.txt) | 刷新、幂等、Trigger 和租户隔离四组上游 Vitest。最多两个 worker。                                                                                                                                               |

仅复跑原有 headless 路径时执行 `node "$experiments/connector/probe.mjs" "$source_dir" "$sdk"`。独立目录中的临时数据库和监听器在退出时关闭和清理。默认重试和过期后的重复写入是刻意保留的反例。

[双进程令牌刷新与双 HTTP 网关](../EXP-09.md)另用同一个 source_dir 和每次独立的临时 PostgreSQL 库。前者验证绑定锁，后者验证共享数据库时的请求、幂等冲突、作用域与跨副本撤销。它们不依赖外部真实授权。

## 同一试验对照正式发布标签

2026 年 12 月 24 日至 25 日，使用独立检出对照主分支快照和正式标签源码。按照上方准备过程为新的 assets 目录安装依赖，fetch 和 checkout 使用下行的标签和提交，再从安装步骤继续。不在原目录切换版本。上游运行时采用各自的锁文件，SDK 和 Mastra 两组依赖版本固定。

```sh
set -eu
git init -q "$source_dir"
git -C "$source_dir" fetch --depth=1 https://github.com/oomol-lab/open-connector.git refs/tags/v1.13.0
git -C "$source_dir" checkout -q --detach FETCH_HEAD
test "$(git -C "$source_dir" rev-parse HEAD)" = 2427a2bbaef6a1bb9d283dd15c9ae5278934c381
npm ci --prefix "$source_dir" --ignore-scripts --no-audit --no-fund
npm --prefix "$source_dir" run generate:catalog
bash "$experiments/connector/replay.sh" "$assets" "$bridge"
for trial in gateways replicas; do
  node "$experiments/postgres/shared.mjs" H node --import tsx "$experiments/connector/$trial.mjs" "$source_dir" > "$assets/$trial.json"
  node "$experiments/verify-json.mjs" "$experiments/connector/evidence/$trial.json" "$assets/$trial.json"
done
```

[发布标签两轮记录](evidence/tag.json)中的摘要采用 Python json.dumps，按键排序、不转义中文，分隔符为逗号及冒号，不加空格。计算 UTF-8 字节的 SHA-256。检查时分别比对 standalone、http、refresh、webhook、gateways、replicas 六份记录。前四份由 replay.sh 输出到独立目录。仅 [standalone 的 apps.public](evidence/tag-standalone.json) 与[开发分支快照](evidence/standalone.json)不同。标签源码为 35，开发分支为 36。两者 credentialed 同为 0，不能通过目录大小猜用户实际可用的连接数。
