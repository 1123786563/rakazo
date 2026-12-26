# 两个子运行与一项待批操作同时取消

本机 2026 年 12 月 25 日。两次新库均使用 Node 26.15.1、PostgreSQL 18.7、真实 Rakazo createApp、Pi、同库两个服务实例、两个独立账号和空间。工具协议响应使用 [确定性模型](interrupt.mjs)，电脑与 CRM 使用合成实现。只暂停两次模型 HTTP 响应以控制顺序。这个实验测授权、取消传播和同库隔离，不能评价推理质量。

## 故障点

1. 账号 B 先发送纯问答。控制器记录开始前后的 Task、Run、工具和可见回复。随后 A 启动两个真实 run_subagent，两个模型请求都到达后暂缓响应，父运行请求 CRM_CREATE_NOTE。临时库中的触发器在 waiting_input 提交后发空通知。确定两个子运行均处于 running 再操作。
2. B 尝试停止 A 并批准 A 的操作。A 的另一会话调用 [threads.stop](../../../../apps/api/src/routes/threads.ts#L534)。同时 B 使用与 A 相同的 clientNonce 提交自己的一份文件。服务端在 [线程事务](../../../../packages/adapters/src/runs/lifecycle/thread-stop.ts#L60)锁定范围并取消关联运行。
3. A 的旧会话提交原来的批准，再重复停止。释放两个迟到的子结果并等待执行进程空闲。读取最终运行、外部效果和附件。账号 B 自取与 A 跨空间下载需要返回不同结果。

## 实际观测

| 检查       | [第一轮](evidence/cancel-first.json)   | [第二轮](evidence/cancel-second.json) | 判断                                                                                                          |
| ---------- | -------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| 直接回复   | 一条回复，零工具                       | 相同                                  | 真实路径仍创建一个 Task 和一个 Run，用作正常对话容器。没有 helper，不能将“没有额外任务”理解为不落任何执行记录 |
| 冻结点     | 两个 running，一个 waiting_input       | 相同                                  | 三个对象同时处于可取消范围                                                                                    |
| 跨账号控制 | 停止和答复均 404                       | 相同                                  | 其他用户无法操作                                                                                              |
| 原用户控制 | 停止 200、重复 200、过期答复 409       | 相同                                  | 旧操作未被执行                                                                                                |
| 迟到回传   | 三个 cancelled，零回调、零备注         | 相同                                  | 没有产生新的父运行或外部写                                                                                    |
| 可审批性   | 历史 pending 仍有一条，可答从 1 变为 0 | 相同                                  | 必须同时读取历史和活跃运行                                                                                    |
| 同名请求   | B 完成，附件一份，本人 200、异账号 404 | 相同                                  | 同一 nonce 跨账号不会复用其他空间结果。两种请求使用不同的任务和会话                                           |

[首轮失败](evidence/cancel-initial.txt)是试验把历史 pending 数预期为零。该检查不符合产品契约。[共享选择器](../../../../packages/core/src/asks/answerable-ask.ts#L13)根据本人当前活跃 Run、状态和消息块决定可答集合。[Web](../../../../apps/web/src/pages/shell/chat/use-transcript-view.ts#L48)及[移动端](../../../../apps/mobile/components/thread/thread-rows.tsx#L160)均调用它。两轮复验把历史上仍有 pending 和当前不能再批准同时作为断言。遇到显示历史重放时关闭按钮并重新授权读取。服务端仍以授权重验和 409 防止重复效果。

## 复验

```sh
set -eu
export PATH=/opt/homebrew/bin:$PATH
e=docs/super-agent/07-experiments
out=$(mktemp -d)
for i in 1 2; do
  node "$e/postgres/shared.mjs" A node "$e/handoff/launch.mjs" --cancel > "$out/cancel-$i.json"
done
cmp "$out/cancel-1.json" "$out/cancel-2.json"
node docs/super-agent/10-acceptance/run.mjs E09
```

只在已有共享 PostgreSQL 的受控临时库执行。触发器属于单次测试库，清库即释放。仍未验证在研 Goal 成员撤销、两个实体设备上的缓存清理和真实供应商的发出前中断。E01、E09、E15 继续标记 PARTIAL。
