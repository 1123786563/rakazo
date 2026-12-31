"""Join immutable project definitions to their authoritative ledger by stable identity."""

import hashlib
import json
import subprocess
from collections import Counter, defaultdict
from pathlib import Path

from acceptance import matrix
from audit import audit
from gates import annotate
from identity import aliases
from ledger import location, view
from projects import BUILTINS, FIELDS, authored, registry
from schedule import graph, jobs, priorities
from sources import HERE, PAY, ROOT, billing, check, git, read, sha, super_agent


def metadata(root, live):
    if not live:
        return {}
    check(root == ROOT, "只在实际仓库读取两条原生开发线")
    return {
        key: git("rev-parse", "--verify", "refs/heads/" + name + "^{commit}")
        for key, name in [
            ("main", "main"),
            ("ao", "always-on/integration"),
            ("pay", "pay/integration"),
        ]
    }


def task_record(card, root):
    return {
        **card,
        "mode": "code",
        "pins": {
            card["book"]: card["digest"],
            "docs/projects/" + card["project"] + "/project.json": sha(
                root / "docs/projects" / card["project"] / "project.json"
            ),
        },
        "priority": card.get("priority", 0),
    }


def authored_queue(root, project):
    projects = registry(root)
    check(
        project in projects and projects[project]["adapter"] == "tasks",
        "旧项目写权由原生引擎管理，请使用 --prepare",
    )
    tasks = {c["id"]: c for c in authored(projects, root)}
    order = graph(tasks)
    # Longest remaining path, so a short gate with many followers need not wait.
    priority = {}
    for key in reversed(order):
        priority[key] = tasks[key]["minutes"] + priority.get(key, 0)
        for dep in tasks[key]["deps"]:
            priority[dep] = max(priority.get(dep, 0), priority[key])
    return [
        task_record({**tasks[k], "priority": priority[k]}, root)
        for k in order
        if tasks[k]["project"] == project
    ]


def studies(data):
    check(data["mode"] == "live", "准备工作需要固定分支与真实台账")
    for rank, p in enumerate(data["packets"]):
        c = p["card"]
        version = hashlib.sha256(
            json.dumps(
                [
                    c["digest"],
                    p["base"],
                    p["goal"],
                    p["waiting"],
                    c["status"],
                    c.get("head"),
                    c["revision"],
                    c["paths"],
                    c["test"],
                ],
                ensure_ascii=False,
            ).encode()
        ).hexdigest()[:16]
        yield {
            "id": f"prep/{c['uid']}/{version}",
            "source": c["uid"],
            "packet": p["id"],
            "branch": c["branch"],
            "detail": c.get("detail"),
            "title": p["goal"],
            "project": c["project"],
            "mode": "study",
            "minutes": 15,
            "priority": len(data["packets"]) - rank,
            "paths": [],
            "resources": [],
            "deps": [],
            "waiting": p["waiting"],
            "base": p["base"],
            "digest": c["digest"],
            "book": c["book"],
            "test": c["test"],
            "scope": c["paths"],
            "revision": c["revision"],
        }


def supplement(cards, root):
    """Review notes add context. Neither published text nor a receipt can be overridden."""
    from details import GAP

    notes = read(root / "docs/projects/billing-cny/review-notes.json")
    for key, c in cards.items():
        if not key.startswith("pay/S-"):
            continue
        detail = c["detail"]
        for field, value in notes.get(c["source"], {}).items():
            before = detail[field]
            detail[field] = (
                "【编排复核补充 · 待按原卡与实际测试复核】\n"
                + value
                + ("\n\n" + before if before != GAP[field] else "")
            )
        inputs = [cards[k] for k in c["deps"]]
        if detail["read"] == GAP["read"]:
            paths = [d["uid"] + " · " + d["title"] for d in inputs] + c["paths"]
            if paths:
                detail["read"] = "【由当前前置及文件范围生成的阅读入口】\n" + "\n".join(
                    paths
                )
        if detail["decisions"] == GAP["decisions"] and inputs:
            detail["decisions"] = "【沿用的前置契约 · 未另立新决定】\n" + "\n".join(
                d["uid"] + " · " + d["title"] + " " + " ".join(d.get("decisions", []))
                for d in inputs
            )


