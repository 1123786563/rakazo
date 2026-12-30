"""从 backlog.json 唯一来源派生任务、表格和日历视图。"""
from __future__ import annotations
from collections import defaultdict,Counter
from graphlib import TopologicalSorter
from pathlib import Path
import argparse,csv,io,json,os,re,subprocess,tempfile
from planning import BASE,HERE,ROOT,NAMES,TL,PHASE,daymap,kind,ids,compact,digest,hours,times,load,trace
from solve import graph,closure,write_order

upstream_paths={k:v['path'] for k,v in load()['imports'].items()}

def mdjoin(lines):return '\n'.join(lines).strip()+'\n'
def csvfile(header,rows):
    out=io.StringIO()
    writer=csv.writer(out,lineterminator='\n')
    writer.writerow(header)
    for record in rows:
        cells=[compact(value)if type(value) in (bool,dict,list) or value is None else value for value in record]
        for n,v in enumerate(cells):
            if type(v)==str and v[:1] in ['=','+','-','@']:cells[n]="'"+v
        writer.writerow(cells)
    return '\ufeff'+out.getvalue()
def mdt(head,rows):
    def line(items):
        return '| '+' | '.join(str(i).replace('|',r'\|').replace('\n','<br>') for i in items)+' |'
    return mdjoin([line(head),line(['---']*len(head)),*[line(r)for r in rows]])
def fence(code,lang=''):
    return '\n'+'`'*3+lang+'\n'+code.strip()+'\n'+'`'*3+'\n'
def jl(x):return fence(json.dumps(x,ensure_ascii=False,indent=2),'json')
def row_hash(t):return digest(json.dumps(t,sort_keys=True,ensure_ascii=False,separators=(',',':')).encode())
def ref(t,root='../09-tasks/'):
    if t['upstream']:
        # Reference original books directly. Never regenerate a second work order.
        folder = BASE/'09-tasks'/t['owner'] if root=='../' else HERE/'daily' if root.startswith('../../') else HERE
        label=('' if t['id']==t['upstream'] else t['id']+' · ')+'AO/'+t['upstream']
        return f"[{label}]({os.path.relpath(ROOT/upstream_paths[t['upstream']],folder)})"
    return f"[{t['id']}]({root}{t['owner']}/{t['id']}.md)"
def bullets(items):return '\n'.join('- '+p for p in items)
def scope(t):return '只读映射' if t['scope']=='upstream' else '增量'
def refs(items,table,root='../09-tasks/'):
    return '、'.join(ref(table[i],root)for i in items) or '无'
def title(p,b):return NAMES[p['scope']]+' / '+b['calendar']['cases'][p['case']]['label']
def read(item,folder):
    token,*rest=item.split(' ',1)
    path,mark,anchor=token.partition('#')
    url=os.path.relpath(ROOT/path,folder).replace('(','%28').replace(')','%29')+(mark+anchor if mark else '')
    return '['+token+']('+url+')'+(' 的 `'+rest[0].strip()+'`' if rest and rest[0].strip()else '')
