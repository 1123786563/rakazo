# 生产代码候选复查表

[返回源码调查](../01-current-architecture.md) · 基线 `27b867fdb1`。按已跟踪的 TS、TSX、Prisma、Rust 源码建立检索索引，表中数字是该类首个命中行和匹配次数。逐项业务判断以 01 和 13 为准。排除了常见测试、生成物和本地化资源。迁移 SQL 单列于 [08](../08-database-design.md)。

包括站外代付、上游美元采购、营销及非计费同名项，用于防止误改。未命中不能证明没有间接依赖。**不要按此表机械改名**。总计 155 个候选文件。

- 目录用 `MODEL_CREDIT_OFFERINGS|modelCreditOfferings\(|approvedModelCreditOffering\(|cheapestModelCreditOffering\(|availableModelCreditOfferings\(` 匹配。
- 金额用 `costUsd|[a-zA-Z]+Usd\b|[a-zA-Z]+Cents\b|MICROS_PER_DOLLAR|\b(?:usd|USD)\b` 匹配。
- 账本用 `balanceMicros|amountMicros|availableMicros|creditOfferingId|modelCreditCapMicros|[Mm]odelCreditEntry|billing_audit_events` 匹配。
- 渠道用 `BillingProvider|purchaseCredits|createCreditCheckout|[Bb]illingWebhook|startStorePurchase|setMonthlyCredits|[Bb]yokCheckout|[Ss]yncStorePurchase|StoreBillingProvider` 匹配。

## apps/api

