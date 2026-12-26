# 争抢同一台电脑和清理未登记实例

**范围**　PoC-04 的控制权补验。真实组件为 Node 26.15.1、[SDK 0.9.1](../computer/package.json)、PostgreSQL 18.7 的四个连接和独立创建进程。控制面为本机 HTTP 替身，数据库表位于一次性测试库。本试验不验证虚拟机内部隔离。

**问题与输入**　两位任务同时请求同一资源，另一项请求另一资源。随后旧控制通道跨越暂停、用户接管、失效、交还与重新观察。另让一个进程在创建请求返回后、保存实例标识前被杀死。比较仅记实例标识和事先记录分配意图的恢复边界。

**判据**　同资源只有一个获得者，其他资源能立即使用。只有当前持有者且授权世代有效、已经重新观察才能输入。独立清理器竞争只能一方处理孤儿，仍然活跃的环境不能被删除，正常回收后总数须为零。任一越权写或误删即失败。

```sh
set -eu
export PATH=/opt/homebrew/bin:$PATH
p=docs/super-agent/07-experiments
work=$(mktemp -d)
cp "$p/computer/package.json" "$p/computer/package-lock.json" "$work/"
npm ci --prefix "$work" --ignore-scripts --no-audit --no-fund
node "$p/postgres/shared.mjs" A node "$p/contention/run.mjs" "$work" > "$work/result.json"
node "$p/verify-json.mjs" "$p/contention/first.json" "$work/result.json"
```

[原型](run.mjs) · [第一次失败](first-failure.txt) · [第一次完整记录](first.json) · [第二次完整记录](repeat.json)

第一次的服务替身漏掉 SDK 在暂停响应后进行的按实例读取，出现 HTTP 400。补齐该操作再走 connect、list、DELETE。两轮均观测到资源领取行数 `[1,0,1]`，输入检查 `[0,0,1,0,0,1]`，两清理器领取 `[0,1]`。创建者收到 SIGKILL 后保留 cube-0，按元数据找到遗留实例，最终剩余数为 0，再连接被拒。

**决策**　先提交具备稳定分配键和短期限的意图，创建时带上可核对的供应商标签。回收只处理本租户、本分配键和过期代次，执行前重验。实例不存在可结束，查询超时保持待核对。真实集群必须验证标签可检索、主机失败、镜像升级、TTL 和输入网关。旧 PTY 在分离后仍可写的 [独立实验](../EXP-08.md) 保留为阻止开放控制的反例。
