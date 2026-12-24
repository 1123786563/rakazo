# EXP-09 Open Connector

用官方 SDK 调用自托管 Open Connector 的真实路由与 SQLite 存储。用合成账号和一个可计数的本地写入观察发现、隔离、幂等和未知结果。探针使用 headless `runtime.fetch`，通过 SDK 的 `fetch` 选项接入同一个运行时。供应商执行器在内存中写回执。探针禁止外部 fetch，使用临时数据库并退出清理。

## 复跑

从 Rakazo 根目录运行。验证环境是 Rakazo `a29605e4132b60d540d21d586c4d268e8b4e30ea`、Node 26.15.1、SDK `@oomol-lab/connector@1.3.0`，其源码提交为 `a0733bdf89632b19bb7ae49c5a900e683927614f`。安装步骤需要下载公开源码和 npm 包。第二次跑可复用已准备好的目录。

```bash
export PATH="/opt/homebrew/bin:$PATH"
scratch=.tmp/super-agent-design/connector
mkdir -p "$scratch/sdk"
git init "$scratch/upstream"
git -C "$scratch/upstream" fetch --depth=1 https://github.com/oomol-lab/open-connector 547ce63b89c22b91f08e98742d0bb8e3e7278e1b
git -C "$scratch/upstream" checkout --detach FETCH_HEAD
npm --prefix "$scratch/upstream" ci --ignore-scripts --no-audit --no-fund
npm --prefix "$scratch/upstream" run generate:catalog
npm --prefix "$scratch/sdk" install --save-exact --ignore-scripts --no-audit --no-fund @oomol-lab/connector@1.3.0
node docs/super-agent/07-experiments/connector/probe.mjs "$scratch/upstream" "$scratch/sdk"
```

SDK 发布包的 npm 完整性值为 `sha512-rPKgtrBRNjuzm8z2J5ahXXsu8hWh4eNuftMPSqXyA1nGS35SKOK+e/yJWk2vqfHjxwhjXYKlS//6RK8e2N5sZw==`。

## 观测

| 对照 | 实测 |
| --- | --- |
| `catalog.action`、`catalog.actions`、`catalog.search`、`apps.list`、`executeRaw` | 找到 `fixture.record` 的写操作与输入 schema。SDK 只列出当前 scope 的连接。用该连接执行返回 executionId 与回执 1，执行器只观察到租户 A 的凭证。 |
| 非法输入、未知 Action、无令牌 | 分别为 400、404、401。SDK 的输入和未知 Action 返回 `ConnectorError` 和机器可读错误码。 |
| 租户 A 指定未许可的 B 连接。移除具体连接白名单的 B 指定 A 连接。 | 分别为 403 `connection_not_allowed` 和 404。两次均未执行供应商写入。 |
| HTTP 稳定连接 ID，原参数同键重放，改参数同键重放，跨 scope 同键 | 原参数重放同一 200 及回执，供应商写入一次。改参数返回 409 `idempotency_key_conflict`。另一 scope 同键可执行并只使用自己的凭证。 |
| 模拟供应商写入后抛错，使用原请求和同一幂等键重复调用 | 运行时返回并重放 500 `internal_error`。执行器仍只有一条写入。500 无法表达供应商写入状态。 |
| SDK 默认重试。网关完成写入后，传输层丢弃第一次成功响应。 | SDK 第二次返回成功。执行器记录两条写入。 |
| 撤销运行时令牌，再请求此前成功的同键回执 | 401。执行器无新增写入。 |

探针能证明网关一侧的去重行为和 SDK 重试风险。它使用本地合成执行器，未覆盖供应商真实 OAuth、容器/PostgreSQL、多副本、MCP 会话或真实事件投递。刷新、Trigger 权限、丢回执恢复和回调验证的补充测试见下节。接入决定见 [Open Connector 接入](../../04-integrations/open-connector.md)。

## 补充上游测试

Node 26.15.1 上三个测试文件共 83 项通过。第一次用默认五秒上限运行时，一个 Feishu 测试在首次加载供应商模块时超时。将上限改为 30 秒后，三组完整重跑通过。

```bash
npm --prefix "$scratch/upstream" test -- --testTimeout 30000 \
  src/oauth/oauth-credential-refresh-service.test.ts \
  src/server/actions/action-idempotency.test.ts \
  src/server/trigger-runtime.test.ts
```