| 文件                                                                                                              | 首行与出现次数                                       |
| ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| [apps/api/src/account/onboarding-checklist.ts](../../../apps/api/src/account/onboarding-checklist.ts)             | 金额 61 等 12 处、账本 137                           |
| [apps/api/src/app.ts](../../../apps/api/src/app.ts)                                                               | 渠道 5 等 2 处                                       |
| [apps/api/src/auth/access-grants.ts](../../../apps/api/src/auth/access-grants.ts)                                 | 金额 24 等 10 处                                     |
| [apps/api/src/billing/activate-byok-plan.ts](../../../apps/api/src/billing/activate-byok-plan.ts)                 | 金额 23、账本 40                                     |
| [apps/api/src/billing/billing-service.ts](../../../apps/api/src/billing/billing-service.ts)                       | 金额 32 等 3 处、渠道 30 等 4 处                     |
| [apps/api/src/billing/billing-webhook.ts](../../../apps/api/src/billing/billing-webhook.ts)                       | 渠道 1 等 5 处                                       |
| [apps/api/src/billing/billing.ts](../../../apps/api/src/billing/billing.ts)                                       | 金额 32 等 37 处、账本 235 等 5 处、渠道 4 等 15 处  |
| [apps/api/src/billing/byok-plan-changes.ts](../../../apps/api/src/billing/byok-plan-changes.ts)                   | 金额 7 等 13 处、渠道 1 等 2 处                      |
| [apps/api/src/billing/byok-terms.ts](../../../apps/api/src/billing/byok-terms.ts)                                 | 金额 6 等 30 处                                      |
| [apps/api/src/billing/credit-amounts.ts](../../../apps/api/src/billing/credit-amounts.ts)                         | 金额 54 等 2 处、账本 31 等 2 处                     |
| [apps/api/src/billing/credit-codes.ts](../../../apps/api/src/billing/credit-codes.ts)                             | 金额 3 等 5 处                                       |
| [apps/api/src/billing/monthly-credits.ts](../../../apps/api/src/billing/monthly-credits.ts)                       | 金额 20 等 9 处、渠道 1 等 3 处                      |
| [apps/api/src/billing/partner-sales.ts](../../../apps/api/src/billing/partner-sales.ts)                           | 金额 149 等 3 处、渠道 1 等 2 处                     |
| [apps/api/src/billing/plan-start-emails.ts](../../../apps/api/src/billing/plan-start-emails.ts)                   | 金额 26                                              |
| [apps/api/src/billing/provider.ts](../../../apps/api/src/billing/provider.ts)                                     | 渠道 1 等 6 处                                       |
| [apps/api/src/billing/referrals.ts](../../../apps/api/src/billing/referrals.ts)                                   | 金额 32 等 6 处、渠道 2 等 2 处                      |
| [apps/api/src/billing/seat-count.ts](../../../apps/api/src/billing/seat-count.ts)                                 | 金额 20 等 2 处、渠道 1 等 2 处                      |
| [apps/api/src/billing/store-billing.ts](../../../apps/api/src/billing/store-billing.ts)                           | 渠道 3 等 8 处                                       |
| [apps/api/src/bots/model-pins.ts](../../../apps/api/src/bots/model-pins.ts)                                       | 账本 180                                             |
| [apps/api/src/cli/admin/account-delete.ts](../../../apps/api/src/cli/admin/account-delete.ts)                     | 渠道 35 等 2 处                                      |
| [apps/api/src/cli/admin/billing-commands.ts](../../../apps/api/src/cli/admin/billing-commands.ts)                 | 金额 200 等 16 处、账本 231 等 13 处、渠道 1 等 4 处 |
| [apps/api/src/cli/admin/billing-provider.ts](../../../apps/api/src/cli/admin/billing-provider.ts)                 | 渠道 1 等 5 处                                       |
| [apps/api/src/cli/admin/model-credit-requeue.ts](../../../apps/api/src/cli/admin/model-credit-requeue.ts)         | 金额 56 等 2 处                                      |
| [apps/api/src/cli/computer-allowance.ts](../../../apps/api/src/cli/computer-allowance.ts)                         | 金额 1 等 12 处                                      |
| [apps/api/src/cli/model-credit-cap.ts](../../../apps/api/src/cli/model-credit-cap.ts)                             | 金额 1 等 6 处                                       |
| [apps/api/src/cli/space-transfer/transfer-tables.ts](../../../apps/api/src/cli/space-transfer/transfer-tables.ts) | 账本 361                                             |
| [apps/api/src/computers/home-retention.ts](../../../apps/api/src/computers/home-retention.ts)                     | 账本 27 等 3 处                                      |
| [apps/api/src/models/deployment-model-settings.ts](../../../apps/api/src/models/deployment-model-settings.ts)     | 目录 49                                              |
| [apps/api/src/routes/account.ts](../../../apps/api/src/routes/account.ts)                                         | 金额 212 等 4 处、账本 936 等 2 处、渠道 206 等 9 处 |
| [apps/api/src/routes/content.ts](../../../apps/api/src/routes/content.ts)                                         | 金额 180 等 8 处                                     |
| [apps/api/src/routes/context.ts](../../../apps/api/src/routes/context.ts)                                         | 目录 216 等 7 处、账本 338 等 12 处                  |
| [apps/api/src/routes/models.ts](../../../apps/api/src/routes/models.ts)                                           | 账本 307 等 7 处                                     |
| [apps/api/src/routes/organizations.ts](../../../apps/api/src/routes/organizations.ts)                             | 金额 193 等 2 处                                     |
| [apps/api/src/routes/shared.ts](../../../apps/api/src/routes/shared.ts)                                           | 金额 21 等 2 处                                      |
| [apps/api/src/threads/thread-image-admission.ts](../../../apps/api/src/threads/thread-image-admission.ts)         | 账本 207                                             |

## apps/exact

| 文件                                                                                            | 首行与出现次数                     |
| ----------------------------------------------------------------------------------------------- | ---------------------------------- |
| [apps/exact/logic/billing/billing.ts](../../../apps/exact/logic/billing/billing.ts)             | 金额 18 等 36 处、渠道 320 等 2 处 |
| [apps/exact/logic/invites/invites.ts](../../../apps/exact/logic/invites/invites.ts)             | 金额 136 等 4 处                   |
| [apps/exact/logic/models/models.ts](../../../apps/exact/logic/models/models.ts)                 | 账本 140 等 3 处                   |
| [apps/exact/logic/onboarding/onboarding.ts](../../../apps/exact/logic/onboarding/onboarding.ts) | 金额 52                            |
| [apps/exact/logic/settings/approvals.ts](../../../apps/exact/logic/settings/approvals.ts)       | 金额 47 等 3 处                    |
| [apps/exact/logic/usage/usage.ts](../../../apps/exact/logic/usage/usage.ts)                     | 金额 104 等 4 处                   |

