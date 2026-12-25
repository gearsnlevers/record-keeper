"""Reference implementation of the effects of the audit (docs/audit-effects.md), in Python, written from the page. It judges with audit_ref (the
reference of the audit) and does not share code with the library. The only thing it reads from the library is the table of what each rule says
(`rule_texts`), because those texts are written nowhere else.

adoption(repo, head) -> the full id of the commit that adopted the kit, or None
read_evidence(data: bytes) -> ('ok', {commit: {'pull', 'started', 'reviews'}}) or ('error', reason)
read_issues(data: bytes) -> ('ok', [issue]) or ('error', reason)
plan(repo, head, adopted, from_, since, evidence, issues, now, texts, blocks_out=None) -> ('ok', the plan as a dict) or ('error', message)
The body of an issue ends with the lines of the plan of reverts (docs/revert.md, "The lines in the incident issue"), which revert_ref makes; with `blocks_out` (a dict)
the plan puts there, for each key, the text that it appended to the violation lines of that key."""
import calendar, json, os, re, sys, time as _time
sys.path.insert(0, os.path.dirname(__file__))
import approval_ref, audit_ref, config_ref
from commit_ref import git, listing, RECORD_FILE

SETTINGS_PATH = config_ref.SETTINGS_PATH
FULL_ID = re.compile(r'(?:[0-9a-f]{40}|[0-9a-f]{64})')
TIME = approval_ref.TIME
BOT_LOGIN, BOT_TYPE = 'github-actions[bot]', 'Bot'
MARKER_KEY = re.compile(r'(?:[0-9]{4}|other|-):[A-Z]-[0-9]{2}')
INTRO = 'The audit of the default branch found this. It is updated on every run and closed when the violation no longer stands.'
# The sentences that docs/audit-effects.md ("What resolves a violation") gives for where the audit found a violation.
AT_COMMIT = ('A violation found at a commit is undone when the paths it concerns are, at the tip, as they were before that commit: a pull request that reverts the commit does that where the check accepts the revert. '
             'A note that names the commit, in the Known deviations of the record, excuses it while the record is in the tip. '
             'A seal or an erratum that comes later does not resolve it, and a revert that removes a record is a violation of its own (P-01: a record is never removed).')
AT_TIP = 'A violation found at the tip is not at a commit, so no note excuses it: it closes when the tip no longer has it.'
AT_TIP_FIRST_SEAL = ('A violation found at the tip is not at a commit, so no note excuses it. '
                     'A record that has never been sealed gets its first seal from `seal --adopt` in a pull request '
                     '([adopting with records that already exist](https://github.com/gearsnlevers/record-keeper/blob/main/docs/install.md#adopting-with-records-that-already-exist)); '
                     'the audit closes this issue when the seals are merged.')
NO_EXIT = ('A violation that is not of a record cannot be excused by a note, and the kit has no other waiver for it: it is undone when the paths it concerns are, at the tip, as they were before that commit, so the only way out is to put the change back. '
           'An approved pull request that makes the same change again brings the violation back, and a violation that has no path cannot be undone.')
LATE_APPROVAL = 'An approval that comes after the merge does not count.'
RESOLVED = 'No violation of this kind stands. Closed by the audit.'
ORDER = {'open': 0, 'reopen': 1, 'update': 2, 'close': 3}
EVENT = {'open': 'opened', 'reopen': 'reopened', 'update': 'changed', 'close': 'closed'}


def rule_texts(js_path):
    """{rule: text} from the tables SETTINGS_RULES, FORMAT_RULES, COMMIT_RULES, CHANGE_RULES and AUDIT_RULES of the library."""
    source = open(js_path, encoding='utf-8').read()
    texts = {}
    for name in ('SETTINGS_RULES', 'FORMAT_RULES', 'COMMIT_RULES', 'CHANGE_RULES', 'AUDIT_RULES'):
        start = source.index('export const %s = {' % name)
        block = source[start:source.index('\n};', start)]
        for rule, text in re.findall(r"^  '([A-Z]-[0-9]{2})': '(.*)',$", block, re.M):
            texts[rule] = text.replace("\\'", "'")
    return texts


