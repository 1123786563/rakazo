"""Build an immutable, local planning bundle; no production ledger writes."""

import os
import subprocess
import tempfile
from collections import Counter

from catalog import build_catalog
from forecast import replay
from gates import first_wave
from milestones import capacity, checkpoints, scenarios
from readiness import handoff
from schedule import jobs, packets, priorities, simulate
from sources import ROOT, check, git


def rehearsal(heads):
    result = {}
    objects = git("rev-parse", "--path-format=absolute", "--git-path", "objects")
    with tempfile.TemporaryDirectory() as tmp:
        env = dict(
            os.environ,
            GIT_OBJECT_DIRECTORY=tmp,
            GIT_ALTERNATE_OBJECT_DIRECTORIES=objects,
        )
        for order in [
            ("ao", "pay"),
            ("pay", "ao"),
            ("ao", "pay", "main"),
            ("pay", "ao", "main"),
            ("main", "pay", "ao"),
            ("main", "ao", "pay"),
        ]:
            base = heads[order[0]]
            for target in order[1:]:
                p = subprocess.run(
                    [
                        "git",
                        "merge-tree",
                        "--write-tree",
                        "--name-only",
                        base,
                        heads[target],
                    ],
                    check=False,
                    env=env,
                    cwd=ROOT,
                    text=True,
                    stdout=subprocess.PIPE,
                )
                check(p.returncode in (0, 1), "合并预演失败")
                tree, *conflicts = p.stdout.split("\n\n")[0].strip().splitlines()
                result["+".join(order)] = {
                    "tree": tree,
                    "conflicts": conflicts,
                    "stage": target,
                }
                if p.returncode or target == order[-1]:
                    break
                base = subprocess.check_output(
                    [
                        "git",
                        "commit-tree",
                        tree,
                        "-p",
                        base,
                        "-p",
                        heads[target],
                        "-m",
                        "isolated rehearsal",
                    ],
                    env=env,
                    cwd=ROOT,
                    text=True,
                ).strip()
    return result


def build(live=True, seats=20, count=0, root=ROOT, detail=True):
    data = build_catalog(root, live, detail)
    cards = data["cards"]
    work = jobs(cards)
    tail, _ = priorities(work)
    packs = first_wave(packets(cards, data["heads"], tail)) if live else []
    runs = {}
    cases = [
        ("pool", {}),
        ("dynamic", {"dynamic": True}),
        ("advance", {"advance": True, "dynamic": True}),
        ("reviewed", {"advance": True, "dynamic": True, "review_prep": True}),
        ("active", {"m3": False}),
        ("half", {"speed": 0.5}),
        ("fast", {"speed": 0.3}),
    ]
    for name, options in cases:
        runs[name] = simulate(jobs(cards, **options), seats)
    runs["fixed"] = simulate(work, 20, fixed=True)
    runs["five"] = simulate(work, 5)
    runs["ten"] = simulate(work, 10)
    runs.update(scenarios(cards, seats))
    data["checkpoints"] = checkpoints(cards, runs["reviewed"])
    data["target"] = capacity(cards, runs["reviewed"])
    if count:
        check(live, "历史抽样需要 --live")
        data["forecast"] = replay(cards, seats, count)
    records = list(cards.values())
    overlaps = {}
    for c in records:
        if not c["done"]:
            for path in c["paths"]:
                overlaps.setdefault(path, []).append(c["id"])
    overlaps = {
        p: ids
        for p, ids in overlaps.items()
        if any(i.startswith("pay/") for i in ids)
        and any(i.startswith("candidate/") for i in ids)
    }
    return {
        **data,
        "seats": seats,
        "overlaps": overlaps,
        "packets": packs,
        "runs": runs,
        "merges": rehearsal(data["heads"]) if live else {},
        "transition": handoff(data, root) if live else None,
        "gates": {
            "pay": "核对所有未结卡、E40、E48 及 M3 开放决策",
            "ao": "复核原生交接差异、CI 和真实试点凭据，未登记候选不得领写",
            "unified": "两线签收后重新预演，联合验收通过并固定提交后才准后续开发",
        },
    }