## apps/mobile

| 文件                                                                                                                    | 首行与出现次数                     |
| ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| [apps/mobile/app/(settings)/account.tsx](../../../apps/mobile/app/%28settings%29/account.tsx)                           | 金额 13 等 21 处                   |
| [apps/mobile/app/(settings)/billing.tsx](../../../apps/mobile/app/%28settings%29/billing.tsx)                           | 金额 19 等 46 处、渠道 461 等 2 处 |
| [apps/mobile/app/(settings)/organization/members.tsx](../../../apps/mobile/app/%28settings%29/organization/members.tsx) | 金额 112 等 8 处                   |
| [apps/mobile/app/(settings)/spending-limit.tsx](../../../apps/mobile/app/%28settings%29/spending-limit.tsx)             | 金额 90 等 2 处                    |
| [apps/mobile/app/paywall.tsx](../../../apps/mobile/app/paywall.tsx)                                                     | 金额 192 等 20 处、渠道 191        |
| [apps/mobile/components/inbox/onboarding-checklist.tsx](../../../apps/mobile/components/inbox/onboarding-checklist.tsx) | 金额 306 等 4 处                   |
| [apps/mobile/components/models/model-role-settings.tsx](../../../apps/mobile/components/models/model-role-settings.tsx) | 账本 298 等 6 处                   |
| [apps/mobile/lib/billing/billing.ts](../../../apps/mobile/lib/billing/billing.ts)                                       | 金额 19 等 4 处                    |
| [apps/mobile/lib/billing/store-purchase.ts](../../../apps/mobile/lib/billing/store-purchase.ts)                         | 渠道 73                            |

## apps/web

| 文件                                                                                                                                      | 首行与出现次数                     |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| [apps/web/src/components/account/OnboardingChecklist.tsx](../../../apps/web/src/components/account/OnboardingChecklist.tsx)               | 金额 210 等 2 处                   |
| [apps/web/src/components/billing/CreditChoice.tsx](../../../apps/web/src/components/billing/CreditChoice.tsx)                             | 金额 93 等 25 处、渠道 175         |
| [apps/web/src/components/billing/ModelCredits.tsx](../../../apps/web/src/components/billing/ModelCredits.tsx)                             | 金额 17 等 56 处、渠道 509 等 3 处 |
| [apps/web/src/components/billing/PlanControls.tsx](../../../apps/web/src/components/billing/PlanControls.tsx)                             | 金额 15 等 10 处                   |
| [apps/web/src/components/billing/PlanUsage.tsx](../../../apps/web/src/components/billing/PlanUsage.tsx)                                   | 金额 3 等 28 处                    |
| [apps/web/src/components/billing/SpendingLimitSettings.tsx](../../../apps/web/src/components/billing/SpendingLimitSettings.tsx)           | 金额 60                            |
| [apps/web/src/components/billing/SubscriptionGate.tsx](../../../apps/web/src/components/billing/SubscriptionGate.tsx)                     | 金额 124 等 6 处                   |
| [apps/web/src/components/spaces/OrganizationMembersSettings.tsx](../../../apps/web/src/components/spaces/OrganizationMembersSettings.tsx) | 金额 103 等 8 处                   |
| [apps/web/src/pages/auth/AdminAccessPage.tsx](../../../apps/web/src/pages/auth/AdminAccessPage.tsx)                                       | 金额 91 等 8 处                    |
| [apps/web/src/pages/auth/Paywall.tsx](../../../apps/web/src/pages/auth/Paywall.tsx)                                                       | 金额 34 等 2 处                    |
| [apps/web/src/pages/auth/Redeem.tsx](../../../apps/web/src/pages/auth/Redeem.tsx)                                                         | 金额 41 等 3 处                    |
| [apps/web/src/pages/model-settings/ModelRoleSettings.tsx](../../../apps/web/src/pages/model-settings/ModelRoleSettings.tsx)               | 账本 114 等 7 处                   |
| [apps/web/src/pages/model-settings/role-model-picker.tsx](../../../apps/web/src/pages/model-settings/role-model-picker.tsx)               | 账本 28 等 6 处                    |
| [apps/web/src/pages/onboarding/use-onboarding-model.ts](../../../apps/web/src/pages/onboarding/use-onboarding-model.ts)                   | 金额 38 等 5 处、渠道 309          |
| [apps/web/src/pages/settings/UsageSettingsPanel.tsx](../../../apps/web/src/pages/settings/UsageSettingsPanel.tsx)                         | 金额 222 等 4 处                   |