def render_card(t,b,table):
    k=t['id'];here=BASE/'09-tasks'/t['owner']
    def neighbors(keys):return refs(keys,table,'../')
    detail=t['time_breakdown'];state=t['preconditions']or '按已冻结的端口和本卡样本开发，依赖未就绪可先在夹具中验证。'
    codes=('、'.join(t['requirements']+t['scenarios'])or '经下游任务验收')
    actor=next(a for a,code in b['agents']['actors'].items() if code==t['owner'])
    notice='> [统一编排候选](../../08-planning/handoff.md)。预算归属 '+actor+'（'+t['owner']+'）。仅凭 Always-on 领取回执开工，范围与前置以获批原生卡为准。'
    schedule='- 预算同一时段　'+neighbors(t['parallel'])
    stage=ids(b['milestones'])[t['milestone']]
    gates=[]
    direct=[q for q in t['external_inputs'] if q not in {table[i]['upstream'] for i in t['depends_on']}]
    if direct:
        gates.append('- 上游补充前置　'+'、'.join(ref(dict(id=q,upstream=q,owner=t['owner']),'../') for q in direct))
    if k in b['source_rules']['private_roots']:
        gates.append('- 仅在获批的首批隔离方案中可提前做私有模块和测试。禁止公开导出、接线或外发。后继接线仍须 TASK-3016 签收。')
    for path in b['source_rules']['path_gates']:
        if path in t['allowed_files']:
            gates.append(f'- 接入前置　原生编译器须先允许精确路径 `{path}` 并通过越界反例。隔离验证不授予写权。')
    if t['mode']=='schema':
        gates.append('- 原生候选另留 15 分钟校验模型和生成客户端，实施合计 60 分钟，复核另计。')
    split=b['splits'].get(k)
    if split:
        remaining=[f for f in t['allowed_files'] if f not in split['allowed_files']]
        gates.extend(['','## 分两次送验','',
            f"第一段另计 {split['estimated_minutes']} 分钟和独立审核 {t['review_minutes']} 分钟。{split['title']}。只改下列文件。",'',
            bullets(['`'+f+'`'for f in split['allowed_files']]),'',
            *[f"{i}. {s}"for i,s in enumerate(split['implementation_steps'],1)],'',
            '第一段单独运行，提交时不要求第二段文件。',fence('pnpm exec vitest run '+split['test_path'],'sh'),
            '第一段须通过正反例并单独归集。第二段使用已归集提交，按下文步骤接线，只改下列文件。两个版本都要有独立审核记录。','',
            bullets(['`'+f+'`' for f in remaining]),''])
    return mdjoin([
      f"# {k} — {t['title']}",'',notice,'','## 基本信息','',
      f"- 编号 `id`　{k}",f"- 标题 `title`　{t['title']}",
      f"- 阶段 {t['phase']}，里程碑 `milestone`　{t['milestone']} {stage['title']}",
      f"- 模块 `module`　{t['module']} {b['modules'][t['module']]}",
      f"- 负责开发者　{t['owner']}",
      f"- 复核开发者　{t['reviewer']}",
      f"- 审核方式　{t['reviewer']} 为预算主责，实际领取人每版新开一个空白上下文子 Agent [异步只读审核](../../08-planning/agents/README.md)，编号 {t['review_slot']}。禁止自行通过或转给其他开发者。",
      "- 签收条件　独立审核通过"+("、TL 签收" if t['acceptance_role']=='TL' else "")+"并通过 CI。",
      "- 数据库　按 Always-on 的 pgOwner 运行，每次调用创建独立临时库。",
      f"- 优先级 `priority`　{t['priority']}，范围 {scope(t)}，需求与场景 {codes}",
      f"- 预计总时长 `estimated_minutes`　{t['estimated_minutes']} 分钟，另计复核 {t['review_minutes']} 分钟",
      f"- 分钟分配 `time_breakdown`　reading {detail['reading']}，coding {detail['coding']}，testing {detail['testing']}，correction {detail['correction']}，submission {detail['submission']}",
      '- 前置任务 `depends_on`　'+neighbors(t['depends_on']),
      '- 后续任务 `blocks`　'+neighbors(t['blocks']),
      schedule,
      *gates,
      '', '## 任务目标 `objective`','', t['objective'],'','## 背景','',t['background'],'',state,'',
      '接入位置 `integration_point`　'+t['integration_point'],'',
      '## 开始前阅读 `read_first`','',bullets([read(i,here) for i in t['read_first']]),
      '','## 两段文件总表（写权限于当段）' if split else '## 允许修改的文件 `allowed_files`','',bullets(['`'+f+'`'for f in t['allowed_files']]),
      '','## 禁止修改的范围 `forbidden_changes`','',bullets(t['forbidden_changes']),
      '','## 输入契约 `input_example`','',fence(t['input_contract'],'text'),jl(t['input_example']),
      '## 输出契约 `expected_result`','',fence(t['output_contract'],'text'),jl(t['expected_result']),
      '## 实施步骤 `implementation_steps`','',*[f"{n}. {v}"for n,v in enumerate(t['implementation_steps'],1)],
      '','## 异常情况','',t['exceptions'],'','## 测试要求','',
      '在 `'+t['test_path']+'` 覆盖验收项。正例使用本卡样本，反例只改变与异常条件有关的字段。',
      '','## 本地验证命令 `verification`','',
      '在仓库根先查看输入。该命令不签收产品。',fence(t['fixture'],'sh'),
      '在本卡交付文件就位后执行。',fence('set -e\n'+'\n'.join(v+' --actor="$'+'{PG_OWNER:?请提供领取人或审核简报中的 pgOwner}"' if t['test_path'].endswith('.postgres.test.ts') and v.startswith('node docs/super-agent/08-planning/card.mjs') else v for v in t['verification']),'sh'),
      '## 预期验证结果','',t['verify_note'],'','## 验收标准 `acceptance_criteria`','',bullets(['[ ] '+v for v in t['acceptance_criteria']]),
      '','## 交付物 `deliverables`','',bullets(t['deliverables']),
      '','## 提交要求','',fence(t['commit'],'text'),'## 阻塞处理','',t['escalation'],'',
      '[当日安排](../../08-planning/daily-schedule.md)　[写入顺序](../../08-planning/file-ownership.md)　[任务数据](../../08-planning/backlog.json)',
      '',f"<!-- sha256 {row_hash(t)} -->"
    ])
def timeline(b,p):
    table=ids(b['tasks']);at=b['allocation'][p['scope']]['slots'];when=daymap(p)
    for tid in sorted(at,key=lambda k:(at[k], table[k]['owner'],k)):
        t=table[tid];slot=at[tid];day=when[slot];start,end,r0,r1=times(b,day,slot,t)
        yield day,t,start,end,r0,r1
def dailies(b,p):
    each=defaultdict(lambda:defaultdict(list))
    for day,t,*_ in timeline(b,p):each[day['index']][t['owner']].append(t['id'])
    for day in p['days']:
        yield day,{dev:each[day['index']][dev] for dev in b['team']}
