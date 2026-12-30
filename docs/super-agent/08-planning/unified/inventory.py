"""Make a reversible inventory without traversing or modifying the active team's files."""
from __future__ import annotations
import argparse
from collections import Counter, defaultdict
import csv
from hashlib import sha256
from io import StringIO
import json
import os
from pathlib import Path
import re
import subprocess
from urllib.parse import unquote

BASE = Path(__file__).resolve().parents[2]
PIN = '1d0e1e05cf222567e1825ced1289dd323345a7c8'
HERE = '08-planning/unified/'
LIST = HERE + 'assets.tsv'
PROTECTED = ('always-on/', 'architecture/')
CACHES = {'node_modules','__pycache__','.cache','.turbo','dist','build'}
REGISTRY = {'board.mjs','initial.json','replay.mjs','dispatch.py'}
MOVED = {'pg.mjs','integration.mjs','dispatch.json'}

def historical():
    raw=subprocess.check_output(['git','ls-tree','-rlz',PIN,'--','docs/super-agent'],cwd=BASE.parents[1])
    return {p.removeprefix('docs/super-agent/'): (meta.split()[2],int(meta.split()[-1]))
            for line in raw.decode().split('\0') if line for meta,p in [line.split('\t',1)]}

def files():
    cache=[]
    current=set()
    for root,dirs,names in os.walk(BASE):
        parent=Path(root).relative_to(BASE)
        for child in dirs.copy():
            part=str(parent/child)
            if part+'/' in PROTECTED or child in CACHES or (BASE/part).is_symlink():
                dirs.remove(child)
                if part+'/' not in PROTECTED:cache.append(part)
        for child in names:
            if child=='.DS_Store' or child.endswith('.pyc'):continue
            key=str(parent/child)
            if (BASE/key).is_symlink():cache.append(key)
            else:current.add(key)
    return current|{LIST},cache

def removed(key):
    filename=Path(key).name
    if re.fullmatch(r'09-tasks/[A-J]/TASK-\d+.md',key):
        return '首轮任务书','归档','新版同号卡已覆盖，首轮保留 Git 证据'
    if re.fullmatch(r'09-tasks/D\d\d/TASK-\d+.md',key):
        return '只读分片','合并','直接查 mapping.tsv 对应的原卡'
    if key.startswith('09-tasks/specs/'):
        return '历史分线规格','归档','基线校验改从固定提交读取'
    if key.startswith('10-plan/') or key in {'09-tasks/'+f for f in ['upstream.md','legacy.md','index.md','optimize.py']}:
        return '首轮排期','归档','现行预算在 08-planning'
    if key.startswith('08-planning/agents/'):
        if filename in MOVED:return '历史试验','迁移','07-experiments/agents/'+filename
        if filename in REGISTRY:return '独立派发入口','删除','改用原生台账和隔离回放'
    raise ValueError('未解释的删除 '+key)

def category(key):
    if key=='09-tasks/README.md':return '任务导航','保留','区分历史归档、预算来源和原生领取入口'
    if key.startswith(PROTECTED):return '保护区快照','保留','其维护者管理，本轮不读取实时内容'
    if key in {'01-research/evidence/research-delta.tsv','01-research/evidence/dependencies.tsv','01-research/evidence/inputs.tsv','01-research/evidence/workspace.tsv'}:
        return '研究输入快照','重新生成','01-research/evidence/collect.py'
    if key.startswith(HERE):
        if key.endswith('.tsv'):return '治理清单','重新生成','inventory.py' if key==LIST else 'catalog.mjs'
        return '统一迁移验证','保留','隔离重放、失败证据与切换依据'
    if key.startswith('09-tasks/D') or (key.startswith('08-planning/') and
        (key.endswith(('.xlsx','.csv')) or key.startswith(('08-planning/dag/','08-planning/daily/')) or
        Path(key).name in {'a2ui.md','alternates.md','coverage.md','critical-path.md','daily-schedule.md','dependency-graph.md','file-ownership.md','milestones.md','tasks.md','workload.md'})):
        return '增量预算视图','重新生成','book_source.py 和 book.mjs' if key.endswith('.xlsx') else 'emit.py'
    if key=='08-planning/backlog.json':return '增量定义','保留','输入和预算依据，禁止写入进度'
    if key.startswith('08-planning/'):return '预算与校验','保留','验证输入、预算和工时'
    if key.startswith(('09-tasks/','11-acceptance/')) or key=='baseline.md':
        return '首轮验证存档','保留','校验、样例或历史签收取证使用，不派工'
    if key.startswith('07-experiments/'):
        if key.startswith('07-experiments/agents/') and Path(key).name in MOVED:
            return '历史试验','迁移','从旧规划入口移入实验区'
        return '实验源码与结果','保留','复现实验，保留原样和失败记录'
    if key.startswith('08-decisions/'):return '决策演进','保留','按最新生效决定解释旧选型'
    return '研究设计与验收','保留','研究依据、契约、实施说明或验证工具'

