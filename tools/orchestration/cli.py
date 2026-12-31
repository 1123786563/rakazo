"""Rakazo 工程编排。默认仅加载仓库定义，--live 加载本机双线快照。"""

import argparse
import sqlite3
import subprocess
import sys
import tempfile
from pathlib import Path

from books import book, export
from breakdown import assess
from catalog import authored_queue, build_catalog, resolve, studies, summary
from demo import demo
from dispatch import TEAM, batch, request
from engine import change, register
from gitops import common, git
from ledger import location, view
from prepare import build, report
from projects import add_task, dump, init_project
from readiness import DESTINATION, handoff, release
from sources import PAY, ROOT, check, read

ACTIONS = {
    "renew": "续期",
    "release": "交回",
    "block": "阻塞",
    "submit": "送验",
    "approve": "独立审核通过",
    "reject": "退回",
    "split": "拆为独立子项",
    "bind": "绑定 T3 任务",
    "recover": "回收已过期租约",
    "unblock": "解除阻塞",
    "collapse": "合回未领取的子项",
    "reopen": "重开",
    "integrate": "预演归集，指定 --apply 与预演 tip 后写入",
    "verify": "验证集成后回执",
    "pause": "停止新领取",
    "resume": "恢复领取",
    "take": "领取一项或恢复本人租约",
}
READ = {
    "validate": "核对项目与依赖",
    "status": "统计来源与席位",
    "show": "查看任务及放行条件",
    "import": "导出统一任务库与原卡映射",
    "plan": "生成排程与报告",
    "simulate": "比较排程",
    "board": "生成离线看板",
    "report": "导出任务详情、排程、报告和看板",
}


def parser():
    main = argparse.ArgumentParser(description=__doc__, prog="pnpm orchestrate")
    subs = main.add_subparsers(dest="cmd", required=True)
    for name, help_text in READ.items():
        p = subs.add_parser(name, help=help_text)
        p.add_argument("--live", action="store_true", help="核实本机计费快照和原生台账")
        if name == "show":
            p.add_argument("id")
            p.add_argument("--markdown", action="store_true")
        if name in {"report", "plan", "board", "simulate", "import"}:
            p.add_argument("--out", type=Path, default=ROOT / ".tmp/orchestration")
            p.add_argument("--books", action="store_true")
            p.add_argument(
                "--seats",
                type=int,
                choices=range(2, TEAM["seats"] + 1),
                default=TEAM["seats"],
            )
            p.add_argument(
                "--samples",
                type=int,
                default=0,
                help="按本机历史抽样次数，须配合 --live",
            )
        if name == "board":
            p.add_argument(
                "--serve", action="store_true", help="仅监听本机，事件驱动刷新"
            )
            p.add_argument("--port", type=int, default=4379)
            p.add_argument("--stdout", action="store_true")
    subs.add_parser("handoff", help="只读检查两线收尾状态和统一分支祖先")
    p = subs.add_parser(
        "migrate", help="将旧 delivery 快照与同版双线台账逐卡比对，导出新映射"
    )
    p.add_argument("snapshot", type=Path)
    p.add_argument("--out", type=Path, default=ROOT / ".tmp/orchestration")
    p = subs.add_parser("inventory", help="按 Git 基线检查迁移与断链")
    p.add_argument("--base", default="HEAD")
    p.add_argument(
        "--moves", type=Path, help="用旧路径到目标路径的 JSON 映射做只读预演"
    )
    p.add_argument("--out", type=Path, default=ROOT / ".tmp/orchestration")
    p = subs.add_parser("init", help="创建通用项目")
    p.add_argument("name")
    p.add_argument("--title")
    p.add_argument("--goal")
    p.add_argument("--branch", default=DESTINATION)
    p = subs.add_parser("add", help="从结构化任务文件登记定义")
    p.add_argument("project")
    p.add_argument("file", type=Path)
    p = subs.add_parser("start", help="预览可登记项，--apply 开启一个共用任务池")
    options = p.add_mutually_exclusive_group(required=True)
    options.add_argument("--project")
    options.add_argument("--prepare", action="store_true", help="旧项目只读准备包")
    p.add_argument("--apply", action="store_true")
    p.add_argument(
        "--joint-proof", type=Path, help="首次进入统一分支需要同版联合验收回执"
    )
    subs.add_parser("rehearse", help="在临时仓库演练 20 进程并发与崩溃恢复")
    subs.add_parser("demo", help="隔离仓库演练开发、审核、归集和验收")
    subs.add_parser("history", help="查看持久化状态与事件，不返回令牌")
    p = subs.add_parser("dispatch", help="占用空余席位，输出 T3 子任务请求，由主控启动")
    p.add_argument("--limit", type=int, default=TEAM["seats"])
    p.add_argument("--dry-run", action="store_true", help="仅预览可用席位，不分配令牌")
    for name, help_text in [
        ("reserve", "将原生在途 Claude 计入并发总额"),
        ("vacate", "确认原生任务停止后归还席位"),
    ]:
        p = subs.add_parser(name, help=help_text)
        p.add_argument("--seat", type=int, required=True)
        p.add_argument("--note", required=True)
    for name, help_text in ACTIONS.items():
        p = subs.add_parser(name, help=help_text)
        if name not in {"pause", "resume"}:
            p.add_argument("id", nargs="?" if name == "take" else None)
        if name not in {
            "pause",
            "resume",
            "verify",
            "integrate",
            "recover",
            "unblock",
            "collapse",
            "reopen",
        }:
            p.add_argument("--actor", required=name != "split")
            if name == "take":
                p.add_argument("--seat", required=True, type=int)
            else:
                p.add_argument("--token", required=name != "split")
        if name in {"submit", "verify", "approve"}:
            p.add_argument("--proof", type=Path, required=name == "verify")
        if name == "submit":
            p.add_argument("--head")
        if name == "integrate":
            p.add_argument("--apply", metavar="EXPECTED_TIP")
        if name == "split":
            p.add_argument("--parts", type=Path, required=True)
            p.add_argument(
                "--dry-run",
                action="store_true",
                help="比较工时与冲突，不领取或变更任何状态",
            )
            p.add_argument("--live", action="store_true", help="预演时核对本机来源")
        if name not in {"renew", "take", "verify", "integrate", "split"}:
            p.add_argument("--note", default="")
    return main