## apps/www

| 文件                                                                        | 首行与出现次数    |
| --------------------------------------------------------------------------- | ----------------- |
| [apps/www/src/i18n/demo.ts](../../../apps/www/src/i18n/demo.ts)             | 金额 3804 等 8 处 |
| [apps/www/src/pricing.ts](../../../apps/www/src/pricing.ts)                 | 金额 4 等 26 处   |
| [apps/www/src/structured-data.ts](../../../apps/www/src/structured-data.ts) | 金额 107 等 9 处  |

## packages/adapter-kit

| 文件                                                                                                | 首行与出现次数                    |
| --------------------------------------------------------------------------------------------------- | --------------------------------- |
| [packages/adapter-kit/src/agent-runtime.ts](../../../packages/adapter-kit/src/agent-runtime.ts)     | 金额 142 等 3 处                  |
| [packages/adapter-kit/src/billing.ts](../../../packages/adapter-kit/src/billing.ts)                 | 金额 30 等 9 处、渠道 72 等 2 处  |
| [packages/adapter-kit/src/interfaces.ts](../../../packages/adapter-kit/src/interfaces.ts)           | 金额 755 等 2 处、渠道 10 等 6 处 |
| [packages/adapter-kit/src/paid-services.ts](../../../packages/adapter-kit/src/paid-services.ts)     | 金额 20 等 4 处                   |
| [packages/adapter-kit/src/partner-program.ts](../../../packages/adapter-kit/src/partner-program.ts) | 金额 18                           |
| [packages/adapter-kit/src/payments.ts](../../../packages/adapter-kit/src/payments.ts)               | 金额 62                           |

## packages/adapters

