"""Separate a clean file-level rehearsal from authorization for follow-on work."""

import subprocess
from collections import Counter

from gitops import ancestor, git
from projects import BUILTINS
from sources import ROOT, check, read, sha

DESTINATION = "integration/unified"


def remaining(data):
    return {
        name: dict(
            Counter(
                c["status"]
                for c in data["cards"].values()
                if c["project"] == name and not c["done"]
            )
        )
        for name in BUILTINS
    }


def handoff(data, root=ROOT, target=DESTINATION):
    check(data["mode"] == "live", "交接需要本机证据")
    blockers = remaining(data)
    heads = data["heads"]
    ref = "refs/heads/" + target
    exists = (
        subprocess.run(
            ["git", "show-ref", "--verify", "--quiet", ref], cwd=root
        ).returncode
        == 0
    )
    head = git(root, "rev-parse", ref + "^{commit}") if exists else None
    missing = [k for k, v in heads.items() if not head or not ancestor(root, v, head)]
    finished = not any(blockers.values()) and data["handoff"].get("status") == "READY"
    return {
        "branches": heads,
        "unresolved": blockers,
        "sourcesAccepted": finished,
        "target": target,
        "tip": head,
        "missingAncestors": missing,
        "readyForJointTests": finished and not missing,
    }


def release(data, path, root=ROOT):
    """An explicit external receipt is required for the integrated product."""
    result = handoff(data, root)
    check(result["readyForJointTests"], "两线尚未签收或尚未归集，请运行 handoff 核对")
    check(path and path.is_file(), "需要统一基线上的联合验收回执")
    receipt = read(path)
    required = {row["id"] for row in data["acceptance"]}
    check(
        required
        and receipt.get("head") == result["tip"]
        and receipt.get("status") == "passed",
        "联合验收版本或结果不符",
    )
    checks = receipt.get("checks")
    check(
        isinstance(checks, dict)
        and set(checks) == required
        and all(isinstance(v, str) and v.strip() for v in checks.values()),
        "请逐项提交同版的联合验收结果及外部凭据引用",
    )
    return {"tip": result["tip"], "sources": result["branches"], "digest": sha(path)}
