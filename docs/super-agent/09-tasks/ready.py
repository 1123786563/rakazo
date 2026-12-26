"""按已签收的上游集合生成只读开工视图，不操作原团队台账。"""
import argparse
from collections import Counter, defaultdict
from graphlib import TopologicalSorter
import json

import plan


def select(data, accepted):
    source = data["upstream"]
    rows = plan.values(data)
    confirmed = set(accepted)
    plan.need(len(confirmed) == len(accepted), "重复上游")
    plan.need(confirmed <= source.keys(), "上游编号不存在")
    for code in confirmed:
        plan.need(set(source[code]["dependencyCodes"]) <= confirmed, "上游未闭合 " + code)
    reserved = defaultdict(set)
    for row in rows.values():
        if row["scope"] == "upstream" and row["upstream"] not in confirmed:
            for file in row["writes"]:
                reserved[file].add(row["upstream"])
    blocked, independent = {}, []
    graph = {key: row["deps"] for key, row in rows.items()}
    for key in TopologicalSorter(graph).static_order():
        row = rows[key]
        if row["scope"] == "upstream":
            blocked[key] = {row["upstream"]} - confirmed
            continue
        needs = set()
        for f in row["writes"]:
            needs.update(reserved[f])
        for pred in row["deps"]:
            needs.update(blocked[pred])
        blocked[key] = needs
        if not needs:
            independent.append(key)
    periods = data["schedule"]["increment"]["normal"]["items"]
    independent.sort(key=lambda k: (periods[k]["start"], rows[k]["owner"]))
    available = set(independent)
    for key in independent:
        t = rows[key]
        for f in t["writes"]:
            plan.need(not reserved[f], "写集仍占用 " + key)
        for d in t["deps"]:
            if rows[d]["scope"] == "upstream":
                plan.need(rows[d]["upstream"] in confirmed, "上游未签收 " + key)
            else:
                plan.need(d in available and periods[d]["done"] <= periods[key]["start"],
                          "缺少增量前置 " + key)
    pending = {k: sorted(v) for k,v in blocked.items() if v and rows[k]["scope"] == "increment"}
    plan.need(set(pending) | available == set(periods), "开工集合不完整")
    return dict(confirmed=sorted(confirmed), independent=independent, pending=pending,
                initial=[k for k in independent if not set(rows[k]["deps"]) & available])


def render(data, result):
    rows = plan.values(data)
    items = data["schedule"]["increment"]["normal"]["items"]
    ready = result["independent"]
    start = min(items[k]["start"] for k in ready)
    first = [k for k in ready if items[k]["start"] == start]
    mark = lambda k: f"[{k}](../09-tasks/{rows[k]['owner']}/{k}.md)"
    out = ["# 上游尚未交接时怎样开工", "",
           f"假设未抵扣任何上游交付，原团队保留全部 {len(data['upstream'])} 组写权。"
           f"排除条件卡、直接或间接依赖上游的增量卡、与未移交文件有写冲突的卡及其后继。"
           f"剩下 **{len(ready)} 张**可在本组内部按序推进。"
           f"其中 {len(result['initial'])} 张没有待做的前置，第一时段可同时开始 {len(first)} 张。"
           f"其余 {len(result['pending'])} 张增量卡等待交接。所有结果按[计划数据](../09-tasks/tasks.json)计算。", "",
           "保留[增量日历](daily-increment-normal.md)原有的作者、派审责任和时点，跳过不可执行的时段。"
           "本表是技术依赖下的保守起步安排，无新的交付日期。"
           "空档用于试做、测试、复核、修复或从同一文件独占规则下重新排程。"
           "产品政策、模型、测试账号、设备与值班资源仍须按对应卡确认。未获准的外部动作保持关闭。", "",
           "## 第一时段和各线余量", "",
]
    counts = Counter(rows[k]["owner"] for k in ready)
    batch = []
    for k in first:
        t = rows[k]
        batch.append([t["owner"],mark(k),t["title"],t["reviewer"],counts[t["owner"]]])
    out.append(plan.table(["开发者","开始卡","交付物","复核开发者","该线独立卡数"],batch).rstrip())
    out.extend(["", "## 交接后重新计算", "",
                "从仓库根目录执行下列命令。首条只读检查这份表。第二条输出每张增量卡的阻塞来源。"
                "第三条将 A01 假设为已合入且复核通过，演示局部交接。"
                "正式采用时只输入核对过提交、测试和交接证据的上游短码。脚本不会替代审核，也不把待复核视为已完成。"
                "缺少上游的前置、重复或未知的编号均拒绝。", "",
                "```sh", "p=docs/super-agent/09-tasks",
                "python3 -B \"$p/ready.py\" --check",
                "python3 -B \"$p/ready.py\"",
                "python3 -B \"$p/ready.py\" --accepted A01",
                "```", "", "## 在冻结日历中的全部独立工作", "",
                "时间为上海当地。提交后本人新开空白上下文子 Agent。每段末 15 分钟为独立审核预算，不占其他开发者工时。同一卡的验证命令和反例见编号链接。", "",
])
    batch = []
    for k in ready:
        item,t = items[k], rows[k]
        deps = "、".join(mark(d) for d in t["deps"]) or "无"
        batch.append([item["start"][:10],t["owner"],item["start"][11:16]+"–"+item["end"][11:16],
                      mark(k),deps,t["title"],t["reviewer"]])
    out.append(plan.table(["日期","开发者","时间段","卡号","本组前置","交付物","复核开发者"],batch).rstrip())
    return "\n".join(out)+"\n"


def check(data, result):
    all_codes = list(data["upstream"])
    all_ready = select(data, all_codes)
    plan.need(not all_ready["pending"], "签收全部上游后仍有阻塞")
    plan.need(set(all_ready["independent"]) == set(data["schedule"]["increment"]["normal"]["items"]),
              "全签收日历偏差")
    first = set(result["initial"])
    rows = plan.values(data)
    plan.need({rows[k]["owner"] for k in first} == set(plan.ALL), "首批缺人")
    plan.need(set(result["independent"]) <= set(select(data, ["A01"])["independent"]),
              "交接后任务减少")
    for bad in [["unknown"], ["A01","A01"], ["X0178"]]:
        try:
            select(data,bad)
        except ValueError:
            continue
        raise ValueError("交接反例未拒绝")
    return dict(independent=len(result["independent"]), initial=len(first),
                pending=len(result["pending"]), owners=len(plan.ALL), negative=3)


if __name__ == "__main__":
    cli = argparse.ArgumentParser()
    cli.add_argument("--accepted", nargs="+", default=[])
    flags = cli.add_mutually_exclusive_group()
    flags.add_argument("--check", action="store_true")
    flags.add_argument("--write", action="store_true")
    opt = cli.parse_args()
    data = json.loads(plan.FILE.read_text())
    result = select(data, opt.accepted)
    if opt.check or opt.write:
        plan.need(not opt.accepted, "固定视图不接受临时签收")
        report = check(data, result)
        target = plan.BASE / "10-plan/ready.md"
        content = render(data, result)
        if opt.write:
            target.write_text(content)
        plan.need(target.read_text()==content, "独立开工视图有漂移")
        print(json.dumps(report))
    else:
        print(json.dumps(result, ensure_ascii=False, indent=2))