def build_catalog(root=ROOT, live=False, detail=True):
    heads = metadata(root, live)
    projects = registry(root)
    if root == ROOT:
        check(BUILTINS.keys() <= projects.keys(), "内置项目声明缺失")
    inputs = {}
    native_check = {}
    native_team = {}
    records = []
    if BUILTINS.keys() <= projects.keys():
        if live:
            inputs = {
                name: sha(PAY / name)
                for name in (
                    "checkpoint.json",
                    "manifest.json",
                    "events.jsonl",
                    "checkpoint.csv",
                    "merges.csv",
                    "parallel-reviews.jsonl",
                    "implementation-write-scope.json",
                    "implementation-deps.json",
                    "implementation-deps-removed.json",
                    "migration-allocations.json",
                    "supplemental-cards.json",
                )
            }
        records.extend(billing(heads.get("pay")))
        records.extend(super_agent(heads.get("ao")))
    records.extend(authored(projects, root))
    cards = {c["id"]: c for c in records}
    uids = {c["uid"]: c["id"] for c in records}
    check(len(cards) == len(uids) == len(records), "重复任务或来源身份")
    current = view(location(root))
    by_task = defaultdict(list)
    for event in current["events"]:
        by_task[event["task"]].append(event)
    for c in records:
        proj = projects[c["project"]]
        c.update(adapter=proj["adapter"], branch=proj["branch"])
        if proj["adapter"] == "tasks":
            row = current["tasks"].get(c["id"])
            if row:
                check(
                    row["card"]["pins"] == task_record(c, root)["pins"],
                    c["id"] + " 与已登记版本不同",
                )
                c.update(
                    status=row["status"],
                    done=row["status"] == "done",
                    head=row.get("head"),
                    history=by_task[c["id"]],
                    owner=row.get("actor", row.get("author")),
                    reviewer=row.get("reviewer"),
                    evidence={
                        k: True
                        for k in ("result", "review", "integrated", "acceptance")
                        if row.get(k)
                    },
                )
    for key, row in current["tasks"].items():
        if not row["card"].get("parent") and row["card"]["mode"] == "code":
            check(key in cards, "缺少已登记任务 " + key)
    billing_summary = {}
    if live:
        from billing_history import attach

        billing_summary = attach(cards, PAY)
        check(
            not billing_summary["conflicts"]
            and not billing_summary["badEventLines"]
            and not billing_summary["unmappedEventCards"]
            and not billing_summary["statusDriftVsCheckpoint"]
            and all(
                c["done"] == c["evidence"]["accepted"]
                for k, c in cards.items()
                if k.startswith("pay/")
            ),
            "计费台账和复核证据不匹配，停止派工，请重查事件、合入记录和回执",
        )
        native_check = json.loads(
            subprocess.check_output(["node", HERE / "reconcile.mjs"], cwd=ROOT)
        )
        native_team = json.loads(
            subprocess.check_output(
                [
                    "node",
                    root / "docs/super-agent/always-on/plan/live-board.mjs",
                    "--summary",
                ],
                cwd=root,
            )
        )
        check(
            native_team["totals"]["total"] == native_check["total"],
            "原生看板与登记数量不符",
        )
        for label in ("accepted", "pendingCI"):
            check(
                native_team["totals"][label]
                == native_check[label]
                == sum(
                    c["status"] == label
                    for k, c in cards.items()
                    if k.startswith("ao/")
                ),
                "两次读取原生台账不一致",
            )
        check(
            heads == metadata(root, True)
            and all(sha(PAY / k) == v for k, v in inputs.items()),
            "原生输入变化，请重跑",
        )
    if detail:
        from details import enrich

        enrich(cards, root)
        if live:
            supplement(cards, root)
        for c in records:
            check(
                all(c["detail"].get(k, "").strip() for k in FIELDS),
                c["uid"] + " 任务详情缺失",
            )
    impact = annotate(cards, cutover=current["cutover"])
    for c in records:
        c["needs"] = [cards[k]["uid"] for k in c["deps"]]
        c["waiting"] = [cards[k]["uid"] for k in c["deps"] if not cards[k]["done"]]
        c["followers"] = []
    for c in records:
        for k in c["deps"]:
            cards[k]["followers"].append(c["uid"])
    for c in records:
        if Path(c["book"]).is_absolute():
            # External source records must not leak host paths into the portable report.
            c["book"] = "local-billing/" + Path(c["book"]).name
        c["test"] = c["test"].replace(str(PAY) + "/bin/", "")
    data = {
        "acceptance": matrix(root, cards, uids),
        "version": 1,
        "mode": "live" if live else "portable",
        "heads": heads,
        "projects": projects,
        "cards": cards,
        "uids": uids,
        "aliases": aliases(cards),
        "impact": impact,
        "runtime": current,
        "inputs": inputs,
        "handoff": native_check,
        "nativeTeam": native_team,
        "billingEvidence": billing_summary,
    }
    if detail:
        _, chain = priorities(jobs(cards))
        data["audit"] = audit(data, {k.rsplit("/", 1)[0] for k in chain})
    return data


def summary(data):
    projects = {}
    for key, proj in data["projects"].items():
        rows = [c for c in data["cards"].values() if c["project"] == key]
        projects[key] = {
            "title": proj["title"],
            "total": len(rows),
            "states": dict(Counter(c["status"] for c in rows)),
            "dependencies": sum(len(c["deps"]) for c in rows),
        }
    return {
        "mode": data["mode"],
        "total": len(data["cards"]),
        "projects": projects,
        "holds": data["impact"],
        "handoff": data["handoff"],
        "seats": len(data["runtime"]["external"])
        + sum("seat" in r for r in data["runtime"]["tasks"].values()),
        "paused": data["runtime"]["paused"],
        "jointScenarios": len(data["acceptance"]),
        "expired": [
            r["id"] for r in data["runtime"]["tasks"].values() if r.get("expired")
        ],
        "queue": dict(Counter(r["status"] for r in data["runtime"]["tasks"].values())),
    }


def resolve(data, key):
    key = data["aliases"].get(key, key)
    check(key in data["cards"], "请给出含项目名的任务编号，分段用 .1 或 .2")
    return data["cards"][key]
