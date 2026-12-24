"""从唯一任务源生成中文交接文件，验证内容、先后次序、资源和覆盖。"""
from __future__ import annotations
import argparse
import collections
from datetime import date,datetime,timedelta
import graphlib
import json
from pathlib import Path
import re

DIR=Path(__file__).resolve().parent
BASE=DIR.parent
ROOT=BASE.parent.parent
FILE=DIR/"tasks.json"
ALL="ABCDEFGHIJ"
FULL="full"
INC="increment"
DATA={"full":"全量条件情形","increment":"上游已就绪情形"}
LABELS={"normal":"六时段","risk":"五时段"}
CATALOGUE=[f"K{v:02}" for v in range(1,21)]
HEADINGS="基本信息 任务目标 背景 开始前阅读 允许修改的文件 禁止修改的范围 输入契约 输出契约 实施步骤 异常情况 测试要求 本地验证命令 预期验证结果 验收标准 提交要求 阻塞处理".split()
def need(ok,message):
    if not ok:
        raise ValueError(message)

def json_text(value):
    return json.dumps(value,ensure_ascii=False,indent=2)+"\n"

def values(data):
    return {t["id"]:t for t in data["tasks"]}

def calendars(settings,length):
    cursor=date.fromisoformat(settings["start"])
    saved=[]
    while len(saved)<length:
        if cursor.weekday()<5 and cursor.isoformat() not in settings["closed"]:
            saved.append(cursor)
        cursor+=timedelta(days=1)
    return saved