def windows(day):
    tl='、'.join('–'.join(pair)for pair in day['tl_admin'])+'。逐卡签收 '+str(len(day['tl_checks']))+' 项'
    stop={0:'无',30:'17:00–17:30',60:'17:00–18:00',90:'15:00–15:30，17:00–18:00',300:'09:00–12:00，13:00–15:00'}
    return tl,{0:'无',60:'16:00–17:00',120:'15:00–17:00'}[day['integrate']],stop[day['repair']]
def owners(b):
    table=trace(b);order=write_order(table,b['allocation']['increment'])
    f=defaultdict(list)
    for k in order:
        c=table[k]
        for path in c['allowed_files']:f[path].append(c)
    for path,order in sorted(f.items()):
        responsible=next((t['owner'] for t in order if not t['upstream']),'Always-on')
        if responsible!='Always-on' and path.endswith(('package.json','pnpm-lock.yaml','schema.prisma')): responsible='D01'
        yield path,responsible,order
def prerequisites(t,table):
    local=[k for k in t['depends_on'] if not table[k]['upstream']]
    return local+['AO/'+key for key in t['external_inputs']]

def gen_schedule(b,p):
    table=ids(b['tasks']);head=['交接后工作日','阶段',*[f'{a} / {code}' for a,code in b['agents']['actors'].items()],'集成','返工','TL']
    cells=[];small=[];long=[];grouped=defaultdict(list);weeks=defaultdict(list);people=list(b['team'])
    for day,assignments in dailies(b,p):
        tt,integrate,repair=windows(day)
        row=[day['date'],kind(day)]
        for wh in people:
            if assignments[wh]:
                row.append('<br>'.join(ref(table[k],'../../09-tasks/')for k in assignments[wh]))
            else:row.append('未入组' if wh not in day['people']else '见窗口'if not day['cap'] else '可接独立卡')
        cells.append([*row,integrate,repair,tt])
        weeks[day['week']].append(day)
    for day,t,a,z,rs,re_ in timeline(b,p):
        need='、'.join(prerequisites(t,table)) or '无'
        long.append([day['date'],t['owner'],a+'–'+z,ref(t,'../../09-tasks/'),need,t['title'],t['reviewer'],t['review_slot']+' '+rs+'–'+re_,t['acceptance_role']+' '+'–'.join(day['tl_checks'].get(t['id'],[]))])
        grouped[day['week']].append(t)
    for monday,days in weeks.items():
        tasks=grouped[monday];gates=[k for k,dt in p['gates'].items()if dt in {d['date']for d in days}]
        selected=[i for i in tasks if i['kind']=='verification']or tasks
        deliver=[r['title']+'（'+r['id']+'）' for r in (selected[:1]+selected[-1:]if len(selected)>1 else selected)]
        small.append([monday,'、'.join(dict.fromkeys(kind(d)for d in days)),len(tasks),'、'.join(gates)or '无','。'.join(deliver)or TL[days[0]['phase']]])
    return mdjoin(['# '+title(p,b),'','[汇总](../daily-schedule.md)　[完整明细 CSV](../calendar.csv)　[工作量](../workload.md)','',
    'Day 01 是[正式交接](../handoff.md)后的首个上海工作日。AO/ 表示只读来源。表格依次列出本人编码任务。这份预算不产生领取权。复核开发者负责派审，空白上下文子 Agent 执行审核。逐卡表列出审核编号与预计时段。所有无编号工作日只做列出的准备、设备验证、撤权测试、复测或观察。','',
    '## 每周交付物','',mdt(['工作周','阶段','卡数','验收点','可核对的交付物'],small),
    '## 每日十人安排','',mdt(head,cells),
    '## 逐卡时间与验收人','',mdt(['工作日','负责人','实施时段','任务','前置','交付物','复核开发者','子 Agent 审核时段','签收'],long)])
def alternatives(b,p):
    at=b['allocation'][p['scope']]['slots'];table=ids(b['tasks'])
    by=defaultdict(list)
    for k,v in at.items():by[v].append(k)
    result=[]
    for day in p['days']:
        if day['phase'] not in ('pilot','build'):continue
        for dev in day['people']:
            for n in range(day['start'],day['end']):
                used={w for x in by[n]if table[x]['owner']!=dev for w in table[x]['allowed_files']}
                valid=[k for k in at if at[k]>n and table[k]['owner']==dev and table[k]['acceptance_role']!='TL' and not table[k]['preconditions']and
                    not set(table[k]['allowed_files'])&used and
                    (table[k]['milestone']=='M0')==(day['phase']=='pilot') and
                    all(d not in at or (at[d]<n and (d not in day['tl_checks'] or day['tl_checks'][d][1]<=day['starts'][n-day['start']])) for d in table[k]['depends_on'])]
                if valid:
                    result.append([day['date'],dev,day['starts'][n-day['start']],min(valid,key=lambda x:at[x])]);break
    return result
