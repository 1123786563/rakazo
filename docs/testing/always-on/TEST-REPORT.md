# Always-on 验收记录

本轮主分支基线为 `7d0661133c46cc9b96427547dddbb82ea9eb6c54` 加本地 QA 修复，包含 `2014b3ed09`。数据库、模型和接收器都在隔离环境。通过的实验不自动授予试点资格。

## 放行范围

标准部署的 `apps/api/src/index.ts` 使用 `loadEnv()` 启动 `createApp`。通用试点配置 `goalTrial` 需要授权的空间、生产者、API 和 Worker 的兼容报告。单项的 `RAKAZO_GOAL_APPROVED_GROUP_TRIAL` 仅针对现有的组授权。配置和上线边界见[部署手册](DEPLOYMENT.md)。

| 验收点                         | 执行结果                                                                                                                                                                                       | 证据                                                                                                  |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| G01 代码与恢复全量             | 本轮逐文件核对 215 个文件，3,658/3,658 通过，无失败或跳过。框架时长合计 1,903.87 秒                                                                                                            | `.tmp/goals-qa.sRzhWj/{head.txt,suites.txt,previous-client.log,unit.json,postgres.json,restore.json}` |
| G01.0 普通空间的真实启动响应   | Chrome 和 Electron 独立登录。两个独立账号的两轮互通中，重启前后的用户、空间和线程 ID 与数据库一致，均明确返回 goalsEnabled=false                                                               | `.tmp/interop-qa/artifacts/{6f24a6,911ec7}/{before,after}.json`                                       |
| G01.V 两台手机使用同一试点账号 | Android APKsim 91.905 秒，iOS Maestro 180.932 秒，两端各触发一次 200 未授权许可，均可取消，无目标入库。含准备共 295.635 秒。执行前及撤下 Worker 报告后能力关闭。Web 和 Electron 按 CI 批次另计 | `.tmp/goals-ui.ZpXW1t/results.json`、`ios/result.xml`、`android-lists.json`                           |
| G01.W Worker 完成次序          | 三次独立执行，每次 12 次行锁实验。默认值 6 次都过早返回，生产配置 6 次都等到提交后返回。每个任务只调用一次处理函数                                                                             | `.tmp/goal-completion-{WkY5Os,xhySYx,HDy9Gs}/result.json`                                             |
| G01.L 新建环境完整实验         | 13 组顺次通过。回归组内 13 个测试文件 153/153 无跳过，末组 5 轮强制重启数据库                                                                                                                  | `.tmp/always-on-run-GRea5B/` 与 `.tmp/interop-qa/logs/ao-lab-fresh-4.log`                             |
| D02 真实部署组件交接           | API 停止，已运行的聊天重新排队且租约释放，Worker 在 API 仍关闭时完成同一个任务。恢复后历史一致。两次通过。使用通用聊天执行器，不能证明 Goals 试点已开通                                        | `.tmp/interop-qa/logs/topology-{3,4}.log`                                                             |
| G01.F 过期审批反向对照         | 错误时钟导致 deadline.beforeAnswer 返回 approved、conflict，而正确结果是 expired、conflict。恢复后五轮都返回正确结果。独立脚本复跑相同                                                         | `.tmp/interop-qa/artifacts/always-on-clock.json` 和 `.tmp/goal-deadline.9Wq6O9/result.json`           |
| D01 备份与事务导入             | PostgreSQL 18 独立项目的全量迁移后导出和损坏输入 2/2，13.42 秒                                                                                                                                 | `.tmp/backup-qa.4hiWJHKs/report.json`                                                                 |
| 两种 Compose 解析              | E2B 基础版和 Docker overlay 中 API、Worker、迁移与持久唤醒配置通过离线检查                                                                                                                     | `.tmp/interop-qa/logs/compose-2.log`                                                                  |
| 历史实验档案                   | 当前工作区核对历史档案时按预期拒绝来源不一致的文件。原提交的校验独立成功                                                                                                                       | `.tmp/interop-qa/logs/lab-current.log` 及 `lab-original-2.log`                                        |

时钟测试在内存中将审批裁决使用的实时时钟替换为事务起始时钟。原测试必须准确命中超时断言。第二进程在新库运行原始审批代码，36 种场景，五轮交替次序。实验中故意只依赖过期任务的 A 组每轮记录 23 次不应发生的模拟效果，重新判定期限和授权的 B 组每轮为 0。以上是实验对照数据，没有外部投递。不能据此推断线上事故率。

## 滚动部署与回档

本轮于 2026-12-29 在本地隔离环境运行 `run-always-on.sh`，三组报告均成功。单元结果也在跨端报告的单元总数里，不能重复相加。

| 组别         | 文件 |   通过 / 总数 |        时长 | 验证重点                                                                               |
| ------------ | ---: | ------------: | ----------: | -------------------------------------------------------------------------------------- |
| 单元         |   71 | 1,489 / 1,489 |    31.76 秒 | 状态、决策、权限和恢复规则                                                             |
| PostgreSQL   |  143 | 2,164 / 2,164 | 1,851.88 秒 | 包括旧客户端、进程中断与真实备份截止时间。强制终止后入口批次、检查点、交付恢复各跑五次 |
| 受保护的回档 |    1 |         5 / 5 |    20.23 秒 | 原键恢复前后效果数 1→1，查单一次，临时库清理后无残留                                   |

例如，`answer-crash.postgres.test.ts` 中断恢复项耗时 347.564 秒，`timed-recovery.postgres.test.ts` 整组 367.155 秒。用例等到真实接管时间，未缩短生产超时来加快通过。

复测脚本从归档提交 `5e4fa8b4d3233b2572e2043949ed5d98c73fbfea` 生成旧 Prisma 客户端，在新库上执行滚动版本对照。回档测试使用仓库自带的临时库入口，拥有只在验证过的独立库内执行恢复的保护。原首轮曾因缺少旧客户端和专用临时库而跳过或失败。历史基线 `33312b8409` 的 215 个文件和 3,660 条记录保留在 `.tmp/always-on-qa/`，不计入本轮数字。

## 归档差异与复现

`docs/super-agent/always-on/lab/verify.mjs` 在当前工作区拒绝历史 journey 对 `packages/db/src/threads/thread-ask.ts` 的旧指纹。保留原始报错。用原始提交 `2a3d712595` 的隔离源码副本生成对应 Prisma 后，原封不动的校验器通过。其可选参数均未提供，只能证明已保存归档内部匹配。未修改历史结果或摘要，详见 QA-X13。

在仓库根目录用支持的 Node、pnpm 和 Docker 依次执行。各运行目录与执行结果由脚本打印，避免并发生成 Prisma 客户端。定时对照的原始输出只保存在本机。

```bash
bash docs/testing/always-on/run-always-on.sh
bash docs/testing/always-on/check-deadline.sh
env -i PATH="$PATH" HOME="$HOME" NODE_ENV=test RAKAZO_ENV_FILE=none node --import tsx docs/testing/always-on/check-completion.mjs
env -i PATH="$PATH" HOME="$HOME" NODE_ENV=test RAKAZO_ENV_FILE=none node --conditions=rakazo-lab --import tsx docs/super-agent/always-on/lab/run.mjs --regression
bash docs/testing/cross-platform/check-backup.sh
bash docs/testing/cross-platform/check-deployment.sh
```

完整的试点投产还需在正式受控环境中验证客户端可见性、生产者和消费者的版本登记、关停、恢复、配额及真实外部接收方。只使用获批的账号和目标，参见[放行顺序](../../super-agent/always-on/rollout.md)。
