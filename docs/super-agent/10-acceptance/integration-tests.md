# 分层联调与验收操作

在仓库根执行。程序仅使用受控数据。不能把通过的样本读取、数据库替代表或界面组件树作为实机认证。每项输入与失败条件见 [场景](scenarios.md)。

```sh
set -eu
export PATH=/opt/homebrew/bin:$PATH
p=docs/super-agent
node "$p/05-contracts/check.mjs"
node "$p/03-architecture/transition-test.mjs"
node "$p/07-experiments/handoff/audit.mjs"
node "$p/07-experiments/handoff/restart-check.mjs"
node "$p/07-experiments/transport/check.mjs"
node "$p/07-experiments/alternatives/check.mjs"
node "$p/07-experiments/layout/compare.mjs"
node "$p/10-acceptance/run.mjs" all
for m in M0 M1 M2 M3 M4 M5 M6 M7 M8 M9 M10; do
  node "$p/10-acceptance/run.mjs" "$m"
done
```

[运行器](run.mjs) 重新读取原型记录，核对输入、作用域和反例。[观测格式](observation.ts) 只接受已枚举且按顺序到达的字段。每个场景拒绝重复序号、夹带私密字段、非法编号和缺开始标记四项变体。[本轮输出](results.json) 中 OBSERVED 指相应行为在限定条件下被观测到，PARTIAL 表示关键条件仍缺环，ISSUES 表示复现了失败。

```sh
p=docs/super-agent
node "$p/10-acceptance/run.mjs" E04
node "$p/10-acceptance/run.mjs" all --strict
node "$p/10-acceptance/run.mjs" all --production
```

严格模式发现部分证据或已知问题时退出 3。生产模式在此工具内固定拒绝并退出 2。研发完成后，候选版本必须在独立测试环境跑真正的场景任务，记录构建摘要、隔离环境指纹、角色、各设备软件版本、服务端提交顺序、真实接收方凭据和清理结果。TL 核对后在发布系统签收。不能修改归档让本工具签发通过。

## 哪些验证必须真正重跑

| 目标             | 环境与步骤                                                                                                                                              | 通过条件                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| 数据库兼容       | [临时库实验](../05-contracts/database.md) 使用已有开发数据库。再用上游实际表测试跨角色读取、旧清理与新计划混跑                                          | 同目标活动图最多一份，旧前端仍读到历史，撤权不返回，旧删除不可绕过未决效果检查    |
| 先行链           | 按 [启动说明](../07-experiments/handoff/README.md) 跑隔离 PoC。实机验收必须换成两个实体设备和独立登录，先执行批准再执行拒绝，两次使用全新的报告和动作号 | 主线程只有一次委托和一份最终成果。重启后接收方笔数分别为 1 和 0。两端文件哈希一致 |
| 工作区和桌面退出 | 上传三份服务器文件再退出 Electron。另在本机文件票场景关闭持有设备，撤权、修改源文件、重新授权                                                           | 第一组后台继续。第二组等待且禁止静默换源，核对摘要后恢复                          |
| 真实节点与连接   | [电脑](../02-technical-validation/cubesandbox.md) 和 [连接器](../02-technical-validation/open-connector.md) 使用独立测试租户与真实目标实例              | 旧帧不可写，文件回读正确，撤权后不再调用，半成功先查单，再次刷新只一份            |
| 三端             | Web 和 Desktop 正式 E2E 交给 CI。移动使用签名候选，测试系统通知、前后台、切换账号和设备离线后重复答复                                                   | 任何未授权客户端都看不到正文、凭证和缓存，拒绝不演变为同意，最终结果一致          |

完整重跑按每个实验的建库、清理和依赖说明执行。普通离线检查不会访问供应商、部署应用或产生外发。

## E08 追加的整进程终止

[新的待审批故障点](../07-experiments/handoff/api-restart.md)独立终止运行真实 Pi 和 RPC 的 API 进程。批准两次、拒绝两次。用 `node docs/super-agent/07-experiments/handoff/api-check.mjs` 复核。数据库、模型服务和文件目录均保留。E08 仍需在候选集群测跨节点接管、跨实例工作区和数据库故障。

## 取消时验证审批和隔离

[取消实验](../07-experiments/handoff/interrupt.md)把一次基础问答、两个受控子运行和另一账号的文件任务放在同一实例。按该文档可在两个临时数据库重跑。档案已接入 E01、E09 和 E15。前端需要重读活跃运行后使用共享选择器，历史块可能保留 pending。另一账号尝试停止和批准均返回 404，自身请求仍能取回文件。当前结果覆盖双登录与服务端隔离，不能代替在研目标和双真机重放。

## E16　受限报告卡

从仓库根运行 `node --import tsx docs/super-agent/07-experiments/a2ui/check.mjs` 复验原型和反例，再执行 `node docs/super-agent/10-acceptance/run.mjs E16`。若需重新安装 SDK 并跑独立窗口，按[复跑脚本](../07-experiments/a2ui/README.md)操作。原生组件与模拟写入均标记 PARTIAL。候选签收另需双登录事务竞争和两种手机系统的实际记录。