def export_calendar(b):
    table=ids(b['tasks'])
    for p in b['schedules']:
        for day,t,a,z,rs,re_ in timeline(b,p):
            yield [p['name'],day['date'],day['index'],t['owner'],a,z,t['id'],t['title'],' '.join(prerequisites(t,table)),t['reviewer'],t['review_slot'],rs,re_,t['acceptance_role'],t['milestone'],*day['tl_checks'].get(t['id'],['',''])]
def calendar_csv(b):
    return csvfile(['calendar','date','day','owner','start','finish','id','title','depends_on','reviewer','review_slot','review_start','review_finish','acceptance_role','milestone','signoff_start','signoff_end'],export_calendar(b))

def overview(b):
    summary=[]
    for p in b['schedules']:
        r=p['totals']
        summary.append(['['+title(p,b)+'](daily/'+p['name']+'.md)',r['tasks'],r['workdays'],r['pilot_gate'],r['ten_lanes'],r['mvp'],r['last_review'],r['finish'],hours(r['leader'])])
    return mdjoin(['# 每日排程与三档预测','',
    '**Day 01 是 [Always-on 正式交接](handoff.md) 后的首个上海工作日。** 交接日期尚未确定，按相对工作日列出三种预测。点击日历查看每日十人矩阵、每周交付与逐卡复核时段。',
    '',mdt(['日历','卡数','工作日','试点签收','十线开工','MVP','末卡复核','完整验收','额外 TL'],summary),
    'M0 先行小组包括 D02、D03、D04、D05。形成候选后专门验证不同设备，批准与拒绝都必须在同一版本留证。TL 拒绝或实机不可用时不得按原日历扩大并行。可以继续处理先行分支的缺口、独立阅读和样本演练。',
    '','[逐卡明细](calendar.csv)　[负载与等待](workload.md)　[文件所有权](file-ownership.md)　[关键路径](critical-path.md)　[阻塞替补](alternates.md)　[里程碑](milestones.md)　[风险与恢复](risks.md)',
    '','## 日历模型','',
    f'{len(b["imports"])} 项上游交付中，{sum(not x["cards"] for x in b["imports"].values())} 项直接引用原卡，其余映射为 {sum(len(x["cards"]) for x in b["imports"].values())} 个只读分片。三个情形均只排 {len(b["allocation"]["increment"]["slots"])} 张增量预算卡。实际执行只看 Always-on 台账。拆分后的额外工时和提前条件见[统一编排方案](unified/README.md)。',
    '',f'周一到周五工作。09:00–12:00、13:00–18:00 合计八小时。10 人每天排 5 到 6 个一小时段。主责在前 35 至 45 分完成阅读、实现、自测、修正、提交，提交后由本人异步启动全新审核 Agent。表中末 15 分为独立审核预算。审核一经派出，主责可继续无关卡。依赖者须等通过回执，排期保守地从下一段起算。{sum(t["acceptance_role"]=="TL" and not t["upstream"] for t in b["tasks"])} 项高风险任务另约 TL 在独立审核后逐卡用 15 分钟签收。人员矩阵注明日常负责时段和签收项数，逐卡表列独立预约。日历给签收预留空档。实际执行只停具体后继，其他线可按替补表前移。明确拒绝、返工或 CI 阻断都推迟对应后继。',
    '',mdt(['情形','有效时段循环','TL 准备日','双端验证日','每日返工分钟','集中返工','技术缓冲日','最终观察日'],[[o['label'],' / '.join(map(str,o['capacity'])),o['preflight'],o['devices'],o['correction'],('每 '+str(o['rework_every'])+' 个十线开发日后 1 日') if o['rework_every'] else '无',o['risk'],o['observation']]for o in b['calendar']['cases'].values()]),
    '团队假设休息日为 '+ '、'.join(b['calendar']['closed'])+'。未根据节假日调休增加周末班。等待真实授权、外部审查和缺少设备的时间不能由固定缓冲保证。这里是产能情景，未经人工样本校准的日期不带统计置信区间。',
    '','## 更新顺序','',
    '先在 [backlog.json](backlog.json) 更改人员、依赖或估时。图变化后重新求解。交接后可按[交接说明](handoff.md)展开预算日期。[再生和校验步骤](README.md)。'])
