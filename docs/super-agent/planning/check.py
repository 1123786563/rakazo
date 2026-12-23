from collections import Counter, defaultdict
import csv
import json
import math
import os
from pathlib import Path
import re
from urllib.parse import unquote
from xml.etree import ElementTree as ET
import zipfile

os.chdir(Path(__file__).parent)


def load(name):
    return json.loads(Path(name + '.json').read_text())


rows, details, groups = map(load, ('backlog', 'walkthroughs', 'reviews'))
index = {r['id']: r for r in rows}
assert len(rows) == len(index) == len(details) == 725
assert len(groups) == 245
assert Counter(k for g in groups.values() for k in g['cards']) == Counter(index.keys())
assert len({r['owner'] for r in rows}) == 10
assert set(details) == set(index)
assert all(0 < t['minutes'] <= 60 for t in rows)
board = Path('../board.html').read_text()
embedded = json.loads(board.split('<script id="data" type="application/json">')[1].split('</script>')[0])
assert embedded['rows'] == rows and embedded['details'] == details
assert list(embedded['scenarios'].values()) == [line.split('|') for line in Path('acceptance.txt').read_text().splitlines()]
assert set(embedded['prompts']) == set(t['owner'] for t in rows)
for owner, prompt in embedded['prompts'].items():
    assert prompt == Path('../dispatch', owner + '.txt').read_text()

companions = [path for d in details.values() for path in d.get('companions', [])]
assert len(set(companions))==len(companions)
assert not set(companions).intersection(r['file'] for r in rows)
files, assigned, expected_steps, parents = {}, set(), [], {}
successors = defaultdict(set)
for r in sorted(rows, key=lambda x: (x['start'], x['owner'])):
    key = r['id']
    d = details[key]
    deps = set(filter(None, r['depends'].split(',')))
    assert all(p in parents and index[p]['end'] <= r['start'] for p in deps), key
    for dep in deps:
        successors[dep].add(key)
    parents[key] = deps.union(*(parents[p] for p in deps))
    previous = files.get(r['file'], '')
    assert previous == d['previous'] and (not previous or previous in parents[key]), key
    files[r['file']] = key
    assert (r['owner'], r['start']) not in assigned
    assigned.add((r['owner'], r['start']))
    assert r['start'] == (r['day'] - 1) * 5 + r['slot'] - 1
    assert sorted(d['parallel']) == sorted(t['id'] for t in rows if t['start'] == r['start'] and t != r)
    assert 5 <= len(d['chunks']) <= 6
    assert sum(s['minutes'] for s in d['chunks']) == r['minutes']
    for j, s in enumerate(d['chunks'], 1):
        assert s['id'] == f'{key}.{j}' and s['minutes'] in (5, 10, 15)
        expected_steps.append([s['id'], key, r['owner'], r['date'], r['slot'], s['minutes'],
                               s['action'], s['result'], '、'.join([r['file'], *d.get('companions', [])]), d['group']])
    path = Path('..') / d['cardPath']
    text = path.read_text()
    assert re.findall(r'^## (\d+)\. ', text, re.M) == [str(i) for i in range(1, 14)], path
    assert all(f"- [ ] `{s['id']}`" in text and s['action'] in text and s['result'] in text for s in d['chunks']), key
    assert all(value in text for value in [r['file'], r['read'], d['check'], d['budget'].rstrip('。'),
                                          d['evidence'].rstrip('。'), d['exercise'].rstrip('。')]), key
    if d['fixture']:
        assert json.loads(text.split('```json\n')[1].split('\n```')[0]) == d['fixture'], key
    assert key in groups[d['group']]['cards']
    assert all(k in groups for k in d['related']), key
for key, r in index.items():
    assert set(filter(None, r['blocks'].split(','))) == successors[key], key
assert len(expected_steps) == 4310
assert len(list(Path('../tasks').glob('D??/D??-???.md'))) == len(rows)
with open('steps.csv', encoding='utf-8-sig', newline='') as handle:
    header, *actual_steps = csv.reader(handle)
assert actual_steps == [list(map(str, s)) for s in expected_steps]
with open('backlog.csv', encoding='utf-8-sig', newline='') as handle:
    assert list(csv.DictReader(handle)) == [{k: str(v) for k, v in r.items()} for r in rows]
