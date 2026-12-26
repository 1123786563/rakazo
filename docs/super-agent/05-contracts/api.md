# 在本机联调一个服务

在已经安装工作区依赖的仓库根目录执行。Mock 只监听 `127.0.0.1`，使用固定的合成成员、三个测试资料和内存状态。无需数据库、模型、宿主机控制权、外部连接或产品进程。关闭进程即清空本轮状态。

## 启动和请求

```sh
p=docs/super-agent/05-contracts
TSX_DISABLE_CACHE=1 node --import tsx "$p/server.ts" 18761
```

终端输出 `http://127.0.0.1:18761` 即可连接。省略端口或传 `0` 时，由操作系统分配端口，使用终端打印的地址。第二个终端用以下命令取一个完整示例并提交两次。

```sh
base=http://127.0.0.1:18761
op=connectorProvider.execute
sample=$(curl -fsS "$base/v1/examples/$op")
curl -fsS -H 'Content-Type: application/json' --data "$sample" "$base/v1/call/$op"
curl -fsS -H 'Content-Type: application/json' --data "$sample" "$base/v1/call/$op"
```

第一次返回 `{"ok":true,"value":{"kind":"accepted","receiptRef":"a1"},"replayed":false}`，第二次只有 `replayed` 改为 `true`。这两个响应来自同一内存收据。把 `op` 换成[任一注册键](interfaces.ts#L65)即可复用命令。停止用 Ctrl+C。若要还原某行最初的状态，重启该实例。

### 分别启动三个替身

每条命令独占一个终端与一份状态。末尾参数只开放指定操作和它的样本。请求其他操作返回 404。也可以直接在 TypeScript 中导入[三个类](fakes.ts)。

```sh
p=docs/super-agent/05-contracts
TSX_DISABLE_CACHE=1 node --import tsx "$p/server.ts" 18762 agentRuntime.run
TSX_DISABLE_CACHE=1 node --import tsx "$p/server.ts" 18763 computerProvider.perform
TSX_DISABLE_CACHE=1 node --import tsx "$p/server.ts" 18764 connectorProvider.execute
```

| 替身               | 可以验证                                                                                                                         | 明确未接入                               |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| Fake Agent Runtime | `describe`、`run`、`abort`。读三条[合成日期](../07-experiments/assistant/sources.json)，实际计算 7 天和 8 天。输出第一帧后可取消 | 指令理解、真实模型、计量与恢复           |
| Fake Sandbox       | `acquire`、`transfer`、`view`、`perform`、`release`。输入只追加到内存，换手会更新 controlEpoch                                   | 宿主键鼠、进程、网络、屏幕或文件系统     |
| Fake Connector     | `discover`、`execute`、`lookup`。有接收计数、动作收据、回包丢失、查单权限与撤销                                                  | OAuth、真实账号、外部 API 和跨重启持久化 |

[测试数据](fixtures.ts)复用[原夹具](../06-contracts/fixtures.ts)。固定业务时钟为 `2026-12-16T00:00:00Z`。`a1` 是已授权的保存动作，`a2` 是已授权的隔离电脑输入，`a3` 是独立待答卡。回答 `a3` 不会重复执行前两项。报告含换行共 102 个 UTF-8 字节，与[首轮真实产品送达实验](../07-experiments/product/delivery.md)的文件分开。

## 本地 HTTP 格式

| 方法及路径                        | 输入                                                                        | 返回                                                             |
| --------------------------------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `GET /v1/examples/{operation}`    | [交接表](interfaces.md)中注册的键，区分大小写                               | 当前操作的合成 requestId 和 input。样本不随执行进度重写          |
| `POST /v1/call/{operation}`       | `application/json`。严格对象 `{requestId,input,control?}`，最多 65,536 字节 | 成功为 200 和 `{ok:true,value,replayed}`。拒绝见下表             |
| `DELETE /v1/requests/{requestId}` | 正在处理的本次请求号，无正文                                                | 202 表示已发送中止信号。不存在或已结束返回 404。已提交的事实保留 |

`requestId` 用来定位在途请求。同一时刻在同一实例内不能重复。写入去重取[各操作业务键](interfaces.md)，重试可以换请求号。成功写入后保留首个返回值。相同键且内容不同返回冲突。相同读请求会再次鉴权并读当前值，故 `replayed` 仍为 false。不能把重放的旧收据写回较新的界面。

仅在注入故障时传 `control`。`delayMs` 取 0 至 10000，默认 0。`timeoutMs` 取 1 至 15000，默认 15000。它们均为实际计时器的毫秒参数，不能带入产品接口。以下请求在派发前到期，返回 408 与 `TIMEOUT`。

```sh
curl -sS -H 'Content-Type: application/json' --data '{
  "requestId":"late",
  "input":{"goalId":"g1","after":null,"limit":1},
  "control":{"delayMs":10000,"timeoutMs":5}
}' "$base/v1/call/eventStore.read"
```

要复现取消，将 `requestId` 换成 `stop1`，删除 `timeoutMs` 字段并保留 `delayMs`。在请求未结束时用另一终端执行 `curl -X DELETE http://127.0.0.1:18761/v1/requests/stop1`。[验证脚本](verify.ts)先等待服务器发出 HTTP 102，确认已登记，再实际发 DELETE。原请求收到 409 与 `CANCELLED`。此处中止一次联调请求。正式产品停止目标走在研 `goals.command` 的 `stop`，关闭界面不会停止目标。

### 如何读失败

失败体只有 `{"ok":false,"code":"STALE_REVISION","retryable":false}` 这类安全字段。业务拒绝继承仓库的 [ClientError](../../../packages/core/src/primitives/client-error.ts)。本地状态码和超时注入属于测试传输。正式 RPC 遵守[领域错误表](../06-contracts/errors.md)与已有 transport。

| HTTP | code                                              | 下一步                                               |
| ---- | ------------------------------------------------- | ---------------------------------------------------- |
| 400  | INVALID_INPUT                                     | 检查字段、额外键、版本、图结构、字节上限与 JSON 编码 |
| 403  | MISSING_SCOPE、REAUTH_REQUIRED                    | 补充授权或重连后重新检查绑定，不能换备用账号重放     |
| 404  | NOT_VISIBLE                                       | 停止读取并清理当前范围。无权和不存在不加区分         |
| 409  | STALE_REVISION、ALREADY_ANSWERED、INTENT_CONFLICT | 回读原决定或当前版本。旧批准禁止自动改版重提         |
| 409  | RESOURCE_BUSY、CANCELLED                          | 前者只在条件恢复后同键继续。后者尊重中止             |
| 408  | TIMEOUT                                           | 这里仅证明派发前中断。重试保持原业务键               |
| 422  | INVALID_PLAN、EVIDENCE_INVALID                    | 拒绝合法结构里越权的提案、失真来源或字节             |
| 500  | INTERNAL                                          | 记录服务端故障，响应不含栈、原始输入或外部详情       |

仅 `RESOURCE_BUSY` 和本地派发前 `TIMEOUT` 标为可重试。对外动作若可能已经生效，返回 `EffectResult.kind = "uncertain"`。此时传输可以是 200。先独立核验查单权，再按原 actionId 查证。无查证途径就保留待核对，禁止自动重发。见[实际丢回包对照](samples.json#L1403)。

## 如何复跑

最短检查从根目录运行。第一条只验证本地行为及留存样本。第二条另做严格类型检查，启动四个独立 CLI 进程，执行 Prisma 校验和迁移差异检查。两条都不依赖运行中的产品。

```sh
p=docs/super-agent/05-contracts
TSX_DISABLE_CACHE=1 node --import tsx "$p/verify.ts" --check
node "$p/check.mjs"
```

[原始样本](samples.json)按操作名索引。每项 `normal.request` 为完整请求。`error.patch` 浅覆盖其 input。`cancelled` 和 `timeout` 使用相同 input，改用所列 requestId、control。`idempotent` 用新请求号重发正常 input。每项均保留实测 HTTP 状态与响应体。取消另含中止请求的响应码。去掉 `--check` 会将新采集的 JSON 输出到终端，不改动证据文件。

### 带 PostgreSQL 和 AG-UI 的完整复跑

只在[已有共享测试实例](../07-experiments/postgres/shared.mjs)运行时加 `--postgres`。`--bridge` 指向首轮[编解码实验](../07-experiments/bridge/README.md)的独立依赖目录。已有该目录时可直接使用。以下命令在新的临时目录安装同一锁文件，需要访问 npm 或具备本机缓存。不会改根依赖。

```sh
set -eu
p=docs/super-agent/05-contracts
scratch=.tmp/sa-audit/phase2/contracts
mkdir -p "$scratch"
bridge=$(mktemp -d "$scratch/bridge.XXXXXXXX")
cp docs/super-agent/07-experiments/bridge/{ag-ui.mjs,package.json,package-lock.json} "$bridge/"
npm ci --prefix "$bridge" --ignore-scripts --no-audit --no-fund
node "$p/check.mjs" --postgres --bridge "$bridge" > "$scratch/round1.json"
node "$p/check.mjs" --postgres --bridge "$bridge" > "$scratch/round2.json"
cmp "$scratch/round1.json" "$scratch/round2.json"
node_modules/.bin/biome check "$p"
PYTHONPATH=docs/super-agent/11-acceptance python3 -B -c 'import links; links.base /= "05-contracts"; raise SystemExit(links.check())'
```

[运行记录](verification.json)来自两次独立进程的相同输出。每轮为每一行起新监听端口、清空收据和状态，执行 14 × 5 种样本。另查撤权后读旧收据、两端答复、越权票据、陈旧图、循环依赖、同键异载和丢回包。脚本对比实际状态、字节、动作次数和错误码。任一不符即非零退出。无耗时排名，计时器参数不能推算服务延迟。

### 环境和发布界限

- 本轮使用 Node 26.15.1、TypeScript 7.0.2、tsx 4.23.16、Biome 2.6.6 和 Zod 4.6.7。来源为[仓库依赖锁](../../../pnpm-lock.yaml)与[共享契约包](../../../packages/contracts/package.json)。启动时由 tsx 处理已有核心类型的 TypeScript 语法。
- [本地服务器](server.ts)拒绝错误 Host、Origin、Cookie 和 Authorization。它只有一个模拟成员，不提供认证。不要放在反向代理后或填入真实凭据。仅需要本机 CLI 联调时不建立跨域入口。
- 生产由登录上下文派生空间和成员，前端仅发送意图。AuthorizedCall、租约、运行凭据、内部命令和示例路由都留在服务端。生产接入仍要验证多进程认领、真实供应方、数据库事务、崩溃后的持久收据和客户端重连。

## 普通报告选择

复用 [threads.answer](../../../apps/api/src/routes/threads.ts#L846) 与 [原写事务](../../../packages/db/src/threads/thread-ask.ts#L202)。候选契约 [SurfaceRequest](surface.ts) 仅在服务端与客户端声明模板后接受，外层 runId、messageId、expectedThreadId、clientNonce 必须分别等于内层目标和 nonce。原始动作不包含审批凭据。

```json
{
  "botId": "reporter",
  "runId": "r1",
  "messageId": "m1",
  "expectedThreadId": "t1",
  "clientNonce": "c1",
  "answer": {
    "surface": {
      "target": {
        "scope": "aud1",
        "threadId": "t1",
        "runId": "r1",
        "messageId": "m1",
        "surfaceId": "s1",
        "profile": "rk-report-1",
        "revision": 2
      },
      "nonce": "c1",
      "version": "1.0",
      "action": {
        "surfaceId": "s1",
        "sourceComponentId": "table",
        "name": "chooseFormat",
        "timestamp": "2026-12-25T00:00:00.000Z",
        "context": {}
      }
    }
  }
}
```

服务端在普通问题的原事务内验证当前权限、成员代际、目标、版本与候选选项。校验后才转换为原 selectedIds。对外仍返回原有成功确认，客户端随后按权限读取结果。SurfacePort 中的 selected 和 replayed 属于内部回执，禁止向未获授权端披露。结构无效为 400，无权为 404，已改选或冲突为 409。取消或超时不保证远端未提交，只能按原键回读。滚动发布遇到旧实例时不得自动转换为旧格式重试。[真实旧输入解析实验](../07-experiments/a2ui/compat.mjs)证明顶层未知字段会被忽略，所以上述互斥新分支是必要的。
