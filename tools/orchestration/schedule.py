"""Deterministic, event-driven rehearsals. No result here grants production write access."""

from collections import Counter, defaultdict
from graphlib import TopologicalSorter
from heapq import heappop, heappush
from math import ceil

from preparations import packets
from sources import check

__all__ = ["graph", "jobs", "packets", "priorities", "simulate"]

# Lanes that integrate into another lane's branch unless a card names its own branch.
INTEGRATES_INTO = {"candidate": "ao"}


def graph(cards):
    deps = {k: set(c["deps"]) for k, c in cards.items()}
    order = list(TopologicalSorter(deps).static_order())
    check(set(order) == cards.keys(), "悬空前置 " + str(set(order) - cards.keys()))
    for k in order:
        if cards[k]["done"]:
            check(all(cards[d]["done"] for d in deps[k]), k + " 已签收却缺前置")
    return order


def jobs(cards, speed=1, m3=True, advance=False, *, dynamic=False, review_prep=False):
    """Expand cards into (minutes, deps, resources) jobs for the simulator.

    Cards are keyed `<lane>/<name>` and carry phase, status, done, minutes, paths and deps.
    Optional fields: branch (integration mutual exclusion; default is the lane, see
    INTEGRATES_INTO), resources (named exclusives, kept as resource:<name>), owner
    (conservative owner-group serialization: pay-owner:<owner> on pay/, owner:<owner> on
    other lanes), migrationAfter, migration and dispatchHold. dynamic=True drops only the
    owner serialization; dependencies, write paths, migrations and reviews stay.
    """
    graph(cards)
    # Keep the handoff out of published source dependencies. Only the forecast
    # needs to order follow-on work behind the last closures on both lines.
    legacy = {
        key
        for key, c in cards.items()
        if c.get("adapter") in {"billing", "native", "increment"}
        and not c["done"]
        and (m3 or c["phase"] != "M3")
    }
    terminal = legacy.difference(d for key in legacy for d in cards[key]["deps"])
    joint = {k + "/close" for k in terminal}
    work = {}
    for k, c in cards.items():
        if c["done"] or (not m3 and c["phase"] == "M3"):
            continue
        lane = k.split("/")[0]
        deps = {d + "/close" for d in c["deps"] if not cards[d]["done"]}
        waiting = "joint-handoff" in c.get("holds", ())
        if waiting:
            deps.update(joint)
        previous = c.get("migrationAfter")
        if previous:
            check(previous in cards, k + " 的前一次迁移不在卡集内")
            if not cards[previous]["done"]:
                deps.add(previous + "/close")
        if c["status"] in ("pendingCI", "integrated"):
            work[k + "/close"] = (15, deps, set())
            continue
        branch = c.get("branch") or INTEGRATES_INTO.get(lane, lane)
        if c["status"] == "approved":
            work[k + "/close"] = (3, deps, {"merge:" + branch})
            continue
        if c["status"] not in (
            "REVIEWING",
            "IMPLEMENTED",
            "AWAITING_HANDOFF",
            "review",
            "reviewing",
        ):
            duration = ceil(c["minutes"] * speed)
            if (
                advance
                and not waiting
                and c["phase"] == "M1"
                and not c.get("migration")
                and not c.get("dispatchHold")
                and deps
                and duration > 40
            ):
                # Move effort, never remove a gate. Only read-only research can run early.
                for phase in ("contract", "negative"):
                    prep = k + "/" + phase
                    work[prep] = (15, set(), set())
                    if review_prep:
                        work[prep + "-review"] = (15, {prep}, set())
                    deps.add(prep + "-review" if review_prep else prep)
                duration -= 30
            resources = {p.rstrip("/") for p in c["paths"]}
            resources |= {"resource:" + r for r in c.get("resources") or ()}
            if c.get("owner") and not dynamic:
                resources.add(
                    ("pay-owner:" if lane == "pay" else "owner:") + c["owner"]
                )
            work[k + "/build"] = (duration, deps, resources)
            deps = {k + "/build"}
        work[k + "/review"] = (15, deps, set())
        work[k + "/close"] = (3, {k + "/review"}, {"merge:" + branch})
    return work


def priorities(work):
    deps = {k: v[1] for k, v in work.items()}
    order = list(TopologicalSorter(deps).static_order())
    check(set(order) == set(work), "未纳入范围的前置")
    children = defaultdict(set)
    tail, path = {}, {}
    for k in reversed(order):
        for d in deps[k]:
            children[d].add(k)
        after = max(children[k], key=lambda j: (tail[j], j), default=None)
        tail[k] = work[k][0] + (tail[after] if after else 0)
        path[k] = [k] + (path[after] if after else [])
    return tail, path[max(tail, key=tail.get)] if tail else []