# The code points that `printable` writes as \u{hex}: the table of docs/revert.md, "The characters that `printable` writes", 102 code points in 11 ranges, written again here from the page.
# The other Python files of this folder that write a text of a repository (revert_ref.py, revert_write_ref.py, announce_ref.py) take `printable` from here; check_printable.py states the table
# for every code point from 0 to 0x10FFFF.
HIDING = [(0x00, 0x1f), (0x7f, 0x9f), (0xad, 0xad), (0x61c, 0x61c), (0x180e, 0x180e), (0x200b, 0x200f), (0x2028, 0x202e), (0x2060, 0x206f), (0xfeff, 0xfeff), (0xfff9, 0xfffb), (0xfffe, 0xffff)]


def printable(text):
    """The text with each code point of HIDING written \\u{hex} (lower case, no leading zeros); the others, a lone surrogate too, as they are."""
    return ''.join('\\u{%x}' % ord(ch) if any(low <= ord(ch) <= high for low, high in HIDING) else ch for ch in text)


def adoption(repo, head_rev):
    head = git(repo, 'rev-parse', '--verify', head_rev + '^{commit}').decode().strip()
    for cid in [l for l in git(repo, 'rev-list', '--first-parent', '--reverse', head).decode().split('\n') if l]:
        entry = listing(repo, cid).get(SETTINGS_PATH)
        if entry is not None and entry[0] in ('100644', '100755') and entry[1] == 'blob': return cid
    return None


def _refuse(constant): raise ValueError(constant)


def _document(data):
    try:
        return ('ok', json.loads(data.decode('utf-8'), parse_constant=_refuse))
    except (UnicodeDecodeError, ValueError, RecursionError):
        return ('error', 'is not one JSON document')


def _time_of(text):
    """Epoch seconds of a time like 2026-11-07T12:00:00Z, or None when the text is not one."""
    if not isinstance(text, str) or not TIME.fullmatch(text): return None
    try:
        return calendar.timegm(_time.strptime(text, '%Y-%m-%dT%H:%M:%SZ'))
    except ValueError:
        return None


def read_evidence(data):
    kind, doc = _document(data)
    if kind == 'error': return (kind, doc)
    if not isinstance(doc, dict): return ('error', 'is not an object')
    out = {}
    for key in sorted(doc, key=lambda k: k.encode('utf-8', 'surrogatepass')):
        if not FULL_ID.fullmatch(key): return ('error', '%s: is not a full commit id' % printable(key))
        value = doc[key]
        if not isinstance(value, dict) or sorted(value) != ['pull', 'reviews', 'started']:
            return ('error', '%s: is not an object with the keys pull, reviews and started' % key)
        pull = value['pull']
        entry = {'pull': None}
        if pull is not None:
            if not isinstance(pull, dict): return ('error', '%s: pull: is not null or an object' % key)
            if not approval_ref.positive_integer(pull.get('number')): return ('error', '%s: pull: number is not a positive integer' % key)
            user = pull.get('user')
            if user is not None and not (isinstance(user, dict) and approval_ref.positive_integer(user.get('id'))):
                return ('error', '%s: pull: user is neither null nor an object with a positive integer id' % key)
            head = pull.get('head')
            if not (isinstance(head, dict) and isinstance(head.get('sha'), str) and FULL_ID.fullmatch(head['sha'])):
                return ('error', '%s: pull: head.sha is not a full commit id' % key)
            merged = _time_of(pull.get('merged_at'))
            if merged is None: return ('error', '%s: pull: merged_at is not a time like 2026-11-07T12:00:00Z' % key)
            entry['pull'] = {'number': int(pull['number']), 'author': None if user is None else int(user['id']), 'head': head['sha'], 'merged': merged, 'merged_text': pull['merged_at']}
        started = value['started']
        if started is not None and _time_of(started) is None:
            return ('error', '%s: started: is neither null nor a time like 2026-11-07T12:00:00Z' % key)
        entry['started'] = None if started is None else _time_of(started)
        got, reviews = approval_ref.read_reviews(json.dumps(value['reviews']).encode())
        if got == 'error': return ('error', '%s: reviews: %s' % (key, reviews))
        entry['reviews'] = reviews
        out[key] = entry
    return ('ok', out)


