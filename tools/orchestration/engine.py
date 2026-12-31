"""Coordinator-side workflow and concurrency guards for a trusted local checkout."""

import secrets
import subprocess
import time

from gitops import ancestor, baseline, git, integrate, receipt, submission, unchanged
from ledger import load, record, transaction
from projects import NAME, text
from sources import HERE, check, read

TEAM = read(HERE.parents[1] / "docs/engineering/team.json")

TTL = 1800
ACTIVE = {"working", "reviewing"}
RESERVED = ACTIVE | {"review", "approved", "integrated", "blocked"}


def fresh(card, priority=0):
    return {
        "id": card["id"],
        "card": card,
        "priority": priority,
        "status": "ready",
        "authors": [],
    }


def register(path, root, cards, *, cutover=None, replace_studies=False):
    """Only authored projects and read-only studies enter this journal."""
    check(cards, "没有可登记任务")
    with transaction(path, True) as db:
        state = load(db)
        control = state.pop("@control", {"id": "@control", "paused": False})
        if cutover:
            if control.get("cutover"):
                check(cutover == control["cutover"], "交接记录已变化")
            else:
                check(
                    git(root, "rev-parse", "refs/heads/integration/unified")
                    == cutover["tip"],
                    "交接基线已移动",
                )
                control["cutover"] = cutover
                record(db, control, "cutover")
        if replace_studies:
            keep = {c["id"] for c in cards}
            for key, old in state.items():
                if (
                    not old["card"].get("packet")
                    or key.split("~")[0] in keep
                    or old["status"] in {"cancelled", "done"}
                ):
                    continue
                check(old["status"] not in ACTIVE, key + " 在途，先核对原执行者并交回")
                old["status"] = "cancelled"
                record(db, old, "superseded")
        seen = set()
        for card in cards:
            key = card["id"]
            check(key not in seen and key != "@control", "任务编号重复")
            seen.add(key)
            check(card["mode"] in ("study", "code"), "原生卡只允许只读核对")
            if card["mode"] == "code":
                check(
                    card["adapter"] == "tasks" and card["pins"], "仅通用项目可申请写入"
                )
                if cutover:
                    card = {**card, "cutover": cutover["tip"]}
                baseline(root, card)
            else:
                check(not card["paths"], "准备任务不得含写入权限")
            if key in state:
                saved = state[key]["card"]
                check(
                    {**saved, "priority": card.get("priority", 0)}
                    == {**card, "priority": card.get("priority", 0)},
                    key + " 规格已变，保留原记录并使用新的任务编号",
                )
                if (
                    replace_studies
                    and state[key]["status"] == "cancelled"
                    and not saved.get("parent")
                ):
                    state[key]["status"] = "ready"
                    record(db, state[key], "restore-study")
                if card.get("priority", 0) != state[key]["priority"]:
                    state[key]["priority"] = card.get("priority", 0)
                    record(db, state[key], "reprioritize")
                continue
            row = fresh(card, card.get("priority", 0))
            state[key] = row
            record(db, row, "register")
        for card in cards:
            check(set(card["deps"]) <= state.keys(), card["id"] + " 缺少已登记前置")
    return sorted(seen)


def overlaps(a, b):
    return a == b or a.startswith(b + "/") or b.startswith(a + "/")


def blocked_by(state, row):
    card = row["card"]
    blockers = [k for k in card["deps"] if state[k]["status"] != "done"]
    for k, other in state.items():
        if k == row["id"] or other["status"] not in RESERVED:
            continue
        held = other["card"]
        if set(held["resources"]) & set(card["resources"]) or any(
            overlaps(a, b) for a in card["paths"] for b in held["paths"]
        ):
            blockers.append(k)
    return sorted(set(blockers))


def unassign(row):
    for field in ("actor", "seat", "token", "until", "thread"):
        row.pop(field, None)


