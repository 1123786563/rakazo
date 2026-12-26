"""在内存中破坏一项事实，要求校验器指出对应问题。"""
from copy import deepcopy
from pathlib import Path
import json
import plan

base=json.loads(plan.FILE.read_text())
rows=plan.validate(base)
expected=plan.render(base)
plan.compare(expected)
results=[]
def refuse(name,part,inject,check=plan.validate):
    data=deepcopy(base)
    inject(data)
    try:
        check(data)
    except ValueError as error:
        assert part in str(error),(name,str(error))
        results.append(name)
    else:
        raise AssertionError("漏检 "+name)

def first(d):
    return d["tasks"][0]

def shifted(d,kind):
    times=d["schedule"]["full"]["risk"]["items"]
    table=plan.values(d)
    k=first(d)["id"]
    a=table[k]
    if kind=="overlap":
        other=next(y for y in table if table[y]["owner"]==a["owner"] and table[y]["minutes"]==a["minutes"] and y!=k)
        times[other]=times[k]
    elif kind=="files":
        other=next(y for y in table if y!=k and times[y]["start"]==times[k]["start"])
        table[other]["writes"].append(a["writes"][0])
    elif kind=="early":
        after=next(y for y in table if table[y]["deps"])
        before=table[after]["deps"][0]
        # 让原本并发的两个不同人之间产生新的前置要求。
        peer=next(y for y in table if y!=after and times[y]["start"]==times[after]["start"])
        table[after]["deps"]=[before,peer]
    elif kind=="review":
        other=next(y for y in table if y!=k and times[y]["start"]==times[k]["start"])
        table[other]["review_slot"]=a["review_slot"]

def verify_calendar(d):
    plan.check_calendar(d,"full","risk",plan.values(d))

def modify_document(d):
    test=plan.render(d)
    name=next(k for k in test if k.name=="TASK-1001.md")
    test[name]=test[name].replace("invalid_step","unsafe_step")
    plan.compare(test)

def module(d):
    for t in d["tasks"]:
        if t["module"]=="K17":t["module"]="K01"

def remove_edge(d):
    row=next(t for t in d["tasks"] if t["fileDeps"])
    row["deps"].remove(row["fileDeps"][0])

def unprotected_write(d):
    items=d["tasks"]
    first_two=[t for t in items if not t["deps"]][:2]
    for t in first_two:t["writes"].append("packages/core/src/super-agent/shared.ts")

def rewrite_markdown(d):
    first(d)["steps"][1]+=" 更改为未经批准自动执行。"
    plan.compare(plan.render(d))

def hide_business_edges(d):
    # 保持图和所有日历不变，只将真正的行为依赖伪装成文件冲突。
    for row in d["tasks"]:
        if "TASK-1515" in row["logicalDeps"]:
            row["logicalDeps"].remove("TASK-1515")
            row["fileDeps"].append("TASK-1515")

refuse("重复编号","重复编号",lambda d:d["tasks"].append(deepcopy(first(d))))
refuse("不存在的依赖","依赖缺失",lambda d:first(d)["deps"].append("TASK-9999"))
refuse("循环依赖","循环依赖",lambda d:first(d)["deps"].append(first(d)["id"]))
refuse("超过一小时","超时",lambda d:first(d).update(minutes=61))
refuse("没有负责人","负责人",lambda d:first(d).pop("owner"))
refuse("转交其他开发者复核","复核开发者",lambda d:first(d).update(reviewer=next(w for w in plan.ALL if w!=first(d)["owner"])))
refuse("用开发者替代独立子 Agent","审核编号",lambda d:first(d).update(review_slot=first(d)["owner"]))
refuse("验收为空","验收缺失",lambda d:first(d).update(acceptance=[]))
refuse("命令缺失","命令缺失",lambda d:first(d).pop("verify"))
refuse("同人重叠","人员重叠",lambda d:shifted(d,"overlap"),verify_calendar)
refuse("同一审核编号重叠","人员重叠",lambda d:shifted(d,"review"),verify_calendar)
refuse("同时写同一文件","文件重叠",lambda d:shifted(d,"files"),verify_calendar)
refuse("同文件缺先后约束","无序文件冲突",unprotected_write)
refuse("前置未结束","前置未完成",lambda d:shifted(d,"early"),verify_calendar)
refuse("模块漏排","模块覆盖",module)
refuse("产品要求无验收","需求无验收",lambda d:d["requirements"][0].update(checks=[]))
refuse("里程碑无场景","里程碑场景",lambda d:d["milestones"][0].update(journey=""))
refuse("里程碑命令失效","里程碑命令未登记",lambda d:d["milestones"][0].update(probe="absent_function"))
refuse("源符号消失","符号或行号变化",lambda d:first(d)["source"].update(symbol="missing_99"))
refuse("写集越界","文件越界",lambda d:first(d)["writes"].append("../sibling"))
refuse("工时组成不符","工时拆分",lambda d:first(d)["parts"].__setitem__(2,90))
refuse("落掉文件依赖","依赖来源",remove_edge)
refuse("漏排人员日程","遗漏排期",lambda d:d["schedule"]["increment"]["normal"]["items"].pop(first(d)["id"]))
refuse("正文相同长度但结果不同","Markdown 漂移",lambda d:None,modify_document)
refuse("JSON 实施细节漂移","Markdown 漂移",lambda d:None,rewrite_markdown)
refuse("里程碑日期漂移","日历或汇总漂移",lambda d:d["schedule"]["full"]["normal"].update(release="2000-01-01"))
refuse("后续边缺失","后续任务漂移",lambda d:first(d).update(next=[]))
refuse("场景缺预期","样例不完整",lambda d:first(d)["sample"].pop("then"))
refuse("样例冒充生产签收","合成样例越权",lambda d:first(d)["sample"].update(then={"productionSigned":True}))
refuse("上游输入无法解析","上游样例格式",lambda d:next(t for t in d["tasks"] if t["scope"]=="upstream").update(input="broken"))
refuse("文件顺序冒充验收依赖","实施未接验收",hide_business_edges)
refuse("需求挂错验收场景","需求验收漏项",lambda d:d["requirements"][0]["implementation"].append("TASK-1515"))
refuse("交付终点少验一条链","最终验收漏项",lambda d:d["milestones"][-1].update(checks=["TASK-1530"]))
refuse("装配缺少文件写权","装配写集",lambda d:d["mounts"][0].update(path="packages/db/src/index.ts"))
refuse("装配漏掉对应检查","装配验收",lambda d:d["mounts"][-1].update(check="TASK-1032"))
plan.validate(base)
plan.compare(expected)
print(json.dumps({"baseline":"PASS","rejected":len(results),"cases":results,"restored":"PASS"},ensure_ascii=False,indent=2))
