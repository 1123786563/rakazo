"""Check reviewed Git objects. A real merge requires an explicit, unchanged target."""

import hashlib
import json
import re
import subprocess
from pathlib import Path

from projects import clean_path, text
from sources import check


def git(root, *args, raw=False):
    value = subprocess.check_output(["git", *args], cwd=root)
    return value if raw else value.decode().strip()


def common(root):
    return Path(git(root, "rev-parse", "--path-format=absolute", "--git-common-dir"))


def branch_ref(branch):
    check(
        branch.startswith("integration/") and not branch.endswith("/"),
        "只允许专用 integration/* 本地分支",
    )
    return "refs/heads/" + branch


def baseline(root, card):
    ref = branch_ref(card["branch"])
    check(
        not git(root, "for-each-ref", "--format=%(symref)", ref),
        "集成分支不能是符号引用",
    )
    head = git(root, "rev-parse", "--verify", ref + "^{commit}")
    if card.get("cutover"):
        check(ancestor(root, card["cutover"], head), "分支已丢失统一验收基线")
    for path, expected in card["pins"].items():
        content = git(root, "show", head + ":" + path, raw=True)
        check(
            hashlib.sha256(content).hexdigest() == expected,
            path + " 与集成基线不同，需重新编排",
        )
    return head


def ancestor(root, older, newer):
    return (
        subprocess.run(
            ["git", "merge-base", "--is-ancestor", older, newer], cwd=root, check=False
        ).returncode
        == 0
    )


def unchanged(root, base, tip, paths):
    """Other tasks may have landed, but never silently accept a superseded review."""
    if paths and base != tip:
        check(
            not git(
                root,
                "--literal-pathspecs",
                "diff",
                "--name-only",
                base,
                tip,
                "--",
                *paths,
            ),
            "受审范围在集成期间发生变化，请重开核验",
        )


def validate_diff(root, base, head, allowed):
    files = (
        git(root, "diff", "--no-renames", "--name-only", "-z", base, head, raw=True)
        .decode()
        .split("\0")[:-1]
    )
    check(
        files and set(files) <= set(allowed),
        "空变更或超出写入范围 " + ", ".join(sorted(set(files) - set(allowed))),
    )
    for f in files:
        clean_path(f)
    return files


def submission(root, card, base, head):
    check(
        re.fullmatch("[0-9a-f]{40}", head or "")
        and git(root, "rev-parse", head + "^{commit}") == head,
        "缺少完整的提交 SHA",
    )
    check(base != head and ancestor(root, base, head), "提交没有从已领取的基线产生")
    changes = git(root, "rev-list", "--parents", base + ".." + head).splitlines()
    for change in changes:
        parents = change.split()
        check(len(parents) == 2, "只接受独立线性提交，不允许夹带合并")
        validate_diff(root, parents[1], parents[0], card["paths"])
    return validate_diff(root, base, head, card["paths"])


def receipt(card, head, path, *, final=False):
    check(path and Path(path).is_file(), "提供当前提交的验证回执")
    raw = Path(path).read_bytes()
    check(len(raw) <= 65536, "请提供脱敏的简短回执")
    data = json.loads(raw)
    check(
        isinstance(data, dict)
        and data.get("task") == card["id"]
        and data.get("head") == head,
        "回执版本或任务不符",
    )
    check(
        data.get("command") == card["test"] and data.get("status") == "passed",
        "验证命令或结果不符",
    )
    keys = ["run", "observed", "negative"]
    if final:
        keys.extend(["regression", "acceptance"])
        checks = data.get("checks")
        check(
            isinstance(checks, dict)
            and set(checks) == set(card["checks"])
            and all(text(v) and len(v) <= 2000 for v in checks.values()),
            "缺少对应测试类别的独立回执",
        )
    check(
        all(text(data.get(k)) and len(data[k]) <= 2000 for k in keys),
        "缺少实测或反例证据",
    )
    check(data["observed"].strip() != data["negative"].strip(), "请分别记录正例与反例")
    return {
        **{k: data[k] for k in keys},
        "digest": hashlib.sha256(raw).hexdigest(),
        "head": head,
        **({"checks": checks} if final else {}),
    }


def integrate(root, task, expected=None):
    """Preview without changing refs. Recover a crash after update-ref by ancestry."""
    card = task["card"]
    ref = branch_ref(card["branch"])
    tip = baseline(root, card)
    head = task["head"]
    submission(root, card, task["base"], head)
    check(ancestor(root, task["base"], tip), "集成分支已失去原基线")
    if expected is not None:
        check(expected == tip, "分支已移动，重新预演并复核")
    if ancestor(root, head, tip):
        unchanged(root, head, tip, card["paths"])
        return {"tip": tip, "integrated": tip, "existing": True}
    unchanged(root, task["base"], tip, card["paths"])
    tree = git(root, "merge-tree", "--write-tree", tip, head)
    files = validate_diff(root, tip, tree, card["paths"])
    result = {"tip": tip, "tree": tree, "files": files}
    if expected is not None:
        check(
            not git(root, "for-each-ref", "--format=%(worktreepath)", ref),
            "目标分支在工作树中使用",
        )
        check(
            not git(root, "for-each-ref", "--format=%(symref)", ref), "目标是符号引用"
        )
        commit = git(
            root,
            "commit-tree",
            tree,
            "-p",
            tip,
            "-p",
            head,
            "-m",
            "Integrate reviewed " + card["id"],
        )
        git(root, "update-ref", "--no-deref", ref, commit, tip)
        result["integrated"] = commit
    return result
