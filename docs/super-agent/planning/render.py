import csv
import json
from collections import defaultdict
from pathlib import Path
from urllib.parse import quote


def path_url(path):
    return quote(path, safe='/.-_')


def ids(csv_ids):
    return list(filter(None, csv_ids.split(',')))


def card_link(key, root='../tasks/'):
    return f'[{key}]({root}{key[:3]}/{key}.md)'


def links(keys, root='../tasks/'):
    return '、'.join(card_link(k, root) for k in keys) or '无'


def group_link(key, root=''):
    return f'[PR-{key}]({root}reviews.md#pr-{key.lower().replace(".", "-")})'


def source_link(anchor, prefix):
    loc, symbol = anchor.split(' · ')
    path, line = loc.rsplit(':', 1)
    return f'[`{path}` 第 {line} 行]({prefix}{path_url(path)}#L{line}) 的 `{symbol}`'


def write(path, lines):
    Path(path).write_text('\n'.join(lines).rstrip()+'\n')


def plan_groups(rows, details):
    groups = {}
    for r in rows:
        d = details[r['id']]
        key = d['group']
        target = groups.setdefault(key, dict(cards=[], deps=[], files=[], people=[], review=False,
                                              stage=r['stage'], minutes=0))
        target['cards'].append(r['id'])
        target['minutes'] += r['minutes']
        for path in [r['file'], *d.get('companions', [])]:
            if path not in target['files']:
                target['files'].append(path)
        if r['owner'] not in target['people']:
            target['people'].append(r['owner'])
        interface = r['owner'] in ['D08','D09','D10'] and r['kind'] in ['基础','实现','接入']
        interaction = r['stage']=='M5' and r['scenario'] in ['E04','E06','E10','E11','E12','E13']
        if interface or interaction:
            target['review'] = True
        for dep in ids(r['depends']) + ([d['previous']] if d['previous'] else []):
            parent = details[dep]['group']
            if parent!=key and parent not in target['deps']:
                target['deps'].append(parent)
    pending=set(groups)
    ordered={}
    wave=0
    while pending:
        todo=sorted(k for k in pending if not pending.intersection(groups[k]['deps']))
        assert todo, ('PR 分组造成循环依赖', pending)
        wave+=1
        for k in todo:
            groups[k]['wave']=wave
            ordered[k]=groups[k]
            pending.remove(k)
    return ordered


