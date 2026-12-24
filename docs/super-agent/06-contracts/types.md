# 类型契约

共享类型放 `packages/contracts/src`。使用现有 `Id`、`IsoDate`、`RunStatus` 和 Zod schema。客户端使用 projection 类型，worker 使用 domain 类型，adapter 使用 provider-neutral capability 类型。外部 provider 的原始类型不能穿透到产品 UI。
