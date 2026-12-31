"""Explain each recommendation using only observable source and ledger facts."""

import csv
from collections import Counter
from pathlib import Path

from sources import git

CORE = ("goal", "positive", "negative", "acceptance")
ATTENTION = {"NEEDS_FIX", "BLOCKED", "blocked", "PARTIAL"}
PRESERVE = {
    "IMPLEMENTED",
    "REVIEWING",
    "RUNNING",
    "APPROVED",
    "MERGED",
    "MERGING",
    "AWAITING_HANDOFF",
    "working",
    "review",
    "reviewing",
    "approved",
    "integrated",
    "claimed",
    "waiting",
    "preparing",
}


def action(card):
    if card["done"]:
        return "复用本地核验记录" if card["status"] == "VERIFIED" else "复用签收证据"
    status = card["status"]
    if status == "pendingCI":
        return "补齐同版 CI 与平台证据"
    if status in ATTENTION:
        return "复现并修复阻塞"
    if status in PRESERVE:
        return "接续原任务与已有成果"
    if status == "UNKNOWN":
        return "加载本机记录，勿重派"
    if status == "M3_OFF" or card["holds"]:
        return "核对放行条件"
    if card["waiting"]:
        return "等待前置"
    return "核对实施范围"


def audit(data, important):
    """Paths present in a base indicate prior art, never that a behavior works."""
    trees = {}
    if data["mode"] == "live":
        for branch, key in [
            ("pay/integration", "pay"),
            ("always-on/integration", "ao"),
        ]:
            paths = set(
                git("ls-tree", "-r", "-z", "--name-only", data["heads"][key]).split(
                    "\0"
                )
            )
            trees[branch] = paths | {
                str(parent) for path in paths for parent in Path(path).parents
            }
    tally = Counter()
    for k, c in data["cards"].items():
        findings = []
        tree = trees.get(c["branch"])
        if tree is not None:
            c["present"] = [p for p in c["paths"] if p.rstrip("/") in tree]
            if c["paths"] and not c["done"] and len(c["present"]) == len(c["paths"]):
                findings.append("范围内路径均已存在，先检查行为和已有测试")
        detail = c.get("detail", {})
        if detail:
            absent = [
                f
                for f in CORE
                if not detail.get(f)
                or detail[f].startswith(("原卡未单列", "原卡只把", "任务书不可读"))
            ]
            if absent:
                findings.append("缺少独立验收材料 " + "、".join(absent))
        if c.get("migration"):
            findings.append("核对迁移串行顺序及上版兼容")
        if c.get("priorWriters"):
            findings.append("核对同文件在先版本")
        if c["minutes"] > 120 and not c["done"]:
            findings.append("评估可独立验证的子项")
        c["priorityBand"] = (
            ("已验证" if c["status"] == "VERIFIED" else "已交付")
            if c["done"]
            else "关键路径"
            if k in important
            else "需处置"
            if c["status"] in ATTENTION
            else "待交接"
            if c["holds"] or c["waiting"]
            else "常规"
        )
        c["action"] = action(c)
        c["findings"] = findings
        tally[c["action"]] += 1
    return dict(tally)


def export_audit(folder, data):
    with (folder / "audit.tsv").open("w", encoding="utf-8", newline="") as f:
        writer = csv.writer(f, delimiter="\t", lineterminator="\n")
        writer.writerow(
            [
                "任务",
                "状态",
                "处理",
                "优先级",
                "关注点",
                "当前提交已有路径数",
                "范围",
                "放行条件",
                "待完成前置",
                "验证项",
            ]
        )
        for c in data["cards"].values():
            writer.writerow(
                [
                    c["uid"],
                    c["status"],
                    c["action"],
                    c["priorityBand"],
                    " · ".join(c["findings"]),
                    len(c["present"]) if "present" in c else "未核对",
                    len(c["paths"]),
                    " ".join(c["holds"]),
                    " ".join(c["waiting"]),
                    c["test"],
                ]
            )