def workload(b):
    totals=[];per=[];parts=[];leader=[]
    for p in b['schedules']:
        t=p['totals'];name=title(p,b)
        totals.append([name,t['tasks'],*[hours(t[k])for k in ['minutes','review_minutes','integration','repair','total','leader']],hours(t['combined'])])
        parts.append([name,*[hours(t[k])for k in ['reading','coding','testing','correction','submission','waiting','signoff_wait','contention','slack','done']]])
        for code,row in p['load'].items():
            per.append([name,code,row['tasks'],hours(row['minutes']),row['reviews'],*[hours(row.get(k,0))for k in ['review_minutes','integration','repair','waiting','total']]])
        for phase in PHASE:
            seq=[d for d in p['days']if d['phase']==phase]
            if seq:leader.append([name,PHASE[phase],len(seq),hours(sum(d['tl']for d in seq)),TL[phase]])
    return mdjoin(['# 十线负载与额外技术负责人','',
    '卡内估时包括测试与小修。编码线只计主责、集成与返工。独立审核按发起者归集，另计预算，未占用任何开发线。总预算合计编码线、空白审核与技术负责人投入。此为按人工粒度折算的容量，不能据此推断模型实耗或成本。未发生的返工改为修复演练或释放，不计作已耗工时。',
    '',mdt(['范围','卡数','卡内','复核','集成与验收','返工预留','开发组预算','额外 TL','总预算'],totals),
    '## 实施与等待分解','',
    mdt(['范围','阅读','编码','自测','卡内修正','提交','依赖等待','签收等待','资源约束','编码余量','本线已清空'],parts),
    '按每个一小时段核对主责空闲。签收等待指顺序排程中为 TL 前置整体空出的有效时段，此处按已入组人数汇总。若某人该段未分配、其未来角色还有工作且前置全部未满足，记依赖等待。已有满足前置的工作却因另一资源而未排，记资源约束。无剩余工作记本线清空。时段未用于编码的分钟为余量，可提前领取已就绪卡。这些容量不重复折算进开发人时。预备阶段尚未入组的六人不计等待。',
    '','## 每人预计投入','',mdt(['范围','开发者','主责数','卡内','派审数','独立审核','测试窗口','返工预留','依赖等待','开发线预算'],per),
    '## TL 实际需预留的时段','',
    '交接前请确定一名具有授权、数据库、执行器和发布经验的技术负责人。表中按小时分配。责任人缺位会阻止试点放行、权限开放及发布。每日矩阵最后一列给出其具体时段。',
    '',mdt(['范围','阶段','工作日','总时长','负责人职责'],leader)])
def critical_doc(b,table):
    lines=['# 关键路径与可阻塞任务','',
    '所有边都要等主责和复核完成。先求逻辑及文件先后约束的最长链，再为主责、文件的已选顺序补充边，将全部时段左移到最早可行位置。下列链按每步一小时计算，不包含工作日外的等待。日期再单列设备、签收和技术缓冲。',
    '','在求解环境 OR-Tools '+b['allocation']['increment']['ortools']+' 中，固定文件顺序、技术负责人每时段至多签收四项和人员后求可行上限及下界。两者相等只支持该离散模型的时段数，不证明人类工时或最早日历日期。']
    for name in NAMES:
        result=b['critical'][name];a=b['allocation'][name]
        lines+=['','## '+NAMES[name],'',f"纯前置 {len(result['dependencies'])} 段，资源约束 {len(result['resources'])} 段，求解下界 {a['lower']} 段，MVP 在第 {len(result['mvp'])} 段。",'']
        for q,header in [('dependencies','只按依赖'),('resources','含人员、写入及签收'),('mvp','到 MVP')]:
            lines+=['### '+header,'',' → '.join(f"{ref(table[k])}（{label}）"for k,label in result[q]),'']
        lines+=['### 重点跟踪','',
        '优先列出依赖图总浮时小且直接后继多的任务。零浮时表明在保持这些前置的条件下不能无代价推迟。','',
        mdt(['任务','主责','含间接前置数','直接后继数','剩余链长','浮时','交付物'],[[ref(table[k]),table[k]['owner'],u,n,tail,free,table[k]['title']]for k,u,n,tail,free in result['risks']])]
    return mdjoin(lines)
def scenarios(b,table):
    details=['# E01 至 E16 整体验收','','[复核命令](integration-tests.md)　[观察结果](results.json)　[指标](agent-evaluation.md)　[发布条件](release-checklist.md)','',
    '下表是候选版本须达到的行为。原型观测和差距分开记录。主流程外的情况同样需要操作验证。每条记录以 start=true 开始，后续按下列测量字段的次序给出，递增 seq。仅接收 [TrialObservation](observation.ts) 中枚举的布尔或整数值。原始调试数据保留在授权的测试环境。','']
    for t in b['scenarios']:
        d=t['id']
        details+=['## '+d+'　'+t['title'],'',mdt(['字段','验收约定'],[
            ['初始条件',t['start']],['输入',t['input']],['预期轨迹',t['trace']],['允许差异',t['allowed']],['最终结果',t['result']],['失败判定',t['fail']],['自动复核','`'+t['automation']+'`'],['人工步骤',t['manual']],['实施',refs(t['implementation'],table)],['行为验收',refs(t['verification'],table)],['底层测试',refs(t['prerequisite_checks'],table)],['观测与缺口',read(t['evidence'],BASE/'10-acceptance')+'。'+t['gap']]]),
            '目标测量字段','',jl(t['measurements'])]
    return mdjoin(details)