def report(data):
    cards = data["cards"]
    lines = [
        "# Codex 编排快照",
        "",
        f"本轮按 {data['seats']} 个 Claude 名额模拟，含复核与测试，Codex 另计。任务清单不能替代正式签收。",
        "本机记录与 Git 基线已加载。"
        if data["mode"] == "live"
        else "仓库快照未加载本机台账。进度未知，工时仅用于全量规划。",
        "",
    ]
    for k, head in data["heads"].items():
        lines.append(f"- {k} `{head}`")
    lines.extend(["", "## 来源状态", ""])
    for lane in data["projects"]:
        counts = Counter(c["status"] for k, c in cards.items() if c["project"] == lane)
        lines.append(
            f"- {lane} 共 {counts.total()} 张。"
            + "，".join(f"{s} {n}" for s, n in counts.items())
        )
    lines.extend(["", "## 放行条件与受影响卡数", "", "各项含后继，不能相加。"])
    for gate, count in data["impact"].items():
        lines.append(f"- {gate} 覆盖 {count} 张")
    for lane, rule in data["gates"].items():
        lines.append(f"- {lane} 需{rule}")
    lines.extend(["", "## 计费派工限制", ""])
    for k, c in cards.items():
        if c.get("dispatchHold"):
            lines.append(f"- {k} 暂停派发。{c['dispatchHold']}")
    chain = sorted(
        (c["migration"], k)
        for k, c in cards.items()
        if c.get("migration") and not c["done"]
    )
    lines.append("- 待迁移顺序 " + " → ".join(k for _, k in chain))
    lines.append(
        "- 已复核提前稿只计 15 分钟交接复验和 3 分钟归集。暂停派发卡仅在假设解除限制后的情景中计时。"
    )
    occupied = {
        c["owner"] for c in cards.values() if c["status"] == "RUNNING" and "owner" in c
    }
    frontier = [
        p["parent"]
        for p in data["packets"]
        if p["parent"].startswith("pay/")
        and p["card"]["status"] == "PENDING"
        and not p["waiting"]
        and not p["shared"]
        and p["card"]["owner"] not in occupied
    ]
    lines.append(
        "- 当前按前置、已占用组和路径初筛的计费开发候选 "
        + ("、".join(dict.fromkeys(frontier)) or "无")
        + "。正式领取仍需原生预检。"
    )
    if data["handoff"]:
        audit = data["handoff"]
        lines.append(
            f"- 原生交接原表 {audit['historical']}。核对 {audit['registrations']} 份增量登记后为 {audit['status']}，已签收 {audit['accepted']}，待 CI {audit['pendingCI']}。"
        )
    changed = [
        c["draft"] + "→" + k[3:]
        for k, c in cards.items()
        if k.startswith("ao/") and k[3:] != c["draft"]
    ]
    lines.extend(
        [
            "",
            "演练编号转正式编号 " + "、".join(changed),
            "",
            "## 收尾排程模拟",
            "",
            "| 情景 | 墙钟小时 | 依赖链下限（小时） | 平均忙碌席位 | 空闲率 | 复核峰值积压 | 数据库满载时排队人分 |",
            "|---|---:|---:|---:|---:|---:|---:|",
        ]
    )
    for k, r in data["runs"].items():
        lines.append(
            f"| {k} | {r['minutes'] / 60:.1f} | {r['criticalMinutes'] / 60:.1f} | {r['seats'] * r['utilization']:.1f} | {1 - r['utilization']:.1%} | {r['reviewBacklog']} | {r['dbWaitMinutes']} |"
        )
    lines.extend(
        [
            "",
            "pool 保留计费责任组，dynamic 尝试解除组别限制，fixed 为两线各十席，five 和 ten 比较总席位。active 保留 M3 关闭。half 和 fast 按原开发工时的 50% 和 30%。",
            "fifo 按就绪先后分配，review4 最多同时四席独立审核，db2 与 db4 按数据库测试所在的整个开发或审核时段占用二或四个测试位置。folder 将同目录文件合并加锁。以上均以动态池为对照。数据库满载等待含同时等待席位的时间。没有设置容量上限时按 0 计。",
            "advance 在动态池假设有未结前置且允许提前准备的 M1 非迁移开发卡可将各 15 分钟的契约和反例准备提前，保持总工时、写入和审核前置不变。",
            "reviewed 保留 advance 的全部任务，另为每个提前准备的子项安排 15 分钟独立审核，和开发共用席位。正式交接优先看这一情景。",
            "工序改变时就绪队列也会改变，合计工时增加并不保证墙钟时间增加。每卡审核 15 分钟，分支集成 3 分钟，待 CI 核证 15 分钟，实施补卡缺估时按 110 分钟。未计外部等待、额外返工、跨线合并及联合验收。统一分支后续任务在两线收尾后排入。",
            "",
            "全量关键链",
            "",
            " → ".join(data["runs"]["pool"]["critical"]),
            "",
            "## 隔离合并预演",
            "",
        ]
    )
    if not data["merges"]:
        lines.append("未使用本机分支，未做合并预演。")
    complete = {k: r for k, r in data["merges"].items() if k.count("+") == 2}
    if complete:
        clean = all(not r["conflicts"] for r in complete.values())
        same = len({r["tree"] for r in complete.values()}) == 1
        if clean and same:
            lines.append(
                "纳入三条基线的全部顺序得到相同文件树。两线试合只用于定位冲突，不能证明主分支已纳入。优先在持续委托基线上接入计费，再核对主分支。"
            )
        else:
            lines.append(
                "三条基线的合并顺序有冲突或结果不一致，停止正式归集，先核对各次结果。"
            )
    stage = data["transition"]
    if stage:
        branch = stage["tip"] or "尚未创建"
        state = (
            "已登记同版回执"
            if data["runtime"]["cutover"]
            else "可以开始同版联合验收"
            if stage["readyForJointTests"]
            else "仍需收尾和归集"
        )
        lines.append(f"目标分支 `{stage['target']}`，{branch}。{state}。")
    for name, r in data["merges"].items():
        lines.append(
            f"- {name} 在 {r['stage']} 步有 {len(r['conflicts'])} 条冲突路径，结果树 `{r['tree'][:12]}`。"
        )
    lines.extend(
        [
            "",
            "## 第一轮只读工作包",
            "",
            "按角色分配，禁止修改分支或台账。全量包及依赖见 plan.json。",
            "",
        ]
    )
    if not data["packets"]:
        lines.append("未派发只读包。需要最新原生台账和分支。")
    for i, p in enumerate(data["packets"][: data["seats"]], 1):
        lines.append(f"{i}. `{p['id']}` {p['card']['title']}。{p['goal']}")
    lines.extend(
        [
            "",
            "## 两条线共同涉及的候选路径",
            "",
            "含回归路径。需核准写权，按集成顺序复验。",
            "",
        ]
    )
    for path, keys in sorted(data["overlaps"].items()):
        lines.append(f"- `{path}` {' '.join(keys)}")
    if data.get("forecast"):
        f = data["forecast"]
        lines.extend(
            [
                "",
                "## 计费历史重采样 · 动态分配",
                "",
                f"按 {len(f['sample'])} 张已验证计费卡的在办、复核、合并后验证时段组合抽样。{f['count']} 次模拟中有 {f['within48']} 次收尾不超过 48 小时。",
                "，".join(
                    f"{k.upper()} 为 {v / 60:.1f} 小时"
                    for k, v in f["percentiles"].items()
                )
                + "。",
                "只替换计费开发卡。其他项目沿用文档估时。样本含返工和在办停顿，不计待交接时段，不代表正式交付概率。",
            ]
        )
    limit = data["target"]
    tested = data["runs"]["reviewed"]

    def labels(values):
        return "、".join(f"{k} {v} 张" for k, v in sorted(values.items())) or "无"

    lines.extend(
        [
            "",
            "## 48 小时容量",
            "",
            f"在提前准备并单独复核情景下，新增 {limit['extraReviews']} 次准备项复核。共需 {tested['load'] / 60:.1f} 席时，{tested['seats']} 席满载可提供 {limit['seatMinutes'] / 60:.1f} 席时。",
            f"即使不等文件和空闲席位，最长依赖链仍需 {tested['criticalMinutes'] / 60:.1f} 小时。按项目分布为{labels(limit['criticalByProject'])}。",
            f"第 48 小时预计有 {limit['tasks'] - limit['late']} / {limit['tasks']} 张完成模拟工序。剩余按项目为{labels(limit['remainingByProject'])}，按阶段为{labels(limit['remainingByPhase'])}。",
            "按上述估时，容量与依赖链至少一项超过目标。即使把空闲时间降至零也无法按时做完。"
            if limit["lowerBoundMinutes"] > 2880
            else "下限未超过目标，仍要核实资源约束、外部条件与最终验收。",
            "",
            "提前准备并独立复核的关键链",
            "",
            " → ".join(tested["critical"]),
        ]
    )
    lines.extend(
        [
            "",
            "## 48 小时检查点",
            "",
            "按提前准备并独立复核情景模拟。新增收尾数只计模拟中完成全部工序的卡，不包含已验证存量。外部前置、返工或试点尚未结束时，应以下一轮实时证据重算。",
            "",
            "| 时刻 | 新增收尾 | 在办席位 | 复核排队 | 尚需小时 | 本段收尾卡所属模块举例 |",
            "|---|---:|---:|---:|---:|---|",
        ]
    )
    for r in data["checkpoints"]:
        lines.append(
            f"| +{r['hour']}h | {r['closed']} | {r['busy']} | {r['reviews']} | {r['remaining'] / 60:.1f} | {'、'.join(r['modules']) or '—'} |"
        )
    lines.extend(
        [
            "",
            "若预期已收尾而无同版回执，先排查复核积压及数据库容量，再拆分独立反例或复用提前稿。第 42 小时起优先回归，46 小时仍无外部证据的项目应单列，保留未完范围。",
        ]
    )
    return "\n".join(lines) + "\n"