done = set()
for key, g in groups.items():
    deps = {details[p]['group'] for k in g['cards'] for p in [*index[k]['depends'].split(','), details[k]['previous']] if p} - {key}
    assert deps.issubset(done) and deps == set(g['deps']), key
    assert g['wave'] == 1 + max((groups[p]['wave'] for p in deps), default=0)
    assert g['minutes'] == sum(index[p]['minutes'] for p in g['cards'])
    assert set(g['files']) == {path for p in g['cards'] for path in [index[p]['file'], *details[p].get('companions', [])]}
    assert set(g['people']) == {index[p]['owner'] for p in g['cards']}
    done.add(key)
print('计划通过', len(rows), '张卡', len(expected_steps), '个步骤', len(groups), '组', max(g['wave'] for g in groups.values()), '层依赖')

destinations = defaultdict(set)
links = 0
for doc in [*Path('../tasks').rglob('*.md'), *Path('.').glob('*.md'), Path('../dispatch/README.md'), Path('../README.md')]:
    for link in re.findall(r'\[[^\]\n]*\]\(([^)\n]+)\)', doc.read_text()):
        if '://' in link:
            continue
        rel, _, target = link.partition('#')
        dest = (doc.parent / unquote(rel)).resolve() if rel else doc.resolve()
        assert dest.exists(), (doc, link)
        links += 1
        if target:
            destinations[dest].add(target)
for doc, anchors in destinations.items():
    text = doc.read_text()
    for target in anchors:
        if re.fullmatch(r'L\d+', target):
            assert 0 < int(target[1:]) <= text.count('\n') + 1, (doc, target)
        else:
            assert f'id="{target}"' in text or re.search(r'^#+ '+re.escape(unquote(target).replace('-', ' '))+r'$', text, re.M | re.I), (doc, target)
print('链接通过', links)

book = zipfile.ZipFile('project-plan.xlsx')


def xml(key):
    return ET.fromstring(book.read('xl/' + key + '.xml'))


strings = [''.join(el.itertext()) for el in xml('sharedStrings')]


def read(sheet):
    out = {}
    for c in xml('worksheets/sheet' + str(sheet)).iterfind('.//{*}c'):
        value = c.findtext('{*}v', '')
        assert c.get('t') != 'e', (c.get('r'), value)
        out[c.get('r')] = strings[int(value)] if c.get('t') == 's' else value
    return out


def check_sheet(sheet, expected):
    actual = read(sheet)
    assert len(expected) + 1 == max(int(k[1:]) for k in actual), sheet
    for i, row in enumerate(expected, 2):
        for j, value in enumerate(row):
            cell = chr(65 + j) + str(i)
            assert actual.get(cell, '') == str(value), (sheet, cell, actual.get(cell), value)


summary, calendar = map(read, [1, 2])
for r in rows:
    assert calendar['A' + str(1 + r['day'])] == r['date']
    assert calendar[chr(65 + int(r['owner'][1:])) + str(1 + r['day'])].split()[r['slot'] - 1] == r['id'][-3:]
for i in range(2, 12):
    lane = [t for t in rows if t['owner'] == summary['A' + str(i)]]
    assert len(lane) == int(summary['C' + str(i)])
    assert math.isclose(float(summary['D' + str(i)]), sum(r['minutes'] for r in lane) / 60)
assert int(summary['C12']) == len(rows)
assert math.isclose(float(summary['D12']), sum(r['minutes'] for r in rows) / 60)
check_sheet(3, [r.values() for r in rows])
check_sheet(4, expected_steps)
samples = []
for r in rows:
    if r['kind'] != '实现':
        continue
    g = details[r['id']]
    fixture = [json.dumps(g['fixture'][k], ensure_ascii=False, separators=(',', ':')) for k in ['input', 'expect', 'change', 'reject']]
    samples.append([g['group'], g['unit'], r['title'], '、'.join(groups[g['group']]['cards']), r['scenario'],
                    *fixture, g['exercise'], g['evidence'], g['budget'], g['anchor']])
assert len(samples) == len({s[1] for s in samples}) == 160
check_sheet(5, samples)
check_sheet(6, [['PR-' + k, g['wave'], g['stage'], '、'.join(g['people']), g['minutes'], '、'.join(g['cards']),
                 '、'.join('PR-' + p for p in g['deps']), '需要' if g['review'] else '按改动复核', '\n'.join(g['files'])]
                for k, g in groups.items()])
print('Excel 通过 6 张表', len(samples), '组样例', round(float(summary['D12']), 1), '人时')
