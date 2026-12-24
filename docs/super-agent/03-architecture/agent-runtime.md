# Agent Runtime

一次 Run 的流程是 `projection → context → Mastra candidate → structured validation → approval gate → Action dispatch → receipt → projection`。

Mastra bridge 的输入只有授权投影、能力描述、预算和当前 task。模型输出不能直接写数据库、调用连接器或启动电脑。所有工具调用先转换为 `CandidateAction`，再通过 `Action` 的稳定键和权限重算。

**Measured**　Mastra 实验在工具效果后注入故障时，直接依赖 workflow memory 会造成重复效果。Rakazo receipt 路径只产生一次接收端效果。跨进程生产恢复仍为 **unverified**。