def write_card(r, d, index):
    key = r['id']
    rel = '../../planning/'
    pre = ids(r['depends'])
    following = ids(r['blocks'])
    lines = [
        f"# {key} {r['title']}", '',
        f"{r['owner']} · {r['module']} · {d['priority']} · {r['stage']} · {r['date']} S{r['slot']} · {r['minutes']} 分钟 · {r['review']} 复核", '',
        f"[个人任务](../{r['owner']}.md#card-{key.lower()}) · {group_link(d['group'],rel)} · [分发与回写](../../dispatch/README.md)", '',
        '## 1. 要交付的结果', '', d['output'].rstrip('。')+'。', '',
        '## 2. 业务与交接背景', '', d['context'], '',
        '## 3. 先读什么', '', f"- 现有实现参考 {source_link(d['anchor'],'../../../../')}。",
        f"- 本卡输入文件 `{r['read']}`。若由前置卡创建，先核对交接结果。"]
    for path in d.get('companions', []):
        lines.append(f"- 本卡还需同步 [`{path}`](../../../../{path_url(path)})。")
    if d['focus']:
        role, op = d['focus'].split('.')
        lines += [f"- [对照样本 {d['focus']}]({rel}cases/{role}.json) 使用对象键 `{op}`。样例描述拟验收的行为。"]
    if d['related']:
        lines += ['- 关联工作 '+ '、'.join(group_link(g,rel) for g in d['related'])+'。']
    if key in ['D09-012','D09-021','D09-051','D09-052','D09-053','D09-063','D09-064']:
        lines.append('- 对照[桌面目录选择交接表](../../planning/journeys.md#directory)，只承担本卡列出的部分。')
    lines+=['','## 4. 写入范围','',f"{d['mode']} `{r['file']}`。{r['limit']}",'',
            ('上一次写入由 '+card_link(d['previous'],'../')+' 交付。' if d['previous'] else '本轮首次修改此文件。'),'',
            '## 5. 逐项执行','']
    for step in d['chunks']:
        lines.append(f"- [ ] `{step['id']}`　**{step['minutes']} 分钟**　{step['action']}。{step['result']}。")
    lines += ['', '## 6. 输入与观察字段','', f"重点记录 `{d['fields']}`。"]
    if not d['fixture'] or r['kind'] in ('接入','联调'): lines.append(r['input'].rstrip('。')+'。')
    if d['unit'] and d['fixture']:
        lines.append(f"建议操作名为 `{d['unit']}`。先核对已有实现，测试通过公开行为断言。")
    lines += ['', '## 7. 固定对照','']
    if d['fixture']:
        if r['kind'] in ('接入','联调'):
            lines += ['这里用 '+group_link(d['focus'],rel)+' 的局部样本定位问题。入口还需运行第 8 节，并满足第 9 节的计数要求。','']
        lines += ['首轮使用 input。第二轮只将 change 的顶层键覆盖到新副本，数组整体替换。expect 和 reject 是预期投影，不能当成实测结果。','',
                  '```json',json.dumps(d['fixture'],ensure_ascii=False,indent=2),'```']
    else:
        lines += [f"- 正常结果。{r['expected'].rstrip('。')}。", f"- 对照条件。{d['negative'].rstrip('。')}。"]
    if d['manual']:
        scope='该操作由本卡执行并保留记录。'
    elif r['stage']=='M5':
        scope='准备卡只建立初态与记录方法。由实测卡执行场景，再交给复核人检查证据。'
    elif r['stage']=='M0':
        scope='此处交付源码追踪或固定样本，拟新增的行为留给后续任务验证。'
    else:
        scope='本卡验证局部逻辑。入口联调在对应接入或场景卡执行。'
    lines+=['','## 8. 在实际入口复核','',d['exercise'].rstrip('。')+'。','',scope]
    if r['scenario']:
        lines += [f"[{r['scenario']} 的跨组操作和清理]({rel}flows.md#{r['scenario'].lower()})。"]
    acceptance = {'实现':'正常输入的返回值逐项符合第 7 节的 `expect`',
                  '边界':'变更后逐项符合第 7 节的 `reject`，正常输入仍通过'}.get(r['kind'], r['expected'])
    lines+=['','## 9. 边界与拒收条件','',d['negative'].rstrip('。')+'。', '', d['budget'].rstrip('。')+'。','',
            '## 10. 预检与实测','',
            '在仓库根先运行预检。它只读取计划、来源和样本。','',
            '```sh',f'node docs/super-agent/planning/check-card.mjs {key}','```','',
            '交付后单独检查文件和机器结果。下方命令不写看板。使用分发工具时，finish 会重新执行检查。','',
            '```sh',f'node docs/super-agent/planning/check-card.mjs {key} --implementation','```','',
            '需要定位机器检查的失败原因时，直接运行以下命令并保留输出。','', '```sh', d['check'],'```','',
            '## 11. 验收记录','',
            '- [ ] '+acceptance.rstrip('。')+'。',
            '- [ ] '+d['evidence'].rstrip('。')+'。',
            '- [ ] 记录实际命令、环境、正反结果和证据位置。缺少所需环境时标记阻塞。','',
            '## 12. 时间与依赖','',
            f"预计 {r['minutes']} 分钟。各步骤已含检查和交接，不另计工时。",'',
            f"- 前置 {links(pre,'../')}。", f"- 同时段可并行 {links(d['parallel'],'../')}。",'',
            '## 13. 谁接手','']
    if following:
        for k in following:
            lines.append(f"- {card_link(k,'../')} · {index[k]['title']}")
    else:
        lines.append(f"交给 {r['review']} 核对发布证据。本组没有待解锁的直接后继。")
    lines+=['','团队版只回写母卡。复核前置、交付文件和真实结果，确认本次凭证后再领取下一张。']
    write(Path('..') / d['cardPath'],lines)