def pick(state, actor, seat, uid=None, skipped=()):
    for row in state.values():
        if row.get("actor") == actor or row.get("seat") == seat:
            check(
                row.get("actor") == actor
                and row.get("seat") == seat
                and (not uid or uid == row["id"]),
                "席位或执行者已占用",
            )
            return row
    for row in sorted(
        state.values(), key=lambda t: (t["status"] != "review", -t["priority"], t["id"])
    ):
        if row["id"] in skipped or (uid and uid != row["id"]):
            continue
        if (
            row["status"] == "review"
            and actor not in row["authors"]
            and seat != row.get("authorSeat")
        ):
            return row
        if row["status"] == "ready" and not blocked_by(state, row):
            return row
    return None


def prepare_base(root, state, row):
    card = row["card"]
    if card.get("packet"):
        check(
            git(root, "rev-parse", "refs/heads/" + card["branch"]) == card["base"],
            "准备基线已移动，重做 start --prepare",
        )
    if card["mode"] == "study":
        return card["base"]
    tip = baseline(root, card)
    for dep in card["deps"] + row.get("children", []):
        node = state[dep]
        if node["card"]["mode"] == "code":
            check(
                node["status"] == "done" and ancestor(root, node["integrated"], tip),
                dep + " 未在此基线签收",
            )
    return tip


def begin(root, db, state, actor, seat, uid, now, skipped=None):
    while True:
        row = pick(state, actor, seat, uid, skipped or ())
        if not row:
            return None
        if row["status"] in ACTIVE:
            check(row["until"] > now, "租约过期，先核实原执行者再 recover")
            return row
        try:
            base = prepare_base(root, state, row)
        except (ValueError, subprocess.CalledProcessError) as exc:
            if skipped is None:
                raise
            skipped[row["id"]] = str(exc)
            continue
        break
    if row["status"] == "review":
        row["status"] = "reviewing"
    else:
        row.update(status="working", base=base)
        row["authors"] = sorted(set(row["authors"]) | {actor})
    row.update(actor=actor, seat=seat, token=secrets.token_hex(20), until=now + TTL)
    row["attempt"] = row["rev"] + 1
    if db is not None:
        record(db, row, "take", actor, now=now)
    return row


def split(db, state, row, parts, actor):
    check(
        row["status"] == "working" and not row.get("children"),
        "只能拆分尚未拆开的在办任务",
    )
    check(isinstance(parts, list) and 2 <= len(parts) <= 20, "每次拆为 2 至 20 项")
    parent = row["card"]
    goals = set()
    claimed = set()
    children = []
    for i, part in enumerate(parts, 1):
        check(
            isinstance(part, dict) and not set(part) - {"goal", "paths", "test"},
            "只接受目标、文件范围和验证项",
        )
        goal = part.get("goal")
        check(text(goal) and goal.strip() not in goals, "子项需要不同的可验收目标")
        goals.add(goal.strip())
        paths = part.get("paths", [])
        check(
            isinstance(paths, list)
            and all(text(p) for p in paths)
            and len(set(paths)) == len(paths)
            and set(paths) <= set(parent["paths"]) - claimed,
            "写入不可越权或重叠",
        )
        check(
            not any(overlaps(a, b) for a in paths for b in claimed), "子项写入范围重叠"
        )
        claimed.update(paths)
        key = row["id"] + "~" + str(row["rev"]) + "." + str(i)
        child = {
            **parent,
            "id": key,
            "parent": row["id"],
            "title": goal,
            "paths": paths,
            "mode": "code" if paths else "study",
            "resources": parent["resources"] if paths else [],
            "base": row["base"],
            "test": part.get("test", parent["test"]),
        }
        check(text(child["test"]), "缺少验证项")
        entry = fresh(child, row["priority"] + 1)
        record(db, entry, "split-child", actor)
        children.append(key)
    row.update(status="waiting", children=children)
    unassign(row)


def finish_parent(db, state, row):
    parent = row["card"].get("parent")
    if not parent:
        return
    p = state[parent]
    children = [state[k] for k in p["children"]]
    if all(c["status"] == "done" for c in children):
        p["status"] = "ready"
        p["authors"] = sorted(
            set(p["authors"]).union(*(c["authors"] for c in children))
        )
        p["outcomes"] = [
            {
                "id": c["id"],
                "result": c["result"],
                "review": c["review"],
                "head": c.get("integrated"),
            }
            for c in children
        ]
        used = {f for c in children for f in c["card"]["paths"]}
        p["remaining"] = [f for f in p["card"]["paths"] if f not in used]
        record(db, p, "join")


