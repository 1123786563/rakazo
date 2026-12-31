"""Estimate a single fork and join. The forecast never grants write authority."""

from math import ceil

from projects import text
from schedule import simulate
from sources import check


def overlaps(a, b):
    return a == b or a.startswith(b + "/") or b.startswith(a + "/")


def assess(card, parts, seats):
    """Use the same scope checks and child estimates for preview and registration."""
    check(
        isinstance(parts, list) and 2 <= len(parts) <= seats,
        f"每次拆为 2 至 {seats} 项",
    )
    seen, claimed = set(), set()
    for part in parts:
        check(
            isinstance(part, dict)
            and not set(part) - {"goal", "paths", "test", "minutes"},
            "只接受目标、文件范围、验证项和工时",
        )
        goal = part.get("goal")
        check(text(goal) and goal.strip() not in seen, "子项需要不同的可验收目标")
        seen.add(goal.strip())
        paths = part.get("paths", [])
        check(
            isinstance(paths, list)
            and all(text(p) for p in paths)
            and len(set(paths)) == len(paths)
            and set(paths) <= set(card["paths"]) - claimed,
            "写入不可越权或重叠",
        )
        check(
            not any(overlaps(a, b) for a in paths for b in claimed), "子项写入范围重叠"
        )
        claimed.update(paths)
        check(text(part.get("test", card["test"])), "缺少验证项")
    minutes = card.get("minutes", 15)
    specified = any("minutes" in p for p in parts)
    if specified:
        check(
            all(
                type(p.get("minutes")) is int and 0 < p["minutes"] <= 1440
                for p in parts
            ),
            "请为每项填写 1 至 1440 的整数分钟，或全部留空",
        )
    budgets = [p.get("minutes", ceil(minutes / (len(parts) + 1))) for p in parts]
    # Fixed setup and join costs are a sensitivity assumption. The original
    # approval and regression stay, even when all files belong to children.
    context, synthesis, review, merge, regression = 5, 5, 15, 3, 15
    parent_close = merge + regression if card.get("mode", "code") == "code" else 0
    unsplit = minutes + review + parent_close
    work = {}
    ends = set()
    last_writer = None
    writes = 0
    for index, (part, budget) in enumerate(zip(parts, budgets, strict=True)):
        writes_code = bool(part.get("paths"))
        prefix = f"part/{index}"
        deps = set()
        if writes_code and last_writer and card.get("resources"):
            deps.add(last_writer)
        work[prefix + "/build"] = (context + budget, deps, set())
        work[prefix + "/review"] = (review, {prefix + "/build"}, set())
        end = prefix + "/review"
        if writes_code:
            work[prefix + "/merge"] = (merge, {end}, {"merge:project"})
            end = prefix + "/verify"
            work[end] = (regression, {prefix + "/merge"}, set())
            last_writer = end
            writes += 1
        ends.add(end)
    work["whole/build"] = (synthesis + max(0, minutes - sum(budgets)), ends, set())
    work["whole/review"] = (review, {"whole/build"}, set())
    if parent_close:
        work["whole/close"] = (parent_close, {"whole/review"}, set())
    run = simulate(work, seats)
    gain = unsplit - run["minutes"]
    return {
        "basis": "explicit" if specified else "even-share",
        "childMinutes": budgets,
        "parentMinutes": minutes,
        "unsplitMinutes": unsplit,
        "splitMinutes": run["minutes"],
        "savedMinutes": gain,
        "addedSeatMinutes": run["load"] - unsplit,
        "extraReviewMinutes": len(parts) * review,
        "extraMergeMinutes": writes * merge,
        "extraRegressionMinutes": writes * regression,
        "contextMinutes": len(parts) * context,
        "synthesisMinutes": synthesis,
        "peakSeats": run["peak"],
        "serializedWriters": writes if writes > 1 and card.get("resources") else 0,
        "remainingPaths": sorted(set(card["paths"]) - claimed),
        "recommendation": "split" if gain > 0 else "keep",
    }