def surface_plan(b,table):
    rules=b['source_rules']['a2ui']
    scenario=ids(b['scenarios'])[rules['scenario']]
    selected=set(scenario['implementation']+scenario['prerequisite_checks']+scenario['verification'])
    normal=next(x for x in b['schedules'] if x['case']=='normal')
    cards=[table[k]for k in sorted(selected)]
    programming=sum(t['estimated_minutes']for t in cards)
    reviews=sum(t['review_minutes']for t in cards)
    signoffs=sum(t['acceptance_role']=='TL'for t in cards)*b['calendar']['senior_signoff']
    lines=['# 第一阶段 A2UI 任务日历','',
        '[架构与安全边界](../03-architecture/generative-ui.md) · [原型证据](../07-experiments/a2ui/README.md) · [整体验收](../10-acceptance/scenarios.md) · [所有开发线](daily-schedule.md)','',
        f"仅排 Super Agent 交接后的 {len(cards)} 张卡，已计入 {normal['totals']['tasks']} 张增量卡。开发、自测及提交估计 {hours(programming)}，独立审核 {hours(reviews)}，其中 {signoffs//15} 项另需技术负责人签收 {hours(signoffs)}。人员耗时为估计，不含整队集成和返工预算。",'',
        'Day 01 从 Always-on 正式签收后的下一个上海工作日计算。原先导门槛 TASK-3016 不变。通过后先冻结目录与动作契约，再接入 Pi 候选、服务端事实、AG-UI 投影和两种渲染器。跨端 E16 必须在 TASK-3216 之前取得同构建证据。这里的 E16 是下游验收场景，与上游移动回读卡 AO/E16 分属不同清单。','']
    def schedule(p):
        return [(d,t,start,end,r0,r1) for d,t,start,end,r0,r1 in timeline(b,p)if t['id']in selected]
    rows=[]
    for p in b['schedules']:
        days=schedule(p)
        rows.append([b['calendar']['cases'][p['case']]['label'],days[0][0]['date'],next(d['date']for d,t,*_ in days if t['id']==rules['gate']),p['totals']['mvp'],p['totals']['finish']])
    lines += [mdt(['情形','第一张卡','E16 签收','MVP','含观察期交付'],rows),'## 常规逐日安排','',
        '同一开发者负责派发本卡的全新上下文审核。代码提交后可继续独立工作，依赖卡等审核与必要的 TL 签收完成。下表显示上海时间，完整集成窗口见[常规日历](daily/increment-normal.md)。','',
        mdt(['工作日','开发','审核','负责人','任务','单一交付物','签收'],[[d['date'],s+'–'+e,r0+'–'+r1,t['owner'],ref(t),t['title'],'独立审核 + TL'if t['acceptance_role']=='TL'else'独立审核']for d,t,s,e,r0,r1 in schedule(normal)]),
        '## 任务边界','',
        '普通格式选择只能沿既有答复路径提交。缺少真机或权限撤销证据时，保留原有卡片和文字，E16 继续待验。关闭模板不得修改上游计划、收据或权限。','',
        mdt(['负责人','张数','开发估时','复核预算','负责内容'],[[who,len(ts),hours(sum(t['estimated_minutes']for t in ts)),hours(sum(t['review_minutes']for t in ts)),b['team'][who]]for who in b['team']if(ts:=[t for t in cards if t['owner']==who])])]
    return mdjoin(lines)


def files(b):
    """Apply the workspace formatter to both regenerated and compared Markdown."""
    records = list(render_files(b))
    with tempfile.TemporaryDirectory(prefix='rakazo-cards-') as tmp:
        folder=Path(tmp)
        paths={}
        for i,(rel,body) in enumerate(records):
            if not rel.endswith('.md'):
                continue
            path=folder/(str(i)+'.md')
            path.write_text(body)
            paths[rel]=path
        subprocess.run([ROOT/'node_modules/.bin/biome','format','--write','--config-path='+str(ROOT/'biome.jsonc'),
                        '--vcs-enabled=false',folder],cwd=ROOT,check=True,stdout=subprocess.DEVNULL,timeout=120)
        for rel,body in records:
            yield rel,paths[rel].read_text() if rel in paths else body