def periods(data,scenario,kind):
    config=data["calendar"]
    n=len(config["slots"])-(kind=="risk")
    opt=data["allocation"][scenario]
    slots=opt["slots"]
    count=max(slots.values())//n+1
    reserve=config["riskPilotDays" if kind=="risk" else "pilotDays"]
    days=calendars(config,count+reserve)
    rows=values(data)
    result={}
    for key in sorted(slots,key=lambda i:(slots[i],rows[i]["owner"])):
        pos=slots[key]
        day=days[pos//n]
        start=datetime.fromisoformat(day.isoformat()+"T"+config["slots"][pos%n])
        review=start+timedelta(minutes=45)
        row=rows[key]
        stamp=lambda dt:dt.isoformat(timespec="minutes")+"+08:00"
        result[key]={"start":stamp(start),"end":stamp(start+timedelta(minutes=row["minutes"])),
                     "review":stamp(review),"done":stamp(review+timedelta(minutes=config["reviewMinutes"]))}
    gates={}
    for gate in data["milestones"]:
        ids=[k for k in result if rows[k]["milestone"]<=gate["id"]]
        gates[gate["id"]]=max(result[k]["done"] for k in ids)
    return dict(days=count,release=days[-1].isoformat(),pilot=[x.isoformat() for x in days[count:]],
                slotsPerDay=n,completion=gates,items=result)

def path_data(data,scenario,resource):
    rows=values(data)
    slots=data["allocation"][scenario]["slots"]
    predecessors={}
    prior={}
    finish={}
    links={}
    for k in sorted(slots,key=lambda i:(slots[i],i)):
        row=rows[k]
        p={d:("文件" if d in row["fileDeps"] else "前置") for d in row["deps"] if d in slots}
        if resource:
            for attr in ("owner","reviewer"):
                identifier=(attr,row[attr])
                if identifier in prior:
                    p.setdefault(prior[identifier],"负责人" if attr=="owner" else "复核人")
                prior[identifier]=k
        predecessors[k]=p
        before=max(p,key=lambda d:finish[d],default=None)
        links[k]=(before,p.get(before,"开始"))
        finish[k]=1+(finish[before] if before else 0)
    end=max(finish,key=finish.get)
    chain=[]
    while end:
        chain.append([end,links[end][1]])
        end=links[end][0]
    return list(reversed(chain))

def enrich(data):
    rows=values(data)
    children=collections.defaultdict(list)
    for t in rows.values():
        for d in t["deps"]:
            children[d].append(t["id"])
    slots=data["allocation"][FULL]["slots"]
    peers=collections.defaultdict(list)
    for k,pos in slots.items():
        peers[pos].append(k)
    for k,t in rows.items():
        t["next"]=sorted(children[k])
        t["parallel"]=sorted(i for i in peers[slots[k]] if i!=k)
    data["schedule"]={s:{p:periods(data,s,p) for p in LABELS} for s in DATA}
    data["critical"]={s:{"precedence":path_data(data,s,False),"resources":path_data(data,s,True)} for s in DATA}
    return data

def validate_rows(data):
    items=data["tasks"]
    rows=values(data)
    ids=list(rows)
    need(len(ids)==len(items),"重复编号")
    need(len({t["code"] for t in items})==len(items),"重复短码")
    need(set(data["owners"])==set(ALL),"团队不完整")
    need(set(data["modules"])==set(CATALOGUE),"模块目录")
    need(set(t["module"] for t in items if t["scope"]==INC and t["phase"]!="验收")==set(CATALOGUE),"模块覆盖")
    need({t["owner"] for t in items if t["scope"]==INC}==set(ALL),"开发线覆盖")
    ms={m["id"] for m in data["milestones"]}
    need(ms=={f"M{i}" for i in range(8)} and len(data["milestones"])==8,"里程碑目录")
    for t in items:
        k=t["id"]
        need(re.fullmatch(r"TASK-\d{4}",k),"编号格式 "+k)
        need(t.get("owner") in data["owners"] and t.get("reviewer") in data["owners"] and t["owner"]!=t["reviewer"],"负责人或复核 "+k)
        need(type(t["minutes"]) is int and 0<t["minutes"]<=60,"超时 "+k)
        need(len(t["parts"])==5 and all(v>0 for v in t["parts"]) and t["minutes"]==sum(t["parts"]),"工时拆分 "+k)
        need(t.get("acceptance") and len(t["acceptance"])>=2 and all(a.strip() for a in t["acceptance"]),"验收缺失 "+k)
        need(t.get("verify") and t["verify"][0]=="node docs/super-agent/09-tasks/run-card.mjs "+k,"命令缺失 "+k)
        need(not set(t["deps"])-rows.keys(),"依赖缺失 "+k)
        need(t["milestone"] in ms and t["module"] in CATALOGUE,"范围 "+k)
        need(t["scope"] in (INC,"upstream") and t["phase"] and t["priority"],"状态 "+k)
        need(all(str(t.get(a,"")).strip() for a in ("title","reason","contract","input","example","positive","negative","exception","output","commit")),"字段缺失 "+k)
        need(t["positive"]!=t["negative"] and len(t.get("steps",[]))>=3 and all(s.strip() for s in t["steps"]),"步骤与对照 "+k)
        need(t["test"] in t["writes"] and len(t["writes"])==len(set(t["writes"])),"交付范围 "+k)
        for path in t["writes"]:
            need(not Path(path).is_absolute() and ".." not in Path(path).parts and "*" not in path and path.startswith(("apps/","packages/","infra/","pnpm-lock.yaml")),"文件越界 "+k)
            need(any((ROOT/a).is_dir() and a.as_posix()!="." for a in Path(path).parents) or path=="pnpm-lock.yaml","不存在的根目录 "+k)
        if t["commandKind"] in ("vitest","postgres"):
            need(t["test"].endswith((".test.ts",".test.tsx")),"无可运行测试 "+k)
            need((".postgres.test." in t["test"])==(t["commandKind"]=="postgres"),"数据库开关 "+k)
    try:
        order=list(graphlib.TopologicalSorter({k:t["deps"] for k,t in rows.items()}).static_order())
    except graphlib.CycleError as err:
        raise ValueError("循环依赖 "+str(err.args[-1])) from err
    ancestors={}
    writers=collections.defaultdict(list)
    for k in order:
        t=rows[k]
        need(set(t["logicalDeps"]+t["fileDeps"])==set(t["deps"]),"依赖来源 "+k)
        need(len(t["deps"])==len(set(t["deps"])),"重复依赖 "+k)
        need(all(rows[d]["milestone"]<=t["milestone"] for d in t["logicalDeps"]),"跨期前置 "+k)
        a=set(t["deps"])
        for d in t["deps"]:
            a.update(ancestors[d])
        ancestors[k]=a
        for name in t["writes"]:
            need(not writers[name] or writers[name][-1] in a,"无序文件冲突 "+k+" "+name)
            writers[name].append(k)
    stories=data["requirements"]
    need({r["id"] for r in stories}=={f"R{i:02}" for i in range(1,44)} and len(stories)==43,"产品目录")
    for r in stories:
        need(r["checks"] and all(key in rows and rows[key]["phase"]=="验收" for key in r["checks"]),"需求无验收 "+r["id"])
        need(r["implementation"] and all(key in rows for key in r["implementation"]) and r["scenario"] and r["expected"],"需求无实施 "+r["id"])
        need(r["target"] in ms and r["gate"]==max(rows[key]["milestone"] for key in r["checks"]),"需求阶段 "+r["id"])
    for m in data["milestones"]:
        need(m.get("journey") and m.get("probe") and m.get("checks") and m.get("command")=="node docs/super-agent/11-acceptance/run.mjs "+m["id"],"里程碑场景 "+m["id"])
        need(all(c in rows and rows[c]["milestone"]<=m["id"] for c in m["checks"]),"里程碑依赖 "+m["id"])
        need(any(t["milestone"]==m["id"] and t["scope"]==INC and t["phase"]=="验收" for t in items),"里程碑缺验收卡 "+m["id"])
    need(len(data["legacy"])==len({l["id"] for l in data["legacy"]})==158,"旧任务映射")
    need(all(l["cards"] and set(l["cards"])<=rows.keys() for l in data["legacy"]),"旧任务指向不存在")
    need(len(data["upstream"])==175,"上游目录")
    mapped=[]
    for code,a in data["upstream"].items():
        need((ROOT/a["path"]).is_file() and len(a["cards"])>=3 and all(c in rows and rows[c].get("upstream")==code for c in a["cards"]),"上游映射 "+code)
        for pred in a["dependencyCodes"]:
            need(data["upstream"][pred]["cards"][-1] in ancestors[a["cards"][0]],"上游依赖 "+code)
        mapped.extend(a["cards"])
    need(sorted(mapped)==sorted(t["id"] for t in items if t["scope"]=="upstream"),"上游重派")
    return rows