def write_reviews(rows, details, index, groups):
    count=sum(g['review'] for g in groups.values())
    lines=['# 交付顺序与复核清单','',
           f"{len(rows)} 张任务归为 {len(groups)} 个交付单元，按依赖分为 {max(g['wave'] for g in groups.values())} 层。首批是 D01.prep 至 D10.prep。共 {count} 个单元标注[交互走查](#interaction)。",'',
           '[按人领卡](../tasks/README.md) · [按目标找卡](journeys.md) · [写入交接](ownership.md) · [完整依赖 JSON](reviews.json)','',
           '每个 PR 编号代表建议一起审阅的改动，尚未创建远端 PR。卡片仍逐张领取和回写。下表的顺序按依赖计算，和每日时段是不同维度。','',
           '首批从当前主干独立开始。其余单元先核对每项直接前置。实现、异常分支和行为测试归为同一个改动，避免半成品提前合入。','',
           '同批单元没有互相依赖，但同一开发者仍按卡片顺序执行。交互改动先交给产品负责人走查。未取得确认时保持待评审。','',
           '依赖层表示上游交付的先后，不要求等上一层所有人做完。评审可先核对单元测试，等对应入口接好后再用同一候选版本补齐实测证据。任务交接、PR 合入与发布验收分开记录。','',
           '## 依赖层次','', '|层|可启动的交付单元|','|---|---|']
    for wave in sorted(set(t['wave'] for t in groups.values())):
        lines.append(f"|{wave}|"+'、'.join(group_link(k) for k,v in groups.items() if v['wave']==wave)+'|')
    lines+=['','<a id="interaction"></a>','## 交互评审范围','', '、'.join(group_link(k) for k,g in groups.items() if g['review']), '',
            '## 逐项核对','', '每次先在本次开发所基于的主干上运行相同样例，记录提交、环境和原始计数 B。新能力不存在时写明缺少旧路径，记录可比较的原有动作。下列上限是验收要求。完成前保存实际计数与 B，不能预填通过或声称更快。文档卡核对缺漏数，时间与费用样本不足时保留未验证状态。','']
    for k,g in groups.items():
        a=g['cards']
        ref = a[1] if k.startswith('E') else a[0]
        d=details[ref]
        title=index[ref]['title']
        if len(a)==4:
            stage={'prep':'源码追踪与样本','setup':'开工条件与基础实现','release':'发布前验证'}[k.split('.')[1]]
            title=index[ref]['module']+' · '+stage
        pre='、'.join(group_link(p) for p in g['deps']) or '从主干独立开始'
        lines.extend([f'<a id="pr-{k.lower().replace(".","-")}"></a>',f"### PR-{k}　{title}",'',
                      f"第 {g['wave']} 层 · {'、'.join(g['people'])} · {g['minutes']} 分钟 · {links(a)}",'',
                      f"- [ ] 核对前置。{pre}",
                      '- [ ] 仅改 '+'、'.join('`'+p+'`' for p in g['files'])+'。',
                      '- [ ] 交付内容为'+('、'.join(index[p]['title'] for p in a) if len(a)==4 else d['output'].rstrip('。'))+'。',
                      '- [ ] 逐卡执行第 10 节，保留正反结果。末卡命令为 `'+details[a[-1]]['check']+'`。'])
        if k.endswith('.prep'):
            lines.extend(['- [ ] 从仓库核对实际调用。'+d['exercise'].rstrip('。')+'。'+details[a[1]]['negative'].rstrip('。')+'。',
                          '- [ ] 对照基线 B 检查引用和样本。四个接入点都可回查，未说明归属的写入点和缺失的正常、反例样本均为零。'])
        else:
            checks=a if len(a)==4 else [ref]
            for card in checks:
                probe=details[card]
                lines.extend(['- [ ] '+card_link(card)+' 实际走查。'+probe['exercise'].rstrip('。')+'。'+probe['evidence'].rstrip('。')+'。',
                              '- [ ] 对照基线 B。'+probe['budget'].rstrip('。')+'。'])
        if g['review']:
            lines.append('- [ ] 产品负责人验收实际交互，附操作与结论。')
        lines.append('')
    write('reviews.md',lines)
    Path('reviews.json').write_text(json.dumps(groups, ensure_ascii=False, indent=2)+'\n')


