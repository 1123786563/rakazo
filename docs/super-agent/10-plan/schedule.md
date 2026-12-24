# 十人并行排期

完整任务表见 [`09-tasks/index.md`](../09-tasks/index.md)。所有任务均按依赖和共享文件顺序排定。

```mermaid
gantt
  title Super Agent 交付排期
  dateFormat  YYYY-MM-DD HH:mm
  axisFormat  %m-%d %H:%M
  section 共享
  A 共享契约 :a, 2026-12-28 09:00, 6h
  section 核心
  B 计划 :b, after a, 6h
  C Runtime :c, after a, 6h
  D 执行恢复 :d, after a, 6h
  E 事件同步 :e, after d, 4h
  section 客户端与适配器
  F Chat UI :f, after e, 8h
  G Cube :g, after a, 8h
  H Connector :h, after a, 8h
  I Web Electron :i, after e, 5h
  J Mobile :j, after e, 5h
```