def read_issues(data):
    kind, doc = _document(data)
    if kind == 'error': return (kind, doc)
    if not isinstance(doc, list): return ('error', 'is not a list')
    pages = [isinstance(x, list) for x in doc]
    if any(pages) and not all(pages): return ('error', 'mixes issues and pages')
    flat = [e for page in doc for e in page] if doc and all(pages) else doc
    out = []
    for n, e in enumerate(flat, 1):
        if not isinstance(e, dict): return ('error', 'entry %d: is not an object' % n)
        if 'pull_request' in e: continue
        if not approval_ref.positive_integer(e.get('number')): return ('error', 'entry %d: number is not a positive integer' % n)
        if e.get('state') not in ('open', 'closed'): return ('error', 'entry %d: state is neither open nor closed' % n)
        if not isinstance(e.get('title'), str): return ('error', 'entry %d: title is not text' % n)
        body = e.get('body')
        if body is not None and not isinstance(body, str): return ('error', 'entry %d: body is neither null nor text' % n)
        user = e.get('user')
        if user is not None and not (isinstance(user, dict) and isinstance(user.get('login'), str) and isinstance(user.get('type'), str)):
            return ('error', 'entry %d: user is neither null nor an object with the text login and type' % n)
        out.append({'number': int(e['number']), 'state': e['state'], 'title': e['title'], 'body': body or '', 'user': user})
    return ('ok', out)


def key_of(violation):
    file = violation['file']
    subject = '-' if file is None else file[:4] if RECORD_FILE.match(file) else 'other'
    return '%s:%s' % (subject, violation['rule'])


def marker(key): return '<!-- record-keeper:incident %s -->' % key


def incident_line(rule, violations):
    """The line that follows the marker: the sentence of every place where the audit found a violation of the key, as the page says."""
    in_record = lambda v: v['kind'] in ('commit', 'register') and v['file'] is not None and RECORD_FILE.match(v['file']) is not None
    at_commit = any(in_record(v) for v in violations)
    at_tip = any(v['kind'] == 'state' for v in violations)
    not_record = any(v['kind'] in ('commit', 'register') and not in_record(v) for v in violations)
    unsealed = all(v['kind'] == 'state' and v['rule'] == 'P-06' and v['detail'] == 'no seal' for v in violations)
    parts = [INTRO]
    if at_commit: parts.append(AT_COMMIT)
    if at_tip: parts.append(AT_TIP_FIRST_SEAL if unsealed else AT_TIP)
    if not_record: parts.append(NO_EXIT)
    if rule == 'A-03' and (at_commit or not_record): parts.append(LATE_APPROVAL)
    return ' '.join(parts)


def issue_key(issue):
    user = issue['user']
    if user is None or user['type'] != BOT_TYPE or user['login'] != BOT_LOGIN: return None
    first = issue['body'].split('\n')[0]
    if first.endswith('\r'): first = first[:-1]
    m = re.fullmatch(r'<!-- record-keeper:incident (\S+) -->', first)
    return m.group(1) if m and MARKER_KEY.fullmatch(m.group(1)) else None


