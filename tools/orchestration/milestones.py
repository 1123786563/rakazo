"""Compare individual scheduling constraints with everything else held constant."""

from collections import Counter

from schedule import jobs, simulate


def scenarios(cards, seats):
    work = jobs(cards, dynamic=True)
    database = {
        job
        for job in work
        if job.endswith(("/build", "/review"))
        and (
            ".postgres.test." in cards[job.rsplit("/", 1)[0]]["test"]
            or "test:integration" in cards[job.rsplit("/", 1)[0]]["test"]
        )
    }
    grouped = {
        key: (
            minutes,
            deps,
            {p.rsplit("/", 1)[0] if ":" not in p else p for p in resources},
        )
        for key, (minutes, deps, resources) in work.items()
    }
    return {
        "fifo": simulate(work, seats, critical_first=False),
        "review4": simulate(work, seats, review_limit=4),
        "db2": simulate(work, seats, db_jobs=database, db_limit=2),
        "db4": simulate(work, seats, db_jobs=database, db_limit=4),
        "folder": simulate(grouped, seats),
    }


def checkpoints(cards, run):
    rows = []
    previous = -1
    ends = {job: stop for start, stop, _seat, job in run["timeline"]}
    for hour in [0, 2, 6, 12, 18, 24, 30, 36, 42, 46, 48]:
        now = hour * 60
        modules = Counter()
        closed = busy = waiting = 0
        for start, stop, _seat, job in run["timeline"]:
            parent, kind = job.rsplit("/", 1)
            busy += start <= now < stop
            if kind == "close" and stop <= now:
                closed += 1
                if stop > previous:
                    modules[cards[parent]["module"]] += 1
            if (kind == "review" or kind.endswith("-review")) and start > now:
                prior = (
                    parent + "/build"
                    if kind == "review"
                    else job.removesuffix("-review")
                )
                available = ends.get(prior)
                if available is None:
                    deps = cards[parent]["deps"] + [cards[parent].get("migrationAfter")]
                    available = max(
                        (ends.get(k + "/close", 0) for k in deps if k), default=0
                    )
                waiting += available <= now
        rows.append(
            {
                "hour": hour,
                "closed": closed,
                "busy": busy,
                "reviews": waiting,
                "remaining": max(0, run["minutes"] - now),
                "modules": [k for k, _ in modules.most_common(3)],
            }
        )
        previous = now
    return rows


def capacity(cards, run, hours=48):
    """Separate person-time capacity from the serial path. Neither is a promise."""
    closing = [
        (job.rsplit("/", 1)[0], stop)
        for _, stop, _, job in run["timeline"]
        if job.endswith("/close")
    ]
    late = [cards[k] for k, stop in closing if stop > hours * 60]
    return {
        "hours": hours,
        "tasks": len(closing),
        "late": len(late),
        "remainingByProject": dict(Counter(c["project"] for c in late)),
        "remainingByPhase": dict(Counter(c["phase"] for c in late)),
        "criticalByProject": dict(
            Counter(cards[k]["project"] for k in run["critical"])
        ),
        "seatMinutes": run["seats"] * hours * 60,
        "lowerBoundMinutes": max(
            run["criticalMinutes"], (run["load"] + run["seats"] - 1) // run["seats"]
        ),
        "extraReviews": sum(
            job.endswith("-review") for _, _, _, job in run["timeline"]
        ),
    }