def discard_attempt(db, state, row, note):
    # Keep the evidence in old events. A revision owns a fresh write scope.
    children = list(row.get("children", []))
    while children:
        child = state[children.pop()]
        check(child["status"] not in ACTIVE, child["id"] + " 仍在执行，先核实并交回")
        children.extend(child.get("children", []))
        if child["status"] != "cancelled":
            child["status"] = "cancelled"
            record(db, child, "superseded", note=note)
    for name in (
        "head",
        "integrated",
        "approval",
        "acceptance",
        "result",
        "review",
        "reviewer",
        "author",
        "authorSeat",
        "aggregate",
        "children",
        "outcomes",
        "remaining",
        "resumeAs",
    ):
        row.pop(name, None)
    row.update(status="ready", feedback=note)


def coordinator(db, state, row, cmd, note, now):
    check(text(note), "需要记录处置依据")
    if cmd == "recover":
        check(row["status"] in ACTIVE and row["until"] <= now, "只回收已过期租约")
        row["status"] = "review" if row["status"] == "reviewing" else "ready"
        unassign(row)
    elif cmd == "unblock":
        check(row["status"] == "blocked", "当前没有阻塞")
        row["status"] = row.pop("resumeAs")
    elif cmd == "collapse":
        check(
            row["status"] == "waiting"
            and all(state[k]["rev"] == 1 for k in row["children"]),
            "只合回从未领取的拆分项",
        )
        for k in row.pop("children"):
            state[k]["status"] = "cancelled"
            record(db, state[k], "collapse-child", note=note)
        row["status"] = "ready"
    elif cmd == "reopen":
        check(
            (
                row["status"] in {"done", "integrated", "approved"}
                or (
                    row.get("children")
                    and row["status"] in {"ready", "waiting", "blocked"}
                )
            )
            and not row["card"].get("parent"),
            "仅可重开已复核或拆分的主任务",
        )
        downstream = [
            k
            for k, v in state.items()
            if not v["card"].get("parent")
            and row["id"] in v["card"]["deps"]
            and v["status"] != "cancelled"
            and (v["status"] != "ready" or v.get("children"))
        ]
        check(not downstream, "已有在途或完成的后继，请先重开后继 " + str(downstream))
        discard_attempt(db, state, row, note)
    else:
        raise ValueError("未知操作 " + cmd)