| 文件                                                                                                                                                              | 首行与出现次数                            |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| [packages/adapters/src/approvals/auto-review-backups.ts](../../../packages/adapters/src/approvals/auto-review-backups.ts)                                         | 账本 29                                   |
| [packages/adapters/src/approvals/auto-review.ts](../../../packages/adapters/src/approvals/auto-review.ts)                                                         | 账本 43                                   |
| [packages/adapters/src/approvals/http-decisions.ts](../../../packages/adapters/src/approvals/http-decisions.ts)                                                   | 金额 77 等 4 处                           |
| [packages/adapters/src/approvals/operator-review-usage.ts](../../../packages/adapters/src/approvals/operator-review-usage.ts)                                     | 金额 59 等 3 处                           |
| [packages/adapters/src/billing/billing-emulator.ts](../../../packages/adapters/src/billing/billing-emulator.ts)                                                   | 金额 64 等 26 处、渠道 2 等 15 处         |
| [packages/adapters/src/billing/read-usage.ts](../../../packages/adapters/src/billing/read-usage.ts)                                                               | 金额 14 等 10 处                          |
| [packages/adapters/src/computers/sandbox/sandbox-allowance.ts](../../../packages/adapters/src/computers/sandbox/sandbox-allowance.ts)                             | 金额 10 等 3 处                           |
| [packages/adapters/src/email/lifecycle-email.ts](../../../packages/adapters/src/email/lifecycle-email.ts)                                                         | 金额 48 等 2 处、账本 52 等 2 处          |
| [packages/adapters/src/index.ts](../../../packages/adapters/src/index.ts)                                                                                         | 渠道 242 等 3 处                          |
| [packages/adapters/src/media/media-generation-tools.ts](../../../packages/adapters/src/media/media-generation-tools.ts)                                           | 账本 47 等 2 处                           |
| [packages/adapters/src/media/media-spend.ts](../../../packages/adapters/src/media/media-spend.ts)                                                                 | 金额 37                                   |
| [packages/adapters/src/messaging/team-chat/team-chat-judge.ts](../../../packages/adapters/src/messaging/team-chat/team-chat-judge.ts)                             | 目录 254 等 5 处、账本 261 等 2 处        |
| [packages/adapters/src/model-credits/offerings.ts](../../../packages/adapters/src/model-credits/offerings.ts)                                                     | 目录 53 等 7 处、金额 111、账本 116       |
| [packages/adapters/src/model-credits/routing.ts](../../../packages/adapters/src/model-credits/routing.ts)                                                         | 目录 169 等 5 处                          |
| [packages/adapters/src/models/credits/model-credit-observer.ts](../../../packages/adapters/src/models/credits/model-credit-observer.ts)                           | 目录 44、金额 62 等 4 处、账本 40 等 2 处 |
| [packages/adapters/src/models/credits/model-credit-reconciler.ts](../../../packages/adapters/src/models/credits/model-credit-reconciler.ts)                       | 金额 7 等 15 处、账本 56 等 22 处         |
| [packages/adapters/src/models/deployment-model.ts](../../../packages/adapters/src/models/deployment-model.ts)                                                     | 目录 45 等 2 处                           |
| [packages/adapters/src/models/endpoints/listed-model-details.ts](../../../packages/adapters/src/models/endpoints/listed-model-details.ts)                         | 金额 73 等 8 处                           |
| [packages/adapters/src/models/endpoints/openrouter-usage.ts](../../../packages/adapters/src/models/endpoints/openrouter-usage.ts)                                 | 金额 111                                  |
| [packages/adapters/src/models/model-ai-recipient.ts](../../../packages/adapters/src/models/model-ai-recipient.ts)                                                 | 账本 98                                   |
| [packages/adapters/src/models/model-roles.ts](../../../packages/adapters/src/models/model-roles.ts)                                                               | 目录 66 等 5 处、账本 267 等 2 处         |
| [packages/adapters/src/models/model-selection.ts](../../../packages/adapters/src/models/model-selection.ts)                                                       | 目录 280 等 10 处、账本 1337 等 3 处      |
| [packages/adapters/src/payments/paid-service-tools.ts](../../../packages/adapters/src/payments/paid-service-tools.ts)                                             | 金额 41 等 24 处                          |
| [packages/adapters/src/payments/paid-services-factory.ts](../../../packages/adapters/src/payments/paid-services-factory.ts)                                       | 金额 15 等 6 处                           |
| [packages/adapters/src/providers/billing/app-store/app-store-billing.ts](../../../packages/adapters/src/providers/billing/app-store/app-store-billing.ts)         | 金额 14 等 4 处、渠道 5 等 3 处           |
| [packages/adapters/src/providers/billing/configured.ts](../../../packages/adapters/src/providers/billing/configured.ts)                                           | 渠道 2 等 7 处                            |
| [packages/adapters/src/providers/billing/google-play/google-play-billing.ts](../../../packages/adapters/src/providers/billing/google-play/google-play-billing.ts) | 金额 13 等 4 处、渠道 6 等 3 处           |
| [packages/adapters/src/providers/billing/stripe/stripe-billing.ts](../../../packages/adapters/src/providers/billing/stripe/stripe-billing.ts)                     | 金额 230 等 48 处、渠道 3 等 8 处         |
| [packages/adapters/src/providers/billing/stripe/stripe-emulator.ts](../../../packages/adapters/src/providers/billing/stripe/stripe-emulator.ts)                   | 金额 175                                  |
| [packages/adapters/src/providers/paid-service/treg/treg-paid-services.ts](../../../packages/adapters/src/providers/paid-service/treg/treg-paid-services.ts)       | 金额 52 等 8 处                           |
| [packages/adapters/src/providers/partner-program/dub/dub-partner-program.ts](../../../packages/adapters/src/providers/partner-program/dub/dub-partner-program.ts) | 金额 43 等 2 处                           |
| [packages/adapters/src/runs/assembly/run-assembly-capabilities.ts](../../../packages/adapters/src/runs/assembly/run-assembly-capabilities.ts)                     | 目录 145                                  |
| [packages/adapters/src/runs/tools/run-tool-gate.ts](../../../packages/adapters/src/runs/tools/run-tool-gate.ts)                                                   | 账本 428 等 2 处                          |
| [packages/adapters/src/runs/tools/run-tool-review.ts](../../../packages/adapters/src/runs/tools/run-tool-review.ts)                                               | 账本 165 等 3 处                          |
| [packages/adapters/src/runs/turn/run-auto-review.ts](../../../packages/adapters/src/runs/turn/run-auto-review.ts)                                                 | 账本 52 等 5 处                           |
| [packages/adapters/src/runs/turn/run-model-start.ts](../../../packages/adapters/src/runs/turn/run-model-start.ts)                                                 | 账本 155                                  |
| [packages/adapters/src/runs/turn/run-model.ts](../../../packages/adapters/src/runs/turn/run-model.ts)                                                             | 目录 207 等 6 处、账本 202 等 12 处       |
| [packages/adapters/src/runs/turn/turn-routing.ts](../../../packages/adapters/src/runs/turn/turn-routing.ts)                                                       | 账本 24 等 2 处                           |
| [packages/adapters/src/runtime/acp/acp-runtime.ts](../../../packages/adapters/src/runtime/acp/acp-runtime.ts)                                                     | 金额 899                                  |
| [packages/adapters/src/runtime/context/history-compaction.ts](../../../packages/adapters/src/runtime/context/history-compaction.ts)                               | 目录 416                                  |
| [packages/adapters/src/runtime/pi/models/pi-models.ts](../../../packages/adapters/src/runtime/pi/models/pi-models.ts)                                             | 目录 121 等 2 处                          |
| [packages/adapters/src/runtime/pi/usage/pi-usage.ts](../../../packages/adapters/src/runtime/pi/usage/pi-usage.ts)                                                 | 金额 112 等 6 处                          |
| [packages/adapters/src/runtime/scripted-runtime.ts](../../../packages/adapters/src/runtime/scripted-runtime.ts)                                                   | 金额 404                                  |
| [packages/adapters/src/tools/builtin-services.tool-definition.ts](../../../packages/adapters/src/tools/builtin-services.tool-definition.ts)                       | 金额 60 等 2 处                           |
| [packages/adapters/src/voice/live-usage.ts](../../../packages/adapters/src/voice/live-usage.ts)                                                                   | 金额 3                                    |

