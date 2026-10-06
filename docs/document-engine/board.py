#!/usr/bin/env python3
"""Read-only derived board. Run from any cwd. --json for machine-readable state."""
import argparse
import json
from pathlib import Path

VALID = {'todo', 'in_progress', 'blocked', 'review', 'done'}

def inspect(root):
    records = [json.loads(p.read_text()) for p in sorted((root / 'status').glob('D*.json'))]
    tasks = {t['id']: t for t in records}
    errors = []
    if len(tasks) != len(records): errors.append('Duplicate task IDs')
    if not records: errors.append('No tasks')
    for t in records:
        if t['status'] not in VALID: errors.append(f"{t['id']}: unknown status")
        if not (root / 'tasks' / (t['id'] + '.md')).exists(): errors.append(f"{t['id']}: packet missing")
        for dep in t['dependencies']:
            if dep not in tasks: errors.append(f"{t['id']}: unknown dependency {dep}")
        if t['status'] in {'in_progress', 'blocked', 'review'} and not t.get('owner'):
            errors.append(f"{t['id']}: claimed status needs owner")
        if t['status'] == 'blocked' and not t.get('blocked_reason'):
            errors.append(f"{t['id']}: blocked status needs reason")
        if t['status'] in {'review', 'done'} and not t.get('evidence'):
            errors.append(f"{t['id']}: review/done needs evidence")
        if t['status'] == 'done' and not t.get('integrated_commit'):
            errors.append(f"{t['id']}: done needs integrated_commit")
    visiting, visited = set(), set()
    def walk(id):
        if id in visiting: errors.append(f'Dependency cycle at {id}'); return
        if id in visited or id not in tasks: return
        visiting.add(id)
        for dep in tasks[id]['dependencies']: walk(dep)
        visiting.remove(id); visited.add(id)
    for id in tasks: walk(id)
    reservations = {}
    for t in records:
        if t['status'] in {'in_progress', 'blocked', 'review'}:
            for path in t.get('reservations', []): reservations.setdefault(path, []).append(t['id'])
    conflicts = {p: ids for p, ids in reservations.items() if len(ids) > 1}
    result = dict(ready=[],waiting=[],in_progress=[],blocked=[],review=[],done=[],errors=errors,reservation_conflicts=conflicts)
    for t in records:
        item = dict(t, waiting_on=[d for d in t['dependencies'] if d not in tasks or tasks[d]['status'] != 'done'])
        label = ('waiting' if item['waiting_on'] else 'ready') if t['status'] == 'todo' else t['status']
        result.setdefault(label, []).append(item)
    return result

def main():
    parser=argparse.ArgumentParser(); parser.add_argument('--json', action='store_true'); args=parser.parse_args()
    result=inspect(Path(__file__).resolve().parent)
    if args.json: print(json.dumps(result, indent=2))
    else:
        print('ROOK DOCUMENTS — dependency-derived board (committed statuses; not live agent telemetry)')
        for label in ['ready','in_progress','blocked','review','waiting','done']:
            print(f'\n{label.upper()} ({len(result[label])})')
            for t in result[label]:
                detail = f" | owner: {t['owner']}" if t.get('owner') else ''
                if t['waiting_on']: detail += ' | waiting: ' + ', '.join(t['waiting_on'])
                if t.get('blocked_reason'): detail += ' | blocker: ' + t['blocked_reason']
                print(f"  {t['id']} [{t['track']}] {t['title']}{detail}")
        for error in result['errors']: print('ERROR:',error)
        for path, ids in result['reservation_conflicts'].items(): print('RESERVATION CONFLICT:',path,', '.join(ids))
    return 1 if result['errors'] or result['reservation_conflicts'] else 0

if __name__ == '__main__': raise SystemExit(main())