def _tokens(resources, cache):
    """Per job: (own tokens plus path ancestors, own tokens, own paths, path ancestors)."""
    own = set(resources)
    paths = tuple(t for t in own if ":" not in t)
    anc = set()
    for t in paths:
        if t not in cache:
            parts = t.split("/")
            cache[t] = tuple("/".join(parts[:i]) for i in range(1, len(parts)))
        anc.update(cache[t])
    return tuple(own | anc), tuple(own), paths, tuple(anc)


def simulate(
    work,
    seats=20,
    fixed=False,
    *,
    review_limit=None,
    db_jobs=(),
    db_limit=None,
    critical_first=True,
):
    """Dispatch ready jobs at completion events, at most `seats` at once, on the longest
    remaining path first. A review never shares a seat with its author.

    fixed=True reserves the lower half of the seats for `pay/` jobs (10/10 at 20 seats); a
    lane prefix string reserves it for that lane instead. Path tokens (no colon) conflict
    across directory boundaries (a/ against a/b); other tokens conflict by exact name.
    Returns minutes, criticalMinutes, critical, load, utilization (seat-time busy, 0-1),
    reviewWaitMinutes, peak (most seats busy at once) and the timeline.
    """
    tail, critical = priorities(work)
    check(
        seats > 0
        and (review_limit is None or review_limit > 0)
        and (db_limit is None or db_limit > 0),
        "并发数必须为正",
    )
    db_jobs = set(db_jobs)
    db_active = reviews = db_peak = review_peak = queue_peak = db_wait = 0
    load = sum(v[0] for v in work.values())
    left = {k: len(v[1]) for k, v in work.items()}
    children = defaultdict(list)
    for k, (_, ds, _) in work.items():
        for d in ds:
            children[d].append(k)
    cache = {}
    shapes = {k: _tokens(v[2], cache) for k, v in work.items()}
    half = seats // 2
    lower_lane = "pay" if fixed is True else fixed
    ready = {k for k in work if not left[k]}
    ready_at = dict.fromkeys(ready, 0)
    busy, held, around, owners = [], set(), Counter(), {}
    timeline, free, now, peak, review_wait = [], set(range(1, seats + 1)), 0, 0, 0

    def ranking(k):
        return (-tail[k], k) if critical_first else (ready_at[k], k)

    while ready or busy:
        for k in sorted(ready, key=ranking):
            if not free:
                break
            minutes, _, _ = work[k]
            keys, _, paths, _ = shapes[k]
            if held.intersection(keys) or any(around.get(t) for t in paths):
                continue
            parent, stage = k.rsplit("/", 1)
            pool = {
                n
                for n in free
                if not fixed or (n <= half) == k.startswith(lower_lane + "/")
            }
            if k in db_jobs and db_limit and db_active >= db_limit:
                continue
            is_review = stage == "review" or stage.endswith("-review")
            if is_review:
                if review_limit and reviews >= review_limit:
                    continue
                author_job = (
                    parent + "/build"
                    if stage == "review"
                    else k.removesuffix("-review")
                )
                pool.discard(owners.get(author_job))
            if not pool:
                continue
            actor = min(pool)
            if not is_review:
                owners[k] = actor
            else:
                reviews += 1
                review_peak = max(review_peak, reviews)
                review_wait += now - ready_at[k]
            if k in db_jobs:
                db_active += 1
                db_peak = max(db_peak, db_active)
            free.remove(actor)
            ready.remove(k)
            own, anc = shapes[k][1], shapes[k][3]
            held.update(own)
            for a in anc:
                around[a] += 1
            heappush(busy, (now + minutes, k, actor))
            timeline.append((now, now + minutes, actor, k))
            peak = max(peak, len(busy))
        check(busy, "没有可用席位或独立审核者")
        queue_peak = max(
            queue_peak, sum(item.endswith(("/review", "-review")) for item in ready)
        )
        if db_limit and db_active == db_limit:
            db_wait += (busy[0][0] - now) * len(db_jobs.intersection(ready))
        now = busy[0][0]
        while busy and busy[0][0] == now:
            _, k, actor = heappop(busy)
            if k.endswith(("/review", "-review")):
                reviews -= 1
            if k in db_jobs:
                db_active -= 1
            _, own, _, anc = shapes[k]
            held.difference_update(own)
            for a in anc:
                around[a] -= 1
                if not around[a]:
                    del around[a]
            free.add(actor)
            for child in children[k]:
                left[child] -= 1
                if not left[child]:
                    ready.add(child)
                    ready_at[child] = now
    check(len(timeline) == len(work), "未排完")
    return {
        "minutes": now,
        "criticalMinutes": sum(work[k][0] for k in critical),
        "critical": list(dict.fromkeys(k.rsplit("/", 1)[0] for k in critical)),
        "load": load,
        "utilization": load / (seats * now) if seats > 0 and now > 0 else 0.0,
        "reviewWaitMinutes": review_wait,
        "peak": peak,
        "reviewPeak": review_peak,
        "reviewBacklog": queue_peak,
        "dbPeak": db_peak,
        "dbWaitMinutes": db_wait,
        "seats": seats,
        "timeline": timeline,
    }
