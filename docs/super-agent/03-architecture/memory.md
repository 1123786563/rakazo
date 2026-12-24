# 记忆

短期上下文来自当前 Goal、Batch、Task 和最近投影。长期记忆复用 `packages/memory/src/index.ts` 的存储和提交路径。每次 Run 重新选择最小相关记忆，敏感资料按成员和 Space 过滤。