def new_folder(out):
    out.mkdir(parents=True, exist_ok=True)
    return Path(tempfile.mkdtemp(prefix="run-", dir=out.resolve()))


def output(a):
    if a.cmd in {"show", "validate", "status", "import"}:
        data = build_catalog(live=a.live, detail=a.cmd != "status")
        if a.cmd == "show":
            c = resolve(data, a.id)
            return book(c) if a.markdown else c
        if a.cmd in {"validate", "status"}:
            return {**summary(data), "billingEvidence": data["billingEvidence"]}
    else:
        data = build(live=a.live, seats=a.seats, count=a.samples)
    if a.cmd == "board" and a.stdout:
        from dashboard import render

        return render(data)
    folder = new_folder(a.out)
    result = {"folder": str(folder), **summary(data)}
    (folder / "plan.json").write_text(dump(data))
    export(folder, data, a.books or a.cmd == "report")
    if a.cmd != "import":
        (folder / "REPORT.md").write_text(report(data))
        result["minutes"] = {k: r["minutes"] for k, r in data["runs"].items()}
        if "forecast" in data:
            result["percentiles"] = data["forecast"]["percentiles"]
    if a.cmd in {"board", "report"}:
        from dashboard import render

        (folder / "index.html").write_text(render(data))
        result["board"] = str(folder / "index.html")
    return result


