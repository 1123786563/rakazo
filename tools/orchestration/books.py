"""Rebuild human-readable task books and a reversible crosswalk from the same snapshot."""

import csv
import os
import re
from functools import cache
from pathlib import Path
from urllib.parse import quote, unquote

from acceptance import document
from audit import export_audit
from identity import export_aliases
from sources import BILL, ROOT, git

SECTIONS = {
    "goal": "目标",
    "read": "先读",
    "steps": "执行步骤",
    "limits": "边界",
    "positive": "正例",
    "negative": "反例",
    "acceptance": "验收",
    "risk": "风险",
    "decisions": "决策依据",
}


LINK = re.compile(r"\[([^\]\n]*)\]\(([^)\n]+)\)")


def local_link(path, folder):
    return quote(Path(os.path.relpath(path, folder)).as_posix(), safe="/.-_~")


def references(data):
    billing = {
        Path(c["book"]).name: ROOT / c["book"]
        for c in data["cards"].values()
        if c["project"] == "billing-cny" and c["book"].startswith("docs/")
    }

    @cache
    def destination(source, target):
        # A billing excerpt can originate in its joint acceptance chapter,
        # in the decision record, or in a supplement quoting the original card.
        path = unquote(target)
        public = source.startswith("docs/")
        bases = [(ROOT / source).parent] if public else []
        if source.startswith(("docs/billing-cny/", "local-billing/")):
            bases.extend([BILL, BILL.parent, BILL.parent / "08-tasks/backend"])
            if not public and Path(path).name in billing:
                return billing[Path(path).name]
        for parent in [*bases, ROOT]:
            resolved = (parent / path).resolve()
            if resolved.is_relative_to(ROOT) and resolved.exists():
                return resolved
        return None

    @cache
    def at_branch(head, raw):
        path = unquote(raw).removeprefix("../../../../")
        if not path.startswith(("apps/", "packages/")) or ".." in Path(path).parts:
            return None
        if (
            head
            and git("--literal-pathspecs", "ls-tree", "--name-only", head, "--", path)
            == path
        ):
            return f"`git show {head}:{path}`"
        return None

    def rewrite(c, folder):
        def one(match):
            label, target = match.groups()
            path, sign, fragment = target.partition("#")
            if path.startswith(("http://", "https://", "mailto:")):
                return match[0]
            dest = destination(c["book"], path) if path else None
            if not dest:
                if path.startswith(("~/", "local-billing/")):
                    return "本机计费交接记录（仅在原环境核对）"
                proof = at_branch(
                    data["heads"].get("pay" if c["project"] == "billing-cny" else "ao"),
                    path,
                )
                return label + "（" + (proof or "原文引用，见来源任务书") + "）"
            return f"[{label}]({local_link(dest, folder)}{sign}{fragment})"

        return one

    return rewrite


def book(c, folder=None, rewrite=None):
    def related(keys):
        if not folder:
            return "、".join(keys)
        return "、".join(f"[{k}](../{k}.md)" for k in keys)

    source = f"`{c['book']}`"
    if folder and c["book"].startswith("docs/"):
        source = f"[{source}]({local_link(ROOT / c['book'], folder)})"
    lines = [
        f"# {c['title']}",
        "",
        f"{c['uid']} · {c['module']} · {c['phase']} · {c['minutes']} 分钟",
        "",
        f"原卡 `{c['source']}` · {source}",
        "",
        "## 前置与范围",
        "",
        "前置 " + related(c["needs"]) if c["needs"] else "没有任务前置。",
        "",
        "范围包含回归路径。只有有效的领取记录授予实际写权。",
        "",
    ]
    lines.extend(f"- `{path}`" for path in c["paths"])
    if c.get("action"):
        lines.extend(["", f"本轮处置　{c['action']} · {c['priorityBand']}"])
        lines.extend(f"- {item}" for item in c["findings"])
    if c.get("migrationAfter"):
        lines.extend(["", "迁移前序　" + c["migrationAfter"]])
    if c.get("priorWriters"):
        lines.extend(["", "同文件前序　" + "、".join(c["priorWriters"])])
    if not c["paths"]:
        lines.append("只读核验。")
    for key, label in [
        ("requirements", "产品需求"),
        ("decisions", "决策"),
        ("journeys", "验收场景"),
        ("joint", "联合验收"),
        ("resources", "共享资源"),
        ("holds", "放行条件"),
    ]:
        if c.get(key):
            lines.extend(["", label + "　" + "、".join(c[key])])
    if c.get("revision"):
        lines.extend(["", "本版修订", "", c["revision"]])
    for key, label in SECTIONS.items():
        text = c["detail"].get(key) or "原卡未单列，交接前核对。"
        if rewrite:
            text = LINK.sub(rewrite(c, folder), text)
        lines.extend(["", "## " + label, "", text])
    lines.extend(
        [
            "",
            "## 验证项",
            "",
            c["test"],
            "",
            "## 交接",
            "",
            "后继 " + related(c["followers"]) if c["followers"] else "无直接后继。",
            "",
            f"来源摘要 `{c['digest']}`",
        ]
    )
    return "\n".join(lines) + "\n"


def export(folder, data, books=False):
    rewrite = references(data) if books else None
    export_aliases(folder, data)
    if data.get("audit"):
        export_audit(folder, data)
    index = ["# 项目任务索引", "", "以任务来源与实时登记核准写权。", ""]
    with (folder / "mapping.tsv").open("w", encoding="utf-8", newline="") as f:
        tsv = csv.writer(f, delimiter="\t", lineterminator="\n")
        tsv.writerow(
            [
                "稳定身份",
                "来源",
                "演练编号",
                "当前映射",
                "来源任务书",
                "摘要",
                "前置",
                "状态",
                "提交",
            ]
        )
        for name, project in data["projects"].items():
            index.extend(["", "## " + project["title"], ""])
            for c in data["cards"].values():
                if c["project"] != name:
                    continue
                tsv.writerow(
                    [
                        c["uid"],
                        c["source"],
                        c.get("draft", ""),
                        c["id"],
                        c["book"],
                        c["digest"],
                        " ".join(c["needs"]),
                        c["status"],
                        c.get("head"),
                    ]
                )
                if books:
                    target = Path("tasks", c["uid"] + ".md")
                    (folder / target).parent.mkdir(parents=True, exist_ok=True)
                    (folder / target).write_text(
                        book(c, (folder / target).parent, rewrite)
                    )
                    index.append(f"- [{c['uid']} · {c['title']}]({target.as_posix()})")
    if books:
        if data.get("acceptance"):
            (folder / "ACCEPTANCE.md").write_text(document(data["acceptance"]))
        (folder / "TASKS.md").write_text("\n".join(index) + "\n")
