"""Gives the answers of the Python reference (revert_write_ref.py, written from docs/revert.md) to the scenarios of revert_write_fuzz.py.
Usage: revert_write_ref_run.py <dir> <lo> <hi> <out.json>. out.json maps the id of a scenario to its kind and the answer of the reference; the rows 4 and 7 have no line here (their words are made by the run, not by `decide`: the replays hold them)."""
import json, os, sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
import revert_write_ref as ref


def answer(s):
    kind = s['kind']
    if kind == 'names': return {'branch': ref.branch_of(s['commit']), 'title': ref.title_of(s['commit']), 'marker': ref.marker_of(s['commit'])}
    if kind == 'args': return ref.parse_args(s['argv'])
    if kind == 'revert': return ref.revert_of(s['pr'], s['repo'], s['default_branch'])
    if kind == 'differences': return ref.differences(s['read'], s['expected'])
    if kind == 'body': return ref.render_body(s['entry'], s['texts'], s['approvals'], s['limit'])
    if kind == 'start':
        parsed = ref.parse_args(s['argv'])
        if parsed[0] == 'usage': return {'usage': ref.USAGE}
        reason = ref.start_refusal(parsed[1]['command'], parsed[1]['repo'], parsed[1]['dryRun'], s['env'])
        return {'stderr': ref.cannot_run(reason, [], ref.secrets_of(s['env']))['stderr']} if reason is not None else {'starts': True}
    decided = ref.decide(s['entries'], s['owners'], s['open_prs'], s['looked'], s['repo'], s['default_branch'], s['cap'])
    by_commit = {e['commit']: e for e in s['entries']}
    lines = []
    for row in decided['rows']:
        text = None if row['row'] in (4, 7) else ref.row_words(row, by_commit[row['commit']], s['cap'], True)
        lines.append(None if text is None else '%s: %s' % (row['commit'][:12], text))
    named = [{'number': n['number'], 'commit': n['commit'], 'says': n['says'], 'line': ref.named_words(n)} for n in decided['named']]
    return {'counts': decided['counts'], 'open': decided['open'], 'more': decided['more'], 'rows': [[r['commit'], r['row']] for r in decided['rows']], 'lines': lines, 'named': named}


def main():
    d, lo, hi, out = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), sys.argv[4]
    scenarios = json.load(open(os.path.join(d, 'scenarios.json')))[lo:hi]
    result = {}
    for s in scenarios:
        try: result[str(s['id'])] = {'kind': s['kind'], 'answer': answer(s)}
        except Exception as e: result[str(s['id'])] = {'kind': s['kind'], 'error': '%s: %s' % (type(e).__name__, e)}
    json.dump(result, open(out, 'w'))


main()