def main(a):
    cmd = a.cmd
    if cmd == "board" and a.serve:
        check(0 <= a.port <= 65535, "端口无效")
        args = [
            "node",
            str(Path(__file__).with_name("serve.mjs")),
            str(a.port),
            sys.executable,
            str(PAY.resolve()),
            "--seats",
            str(a.seats),
            "--samples",
            str(a.samples),
        ]
        if a.live:
            args.append("--live")
        subprocess.run(args, check=True, cwd=ROOT)
        return None
    if cmd in READ:
        return output(a)
    if cmd == "handoff":
        return handoff(build_catalog(live=True, detail=False))
    if cmd == "migrate":
        from migration import compare

        catalog = build_catalog(live=True, detail=False)
        result = compare(read(a.snapshot), catalog)
        folder = new_folder(a.out)
        export(folder, catalog)
        (folder / "migration.json").write_text(dump(result))
        return {"folder": str(folder), **result}
    if cmd == "inventory":
        from inventory import write_inventory

        rows, details, folder = write_inventory(
            ROOT, a.base, read(a.moves) if a.moves else None, new_folder(a.out)
        )
        return {
            "inventory": str(folder / "inventory.json"),
            "report": str(folder / "report.md"),
            "commit": details["meta"]["commit"],
            "newIssues": len(details["events"]),
            "conflicts": sum(bool(r.get("conflict")) for r in rows),
            "unreferenced": sum("referrers" not in r for r in rows),
            "newPinDifferences": sum(
                item["baselineMatched"] is not False
                for r in rows
                for item in r.get("pin_differences", [])
            ),
            "mismatchedPins": sum(r.get("pin_ok") is False for r in rows),
            "count": len(rows),
            "broken": sum(bool(r["broken"]) for r in rows),
        }
    if cmd == "init":
        return str(init_project(a.name, a.title, a.goal, a.branch))
    if cmd == "add":
        return add_task(a.project, read(a.file))
    if cmd in {"rehearse", "demo"}:
        from rehearse import check_isolation, rehearsal

        check_isolation()
        return demo() if cmd == "demo" else rehearsal()
    path = location(ROOT)
    if cmd == "history":
        return view(path)
    if cmd == "split" and a.dry_run:
        row = view(path)["tasks"].get(a.id)
        card = (
            row["card"]
            if row
            else resolve(build_catalog(live=a.live, detail=False), a.id)
        )
        return {
            "id": card["id"],
            "applied": False,
            "impact": assess(card, read(a.parts), TEAM["seats"]),
        }

    if not (cmd == "start" and not a.apply or cmd == "dispatch" and a.dry_run):
        check(
            common(ROOT).resolve()
            == Path(git(ROOT, "rev-parse", "--absolute-git-dir")).resolve(),
            "写操作由主检出中的 Codex 执行，子工作树只读取状态",
        )
    if cmd == "start":
        cards = (
            list(studies(build(live=True)))
            if a.prepare
            else authored_queue(ROOT, a.project)
        )
        for card in cards:
            card["transport"] = "t3"
        cutover = None
        if a.project and cards and cards[0]["branch"] == DESTINATION:
            cutover = view(path)["cutover"]
            if not cutover and not a.apply:
                return {
                    "applied": False,
                    "preview": [c["id"] for c in cards],
                    "requires": "joint-handoff",
                    "team": TEAM,
                }
            if not cutover:
                cutover = release(build_catalog(live=True, detail=False), a.joint_proof)
        ids = (
            register(path, ROOT, cards, cutover=cutover, replace_studies=a.prepare)
            if a.apply
            else [c["id"] for c in cards]
        )
        return {
            "applied": a.apply,
            "registered" if a.apply else "preview": ids,
            "team": TEAM,
        }
    if cmd == "dispatch":
        skipped = {}
        leases = batch(ROOT, path, a.limit, dry_run=a.dry_run, skipped=skipped)
        if skipped:
            print(dump({"skipped": skipped}), file=sys.stderr)
        return leases
    kwargs = dict(vars(a))
    del kwargs["cmd"]
    uid = kwargs.pop("id", None)
    if cmd == "integrate":
        kwargs["expected"] = kwargs.pop("apply")
    if cmd == "split":
        check(not kwargs.pop("live"), "--live 仅供预演查询原卡")
        kwargs.pop("dry_run")
        check(a.actor and a.token, "实际拆分需要 --actor 和 --token")
        kwargs["parts"] = read(a.parts)
    row = change(ROOT, path, cmd, uid, **kwargs)
    if cmd == "take":
        if row is None:
            return {"available": False}
        if not row.get("thread"):
            row["delegate"] = request(row)
    return row


if __name__ == "__main__":
    try:
        result = main(parser().parse_args())
        if result is not None:
            print(
                result if isinstance(result, str) else dump(result),
                end="\n" if isinstance(result, str) else "",
            )
    except (
        ValueError,
        OSError,
        KeyError,
        TypeError,
        sqlite3.Error,
        subprocess.CalledProcessError,
    ) as exc:
        sys.exit("编排未执行完成。" + str(exc))
