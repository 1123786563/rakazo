import json
import re
from collections import defaultdict
from functools import lru_cache
from pathlib import Path


def table(name):
    lines = Path(name + '.txt').read_text().splitlines()
    return [line.split('|') for line in lines if line and not line.startswith('#')]


def keyed(name):
    data = table(name)
    result = {key: values for key, *values in data}
    assert len(data) == len(result), name
    return result


def compact(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'))


@lru_cache(None)
def locate(root, source):
    path, symbol = source.split('#')
    text = (root / path).read_text().splitlines()
    name = re.escape(symbol)
    for pattern in [rf'\b(?:function\s*\*?|class|interface|const|let|type|model|enum)\s+{name}\b',
                    rf'^\s*(?:async\s+)?{name}\s*[(<:]', rf'\b{name}\b']:
        for n, line in enumerate(text, 1):
            if re.search(pattern, line) and not line.lstrip().startswith(('//','*')):
                return f'{path}:{n} · {symbol}'
    raise ValueError('源码中未找到 ' + source)


def read_cases(specs, root):
    rules = {}
    for line in Path('operations.txt').read_text().splitlines():
        if line.startswith('@'):
            who = line[1:4]
        else:
            key, rest = line.split(' ', 1)
            rules[who, key] = rest.split('|')
    labels = {}
    for items in table('edge-titles'):
        if items[0].startswith('@'):
            key = items[0][1:]
            labels[key] = []
        else:
            labels[key].extend(items)
    cases = {}
    for i, group in enumerate(specs, 1):
        who = f'D{i:02}'
        data = json.loads(Path(f'cases/{who}.json').read_text())
        assert list(data) == [s[1] for s in group], who
        assert len(labels[who])==16
        for pos,(scenario,key,title,good,bad) in enumerate(group):
            item = data[key]
            fields, rule = rules[who, key]
            assert set(fields.split(',')) <= set(item['input']), (who, key, fields)
            assert item['change'] and item['change'].keys() <= item['input'].keys(), (who, key)
            assert all(item['input'][k] != v for k,v in item['change'].items()), (who,key)
            assert item['expect'] and item['reject'] and item['expect'] != item['reject']
            assert all(item[k] for k in ['unit','source','evidence','exercise','limit'])
            locate(root, item['source'])
            cases[f'{who}.{key}'] = dict(item, title=title, fields=fields, rule=rule, good=good,
                                         bad=labels[who][pos], scenario=scenario)
    assert len(cases) == len(rules) == 160
    return cases


def operation(kind, c):
    unit = c['unit']
    changed = '、'.join(c['change'])
    good = '核对 expect 中的 '+ '、'.join(c['expect'])
    if kind == '实现':
        title = f"{c['title']}。{c['rule']}。"
        parts = [
            (10, f"从正例取出 {c['fields']}，对齐既有类型，标出只读来源。", '列出由调用方提供与后端派生的值'),
            (15, f"实现 {unit} 的正常分支。{c['rule']}。", good),
            (10, f"对照正常投影逐字段核实 {', '.join(c['expect'])}。", '保留真实返回和操作计数'),
        ]
        check = f"运行本卡检查，用正常输入逐项比对 expect。把 {changed} 的变更交给边界卡。"
    elif kind == '边界':
        title = f"{c['bad']}。{c['rule']}。"
        parts = [
            (5, f"回放已交付的 {unit} 正例。", good),
            (10, f"只替换顶层字段 {changed}，记录当前反例结果。", '定位第一个偏差及产生效果的位置'),
            (10, f"落实「{c['bad']}」。{c['rule']}。", '核对反例投影和必须保持不变的状态'),
        ]
        check = f"复跑正例和反例。{c['evidence']}"
    else:
        title = f"为 {unit} 补行为断言。{c['evidence']}"
        parts = [
            (10, '用独立的固定期望值写成功用例。不要从被测返回值推导期望。', good),
            (10, f"在新副本上替换 {changed}，通过真实入口执行反例。", c['bad']),
            (10, f"断言可观察变化。{c['evidence']}", '不依赖内部调用顺序、样式或静态文案'),
        ]
        check = f"运行本卡测试，核对用例名、通过数与失败数。{c['limit']}"
    return title, parts, check


def enrich(rows, paths, specs, accept, root, connections, trials):
    cases = read_cases(specs, root)
    entry, foundation = keyed('entry'), keyed('foundation')
    release = {}
    for fields in table('final-checks'):
        if fields[0].startswith('@'):
            key = fields[0][1:]
            release[key] = []
        else:
            release[key].append(fields)
    assert len(foundation)==40 and len(connections)==40 and len(trials)==15
    assert len(release)==10 and all(len(x)==4 for x in release.values())
    details = {}
    slots = defaultdict(list)
    writers = defaultdict(list)
    for r in rows:
        slots[r['start']].append(r['id'])
        writers[r['file']].append(r)
    for r in rows:
        rid, person, kind = r['id'], r['owner'], r['kind']
        i, n, phase = int(person[1:]), int(rid[-3:]), int(r['stage'][1:])
        source, trace, refusal, distinction, downstream = entry[person]
        ref = paths[i][1]
        scenario = r['scenario']
        ctx = distinction + '。' + downstream + '。'
        test = r['verify'].split('；')[0]
        focus = ''
        linked = []
        fixture = None
        manual = False
        if kind in ['实现','边界','验证']:
            op = Path(r['file']).name.split('.')[0]
            focus = f'{person}.{op}'
            c = cases[focus]
            assert c['scenario'] == scenario, rid
            group = focus
            source = c['source']
            fields = c['fields']
            outcome, middle, check = operation(kind, c)
            negative, exercise, evidence, budget = c['bad'],c['exercise'],c['evidence'],c['limit']
            if kind=='实现':
                r['read']=source.split('#')[0]
            if kind=='边界':
                r['title']=negative
                r['input']='正例的顶层替换 '+compact(c['change'])
                r['expected']='反例应返回 '+compact(c['reject'])
            elif kind=='实现':
                r['input']='正常样本 '+compact(c['input'])
                r['expected']='正常投影应匹配 '+compact(c['expect'])
            else:
                r['title']='验证 '+c['unit']+' 的正反行为'
                r['input']='正常输入及其反例变更，见 '+focus
                r['expected']='正常输入与变更输入分别符合 expect 和 reject。'+c['evidence']
        elif kind in ['接入','联调']:
            name = f'{person} M{phase}'
            source, _, instruction, negative, budget, probe, trigger = connections[name]
            focus = person+'.'+probe
            c = cases[focus]
            r['scenario']=scenario=c['scenario']
            linked = [person+'.'+s[1] for s in specs[i-1][4*(phase-1):4*phase]]
            group = f'{person}.M{phase}'
            fields = '、'.join(cases[k]['unit'] for k in linked)
            exercise = trigger or c['exercise']
            evidence = ('留存原入口与接入后的返回、实际调用次数及异常对照。'+budget if trigger
                        else c['evidence'].rstrip('。')+'。对比原入口和候选路径，附调用次数。')
            manual = True
            r['input'] = '读取 '+focus+' 的样本，并核对已通过的分支 ' + '、'.join(linked)
            r['expected'] = budget
            if kind=='接入':
                r['read'] = source.split('#')[0]
                outcome = instruction+'。旧流程保留原入口。'
                middle = [(10, '对照四项行为，找出本入口使用的参数和返回值。',fields),
                          (15, instruction+'。','只改本卡接入点，领域校验保留在原负责层'),
                          (10, '以旧路径为对照重放操作，再注入边界输入。',negative)]
                check = '跑关联测试并保留调用前后两份回执，标注旧分支结果。'
            else:
                outcome = '复核 '+focus+' 在接入前后的行为。'+evidence
                middle = [(10,'在同一版本复现旧路径与候选路径，检查 '+r['read']+'。',instruction),
                          (10, exercise+'。', '留存成功回执与可见结果'),
                          (10, negative+'。', '记录拒绝或回退后的状态')]
                check = '逐项对照关联行为并恢复原配置。'+budget
        elif phase==0 and n<=4:
            group = f'{person}.prep'
            focus = person+'.'+specs[i-1][n-1][1]
            c = cases[focus]
            fields = ['调用者、入参、返回类型、首次可见输出','触发条件、拒绝位置、副作用、未覆盖分支',
                      '阶段、调用者、参数来源、写入者、消费者', c['fields']][n-1]
            if n==4:
                source=c['source']
                r['read']=source.split('#')[0]
                r['scenario']=scenario=c['scenario']
                r['title']='保存「'+c['title']+'」的两组脱敏对照'
            else:
                focus=''
            linked=[f'{person}.M{v}' for v in range(1,5)] if n==3 else []
            names='、'.join(connections[f'{person} M{v}'][0].split('#')[1] for v in range(1,5))
            target=source.split('#')[1]
            outcome,normal,negative,evidence,budget=[
                (trace, f'从 {target} 对照 {ref}，定位传入字段、真实调用者和第一个可观察输出',refusal,
                 '交付入口、调用者、返回值和一项已有行为与拟新增行为的差异', '源码入口与调用点各至少一处，无法回查的路径为零'),
                ('写出拒绝或取消的调用链。'+distinction, trace,refusal,'逐项写出触发条件、停止位置和不应发生的副作用', '每个拒绝路径都有成功对照，缺失分支单列缺口'),
                (f'标出四次接入的读写边界。{names}',f'在当前代码定位 {names}，按阶段标记新增或扩展',distinction,
                 '每个接入点列出上游字段、消费者与唯一写入人', '四个阶段各一处，未解决的同卡双写为零'),
                (f"保存 {focus} 的固定对照。{c['rule']}",c['exercise'],c['bad'],c['evidence'],c['limit'])
            ][n-1]
            exercise = normal
            if n==4:
                normal='以 input 和 expect 记录正常输入与期望字段。'
                refusal_keys='、'.join(c['change'])
                middle_case='在新副本上只替换 '+refusal_keys+'，列出 reject 的差异。'
            else:
                middle_case=['用给定反例沿源码标记分支，不产生外部动作。'+refusal, '在源码中比较两条分支，标出首个不同的状态变化。'+refusal, '逐项检查写入目标和授权范围，分开标注 '+distinction][n-1]
            r['expected'] = '固定样本可重放，正常与变更后的预期值分别保留' if n==4 else outcome
            r['input'] = target+' 和 '+r['read']
            middle = [(10,normal,'保留实际符号和来源位置' if n<4 else '正例和反例仅改变声明的字段'),
                      (10,middle_case,'写出不能从当前证据推出的结论' if n<4 else '结果取自固定期望，不伪造运行记录')]
            check = evidence.rstrip('。')+'。逐项对照源码或固定样本。'
        elif phase==5:
            group=scenario
            focus,given,exercise,inject,success,budget,cleanup = trials[scenario]
            name,_,_,fail,how=accept[int(scenario[1:])-1].split('|')
            source=cases[focus]['source']
            fields=cases[focus]['fields']
            manual=True
            negative=inject+'。'+fail+'即失败'
            evidence=how+'。'+cleanup+'。'
            ctx=f'在同一轮隔离数据上验收「{name}」。'+given+'。'
            r['input']=given
            if kind=='准备':
                manual=False
                evidence='列出采集位置与预期计数，保留复位步骤。实测记录由下一张卡填写。'
                outcome='交付可复现的初态和复位方法，尚未执行的结果留空。'
                middle=[(10,given,'记录环境和脱敏对象键'),(10,'写出正常路径。'+exercise,success),(10,'准备独立的异常分支。'+inject,cleanup)]
            elif kind=='实测':
                outcome=success
                evidence=how+'。保存证据后恢复环境。'+cleanup+'。'
                middle=[(10,'按准备卡恢复初态。'+given,how),(10,exercise,success),(10,inject,fail+'即失败')]
            else:
                outcome='复核「'+name+'」的交付与副作用次数，记录放行或阻塞。'
                evidence=how+'。核对清理记录，没有遗留数据或活动会话。'
                exercise='回读实测卡的成功与异常记录，按同一组对象键复算计数。不要再次提交业务动作。'
                middle=[(10,'独立回读实测卡原始证据。'+how,success),(10,'核对异常记录。'+inject,fail+'即失败'),(10,'核对复位记录。'+cleanup,'对比初态，核对无额外影响')]
            r['expected']=outcome
            if kind=='准备':
                check='检查两条路径和清理方案，确认采集方式能够验证门槛。'+budget
            else:
                check='核对实测门槛。'+budget+'。缺真实环境时记录阻塞。'
        else:
            assert phase in (0,6)
            group=f"{person}.{'setup' if phase==0 else 'release'}"
            item=foundation[rid] if phase==0 else release[person][n-max(int(t['id'][-3:]) for t in rows if t['owner']==person)+3]
            given,action,success,negative,budget=item
            fields='环境、版本、初态、操作、实测结果'
            exercise=action
            evidence=f'留存「{r["title"]}」的输入、实际结果与反例处置记录。'
            manual=True
            r['input']=given
            r['expected']=success
            outcome=success
            middle=[(10,given,'固定样本、环境和版本，保留初态'),
                    (15,action,success),(10,negative,'记录反例与正常结果的区别')]
            check='回读本次产物，保存可重跑证据。'+budget+'。不能以基线命令代替实测。'
        companions = []
        if rid=='D09-012':
            companions=['packages/contracts/src/clients/desktop.ts']
            middle[0]=(10,'在 RakazoDesktop.device 下声明可选的 pickWorkspaceDirectory 方法。由主进程确定身份和目录，不接受路径。',
                       '无参数，异步返回 {workspaceRef, alias} 或 null，旧桌面缺少方法时仍可打开普通会话')
            outcome+=' 同时声明可选目录选择方法，旧桌面和 Web 继续用原入口。'
        if rid=='D09-063':
            companions=['apps/desktop/src/main/ipc/ipc-channels.ts','apps/desktop/src/preload/preload.cjs']
            middle[0]=(10,'用 appPage 声明 desktop.device.pickWorkspaceDirectory，拒绝值为 null。仅在应用预加载中暴露同名无参调用。',
                       '共享类型、通道表、预加载和设备侧注册使用相同方法名，旧桌面端保持不可见')
            middle[1]=(15,'在 registerUserDeviceIpc 下用 handleIpc 绑定一次。验证调用窗口和当前授权，通过主进程选择器调用 D09-051 的转换逻辑。',
                       '选择返回时重查授权代数，取消或撤权返回 null。原始路径仅主进程持有')
            middle[2]=(10,'沿 D09-021 的入口选择一次，再分别取消和撤销。核对渲染侧返回值。',negative)
            check='运行通道表、预加载和两个目录的测试，核对四处都有通过的用例。'
        if focus and phase!=5:
            fixture = {k:cases[focus][k] for k in ('input','expect','change','reject')}
        anchor=locate(root,source)
        prior=[x for x in writers[r['file']] if x['start']<r['start']]
        previous=max(prior,key=lambda a:a['start'])['id'] if prior else ''
        mode='扩展' if previous or (root/r['file']).exists() else '新建'
        start='，读取前置产物。' if r['depends'] else '，追踪第一处调用。'
        scope = '确认主文件、关联文件及现有接口' if companions else '标出本卡的唯一写入文件和输入来源'
        steps=[(5, '核对 '+anchor+start, scope),
               *middle,(10,check,'保留验证命令、实际观察与不通过项'),
               (5, '回读文件并交给 '+r['review']+' 复核。','记录验收结论、证据位置及未决依赖')]
        assert sum(s[0] for s in steps)==r['minutes'], (rid,steps)
        chunks=[dict(id=rid+'.'+str(j),minutes=m,action=a.rstrip('。'),result=b.rstrip('。')) for j,(m,a,b) in enumerate(steps,1)]
        r['steps']='\n'.join(f"{j}. {s['minutes']} 分钟，{s['action']}。" for j,s in enumerate(chunks,1))
        r['time']=' + '.join(str(s['minutes']) for s in chunks)+' 分钟'
        r['limit']='只改指定文件。保留其他人的代码和历史迁移，使用隔离样本，不操作生产数据。'
        if companions:
            assert all((root/path).is_file() and path not in writers for path in companions)
            r['limit']='除主文件外，仅允许同步修改 '+'、'.join(companions)+'。其他改动需另行交接。'
        details[rid]=dict(anchor=anchor,parallel=[t for t in slots[r['start']] if t!=rid],
                          previous=previous,context=ctx,fields=fields,negative=negative,output=outcome,
                          priority='P0' if phase<=2 or scenario in ['E06','E08','E09','E14','E15'] else 'P1',
                          group=group,focus=focus,related=linked,fixture=fixture,
                          unit=cases[focus]['unit'] if focus else '',chunks=chunks,mode=mode,
                          exercise=exercise,evidence=evidence,budget=budget,manual=manual,
                          check=test,cardPath=f'tasks/{person}/{rid}.md')
        if companions:
            details[rid]['companions']=companions
    return details,cases
