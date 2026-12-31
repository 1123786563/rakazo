"""Read-only preparation requests, separate from implementation and acceptance."""

from sources import ROOT, check, read


def rules():
    result = {}
    for name in ("billing-cny", "super-agent"):
        data = read(ROOT / "docs/projects" / name / "preparations.json")
        for key, rule in data.items():
            goals = rule["goals"]
            check(
                set(rule) == {"focus", "goals"}
                and type(rule["focus"]) is bool
                and isinstance(goals, list)
                and len(set(goals)) == len(goals)
                and all(isinstance(x, str) and x.strip() for x in goals),
                "拆解规则无效 " + key,
            )
            result[name + "/" + key] = rule
    return result


def packets(cards, heads, tail):
    requests = rules()
    active = {
        "AWAITING_HANDOFF",
        "APPROVED",
        "MERGED",
        "MERGING",
        "PARTIAL",
        "RUNNING",
        "REVIEWING",
        "IMPLEMENTED",
        "NEEDS_FIX",
    }
    held = {p for c in cards.values() if c["status"] in active for p in c["paths"]}
    for k, c in cards.items():
        if (
            c.get("adapter") == "tasks"
            or c["done"]
            or c["phase"] == "M3"
            or "dispatch-hold" in c["holds"]
        ):
            continue
        waiting = [d for d in c["deps"] if not cards[d]["done"]]
        previous = c.get("migrationAfter")
        if previous and previous not in waiting and not cards[previous]["done"]:
            waiting.append(previous)
        rule = requests.get(c.get("uid"), {})
        if waiting and not rule.get("goals"):
            continue
        state = c["status"]
        if state == "pendingCI":
            action = (
                "核对提交与对应 CI、跨端或重启回执，列出缺证与签收条件。禁止重复实现。"
            )
        elif state in active | {"AWAITING_HANDOFF", "BLOCKED"}:
            action = (
                "核实原执行者、工作树和已有审核，报告可恢复点及未完成反例。禁止重派。"
            )
        else:
            action = (
                "核对现有入口、最后写者与原卡差距，列出最小改动、正例、反例和验证命令。"
            )
        priority = max(tail.get(k + "/" + s, 0) for s in ["build", "review", "close"])
        goals = rule.get("goals") or [action]
        if state == "AWAITING_HANDOFF":
            goals = [
                "复用已复核提前稿，核对后续交接差异与原证据，禁止重做。" + g
                for g in goals
            ]
        for i, goal in enumerate(goals, 1):
            yield {
                "id": k + f"/prep-{i}",
                "parent": k,
                "goal": goal,
                "priority": priority,
                "focus": rule.get("focus", False),
                "base": heads["pay" if k.startswith("pay/") else "ao"],
                "waiting": waiting,
                "shared": sorted(held.intersection(c["paths"])),
                "write": [],
                "card": c,
            }
