# 如何复现与核对证据

[结论与原始数据](README.md) · [源码路径](sources.md)

## 只核对现有记录

从仓库根目录运行。无需连接 PostgreSQL、Docker、npm、模型或任何业务服务。校验程序读取已归档的 JSON，不能代替重新运行故障实验。

```sh
export PATH=/opt/homebrew/bin:$PATH
p=docs/super-agent/07-experiments/pi-durable
node "$p/check.mjs"
```

校验程序分别检查上游用例、产品单测、每个中断点、每轮样本完整性、重复外发、未知结果、审批、租约和回执。它还将两个引擎按轮次、策略、断点配对，要求 54 对的五个结果字段一致。重复发送和通知丢失是故意构造的反例，校验通过表示复现了这些风险。

## 重新运行

本次环境为 macOS arm64、Node 26.15.1、工作区 Vitest 5.1.2、Deno 2.9.9、PostgreSQL 18.7、Prisma 7.10.1、Graphile Worker 0.18.1 和 pg 8.23.1。Pi 隔离区使用 [npm 清单](deps.json) 与 [独立锁文件](deps-lock.json)，包含 `@earendil-works/pi-durable`、`pi-ai`、`pi-schema`、Chord 1.11.0 以及 Vitest 4.1.12。

基线为 `82a936168598e4b50ec7f7ad0da033b90511f399`，工作区已安装依赖。检查 Git 对象可用性时不用切换分支。主分支继续前进时，工作区产品代码和 Always-on 实验引擎也可能发生变化，重跑请记录实际 HEAD。若缺少下列任意在研提交，依赖它的实验会失败，不能把当前分支的另一个实现当作同一结果。

```sh
git rev-parse HEAD
git cat-file -e '02f3643e3431f791ebf3c40a791e3d782159d52d^{commit}'
git cat-file -e '5645739b5cdcc71ab817aa9d20f6f75fe44234e7^{commit}'
git cat-file -e '9aef88887db7b4b113f96335abdcae2eef7ae1bd^{commit}'
```

### Pi 和目标恢复实验

```sh
bash "$p/reproduce.sh" pi
bash "$p/reproduce.sh" pg
```

也可一次运行 `bash "$p/reproduce.sh" all`，在同一目录做跨驱动比较。每次自动生成新的 `.tmp/pi-durable.XXXXXXXX` 目录，在终端打印路径，结果写入其 `results` 子目录。不会覆盖现有证据。`all` 包含两个驱动，不包含下面需要平台 Deno 的产品单测。

- [reproduce.sh](reproduce.sh) 在隔离目录执行 `npm ci --ignore-scripts`，下载 Pi 官方 v1.11.0 标签源码，校验 [SHA-256](evidence/upstream.json) 后按单 Worker 运行 15 个上游测试文件。仅上游测试使用同标签源码解析，实验驱动使用 npm 发布包。需要访问 npm 和 GitHub 下载地址，模型来自 `fauxProvider`，不读取模型账户。
- [postgres.sh](postgres.sh) 调用已有 [pg.mjs](../../always-on/plan/agents/pg.mjs) 的 `durability-probe run`。Docker 包装器只放行容器查询、检查和库内命令。容器不存在或未运行时禁止创建和启动。只使用已有共享开发实例，不执行容器重启、重置或清理其他人的数据库。
- [database.mjs](database.mjs) 核验专用 actor、随机库名、本地端口和空库，部署现有迁移，初始化 Graphile，读取 [实验 schema](../../always-on/lab/schema.sql)。本轮每个临时库执行 493 项迁移，`fsync` 与 `synchronous_commit` 均为 `on`。使用测试库所有者，未在本轮验证运行时角色的 RLS。
- PostgreSQL 四组实验依次运行，每组一个临时库。`quick` 加速租约和作业到期，`paired` 与 `twice` 只在自己的实验记录上提前租约到期，`wall` 不调任何时钟或截止时间，需等待约 330 秒再加环境准备时间。所有故障只杀由实验启动的子进程。
- [证据整理](upstream.mjs) 保存测试名称、状态及源码摘要。原始临时测试日志可能包含绝对路径，未纳入归档。

### 当前产品的三个测试文件

在与本次相同的 Apple Silicon 环境下，可以这样复跑。其他平台需要本平台的 Deno 2.9.9 可执行文件。版本对应 [CI 指定版本](../../../../.github/workflows/test-suites.yml#L305)。[units.mjs](units.mjs) 仅调用三个指定文件，关闭 Vitest 缓存，使用临时 HOME 和单个 Worker。

```sh
mkdir -p .tmp
u="$(mktemp -d "$PWD/.tmp/durable-unit.XXXXXXXX")"
mkdir -p "$u/runtime" "$u/results"
(cd "$u/runtime" && npm install --prefix . --ignore-scripts --no-fund --no-audit @deno/darwin-arm64@2.9.9)
node "$p/units.mjs" "$u/results" "$u/runtime/node_modules/@deno/darwin-arm64/deno"
node "$p/check.mjs" "$u/results" units
```

## 首次失败和复跑

[诊断摘要](evidence/diagnostics.json)保留了两个环境问题及两套独立安装的结果比较。

- Pi 上游首次 293 项通过、1 项失败。`codemode-park-kill.test.ts` 的子进程按源码条件解析 Chord，缺少 `@earendil-works/chord/src/sqlite/index.ts`。在临时目录让该条件解析同标签 Chord 源码，未修改测试。重跑 294/294，另一套新装环境再次通过。两次生成的五组规范化结果在归档格式化前逐字节相同。
- Rakazo 首次 23 项通过、17 项跳过。`TEST_CODE_MODE_DENO` 缺失导致隔离脚本组未启用。临时安装与 CI 相同版本并指定绝对路径，重跑 40/40，跳过 0。独立归档脚本再次通过。

## 结果解释

- [pi.json](evidence/pi.json) 中 `status` 是请求状态，`errors` 是工具错误数，`outcome` 是实验对恢复的分类。`posts` 统计送达接收器的请求，`effects` 统计独立事务写入次数，`keys` 是实际发送过的不同动作号数量。每个样本的预期业务效果最多为一次。
- [quick.json](evidence/quick.json) 分开保存故障对照、真实产品生命周期、HTTP 断连和审批。产品生命周期按用户和例行触发各五轮。接收器为本机合成服务，没有访问真实外部账户。
- [wall.json](evidence/wall.json) 的 `startMs`、`due`、`fired`、`finished` 是相对同一个数据库时钟基准的毫秒数。后备到期偏差取 `fired - due`，从样本启动到结束取 `finished - startMs`。
- [paired.json](evidence/paired.json) 与 [twice.json](evidence/twice.json) 使用真实 PG 租约和独立 SQLite 接收器。接收器交易与 PG 事务分离。权威查询、可写权限、幂等承诺、撤销、到期和内容变化均为受控输入。
- 本轮未模拟主机断电、数据库主从切换、分区脑裂、真实 OAuth 失效、供应商去重违约、真实消息平台送达和生产规模并发。未进行真实模型质量、成本或延迟比较。没有更改生产提示词或工具定义。