## packages/chat-ui

| 文件                                                                          | 首行与出现次数  |
| ----------------------------------------------------------------------------- | --------------- |
| [packages/chat-ui/src/settings.ts](../../../packages/chat-ui/src/settings.ts) | 金额 40 等 4 处 |

## packages/contracts

| 文件                                                                                                                      | 首行与出现次数                   |
| ------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| [packages/contracts/src/account/analytics.ts](../../../packages/contracts/src/account/analytics.ts)                       | 金额 250 等 2 处                 |
| [packages/contracts/src/account/onboarding-checklist.ts](../../../packages/contracts/src/account/onboarding-checklist.ts) | 金额 23 等 3 处                  |
| [packages/contracts/src/billing/access-grants.ts](../../../packages/contracts/src/billing/access-grants.ts)               | 金额 8 等 4 处                   |
| [packages/contracts/src/billing/billing-rpc.ts](../../../packages/contracts/src/billing/billing-rpc.ts)                   | 金额 73 等 4 处、渠道 70 等 3 处 |
| [packages/contracts/src/billing/billing.ts](../../../packages/contracts/src/billing/billing.ts)                           | 金额 10 等 50 处                 |
| [packages/contracts/src/billing/payments.ts](../../../packages/contracts/src/billing/payments.ts)                         | 金额 126                         |
| [packages/contracts/src/billing/usage.ts](../../../packages/contracts/src/billing/usage.ts)                               | 金额 17 等 4 处                  |
| [packages/contracts/src/models/model-backups.ts](../../../packages/contracts/src/models/model-backups.ts)                 | 账本 116 等 13 处                |
| [packages/contracts/src/models/model-connections.ts](../../../packages/contracts/src/models/model-connections.ts)         | 账本 209 等 5 处                 |
| [packages/contracts/src/models/model-roles.ts](../../../packages/contracts/src/models/model-roles.ts)                     | 账本 19 等 2 处                  |
| [packages/contracts/src/spaces/organization.ts](../../../packages/contracts/src/spaces/organization.ts)                   | 金额 19 等 5 处                  |
| [packages/contracts/src/spaces/spaces-rpc.ts](../../../packages/contracts/src/spaces/spaces-rpc.ts)                       | 金额 109                         |

