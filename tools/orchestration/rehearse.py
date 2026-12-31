"""Exercise real CLI processes in one disposable Git repository with no provider calls."""

import json
import os
import shutil
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier

from engine import TEAM, change, register
from gitops import git
from ledger import location, view
from sources import HERE, ROOT, check


def check_isolation():
    check(
        not any(
            k in os.environ
            for k in (
                "GIT_DIR",
                "GIT_WORK_TREE",
                "GIT_INDEX_FILE",
                "GIT_COMMON_DIR",
                "GIT_OBJECT_DIRECTORY",
                "GIT_ALTERNATE_OBJECT_DIRECTORIES",
            )
        ),
        "隔离演练不能继承 Git 目录设置",
    )


def rehearsal():
    """Exercise contended claims, abrupt rollback, expiry fencing and reviewer separation."""
    check_isolation()
    seats = TEAM["seats"]
    with tempfile.TemporaryDirectory(prefix="orchestration-") as name:
        root = Path(name)
        git(root, "init", "-q", "--template=")
        path = location(root)
        scripts = root / "tools/orchestration"
        scripts.mkdir(parents=True)
        for src in HERE.glob("*.py"):
            if not src.name.startswith("test_"):
                shutil.copyfile(src, scripts / src.name)
        settings = root / "docs/engineering/team.json"
        settings.parent.mkdir(parents=True)
        shutil.copyfile(ROOT / "docs/engineering/team.json", settings)

        def cli(*args, success=True):
            result = subprocess.run(
                [sys.executable, "-B", scripts / "cli.py", *args],
                cwd=root,
                capture_output=True,
                text=True,
                timeout=60,
            )
            check(
                (result.returncode == 0) == success,
                "命令结果异常 " + args[0] + " " + result.stderr[-300:],
            )
            return json.loads(result.stdout) if success else result.stderr

        def packet(i):
            return {
                "id": f"survey/{i}",
                "title": f"调查 {i}",
                "mode": "study",
                "project": "survey",
                "base": "sample",
                "paths": [],
                "resources": [],
                "deps": [],
                "test": "read",
                "transport": "t3",
            }

        def race(uid=None):
            start = Barrier(seats)

            def take(i):
                start.wait(timeout=10)
                return cli(
                    "take",
                    *([uid] if uid else []),
                    "--actor",
                    f"worker-{i}",
                    "--seat",
                    str(i),
                )

            with ThreadPoolExecutor(seats) as pool:
                return [r for r in pool.map(take, range(1, seats + 1)) if "id" in r]

        register(path, root, [packet(0)])
        single = race("survey/0")
        check(len(single) == 1, "同一卡重复领取")
        first = single[0]

        def identity(row):
            return ["--actor", row["actor"], "--token", row["token"]]

        cli("release", first["id"], *identity(first), "--note", "end of single claim")
        register(path, root, [packet(i) for i in range(1, seats)])
        workers = race()
        check(
            len({r["id"] for r in workers}) == seats
            and len({r["seat"] for r in workers}) == seats,
            "满载领取丢卡或重复",
        )
        check(not cli("dispatch"), "超过上限")
        before = cli("history")
        # Force process death *inside* a write transaction, before its commit.
        crash = subprocess.run(
            [
                sys.executable,
                "-B",
                "-c",
                """
import os
from pathlib import Path
from ledger import transaction,load,record,location
with transaction(location(Path.cwd()),True) as cx:
    row=load(cx)["survey/0"]
    row["status"]="done"
    record(cx,row,"interrupted")
    os._exit(37)
""",
            ],
            cwd=root,
            env={**os.environ, "PYTHONPATH": str(scripts)},
            timeout=30,
        )
        check(
            crash.returncode == 37 and cli("history") == before,
            "进程异常退出留下部分事件",
        )
        stale = workers[0]
        change(
            root,
            path,
            "recover",
            stale["id"],
            now=stale["until"] + 1,
            note="offline expiry",
        )
        late = cli(
            "submit", stale["id"], *identity(stale), "--note", "late", success=False
        )
        check("租约" in late, "旧租约未被拒绝")
        cli("pause")
        check("暂停" in cli("dispatch", success=False), "暂停状态未持久化")
        cli("resume")
        author = cli(
            "take", stale["id"], "--actor", "replacement", "--seat", str(stale["seat"])
        )
        parts = root / "parts.json"
        parts.write_text(json.dumps([{"goal": "positive"}, {"goal": "negative"}]))
        before = cli("history")
        estimate = cli("split", author["id"], "--parts", parts, "--dry-run")
        check(
            estimate["applied"] is False and cli("history") == before,
            "预演不应修改领取记录",
        )
        check(
            "租约"
            in cli(
                "split",
                author["id"],
                "--parts",
                parts,
                "--actor",
                "replacement",
                "--token",
                "invalid",
                success=False,
            ),
            "错误凭据拆卡",
        )
        cli("bind", author["id"], *identity(author), "--note", "offline-author")
        cli("submit", author["id"], *identity(author), "--note", "observed")
        check(not cli("dispatch"), "允许同席位自审")
        other = workers[1]
        cli("release", other["id"], *identity(other), "--note", "independent seat")
        reviewer = cli(
            "take", author["id"], "--actor", "auditor", "--seat", str(other["seat"])
        )
        cli("bind", reviewer["id"], *identity(reviewer), "--note", "offline-review")
        cli("approve", reviewer["id"], *identity(reviewer), "--note", "cross-checked")
        state = view(path)
        check(state["tasks"][author["id"]]["status"] == "done", "复核未持久化")
        check(not any(r["token"] in json.dumps(state) for r in workers), "历史中含令牌")
        return {
            "isolated": True,
            "modelCalls": 0,
            "processesPerRound": seats,
            "singleTaskWinners": len(single),
            "uniqueTasks": len(workers),
            "splitPreviewReadOnly": True,
            "crashRollback": True,
            "oldLeaseRejected": True,
            "pauseResume": True,
            "independentReview": True,
            "events": len(state["events"]),
        }
