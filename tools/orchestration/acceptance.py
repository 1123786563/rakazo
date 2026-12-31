"""Cross-project acceptance cases. Readiness counts never substitute for a receipt."""

from projects import NAME, text
from sources import check, read


def matrix(root, cards, uids):
    path = root / "docs/engineering/acceptance.json"
    if not path.exists():
        return []
    rows = read(path)
    fields = {"id", "title", "steps", "positive", "negative", "evidence", "external"}
    check(isinstance(rows, list) and rows, "缺少联合验收场景")
    seen = set()
    for item in rows:
        check(
            set(item) == fields | {"tasks"}
            and all(text(item[k]) for k in fields)
            and item["positive"] != item["negative"]
            and NAME.fullmatch(item["id"])
            and item["id"] not in seen,
            "联合验收定义不完整或编号重复",
        )
        seen.add(item["id"])
        refs = item["tasks"]
        check(
            isinstance(refs, list)
            and len(refs) == len(set(refs))
            and set(refs) <= uids.keys()
            and len({cards[uids[k]]["project"] for k in refs}) >= 2,
            item["id"] + " 请关联来自不同项目的有效任务",
        )
        item["waiting"] = [uid for uid in refs if not cards[uids[uid]]["done"]]
        for uid in refs:
            cards[uids[uid]].setdefault("joint", []).append(item["id"])
    return rows


def document(rows):
    lines = [
        "# 联合验收矩阵",
        "",
        "任务交付后仍需在同一集成提交上验证下列场景，逐项提交脱敏回执。",
    ]
    for item in rows:
        lines.extend(
            [
                "",
                f"## {item['id']} · {item['title']}",
                "",
                f"关联 {len(item['tasks'])} 项，其中 {len(item['waiting'])} 项尚缺交付证据。",
            ]
        )
        for name, label in [
            ("steps", "操作"),
            ("positive", "正例"),
            ("negative", "反例"),
            ("evidence", "回执"),
            ("external", "外部条件"),
        ]:
            lines.extend(["", f"**{label}**　{item[name]}"])
        lines.extend(["", " · ".join(f"[{k}](tasks/{k}.md)" for k in item["tasks"])])
    return "\n".join(lines) + "\n"
