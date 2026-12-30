"""复用排期与卡片投影，产生工作簿构建和逐格验证共用的中间值。"""
from datetime import date
from planning import load,compact,kind,hm,ids,TL,trace
from emit import dailies,timeline,windows,scope,row_hash,title
import json,sys

def number(day):
    if day.startswith('Day '):return day
    return (date.fromisoformat(day)-date(1899,12,30)).days
def view(b):
    pages=[]
    def add(name,identifier,headline,note,fields,widths,data,dates=(),times=(),amounts=(),wrap=(),height=24,viewport=7,frozen=2):
        assert len(fields)==len(widths)and all(len(r)==len(fields)for r in data)
        pages.append(dict(name=name,key=identifier,title=headline,note=note,columns=fields,widths=widths,
            rows=data,dates=dates,times=times,amounts=amounts,wrap=wrap,height=height,viewport=viewport,frozen=frozen,formulas={}))
        return pages[-1]
    aliases=b['agents']['actors']
    dated=b['calendar']['handoff_date'] is not None
    def dates(columns):return list(columns) if dated else []
    plans=b['schedules'];people=b['team'];result=[];daily=[];intervals=[];loads=[];gates=[];matrix=[];labels=[]
    for p in plans:
        label=title(p,b);labels.append(label);n=p['totals']
        result.append([label,n['tasks'],n['workdays'],*[number(n[k])for k in ('pilot_gate','ten_lanes','mvp','finish')],*[n[k]/60 for k in ('minutes','review_minutes','integration','repair','leader')],n['combined']/60])
        for who,r in p['load'].items():
            loads.append([label,who,r['tasks'],r['reviews'],*[r.get(k,0)for k in ('minutes','review_minutes','integration','repair','total','waiting','signoff_wait','contention','slack','done')],people[who]])
        for day,by in dailies(b,p):
            admin,sess,fix=windows(day)
            active=['\n'.join(grp)if grp else ('未入组' if dev not in day['people'] else '无主责卡')for dev,grp in by.items()]
            daily.append([label,day['index'],number(day['date']) if dated else day['week'],kind(day),*active,sess,fix,day['tl'],admin,TL[day['phase']]])
        for d,t,a,z,r,q in timeline(b,p):
            senior=[hm(x)/1440 for x in d['tl_checks'].get(t['id'],[])] or [None,None]
            intervals.append([label,number(d['date']),t['id'],t['owner'],hm(a)/1440,hm(z)/1440,t['reviewer'],t['review_slot'],hm(r)/1440,hm(q)/1440,t['acceptance_role'],*senior,t['milestone'],t['title']])
    for item in b['milestones']:
        gates.append([item['id'],item['title'],*[number(p['gates'][item['id']])for p in plans],item['journey'],' '.join(item['gates'])])
    summary=add('交付预测','Forecast','Rakazo Super Agent 的交付日期与人员预算',
      ('交接日为 '+b['calendar']['handoff_date'] if dated else '交接日待定')+'。Day 01 为 Always-on 正式交接后的首个上海工作日。本表估算预算，实际领取请看 Always-on 实时台账。',
      ['范围与情形','任务数','工作日','试点签收','十线开工','MVP','完整验收','卡内工时','复核工时','集成工时','返工预留','负责人工时','总人时'],
      [29,12,12,16,16,16,16,14,14,14,14,16,15],result,dates=dates('EFGH'),amounts=list('IJKLMN'),height=32,viewport=9)
    summary['notes']=[
      ['预算口径',f'{len(b["imports"])} 项上游由 Always-on 管理。预算只计 {len(b["allocation"]["increment"]["slots"])} 张增量卡。拆分后为 {len(b["allocation"]["increment"]["slots"])+len(b["splits"])} 张候选。上游只读分片不计工时。'],
      ['工时口径','主责时间含阅读、编码、自测、修正和提交。总人时另含独立审核、集成、返工和一名技术负责人，不含闲置等待。'],
      ['卡片位置','先在每日排期按情形和日期定位，再到逐卡时段查看预约。在任务清单查对应开发者，到 09-tasks 下同名目录阅读完整任务卡。'],
      ['发布限制','首版由 '+b['source_rules']['runtime']['planner'].capitalize()+' 提案和执行，Rakazo 负责编排。企业接口只保留契约。实机、外部授权或安全证据缺失时推迟放行。'],
      ['单一来源','源文件为 08-planning/backlog.json。修改后按同目录 README.md 重建，verify.py 逐格检查导出文件。']]
    add('里程碑','Milestones','十一项可演示的交付流程','M0 限先行小组。M8 需要在两台真实设备上取回同一报告。M10 的日期含试运行观察。阶段可重叠。',
        ['编号','可验收成果','增量乐观','增量常规','增量保守','操作场景','签收任务'],[12,31,*([16]*3),50,46],gates,dates=dates('DEF'),wrap=['C','G','H'],height=66,viewport=8)
    loadpage=add('人员负荷','Workload','十条开发线的计划负荷与等待时间','时长均为分钟。按发起者列独立审核，开发线负荷只计主责、集成和返工。独立审核与技术负责人另计。',
        ['范围与情形','开发者','卡数','派审数','主责','复核','集成','返工','计划负荷','依赖等待','签收等待','资源约束','编码余量','已清空','分工'],
        [29,13,11,12,12,12,12,12,14,14,14,14,14,13,44],loads,viewport=10,frozen=3)
    add('每日排期','Days','交接后的每日预算分工','选择一个范围与情形。每个主责独立异步派审。集成与返工列仅适用于已入组人员。每天的签收预约见逐卡时段。',
        ['范围与情形','工作日序号','日期' if dated else '工作周','阶段',*[f'{a} / {code}'for a,code in aliases.items()],'集成窗口','返工窗口','负责人分钟','负责人安排','当日决策'],[29,12,16,18,*([17]*10),23,29,17,41,54],daily,dates=dates('D'),wrap=list('FGHIJKLMNOPQRST'),height=112,viewport=8,frozen=4)
    add('逐卡时段','Bookings','主责、独立审核和技术负责人签收','主责本人每版新开空白上下文子 Agent 异步审核。审核时间单列，不占开发者工时。空白签收时间表示无需 TL 加签。',
        ['范围与情形','工作日','任务编号','主责','开始','提交','复核开发者','审核编号','复核开始','复核结束','签收人','签收开始','签收结束','里程碑','交付动作'],
        [29,16,18,12,12,12,17,19,14,14,19,14,14,13,68],intervals,dates=dates('C'),times=list('FGJKMN'),height=22,viewport=11,frozen=4)
    tasks=trace(b)
    for t in sorted(b['tasks'],key=lambda x:bool(x['upstream'])):
        matrix.append([t['id'],t['title'],t['owner'],t['reviewer'],t['review_slot'],t['milestone'],scope(t),t['priority'],t['estimated_minutes'],t['review_minutes'],
            t['module']+' '+b['modules'][t['module']],len(tasks[t['id']]['depends_on']),t['upstream']or None,('实施'if t['kind']=='implementation'else '验收'),t['acceptance_role'],t['test_path'],row_hash(t),t['pg_pool'],'、'.join(t['external_inputs']) or None])
    add('任务清单','Tasks','每项交付的预算归属、独立审核与共享环境','复核开发者与主责相同，由其新开空白上下文子 Agent 异步审核。全员复用 Always-on 共享容器，每次执行独立库。映射卡只供追溯。',
        ['任务编号','任务名称','主责','复核开发者','审核编号','里程碑','范围','优先级','主责分钟','复核分钟','模块','前置数','上游编号','类别','签收人','验证文件','SHA256','数据库组','交接来源'],
        [18,65,12,17,19,13,15,13,14,14,34,12,15,12,19,83,81,14,45],matrix,wrap=['C','Q','T'],height=38,viewport=8)
    edges=[]
    for t in tasks.values():
        for pred in t['depends_on']:
            dep=tasks[pred]
            kindLabel='上游追溯' if t['upstream'] else '交接输入' if dep['upstream'] else '写入顺序' if pred in t['file_dependencies']else '工作依赖'
            matrix_row=[pred,t['id'],kindLabel,dep['upstream'] or dep['owner'],t['upstream'] or t['owner'],dep['title'],t['title']]

            edges.append(matrix_row)
    add('依赖关系','Edges','每条边连接一个前置和一个后续任务','从后续编号反查前置，从前置编号查受影响范围。X 编号为直接引用的上游原卡，未分配增量编号。虚拟分片只用于追溯。',
        ['前置编号','后续编号','关系','来自','交给','前置交付','后续交付'],[18,18,16,12,12,55,55],edges,wrap=['G','H'],height=37,viewport=6,frozen=3)
    add('验收场景','Scenarios','整体产品验收和仍待验证的条件','这里列出候选版本的行为要求。原型证据按场景记录，不能代替生产签收。人工步骤和允许差异见 10-acceptance/scenarios.md。',
        ['场景','用户流程','验收任务','测试输入','预期结果','失败判定','尚需补证','实施任务'],[13,27,20,40,54,50,56,56],
        [[x['id'],x['title'],' '.join(x['verification']),x['input'],x['result'],x['fail'],x['gap'],' '.join(x['implementation'])]for x in b['scenarios']],wrap=list('CDEFGHI'),height=100,viewport=6)
    mapped=[]
    for key,entry in b['imports'].items():
        consumers=[t['id'] for t in b['tasks'] if key in t['external_inputs']]
        mapped.append([key,entry['title'],entry['stage'],'、'.join(entry['dependencyCodes']) or None,
            ' '.join(entry['cards']) or '直接引用',len(consumers),entry['path'],'、'.join(filter(None,[entry['regression'],*entry['companions']])) or None,entry['specHash']])
    add('上游交接','Handoff','Always-on 原卡与下游引用','只读映射。核对全部原卡的正式 CI、签收版本和交接基线。没有直接引用的原卡仍纳入整体验收。',
        ['原卡','交付内容','阶段','生效前置','只读分片','引用卡数','原任务路径','配套回归测试','规格摘要'],
        [13,56,12,38,49,15,77,76,81],mapped,wrap=['C','E','F','H','I'],height=48,viewport=7)
    for i in range(8,8+len(loads)):loadpage['formulas'][f'J{i}']=f'=SUM(F{i},H{i}:I{i})'
    for i in range(8,8+len(plans)):
        f=summary['formulas'];end=7+len(loads);day_end=7+len(daily)
        for dest,src in zip('CIJKL','DFGHI'):
            divisor=''if dest=='C'else '/60'
            f[dest+str(i)]=f"=SUMIF('人员负荷'!$B$8:$B${end},$B{i},'人员负荷'!${src}$8:${src}${end}){divisor}"
        f[f'D{i}']=f"=COUNTIF('每日排期'!$B$8:$B${day_end},$B{i})"
        f[f'M{i}']=f"=SUMIF('每日排期'!$B$8:$B${day_end},$B{i},'每日排期'!$R$8:$R${day_end})/60"
        f[f'N{i}']=f'=SUM(I{i}:M{i})'
    return pages

if __name__=='__main__':
    print(compact(view(load())))
