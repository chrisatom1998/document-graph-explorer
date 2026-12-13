"""Refresh the standalone label explorer from the published counts only."""
import argparse
from collections import defaultdict
import csv
import json

from catalog_listen import load
from catalog_report import GROUPS, MODELS, NAMES, rank_reference
from catalog_score import ARCHIVE
from catalog_upload_report import primary_rows, read_plan
from verify_astra import require
from verify_catalog import parse_counts

START = '<script type="application/json" id="evidence">'
END = '</script>'


def counts(folder, primary, prefix=''):
    results = load(folder / (prefix + 'results.json'))
    with (folder / (prefix + 'tags.csv')).open() as f:
        rows = parse_counts(csv.DictReader(f), results['cohorts'], set(primary))
    if not prefix:
        eligible = defaultdict(list)
        for r in rows:
            if r['split'] == 'test' and r['catalog_tp'] is not None and r['positives']:
                eligible[r['key']].append(r)
        chosen = {key: min(pool, key=rank_reference)['dataset'] for key, pool in eligible.items()}
        require(chosen == primary, 'Browser and full label indexes disagree about the reference')
    result = {}
    for row in primary_rows(rows, primary):
        require(row['split'] == 'test' and row['catalog_tp'] is not None, 'Missing direct test evidence')
        support = [row[k] for k in ('positives', 'negatives', 'positiveGroups')]
        result[row['key']] = support + [row[f'{model}_{field}'] for model in MODELS for field in ('tp', 'fp')]
    return result


def pack(folder):
    primary = read_plan(folder)['primary']
    inventory = load(folder / 'inventory.json')
    selected = set(load(folder / 'results.json')['labels'])
    replay = counts(folder, primary)
    uploads = folder / 'upload-results.json'
    browser = counts(folder, primary, 'upload-') if uploads.exists() else {}
    separate = load(uploads)['separateNames'] if browser else {}
    aliases = defaultdict(set)
    for row in inventory['raw']:
        aliases[row['pickerKey']].update([row['label'], *row['aliases']])
    rows = []
    for tag in sorted(inventory['labels'], key=lambda x: x['shown']):
        key = tag['key']
        names = sorted(aliases[key] - {tag['shown']})
        route = ('Measured descriptor' if tag['signal'] else 'Manual category' if tag['manual']
                 else 'Local detection' if tag['automatic'] else 'Detector disabled')
        rows.append(dict(key=key, name=tag['shown'], group=GROUPS[tag['group']], aliases=names,
                         description=tag['description'], route=route, hidden=tag['hidden'], original=tag['primary'],
                         optional=key in selected, reference=NAMES[primary[key]], replay=replay[key],
                         browser=browser.get(key)))
    require(len(rows) == len(primary) == len({r['key'] for r in rows}), 'Missing catalog entries')
    instruments = {r['key']: r for r in inventory['instruments']}
    native = []
    for row in sorted(inventory['recognition'], key=lambda x: (x['shown'], x['dimension'])):
        key, target = row['key'], row['pickerKey']
        require(target is None or target in primary, 'Dangling catalog identity')
        require(instruments.get(key, row) == row, 'Different instrument spelling or key')
        entry = dict(key=key, name=row['shown'], target=target, instrument=key in instruments)
        if separate and not target:
            entry['appearances'] = [separate[key][arm][section] for section in ('main', 'extra')
                                    for arm in ('before', 'after')]
        native.append(entry)
    unique = {r['key'] for r in native}
    require(instruments.keys() <= unique and len(unique) == len(native), 'Incomplete recognition vocabulary')
    return dict(tags=rows, recognition=native)


def updated(html, reports):
    """Protect script boundaries even if a future label contains HTML."""
    require(html.count(START) == 1, 'Missing or duplicate data block')
    head, tail = html.split(START)
    _, end, content = tail.partition(END)
    require(end, 'Unterminated data block')
    def encode(row):
        return json.dumps(row, ensure_ascii=False, separators=(',', ':'), allow_nan=False).replace('<', '\\u003c')

    data = ',\n'.join(encode(key) + ':[\n' + ',\n'.join(map(encode, rows)) + '\n]' for key, rows in reports.items())
    return head + START + '\n{\n' + data + '\n}\n' + END + content


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--write', action='store_true', help='Update the checked-in data block')
    args = parser.parse_args()
    target = ARCHIVE / 'explorer.html'
    source = target.read_text(encoding='utf-8')
    reports = pack(ARCHIVE)
    result = updated(source, reports)
    if args.write:
        target.write_text(result, encoding='utf-8')
    else:
        require(result == source, 'Stale report. Run label_explorer.py --write.')
    print(f'Checked {len(reports["tags"])} tags and {len(reports["recognition"])} recognition entries.')