def inventory():
    old=historical()
    current,cache=files()
    protected={k for k in old if k.startswith(PROTECTED)}
    removed_files=old.keys()-current-protected
    book=json.loads((BASE/'08-planning/backlog.json').read_bytes())
    legacy={f"09-tasks/{t['owner']}/{t['id']}.md" for t in book['tasks'] if t['upstream']}
    assert legacy<=removed_files
    assert not (set('08-planning/agents/'+k for k in REGISTRY|MOVED)&current)
    refs=defaultdict(set)
    groups=defaultdict(set)
    for key in sorted(current-{LIST}):
        path=BASE/key
        raw=path.read_bytes()
        groups[sha256(raw).hexdigest()].add(key)
        if path.suffix not in {'.md','.ts','.mjs','.sh','.py','.json','.tsx'}:continue
        text=raw.decode('utf-8')
        links=re.findall(r'\]\(([^)\n]+)\)',text) if path.suffix=='.md' else []
        links+=re.findall(r"""['"`]((?:\.{1,2}/|docs/super-agent/|\d\d-[\w-]+/)[^'"\s`]+)['"`]""",text)
        if path.suffix=='.py':
            links += [s+'.py' for s in re.findall(r'^from (\w+) import',text,re.M)]
        for ref in links:
            ref=unquote(ref.split('#',1)[0])
            if '://' in ref:continue
            if ref.startswith('docs/super-agent/'):target=ref[17:]
            elif ref.startswith(tuple(f'{n:02}-' for n in range(13))): target=ref
            else: target=os.path.normpath(os.path.join(os.path.dirname(key),ref))
            if target in current or target in old:refs[target].add(key)
        if path.suffix=='.md' and key.startswith('09-tasks/D'):
            refs[key].update({'08-planning/emit.py','08-planning/verify.py'})
    # External consumers include shell scripts and CI files, not just Markdown links.
    hits=subprocess.run(['git','grep','-Il','docs/super-agent/','--','.',':!docs/super-agent'],cwd=BASE.parents[1],text=True,capture_output=True)
    assert hits.returncode in (0,1)
    for name in hits.stdout.splitlines():
        text=(BASE.parents[1]/name).read_text(errors='replace')
        for ref in re.findall(r'docs/super-agent/([A-Za-z0-9_./-]+)',text):
            if ref in removed_files:raise ValueError('仓库外部引用 '+name+' '+ref)
            refs[ref].add('repo/'+name)
    duplicates={k:sorted(v) for k,v in groups.items() if len(v)>1}
    copies={p:s[0] for s in duplicates.values() for p in s[1:]}
    out=StringIO()
    writer=csv.writer(out,delimiter='\t',lineterminator='\n')
    writer.writerow(['文件（相对 docs/super-agent）','用途','直接引用或已知生成方','可再生','处理','理由','恢复或重建','同内容首份'])
    counts=Counter()
    unconfirmed=[]
    for key in sorted(current|old.keys()):
        prior=key in removed_files
        purpose,action,reason=removed(key) if prior else category(key)
        if prior:
            if purpose=='历史试验':assert (BASE/reason).is_file()
            restore='git show '+old[key][0]
            source='迁移前见 '+PIN[:10]
            assert not refs[key]-{'09-tasks/plan.py','09-tasks/ready.py','01-research/evidence/collect.py','10-acceptance/baseline.mjs','10-acceptance/engineering.json','11-acceptance/engineering.json'},(key,refs[key])
        else:
            source=' '.join(sorted(refs[key])) or '未见静态引用'
            if key.startswith(PROTECTED):source='保护区'
            if source=='未见静态引用' and action=='保留':unconfirmed.append(key)
            restore=reason if action=='重新生成' else ('原维护者' if key.startswith(PROTECTED) else '保留现件，按版本复原')
        counts[purpose]+=1
        writer.writerow([key,purpose,source,'是' if action=='重新生成' else '按原件',action,reason,restore,copies.get(key,'—')])
    assert len(removed_files)==1509 and len(legacy)==557
    return out.getvalue(),dict(pin=PIN,counts=counts,original=len(old),protected=len(protected),active=len(current),
        removed=len(removed_files)-len(MOVED),relocated=len(MOVED),bytesAtOldPaths=sum(old[k][1] for k in removed_files),
        duplicates=len(duplicates),unconfirmed=len(unconfirmed),excluded=cache),unconfirmed

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--view',choices=['tsv','check','unconfirmed'],default='check')
    mode=parser.parse_args().view
    content,report,unknown=inventory()
    if mode=='tsv':print(content,end='')
    elif mode=='unconfirmed':print('\n'.join(unknown))
    else:
        assert (BASE/LIST).read_text()==content,'清单漂移，请先核对文件来源'
        print(json.dumps(report,ensure_ascii=False,indent=2))
