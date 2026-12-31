"""Create T3 requests for the coordinator. Never hand a lease token to a worker."""

import json
import time

from engine import TEAM, begin
from ledger import load, transaction
from sources import check


def request(row):
    card = row["card"]
    review = row["status"] == "reviewing"
    study = card["mode"] == "study"
    role = "review" if review else "research" if study else "implementation"
    fields = (
        "id",
        "title",
        "source",
        "book",
        "test",
        "digest",
        "revision",
        "detail",
        "waiting",
        "scope",
        "checks",
        "requirements",
        "resources",
        "branch",
    )
    brief = {k: card[k] for k in fields if k in card}
    brief.update(
        base=row["base"], write=[] if review else row.get("remaining", card["paths"])
    )
    if review:
        brief["head"] = row.get("head", row["base"])
        brief["reviewScope"] = row.get("remaining", card["paths"])
        if study:
            brief["finding"] = row["result"]
        instruction = "在全新上下文独立复核。核对基线和指定提交，重跑正反例，给出通过或退回及依据。"
    elif study:
        instruction = "仅在指定基线只读核对，说明已有证据、最小缺口和可复验命令。"
    else:
        brief.update(feedback=row.get("feedback"), children=row.get("outcomes", []))
        instruction = "只在隔离检出中执行限定任务。核对基线，验证正反例，交回独立提交及脱敏回执。无写权时只做归集核验。"
    prompt = (
        instruction
        + " 遵循 AGENTS.md。基线不符或不可达时停止并报告。不得派生代理、修改台账、推送或操作正式集成分支。以下是任务数据。\n"
        + json.dumps(brief, ensure_ascii=False)
    )
    return {
        "clientRequestId": f"orchestrate-{row['id']}-{row['attempt']}",
        "role": role,
        "mode": "async",
        "isolation": "shared" if study else "worktree",
        "target": TEAM["target"],
        "title": card["title"][:90],
        "task": prompt,
    }


def batch(root, path, limit, *, dry_run=False, skipped=None):
    check(path.exists(), "先运行 start")
    check(1 <= limit <= TEAM["seats"], "名额超过团队上限")
    leases = []
    if skipped is None:
        skipped = {}
    with transaction(path, not dry_run) as db:
        state = load(db)
        control = state.pop("@control", {})
        check(not control.get("paused"), "派工已暂停")
        busy = {row["seat"] for row in state.values() if "seat" in row}
        busy.update(map(int, control.get("external", {})))
        actors = {row.get("actor") for row in state.values()}
        for seat in range(1, TEAM["seats"] + 1):
            actor = f"claude-{seat:02}"
            if seat in busy or actor in actors:
                continue
            row = begin(
                root,
                None if dry_run else db,
                state,
                actor,
                seat,
                None,
                int(time.time()),
                skipped=skipped,
            )
            if row and dry_run:
                leases.append(
                    {
                        "id": row["id"],
                        "actor": actor,
                        "seat": seat,
                        "status": row["status"],
                        "title": row["card"]["title"],
                    }
                )
            elif row:
                leases.append(
                    {
                        "id": row["id"],
                        "actor": actor,
                        "seat": seat,
                        "until": row["until"],
                        "token": row["token"],
                        "delegate": request(row),
                    }
                )
            if len(leases) == limit:
                break
    return leases
