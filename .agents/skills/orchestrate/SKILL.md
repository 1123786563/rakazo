---
name: orchestrate
description: Coordinate Rakazo development across projects, including task design, Codex and Claude assignments, review, integration and recovery. Use for multi-task planning or delivery through pnpm orchestrate.
---

Read [the engineering entry point](../../../docs/engineering/README.md) and the relevant [project](../../../docs/projects/README.md). Run commands from the repository root.

- Establish scope and authority with `pnpm orchestrate status`. For current delivery use `--live`. Treat unknown progress as unverified. Match a source by its project-qualified ID. Resolve candidate numbers against the current registration before assigning work.
- For a new feature, use the [task and design templates](../../../docs/engineering/templates/README.md). Split independent outcomes along write boundaries, identify negative cases and estimate coordination cost. Compare the plan against the critical path. Reuse evidence for prior work.
- For execution, follow [the coordinator workflow](../../../docs/engineering/workflow.md). Check active work before reserving seats. When delegation is requested, pass only the generated delegate object to T3. Record its task ID, keep the lease private and use a fresh reviewer. Count reviews and tests within the same pool. Never substitute a provider silently.
- For an interruption, inspect the journal and actual child status before recovery. For integration, verify the exact reviewed commit and require fresh post-merge evidence. A forecast, rehearsal or missing CI receipt grants no delivery credit. Keep the two original lines under their existing owners until formal handoff.