## packages/core

| 文件                                                                                                        | 首行与出现次数   |
| ----------------------------------------------------------------------------------------------------------- | ---------------- |
| [packages/core/src/billing/spending.ts](../../../packages/core/src/billing/spending.ts)                     | 金额 9 等 5 处   |
| [packages/core/src/billing/subscription.ts](../../../packages/core/src/billing/subscription.ts)             | 金额 29 等 7 处  |
| [packages/core/src/billing/usage-model-labels.ts](../../../packages/core/src/billing/usage-model-labels.ts) | 金额 78 等 8 处  |
| [packages/core/src/models/model-providers.ts](../../../packages/core/src/models/model-providers.ts)         | 账本 374 等 2 处 |

## packages/db

| 文件                                                                                                              | 首行与出现次数                      |
| ----------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| [packages/db/prisma/schema.prisma](../../../packages/db/prisma/schema.prisma)                                     | 金额 824 等 8 处、账本 120 等 14 处 |
| [packages/db/src/billing/billing.ts](../../../packages/db/src/billing/billing.ts)                                 | 金额 27 等 8 处、账本 20 等 5 处    |
| [packages/db/src/billing/media-charges.ts](../../../packages/db/src/billing/media-charges.ts)                     | 账本 18 等 3 处                     |
| [packages/db/src/billing/member-budget.ts](../../../packages/db/src/billing/member-budget.ts)                     | 金额 40 等 17 处、账本 44 等 6 处   |
| [packages/db/src/billing/model-credit-cap.ts](../../../packages/db/src/billing/model-credit-cap.ts)               | 账本 11 等 11 处                    |
| [packages/db/src/billing/model-credit-grant.ts](../../../packages/db/src/billing/model-credit-grant.ts)           | 金额 45 等 2 处、账本 29 等 10 处   |
| [packages/db/src/billing/model-credit-lots.ts](../../../packages/db/src/billing/model-credit-lots.ts)             | 账本 12 等 74 处                    |
| [packages/db/src/billing/model-credits.ts](../../../packages/db/src/billing/model-credits.ts)                     | 金额 22 等 29 处、账本 50 等 65 处  |
| [packages/db/src/billing/onboarding-reward.ts](../../../packages/db/src/billing/onboarding-reward.ts)             | 金额 36 等 5 处、账本 47 等 9 处    |
| [packages/db/src/billing/sandbox-allowance.ts](../../../packages/db/src/billing/sandbox-allowance.ts)             | 金额 27 等 46 处                    |
| [packages/db/src/billing/spending.ts](../../../packages/db/src/billing/spending.ts)                               | 金额 65                             |
| [packages/db/src/billing/starter-credit-recovery.ts](../../../packages/db/src/billing/starter-credit-recovery.ts) | 账本 84 等 2 处                     |
| [packages/db/src/billing/usage-breakdown.ts](../../../packages/db/src/billing/usage-breakdown.ts)                 | 金额 24 等 14 处                    |
| [packages/db/src/billing/usage.ts](../../../packages/db/src/billing/usage.ts)                                     | 金额 42 等 5 处、账本 83 等 2 处    |
| [packages/db/src/models/model-roles.ts](../../../packages/db/src/models/model-roles.ts)                           | 账本 43 等 12 处                    |
| [packages/db/src/spaces/organization-members.ts](../../../packages/db/src/spaces/organization-members.ts)         | 金额 200 等 7 处                    |

## packages/i18n

| 文件                                                                                            | 首行与出现次数  |
| ----------------------------------------------------------------------------------------------- | --------------- |
| [packages/i18n/src/account/member-usage.ts](../../../packages/i18n/src/account/member-usage.ts) | 金额 10 等 8 处 |
| [packages/i18n/src/billing.ts](../../../packages/i18n/src/billing.ts)                           | 金额 32 等 2 处 |

## packages/page-kit

| 文件                                                                                    | 首行与出现次数 |
| --------------------------------------------------------------------------------------- | -------------- |
| [packages/page-kit/src/guide.prompt.ts](../../../packages/page-kit/src/guide.prompt.ts) | 金额 186       |
