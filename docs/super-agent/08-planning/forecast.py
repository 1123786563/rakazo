"""按正式签收日期展开三套日历。只向标准输出写入，不能认领或放行任务。"""
import argparse
import json
import subprocess
import sys
from datetime import date

from planning import HERE, load, rebuild
from emit import calendar_csv, dailies
from verify import audit_day, validate


def anchored(book, after):
    book['calendar']['handoff_date'] = date.fromisoformat(after).isoformat()
    rebuild(book)
    for p in book['schedules']:
        audit_day(book, p)
    return book


def summarize(book):
    return {p['case']: dict(first=p['days'][0]['date'],
                            **{k: p['totals'][k] for k in ('tasks', 'workdays', 'pilot_gate',
                                                          'ten_lanes', 'mvp', 'finish')})
            for p in book['schedules']}


def checks(book):
    # Verify the actual assignments, including holds and signoffs, survive a shift in start date.
    expected = {p['case']: list(dailies(book, p)) for p in book['schedules']}
    for after, start in [('2026-12-25', '2026-12-28'), ('2026-12-31', '2027-01-04'),
                         ('2027-02-04', '2027-02-15'), ('2027-02-15', '2027-02-16')]:
        for p in anchored(book, after)['schedules']:
            if p['days'][0]['date'] != start:
                raise ValueError('incorrect first workday')
            def project(rows):
                return [({k: v for k, v in day.items() if k not in ('date', 'week')}, tasks)
                        for day, tasks in rows]
            if project(dailies(book, p)) != project(expected[p['case']]):
                raise ValueError('assignment drift')
    return {'simulated': True, 'anchors': 4, 'calendars': 12}


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    source = ap.add_mutually_exclusive_group(required=True)
    source.add_argument('--base', help='固定的交接提交，须已纳入当前 HEAD')
    source.add_argument('--self-test', action='store_true')
    ap.add_argument('--format', choices=('summary', 'json', 'csv', 'book'), default='summary')
    args = ap.parse_args()
    b = load()
    if args.self_test:
        print(json.dumps(checks(b)))
        return
    command = subprocess.run(['node', HERE / 'agents/handoff.mjs', args.base],
                             text=True, stdout=subprocess.PIPE)
    if command.returncode:
        print(command.stdout, file=sys.stderr)
        raise SystemExit(command.returncode)
    evidence = json.loads(command.stdout)
    if evidence.get('status') != 'READY' or evidence.get('base') != args.base:
        raise SystemExit('未达到交接条件')
    validate(b)
    anchored(b, evidence['handoffDate'])
    if args.format == 'csv':
        sys.stdout.write(calendar_csv(b))
        return
    if args.format == 'book':
        from book_source import view
        result = view(b)
    else:
        result = {'handoff': evidence, 'schedules': b['schedules'] if args.format == 'json' else summarize(b)}
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