def render_files(b):
    table=ids(b['tasks']);team=b['team']
    for t in b['tasks']:
        if not t['upstream']:yield '../09-tasks/'+t['owner']+'/'+t['id']+'.md',render_card(t,b,table)
    fields=list(b['tasks'][0])
    yield 'backlog.csv',csvfile(fields+['sha256'],([t[k]for k in fields]+[row_hash(t)]for t in b['tasks']))
    yield 'calendar.csv',calendar_csv(b)
    yield 'daily-schedule.md',overview(b)
    yield 'a2ui.md',surface_plan(b,table)
    for p in b['schedules']:
        yield 'daily/'+p['name']+'.md',gen_schedule(b,p)
        yield 'daily/full-'+p['case']+'.md',mdjoin(['# 原全量日历已停用','','Always-on 由原团队交付。请查看[交接后的'+b['calendar']['cases'][p['case']]['label']+'增量计划]('+p['name']+'.md)。原始映射仅供[核对来源](../tasks.md)。'])
    yield 'workload.md',workload(b)
    yield 'critical-path.md',critical_doc(b,table)
    yield '../10-acceptance/scenarios.md',scenarios(b,table)
    ma=['# 里程碑与逐步签收','','各里程碑按独立可操作流程判定，允许交叠和不同顺序交付。工作日从正式交接后起算，按本组最晚任务或观察窗口签收。M8 是 MVP 的目标，M10 覆盖所有前置和试运行。每个命令只重查相应的归档，任何缺口仍需真实候选验证。','',
    mdt(['里程碑','验收场景','验收卡','核对方式'],[[r['id']+' '+r['title'],r['journey'],refs(r['gates'],table),'`node docs/super-agent/10-acceptance/run.mjs '+r['id']+'`，'+r['acceptance']]for r in b['milestones']]),
    '## 正式交接后的工作日','',mdt(['里程碑',*[title(p,b)for p in b['schedules']]],[[r['id'],*[p['gates'][r['id']]for p in b['schedules']]]for r in b['milestones']]),
    '## MVP 范围','',
    'MVP 覆盖 '+'、'.join(r['id']for r in b['requirements']if r['mvp'])+'。核心交付走正式的助手、计划、两个工具子运行、受限附件和另一真实设备。生产 KVM、外部连接器和全部场景签收是完整版本条件。若目标涉及这些能力且环境未验，安全降级为仅使用工作区资料。','',
    '[用户需求与实施关系](coverage.md)　[16 个业务场景](../10-acceptance/scenarios.md)']
    yield 'milestones.md',mdjoin(ma)
    lines=['# 需求、模块、任务与验收','','MVP 用 3216 复核正式构建的主链。所有场景另有一张贯穿多步骤的验收卡。模块按主责分类，关联功能通过依赖图追溯。','',
    mdt(['需求','MVP','用户目标','实施卡','验收卡','补充证据'],[[r['id'],'是'if r['mvp']else '后续',r['story'],refs(r['implementation'],table),refs(r['checks'],table),refs(r['evidence_cards'],table)]for r in b['requirements']]),'## 模块','']
    blocks=[]
    for k,v in b['modules'].items():
        im=[t for t in b['tasks']if t['module']==k and t['kind']=='implementation']
        qa=[t for t in b['tasks']if t['module']==k and t['kind']=='verification']
        blocks.append([k+' '+v,len(im),len(qa),refs([t['id']for t in im if t['scope']=='increment'],table),refs([t['id']for t in qa if t['scope']=='increment'],table)])
    lines += [mdt(['模块','全量实施','全量验证','增量实施','增量验收'],blocks),'## 正式接入点与复核','',
    mdt(['入口','装配卡','签收卡'],[['`'+r['path']+'`',ref(table[r['card']]),ref(table[r['check']])]for r in b['mounts']])]
    yield 'coverage.md',mdjoin(lines)
    yield 'file-ownership.md',mdjoin(['# 文件写入顺序与合并责任','','每行先列上游只读来源，再列增量写入者。上游分片没有下游写权。跨开发者只在上张通过后转交。包清单、共享 schema 和锁文件的集成提交由 D01 统一核对，具体卡仍按白名单编码和复核。新增源文件指目标路径，不能把不存在的测试文件视为通过。','',
        mdt(['文件','合并责任','申请写入、执行与交还的顺序'],[['`'+f+'`',owner,' → '.join(('AO/'+t['upstream'] if t['upstream'] else t['owner'])+' '+ref(t)for t in order)]for f,owner,order in owners(b)])])
    summary=['# D01 至 D10 的任务说明与预算','',f'每张含阅读、修改、反例、验证和提交。[十个 Code Agent 各自异步派审](agents/README.md)。[接入](handoff.md)前不领取增量卡。上游 {sum(len(x["cards"]) for x in b["imports"].values())} 个分片仅供核对，不计入十线负载。','']
    entries=[]
    for actor,dev in b['agents']['actors'].items():
        role=team[dev]
        tasks=[t for t in b['tasks']if t['owner']==dev]
        d=[t for t in tasks if t['scope']=='increment']
        entries.append(['['+actor+' / '+dev+'](../09-tasks/'+dev+'/index.md)',role,len(d),len(tasks)-len(d),hours(sum(t['estimated_minutes']for t in d))])
        yield '../09-tasks/'+dev+'/index.md',mdjoin(['# '+actor+' / '+dev+'　'+role,'','[十人分工](../../08-planning/team-ownership.md)　[每日矩阵](../../08-planning/daily-schedule.md)','',
            mdt(['编号','阶段','卡名','分钟','复核开发者','范围','交接条件'],[[ref(t,'../'),t['milestone'],t['title'],t['estimated_minutes'],t['reviewer'],scope(t),t['upstream']or t['preconditions']or '按前置']for t in sorted(d,key=lambda x:b['allocation']['increment']['slots'].get(x['id'],9999))])])
    summary += [mdt(['开发线','主责','增量数','只读映射','增量主责时间'],entries),'## 四人先行','',
        'D02 负责持久化，D03 驱动 Pi 及工具，D04 核对分组与报告，D05 核对跨设备凭据。先行只用现成的测试主机、受控连接和隔离库。技术负责人准备测试环境并负责签收。','',
        mdt(['顺序段','先行工作','主责','要求'],[[b['allocation']['increment']['slots'][t['id']]+1,ref(t),t['owner'],t['title']]for t in sorted(b['tasks'],key=lambda t:b['allocation']['increment']['slots'].get(t['id'],999)) if t['milestone']=='M0']),
        '## 上游交接','',
        '每项先确认在研团队的实际交付，不接手仍在排队、评审或只待 CI 的工作。下列原始编号仅作映射。每次先按 [交接检查](handoff.md) 读取正式记录。','',
        mdt(['原始编号','原工作','只读分片'],[['['+key+']('+os.path.relpath(ROOT/v['path'],HERE)+')',v['title'],refs(v['cards'],table) if v['cards'] else '直接引用']for key,v in b['imports'].items()])]
    yield 'tasks.md',mdjoin(summary)
    table=trace(b)
    for c in ['increment','full']:
        order=graph(table if c=='full' else {k:t for k,t in table.items()if not t['upstream']})[0]
        paths=['# '+NAMES.get(c,'含只读来源的完整')+'依赖图','','按拓扑顺序。每条箭头的前一张必须已经复核。按后继开发者分图，每条边只出现一次。增量图只展示交接后的内部顺序。全量图包含只读分片和直接引用的 AO 原卡，不能据此派工。','']
        for dev in list(team)+(['AO'] if c=='full' else []):
            scopeids=set(order);lines=['flowchart LR']
            for target in order:
                t=table[target]
                if t['owner']!=dev:continue
                pred=[i for i in t['depends_on']if i in scopeids]
                def label(k):return ('T'+k[-4:] if k.startswith('TASK-') else k)+'["'+k+' '+('AO/'+table[k]['upstream'] if table[k]['upstream'] else table[k]['owner'])+'"]'
                if not pred:lines.append('  '+label(target))
                for k in pred:
                    lines.append('  '+label(k)+(' -.-> ' if k in t['file_dependencies']else ' --> ')+label(target))
            paths+=['## '+dev,'',fence('\n'.join(lines),'mermaid')]
        yield 'dag/'+c+'.md',mdjoin(paths)
    edges=[[p,k,'file'if p in t['file_dependencies']else 'dependency',table[p]['owner'],t['owner']]for k,t in table.items()for p in t['depends_on']]
    yield 'edges.csv',csvfile(['predecessor','successor','kind','from','to'],edges)
    active=[r for r in edges if not table[r[0]]['upstream']]
    external=[r for r in edges if table[r[0]]['upstream'] and not table[r[1]]['upstream']]
    yield 'dependency-graph.md',mdjoin(['# 全部任务依赖','','[全量 Mermaid](dag/full.md)　[增量 Mermaid](dag/increment.md)　[原始边表](edges.csv)　[关键链](critical-path.md)','',
        f"整批交接后的预算图包含 {len(b['allocation']['increment']['slots'])} 张增量卡的 {len(active)} 条内部依赖。{len(external)} 条跨阶段依赖等待原始验收证据。实际领取须使用[原生图](unified/mapping.tsv)。没有反向依赖。下表只计增量。",'',
        f"含上游追溯共 {len(table)} 个节点，{len(edges)} 条边。其中文件顺序 {sum(r[2]=='file' for r in edges)} 条，其余为功能、验收和先行放行依赖。虚线表示因写入同一文件而额外添加的边。传递依赖同样有效。",'',
        mdt(['开发者','来自其他线的直接依赖','主责顺序'],[[dev,'，'.join(f'{who} {n} 条' for who,n in sorted(Counter(row[3]for row in active if row[4]==dev and row[3]!=dev).items())),f'[清单](../09-tasks/{dev}/index.md)']for dev in team])])
    a=['# 依赖停滞时的替补工作','','下表仅为单张替换候选。编排时已排除该时段其他写者和未交付前置。不得在多个替换动作间复用同一空位。确认原任务的所有后继顺延，更新数据源并通过校验后再执行。表外默认运行本线夹具、校核相关 E 场景或复现已知反例，不接管在研分支。','']
    for p in b['schedules']:
        if p['case']=='normal':
            rows=alternatives(b,p)
            a+=['## '+title(p,b),'',mdt(['工作日','主责','可调整时段','可提前任务','复核开发者'],[[day,owner,at,ref(table[k]),table[k]['reviewer']]for day,owner,at,k in rows])]
    yield 'alternates.md',mdjoin(a)

def main():
    ap=argparse.ArgumentParser();ap.add_argument('--write',action='store_true');args=ap.parse_args()
    b=load();total=0;differences=[]
    for rel,contents in files(b):
        total+=1;p=HERE/rel
        body=contents.encode()
        if p.exists()and p.read_bytes()==body:continue
        if args.write:
            p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(body)
        else:differences.append(rel)
    if differences:raise SystemExit('派生文件不同 '+str(differences[:12]))
    print(compact(dict(artifacts=total,tasks=len(b['tasks']),calendars=len(b['schedules']))))
if __name__=='__main__':main()