def change(
    root,
    path,
    cmd,
    uid=None,
    *,
    actor="codex",
    seat=None,
    token=None,
    note="",
    head=None,
    proof=None,
    parts=None,
    expected=None,
    now=None,
):
    check(path.exists(), "先运行 start 登记")
    check(NAME.fullmatch(actor), "执行者标识无效")
    with transaction(path, True) as db:
        now = int(time.time()) if now is None else now
        state = load(db)
        control = state.pop("@control", {"id": "@control", "paused": False})
        if cmd in {"pause", "resume"}:
            control["paused"] = cmd == "pause"
            record(db, control, cmd, actor, note, now)
            return control
        external = control.get("external", {})
        if cmd in {"reserve", "vacate"}:
            check(
                type(seat) is int and 1 <= seat <= TEAM["seats"] and text(note),
                "请指定席位和交接依据",
            )
            index = str(seat)
            if cmd == "reserve":
                check(
                    index not in external
                    and not any(row.get("seat") == seat for row in state.values()),
                    "席位已占用",
                )
                external[index] = {"at": now, "seat": seat, "source": note}
            else:
                check(index in external, "该席位未登记原生任务")
                del external[index]
            control["external"] = external
            record(db, control, cmd, actor, note, now)
            return control
        if cmd == "take":
            check(str(seat) not in external, "席位已有原生任务")
            check(not control["paused"], "派工已暂停")
            check(
                type(seat) is int
                and 1 <= seat <= TEAM["seats"]
                and actor != TEAM["coordinator"],
                "需要 Claude 执行者和 1–20 席位",
            )
            return begin(root, db, state, actor, seat, uid, now)
        check(uid in state, "未知任务 " + str(uid))
        row = state[uid]
        card = row["card"]
        if cmd in {"recover", "unblock", "collapse", "reopen"}:
            coordinator(db, state, row, cmd, note, now)
        elif cmd == "integrate":
            check(
                not control["paused"] and row["status"] == "approved",
                "未通过复核或已暂停",
            )
            if row.get("aggregate"):
                tip = baseline(root, card)
                check(ancestor(root, row["head"], tip), "汇总基线不在当前分支")
                unchanged(root, row["head"], tip, card["paths"])
                if not expected:
                    return {"tip": tip, "existing": True}
                check(expected == tip, "集成提交不符")
                row.update(integrated=tip, status="integrated")
            else:
                result = integrate(root, row, expected)
                if not expected:
                    return result
                row.update(integrated=result["integrated"], status="integrated")
        elif cmd == "verify":
            check(row["status"] == "integrated", "需要先归集")
            tip = baseline(root, card)
            check(ancestor(root, row["integrated"], tip), "归集提交不在当前基线")
            unchanged(root, row["integrated"], tip, card["paths"])
            final = receipt(card, row["integrated"], proof, final=True)
            check(
                final["run"] not in {row["result"]["run"], row["approval"]["run"]},
                "集成后需要独立的回归记录",
            )
            row.update(acceptance=final, status="done")
        else:
            check(
                row["status"] in ACTIVE
                and row["actor"] == actor
                and token
                and secrets.compare_digest(row["token"], token)
                and row["until"] > now,
                "任务不在本人租约内",
            )
            if card.get("transport") == "t3" and cmd in {"submit", "approve", "reject"}:
                check(row.get("thread"), "先 bind 当前 T3 子任务，再提交结论")
            if cmd == "renew":
                row["until"] = now + TTL
            elif cmd == "bind":
                check(
                    text(note) and (not row.get("thread") or row["thread"] == note),
                    "子任务已绑定",
                )
                if row.get("thread") == note:
                    return {k: v for k, v in row.items() if k != "token"}
                check(
                    not db.execute(
                        "SELECT 1 FROM events WHERE op='bind' AND note=? LIMIT 1",
                        (note,),
                    ).fetchone(),
                    "子任务已用于另一轮执行或审核，必须使用新上下文",
                )
                row["thread"] = note
            elif cmd == "split":
                split(db, state, row, parts, actor)
            elif cmd in {"release", "block"}:
                check(text(note), "交还或阻塞需记录现场")
                resume = "ready" if row["status"] == "working" else "review"
                row["status"] = resume
                if cmd == "block":
                    row.update(status="blocked", resumeAs=resume)
                row["feedback"] = note
                unassign(row)
            elif cmd == "submit":
                check(row["status"] == "working", "未领取实现")
                if card["mode"] == "code":
                    allowed = row.get("remaining", card["paths"])
                    row["aggregate"] = not allowed
                    if allowed:
                        submission(root, {**card, "paths": allowed}, row["base"], head)
                    else:
                        check(head == row["base"], "只读验收必须指向已核实的基线")
                    row["result"] = receipt(card, head, proof)
                    row["head"] = head
                else:
                    check(text(note), "请提交只读证据")
                    row["result"] = note
                row.update(author=actor, authorSeat=row["seat"], status="review")
                unassign(row)
            elif cmd in {"approve", "reject"}:
                check(
                    row["status"] == "reviewing"
                    and actor not in row["authors"]
                    and text(note),
                    "独立复核需要结论及证据",
                )
                if cmd == "reject":
                    discard_attempt(db, state, row, note)
                else:
                    if card["mode"] == "code":
                        row["approval"] = receipt(card, row["head"], proof)
                        check(
                            row["approval"]["run"] != row["result"]["run"],
                            "审核需要独立的验证记录",
                        )
                    row.update(
                        reviewer=actor,
                        review=note,
                        status="done" if card["mode"] == "study" else "approved",
                    )
                unassign(row)
            else:
                raise ValueError("未知操作 " + cmd)
        record(db, row, cmd, actor, note, now)
        if row["status"] == "done":
            finish_parent(db, state, row)
        return {k: v for k, v in row.items() if k != "token"}
