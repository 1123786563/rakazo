# 依赖图

```mermaid
graph LR
  A[共享契约] --> B[计划与目标]
  A --> C[Agent Runtime]
  A --> D[执行与恢复]
  A --> E[事件与同步]
  B --> F[assistant-ui/Web]
  C --> G[CubeSandbox]
  A --> H[Open Connector]
  E --> I[Electron/Web]
  E --> J[Expo/Mobile]
  D --> E
  D --> H
  G --> I
  H --> B
```

具体卡片依赖以 `tasks.json` 为准。校验器会拒绝缺失依赖、循环依赖和无序共享文件写入。