def plan(repo, head_rev, adopted, from_, since, evidence, issues, now, texts, blocks_out=None):
    if adopted:
        from_ = adoption(repo, head_rev)
        if from_ is None: return ('error', 'no commit of the history holds %s' % SETTINGS_PATH)
    try:
        result = audit_ref.audit(repo, head_rev, from_, since, evidence)
    except audit_ref.NoEvidence as e:
        return ('error', 'no evidence for the commit %s' % e.args[0])
    folder = result['folder']
    import revert_ref   # here and not at the top: revert_ref reads this module
    blocks = revert_ref.incident_blocks(revert_ref.plan_reverts(repo, result, texts), result['violations'])
    if blocks_out is not None: blocks_out.update(blocks)
    by_key, order = {}, []
    for v in result['violations']:
        k = key_of(v)
        if k not in by_key: by_key[k] = []; order.append(k)
        by_key[k].append(v)

    def where(v):
        if v['rule'].startswith('S-'): return SETTINGS_PATH + (':%d' % v['line'] if v.get('line') else '')
        return folder if v['file'] is None else folder + '/' + v['file']

    def line(v):
        place = 'the history' if v['kind'] == 'history' else 'the tip ' + result['head'] if v['kind'] == 'state' else v['commit']
        # the place and the detail are text of a repository: each is one code span, with the escapes of the revert writer, always (docs/audit-effects.md, "The text of a repository in a violation line")
        return '- %s: %s: [%s] %s%s\n' % (place, revert_ref.span(where(v)), v['rule'], texts[v['rule']], ' (%s)' % revert_ref.span(v['detail']) if v['detail'] else '')

    trusted = {}
    for issue in issues:
        k = issue_key(issue)
        if k is not None: trusted.setdefault(k, []).append(issue)
    actions = []
    for k in sorted(set(by_key) | {k for k, group in trusted.items() if any(i['state'] == 'open' for i in group)}, key=lambda s: s.encode()):
        found = sorted(trusted.get(k, []), key=lambda i: i['number'])
        opened = [i for i in found if i['state'] == 'open']
        subject, rule = k.split(':')
        if k in by_key:
            label = 'other files' if subject == 'other' else 'the repository' if subject == '-' else subject
            title = 'Records: %s: [%s] %s' % (label, rule, texts[rule])
            body = marker(k) + '\n' + incident_line(rule, by_key[k]) + '\n\n' + ''.join(line(v) for v in by_key[k]) + blocks.get(k, '')
            if not found: actions.append({'action': 'open', 'key': k, 'title': title, 'body': body})
            elif opened:
                if opened[0]['title'] != title or opened[0]['body'] != body: actions.append({'action': 'update', 'key': k, 'number': opened[0]['number'], 'title': title, 'body': body})
                for dup in opened[1:]: actions.append({'action': 'close', 'key': k, 'number': dup['number'], 'body': marker(k) + '\nDuplicate of #%d.\n' % opened[0]['number'], 'duplicate': opened[0]['number']})
            else: actions.append({'action': 'reopen', 'key': k, 'number': found[0]['number'], 'title': title, 'body': body})
        else:
            for i in opened: actions.append({'action': 'close', 'key': k, 'number': i['number'], 'body': marker(k) + '\n' + RESOLVED + '\n'})
    actions.sort(key=lambda a: (a['key'].encode(), ORDER[a['action']], a.get('number', 0)))

    def shown(v): return {'commit': v['commit'], 'kind': v['kind'], 'file': v['file'], 'rule': v['rule'], 'detail': v['detail']}
    # the violations of a key that are undone (docs/revert.md, "What the audit does with an undone violation"): the entry has them, after `violations`, when there are any
    undone_by_key = {}
    for v in result['undone']: undone_by_key.setdefault(key_of(v), []).append(v)
    log = []
    for a in actions:
        entry = {'at': now, 'event': EVENT[a['action']], 'key': a['key']}
        if 'duplicate' in a: entry['duplicate'] = a['duplicate']
        entry['violations'] = [] if a['action'] == 'close' else [shown(v) for v in by_key[a['key']]]
        if a['key'] in undone_by_key: entry['undone'] = [shown(v) for v in undone_by_key[a['key']]]
        log.append(entry)
    issues_out = []
    for a in actions:
        o = {'action': a['action'], 'key': a['key']}
        if 'number' in a: o['number'] = a['number']
        if 'title' in a: o['title'] = a['title']
        o['body'] = a['body']
        issues_out.append(o)
    run = {'at': now, 'head': result['head'], 'from': from_, 'judged': result['judged'], 'violations': len(result['violations']), 'excused': len(result['excused'])}
    if result['undone']: run['undone'] = len(result['undone'])
    return ('ok', {'run': run, 'failed': len(result['violations']) != 0, 'issues': issues_out, 'log': log})
