# 双线收尾与只读准备

统一入口已迁到 [Rakazo 工程编排](../../../../engineering/README.md)。从仓库根目录运行 `pnpm orchestrate report --live` 生成本轮任务书、证据索引、排程与看板。使用 `pnpm orchestrate start --prepare` 预览只读工作包。计费与 Always-on 仍由各自原生台账签收。

旧的 `prepare.py`、`queue_prep.py` 和 `native.mjs` 只保留命令兼容。旧快照在自己的目录内演练，不能给业务任务授权。若已有旧版准备数据库，先用旧版程序收尾并归档该目录，再开启新轮次。不要同时从两处派工。

[工程项目](../../../../projects/README.md) · [原生交接条件](../../../08-planning/handoff.md) · [审核与数据库隔离](../agents/README.md)
