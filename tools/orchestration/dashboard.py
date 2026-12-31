"""Offline document and SSE refresh share an explicit, non-authoritative projection."""

import json
from datetime import datetime
from pathlib import Path

from books import LINK
from engine import TEAM
from sources import HERE, PAY, ROOT

ASSETS = HERE / "board"


def evidence_lines(item):
    names = {
        "localReview": "本地审核",
        "ci": "CI 通过证据",
        "merged": "已合入基线",
        "result": "实施回执",
        "review": "独立复核",
        "postmerge": "集成后验证",
        "accepted": "原台账确认",
        "inputs": "前置版本",
        "records": "记录一致",
        "specChanged": "历史清单有差异",
        "active": "原生在途",
        "auxOpen": "辅助复核在途",
        "integrated": "归集回执",
        "acceptance": "验收回执",
    }
    values = {
        True: "有",
        False: "无",
        "current": "匹配",
        "stale": "已过期",
        "pass": "通过",
        "fail": "未通过",
        "none": "未记录",
        "verified": "已验证",
        "readonly": "只读核验",
    }
    return [
        [name, values.get(item[key], "待核对")]
        for key, name in names.items()
        if key in item
    ]


def excerpts(card):
    fields = {}
    for name, raw in card.get("detail", {}).items():
        body = LINK.sub(lambda item: item[1], raw).replace("**", "")
        if name == "goal":
            blocks = body.split("\n\n")
            if len(blocks) > 1 and blocks[0].endswith(card["title"]):
                blocks.pop(0)
            body = "\n\n".join(blocks)
        fields[name] = body
    return fields


def projection(data):
    runs = {
        key: {k: v for k, v in r.items() if k != "timeline"}
        for key, r in data["runs"].items()
    }
    runtime = data["runtime"]
    # A lease, a T3 thread ID or private review note never belongs in a page.
    team = [
        {
            **{
                k: t.get(k)
                for k in (
                    "id",
                    "seat",
                    "actor",
                    "status",
                    "at",
                    "until",
                    "expired",
                    "children",
                )
            },
            "title": t["card"]["title"],
            "source": t["card"].get("source"),
            "parent": t["card"].get("parent"),
            "project": t["card"]["project"],
        }
        for t in runtime["tasks"].values()
        if t["status"] not in {"done", "cancelled"}
    ]
    team.extend(
        {"status": "external", "title": "原生任务", "seat": r["seat"], "at": r["at"]}
        for r in runtime["external"]
    )
    names = {}
    for alias, key in data["aliases"].items():
        names.setdefault(key, []).append(alias)
    cards = []
    for card in data["cards"].values():
        row = {
            k: v
            for k, v in card.items()
            if k not in {"digest", "pins", "history", "deps", "priorWriters"}
        }
        row["aliases"] = names[card["id"]]
        row["evidence"] = evidence_lines(card.get("evidence", {}))
        row["detail"] = excerpts(card)
        row["history"] = [
            {k: e.get(k) for k in ("rev", "at", "op", "status", "head")}
            for e in card.get("history", [])
        ]
        cards.append(row)
    return {
        "mode": data["mode"],
        "acceptance": data["acceptance"],
        "checkpoints": data["checkpoints"],
        "target": data["target"],
        "transition": data["transition"],
        "adopted": bool(runtime["cutover"]),
        "dictionary": json.loads((ASSETS / "labels.json").read_text()),
        "capacity": TEAM["seats"],
        "time": datetime.now().astimezone().isoformat(timespec="seconds"),
        "projects": data["projects"],
        "cards": cards,
        "runs": runs,
        "team": team,
        "nativeTeam": data.get("nativeTeam", {}),
        "paused": runtime["paused"],
        "merges": data["merges"],
        "heads": data["heads"],
        "impact": data["impact"],
        "overlaps": data["overlaps"],
        "seats": data["seats"],
        "packets": [{"id": p["parent"], "goal": p["goal"]} for p in data["packets"]],
        "forecast": {
            k: v
            for k, v in data.get("forecast", {}).items()
            if k not in {"sample", "draws"}
        },
    }


def render(data):
    raw = json.dumps(
        projection(data), ensure_ascii=False, separators=(",", ":"), allow_nan=False
    )
    for path, label in [(PAY, "local-billing"), (ROOT, "."), (Path.home(), "~")]:
        raw = raw.replace(str(path), label)
    css = (
        (ROOT / "packages/ui-tokens/src/tokens.css").read_text()
        + "\n"
        + (ASSETS / "board.css").read_text()
    )
    html = (ASSETS / "index.html").read_text()
    return (
        html.replace("/* styles */", css)
        .replace("/* application */", (ASSETS / "board.js").read_text())
        .replace('"__RAKAZO_SNAPSHOT__"', raw.replace("<", "\\u003c"))
    )