def render_plan(rows, details, cases, accept, trials):
    index = {r['id']: r for r in rows}
    groups = plan_groups(rows, details)
    assert len(groups)==245
    owners=sorted({r['owner'] for r in rows})
    cards=Path('../tasks')
    cards.mkdir(exist_ok=True)
    owners_index=['# 领卡入口','', '选自己的编号打开个人清单，选卡号打开 13 节任务书。当前进度以共用看板为准。第一次开工先检查文件范围与前置，所有步骤的分钟数已计入母卡。','', '[十人排班](../planning/README.md) · [按目标找任务](../planning/journeys.md) · [按交付顺序审核](../planning/reviews.md) · [操作与样本](../planning/coverage.md) · [跨组走查](../planning/flows.md) · [分发给十个开发会话](../dispatch/README.md)','',
                  '## 第一张任务','', '|负责人|任务|预期交付|','|---|---|---|']
    for who in owners:
        folder = cards / who
        folder.mkdir(exist_ok=True)
        assigned=[r for r in rows if r['owner']==who]
        first=assigned[0]
        owners_index.append(f"|[{who} · {first['module']}]({who}.md)|{card_link(first['id'],'')}|{details[first['id']]['output']}|")
        lines=[f"# {who} {first['module']}",'','[每日排班](../planning/daily.md) · [交付顺序](../planning/reviews.md) · [验收场景](../planning/flows.md) · [连续领卡提示词](../dispatch/'+who+'.txt)','',
               '打开卡号对应的独立任务书。步骤编号只用于自查，领卡、阻塞和交付仍用原卡号。','']
        for r in assigned:
            k=r['id']
            d=details[k]
            scope='、'.join('`'+path+'`' for path in [r['file'],*d.get('companions',[])])
            lines+=[f'<a id="card-{k.lower()}"></a>',f"## {k} {r['title']}",'',
                    f"[逐步任务书]({who}/{k}.md) · {r['date']} S{r['slot']} · {r['minutes']} 分钟 · {group_link(d['group'],'../planning/')}",'',
                    d['output'].rstrip('。')+'。','',f"写入 {scope}。复核人 {r['review']}。",'']
            write_card(r,d,index)
        write(cards/(who+'.md'),lines)
    write(cards/'README.md',owners_index)
    write_reviews(rows,details,index,groups)
    listings=['# 按能力查找实现、测试与接入','',
              '操作名和投影是计划约定，参考符号是仓库现状。固定样本按开发者分文件，使用表中键读取。不同层允许使用不同的内部投影。跨端只传共享契约定义的可见字段。','',
              '[跨组验收](flows.md) · [交付图](reviews.md) · [同文件交接](ownership.md) · [十人首卡](../tasks/README.md)','']
    for owner in owners:
        listings.extend([f'## {owner} · [{index[owner+"-001"]["module"]}](cases/{owner}.json)','',
                        '|键与建议操作|实现、边界、测试|现有源码|接入与联调|验收|','|---|---|---|---|---|'])
        for key,c in cases.items():
            if not key.startswith(owner+'.'):
                continue
            same=groups[key]['cards']
            wiring=groups[owner+'.'+groups[key]['stage']]['cards']
            listings.append(f"|{key} · `{c['unit']}`<br>{c['title']}|{links(same)}|{source_link(details[same[0]]['anchor'],'../../../')}|{links(wiring)}|[{c['scenario']}](flows.md#{c['scenario'].lower()})|")
    write('coverage.md',listings)
    flows=['# 跨组验收脚本','','所有步骤均为待执行计划。先保存初态和对照版本，按准备、实测、复核分别领卡。只用隔离数据。每次结束后按清理说明恢复环境。','']
    for k,v in trials.items():
        name=accept[int(k[1:])-1].split('|')[0]
        focus,initial,action,negative,success,budget,cleanup=v
        keys=[key for key,c in cases.items() if c['scenario']==k]
        flows.extend([f'<a id="{k.lower()}"></a>',f'## {k} {name}', '', f"准备、实测、复核依次为 {links(groups[k]['cards'])}。主验证点为 {group_link(focus)}。",'',
                      '关联行为 '+'、'.join(group_link(x) for x in keys)+'。','',
                      f"1. {initial}。", f"2. {action}。", f"3. {negative}。",f"4. {cleanup}。",'',
                      '- [ ] '+success+'。','- [ ] '+budget+'。','- [ ] 留存'+accept[int(k[1:])-1].split('|')[-1]+'。',''])
    write('flows.md',flows)
    files=defaultdict(list)
    for r in sorted(rows,key=lambda x:x['start']):
        files[r['file']].append(r['id'])
    write('ownership.md',['# 文件交接顺序','', '只列本计划中会重复写入的目标。按左到右核对最近一次交付摘要。单次写入范围见各自任务书。','',
                          '|文件|写入顺序|','|---|---|']+
                         [f'|`{f}`|{links(v)}|' for f,v in sorted(files.items()) if len(v)>1])
    with open('steps.csv','w',encoding='utf-8-sig',newline='') as handle:
        out=csv.writer(handle,lineterminator='\n')
        out.writerow(['步骤','任务','负责人','日期','时段','分钟','操作','核对结果','写入范围','交付单元'])
        for r in sorted(rows,key=lambda x:(x['start'],x['owner'])):
            d=details[r['id']]
            for s in d['chunks']:
                out.writerow([s['id'],r['id'],r['owner'],r['date'],r['slot'],s['minutes'],
                              s['action'],s['result'],'、'.join([r['file'],*d.get('companions',[])]),d['group']])
