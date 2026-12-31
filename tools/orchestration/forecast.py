"""Reproducible sensitivity analysis. Do not infer launch readiness from estimates."""

import itertools
import json
import math
import random
from collections import defaultdict
from datetime import datetime

from schedule import jobs, simulate
from sources import PAY, check


def distribution(values):
    ordered = sorted(values)
    return {
        name: ordered[math.ceil(len(values) * q) - 1]
        for name, q in [("p50", 0.5), ("p80", 0.8), ("p95", 0.95)]
    }


def samples(cards):
    # Keep retries together and exclude time a draft sat awaiting handoff.
    by_key = defaultdict(list)
    for line in (PAY / "events.jsonl").read_text().splitlines():
        if not line.strip():
            continue
        event = json.loads(line)
        key = "pay/" + event.get("card", "")
        if cards.get(key, {}).get("done"):
            by_key[key].append(
                (datetime.fromisoformat(event["timestamp"]), event["status"])
            )
    result = []
    for key, events in sorted(by_key.items()):
        work = defaultdict(float)
        for (start, stage), (end, _) in itertools.pairwise(events):
            work[stage] += max(0, (end - start).total_seconds() / 60)
        if (
            work["RUNNING"] > 0
            and work["REVIEWING"] > 0
            and events[-1][1] == "VERIFIED"
        ):
            result.append(
                {
                    "id": key,
                    "estimate": cards[key]["minutes"],
                    "build": math.ceil(work["RUNNING"]),
                    "review": math.ceil(work["REVIEWING"]),
                    "merge": max(1, math.ceil(work["MERGED"])),
                }
            )
    return result


def replay(cards, seats, count, seed=481):
    check(1 <= count <= 1000, "抽样次数必须在 1 到 1000 之间")
    observed = samples(cards)
    check(len(observed) >= 10, "可核对的样本不足")
    rng = random.Random(seed)
    original = jobs(cards, dynamic=True)
    minutes = []
    for _ in range(count):
        adjusted = original.copy()
        for k, c in cards.items():
            if k + "/build" not in original or not k.startswith("pay/"):
                continue
            draw = rng.choice(observed)
            for stage, t in [
                ("build", math.ceil(draw["build"] * c["minutes"] / draw["estimate"])),
                ("review", draw["review"]),
                ("close", draw["merge"]),
            ]:
                name = k + "/" + stage
                if name in original:
                    _, deps, resources = original[name]
                    adjusted[name] = (t, deps, resources)
        minutes.append(simulate(adjusted, seats)["minutes"])
    return {
        "seed": seed,
        "sample": observed,
        "draws": minutes,
        "percentiles": distribution(minutes),
        "within48": sum(t <= 48 * 60 for t in minutes),
        "count": count,
    }
