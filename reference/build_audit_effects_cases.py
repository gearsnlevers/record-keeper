"""Builds test/fixtures/audit-effects/cases.json: small histories (as for the audit), the evidence file and the issues file that go with them, and the plan
that `audit-plan` must print (docs/audit-effects.md). Each history is built here with git; the expected plan is written here by hand with the helpers
below, computed again with audit_effects_ref.py, and the generator stops when the two differ. A commit id is written @label@ everywhere; the ids are the
same in any build, because the commits are made with a fixed committer and time.
Usage: build_audit_effects_cases.py <out cases.json>"""
import copy, json, os, re, subprocess, sys, tempfile, shutil
sys.path.insert(0, os.path.dirname(__file__))
import audit_effects_ref as ref
import audit_lib as L
from audit_lib import D, name, rec, rput, put, drop, index, ROWS, with_status, g1, TREES

OUT = sys.argv[1]
ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
CASES = []
W = TREES['world']
NOW = '2026-11-10T03:00:00Z'
SET, PIN, WF = '.github/record-keeper/settings.yml', '.github/record-keeper.yml', '.github/workflows/records-integrity.yml'
HEX0 = '1' * 40
HEAD, OLD = 'e' * 40, 'd' * 40
TEXT = {
    'A-01': 'was started or last run from a commit that is not in the history of the head',
    'A-02': 'is a record file under a number that another file name had before',
    'A-03': 'is an act that was not approved as the protocol asks',
    'P-01': 'was deleted, renamed or moved; a record is never removed',
    'P-02': 'is sealed and its text has changed',
    'P-06': 'says it is accepted and has no seal that verifies',
    'P-13': 'has an erratum that changes the sealed text and has not been open for 48 hours',
    'P-15': "has a workflow other than the kit's that names the check",
    'P-19': 'is accepted and has an applies-to item that no file matches',
    'S-03': 'has a line that is not in the subset of YAML that the kit reads',
    'S-05': 'has a key that is not a setting',
    'V-05': 'is not README.md, template.md or a record file named NNNN-short-title.md in lower case with hyphens',
    'V-08': 'has record numbers that are not 0001, 0002, 0003 and so on without a gap',
    'V-32': 'has an index row for a record that does not exist',
}
INTRO = 'The audit of the default branch found this. It is updated on every run and closed when the violation no longer stands.'
# What resolves a violation (docs/audit-effects.md): one sentence for each place where the audit found a violation of the key.
AT_COMMIT = ('A violation found at a commit is undone when the paths it concerns are, at the tip, as they were before that commit: a pull request that reverts the commit does that where the check accepts the revert. '
             'A note that names the commit, in the Known deviations of the record, excuses it while the record is in the tip. '
             'A seal or an erratum that comes later does not resolve it, and a revert that removes a record is a violation of its own (P-01: a record is never removed).')
AT_TIP = 'A violation found at the tip is not at a commit, so no note excuses it: it closes when the tip no longer has it.'
# What a record that has no seal line at all at the tip is told as well (docs/audit-effects.md, "The sentence for a record with no seal").
AT_TIP_FIRST_SEAL = ('A violation found at the tip is not at a commit, so no note excuses it. '
                     'A record that has never been sealed gets its first seal from `seal --adopt` in a pull request '
                     '([adopting with records that already exist](https://github.com/gearsnlevers/record-keeper/blob/main/docs/install.md#adopting-with-records-that-already-exist)); '
                     'the audit closes this issue when the seals are merged.')
NO_EXIT = ('A violation that is not of a record cannot be excused by a note, and the kit has no other waiver for it: it is undone when the paths it concerns are, at the tip, as they were before that commit, so the only way out is to put the change back. '
           'An approved pull request that makes the same change again brings the violation back, and a violation that has no path cannot be undone.')
LATE_APPROVAL = 'An approval that comes after the merge does not count.'
# The text that every incident had before the audit said where it found a violation, and the sentence about the first seal that went with it:
# an open issue that has it is updated once, and a closed one is reopened with the new text.
OLD_INTRO = ('The audit of the default branch found this. It is updated on every run and closed when the violation no longer stands. '
             'To resolve it: revert the commit, add an erratum to the record, or add a note to its Known deviations that names the commit.')
OLD_FIRST_SEAL = ('A record that has never been sealed gets its first seal from `seal --adopt` in a pull request instead '
                  '([adopting with records that already exist](https://github.com/gearsnlevers/record-keeper/blob/main/docs/install.md#adopting-with-records-that-already-exist)); '
                  'the audit closes this issue when the seals are merged.')
RESOLVED = 'No violation of this kind stands. Closed by the audit.'


# ---- building histories (copied from build_audit_cases.py) -------------------------------------------------------------------------------
def commit(label, changes=(), message=None, parents=None):
    return {'id': label, 'changes': list(changes), 'message': message if message is not None else f'commit {label}', 'parents': parents}


def dump(tree): return [put(p, c) if isinstance(c, str) else {'symlink': p, 'target': c[1]} for p, c in tree.items()]


def apply_tree(before, changes):
    t = dict(before)
    for op in changes:
        if 'write' in op: t[op['write']] = (op.get('mode', '100644'), op['content'])
        elif 'remove' in op: t.pop(op['remove'], None)
        elif 'symlink' in op: t[op['symlink']] = ('120000', op['target'])
    for path in list(t):
        parts = path.split('/')
        for i in range(1, len(parts)): t.pop('/'.join(parts[:i]), None)
    return t


def fill(text, ids):
    text = re.sub(r'@([a-z0-9]+):12@', lambda m: ids[m.group(1)][:12], text)
    return re.sub(r'@([a-z0-9]+)@', lambda m: ids[m.group(1)], text)


def stream(label, tree, message, parents):
    def data(b): return b'data %d\n' % len(b) + b + b'\n'
    s = b'commit refs/heads/' + label.encode() + b'\ncommitter T <t@example.com> 0 +0000\n' + data(message.encode())
    if parents: s += b'from refs/heads/' + parents[0].encode() + b'\n' + b''.join(b'merge refs/heads/' + q.encode() + b'\n' for q in parents[1:])
    s += b'deleteall\n'
    for path, (mode, content) in sorted(tree.items()):
        pb = path.encode()
        s += b'M ' + mode.encode() + b' inline ' + pb + b'\n' + data(content.encode())
    return s


def build(c, work):
    repo = os.path.join(work, c['id'] + '.git')
    subprocess.run(['git', 'init', '-q', '--bare', repo], check=True)
    trees, ids = {}, {}
    for index_, k in enumerate(c['commits']):
        k['parents'] = k['parents'] if k['parents'] is not None else ([c['commits'][index_ - 1]['id']] if index_ > 0 else [])
        before = trees[k['parents'][0]] if k['parents'] else {}
        k['changes'] = [{**op, **({'content': fill(op['content'], ids)} if 'content' in op else {})} for op in k['changes']]
        k['message'] = fill(k['message'], ids)
        trees[k['id']] = apply_tree(before, k['changes'])
        subprocess.run(['git', '-C', repo, 'fast-import', '--quiet'], input=stream(k['id'], trees[k['id']], k['message'], k['parents']), check=True, env=env)
        ids[k['id']] = subprocess.run(['git', '-C', repo, 'rev-parse', k['id']], capture_output=True, text=True, check=True, env=env).stdout.strip()
    return repo, ids


def labels(value, ids):
    """The value with every commit id of the history written @label@, and the first twelve digits of one @label:12@ (the lines of the revert plan name the first parent so)."""
    back = {v: k for k, v in ids.items()}
    short = {v[:12]: k for k, v in ids.items()}
    text = re.sub(r'\b[0-9a-f]{40}\b', lambda m: '@%s@' % back[m.group(0)] if m.group(0) in back else m.group(0), json.dumps(value))
    text = re.sub(r'(?<![0-9a-f@])[0-9a-f]{12}(?![0-9a-f])', lambda m: '@%s:12@' % short[m.group(0)] if m.group(0) in short else m.group(0), text)
    return json.loads(text)


# ---- the expected plan, written with the words of the page ------------------------------------------------------------------------------
def mark(key): return f'<!-- record-keeper:incident {key} -->'
def unsafe_text(text):
    """The page's rule for a text of a repository in an incident issue, written again from docs/revert.md, "The characters that `printable` writes": the 102 code points of its
    table (the controls, which have the tab, the line feed and the carriage return among them; the soft hyphen; the Arabic letter mark; the Mongolian vowel separator; the zero-width
    characters and the marks of direction; the separators and the controls of direction; the word joiner, the invisible operators and the rest of that block; the byte order mark; the
    annotation marks; the last two code points of the plane) as \\u{hex}, a backtick as \\u{60} and an @ as \\u{40}."""
    out = []
    for ch in text:
        c = ord(ch)
        bad = (c <= 0x1f or 0x7f <= c <= 0x9f or c in (0xad, 0x61c, 0x180e, 0xfeff) or 0x200b <= c <= 0x200f or 0x2028 <= c <= 0x202e or 0x2060 <= c <= 0x206f or 0xfff9 <= c <= 0xfffb
               or c in (0xfffe, 0xffff) or ch in '`@')
        out.append('\\u{%x}' % c if bad else ch)
    return ''.join(out)
def earlier_unsafe_text(text):
    """What the library wrote until 2026-12-25 for the same text (its `printable` hid 82 code points, not 102): the earlier text of an open issue, which the first run after the update rewrites."""
    out = []
    for ch in text:
        c = ord(ch)
        bad = (c <= 0x1f or 0x7f <= c <= 0x9f or c in (0x61c, 0xfeff, 0x2028, 0x2029) or 0x200e <= c <= 0x200f or 0x202a <= c <= 0x202e or 0x2066 <= c <= 0x2069 or c in (0xfffe, 0xffff)
               or ch in '`@')
        out.append('\\u{%x}' % c if bad else ch)
    return ''.join(out)
def code(text): return '`' + unsafe_text(text) + '`'
def vline(place, where, rule, detail=''):
    """A violation line, from the page: the place and the detail are each one code span; the commit, the rule and the words of the rule are plain text."""
    return f'- {place}: {code(where)}: [{rule}] {TEXT[rule]}' + (f' ({code(detail)})' if detail else '') + '\n'
def in_record(v): return v['kind'] in ('commit', 'register') and v['file'] is not None and re.match(r'^[0-9]{4}-', v['file']) is not None
def unsealed(violations): return len(violations) > 0 and all(v['kind'] == 'state' and v['rule'] == 'P-06' and v['detail'] == 'no seal' for v in violations)
def says(rule, violations):
    """The line that follows the marker, written from the page: the sentence of every place where the audit found a violation of the key."""
    out = [INTRO]
    if any(in_record(v) for v in violations): out.append(AT_COMMIT)
    if any(v['kind'] == 'state' for v in violations): out.append(AT_TIP_FIRST_SEAL if unsealed(violations) else AT_TIP)
    if any(v['kind'] in ('commit', 'register') and not in_record(v) for v in violations): out.append(NO_EXIT)
    if rule == 'A-03' and any(v['kind'] in ('commit', 'register') for v in violations): out.append(LATE_APPROVAL)
    return ' '.join(out)
def body(key, violations, *lines): return mark(key) + '\n' + says(key.split(':')[1], violations) + '\n\n' + ''.join(lines)
def old_body(key, *lines, first_seal=False): return mark(key) + '\n' + OLD_INTRO + (' ' + OLD_FIRST_SEAL if first_seal else '') + '\n\n' + ''.join(lines)
def label_of(key):
    subject = key.split(':')[0]
    return 'the repository' if subject == '-' else 'other files' if subject == 'other' else subject
def title(key): return f'Records: {label_of(key)}: [{key.split(":")[1]}] {TEXT[key.split(":")[1]]}'
def lv(commit, kind, file, rule, detail=''): return dict(commit=commit, kind=kind, file=file, rule=rule, detail=detail)
def line_of(violation, folder=D, head=None):
    """The line of a violation of the plan: place, where, rule and detail, as the page says."""
    place = 'the history' if violation['kind'] == 'history' else f'the tip {head}' if violation['kind'] == 'state' else violation['commit']
    where = folder if violation['file'] is None else f"{folder}/{violation['file']}"
    if violation['rule'].startswith('S-'): where = SET + (f":{violation['line']}" if violation.get('line') else '')
    return vline(place, where, violation['rule'], violation['detail'])
def key_of(v):
    f = v['file']
    return '%s:%s' % ('-' if f is None else f[:4] if re.match(r'^[0-9]{4}-', f) else 'other', v['rule'])


def undone_of(log, undone):
    """The entry of the log, with the violations of the key that are undone after `violations` when there are any (docs/revert.md)."""
    return {**log, 'undone': [{k: v for k, v in x.items() if k != 'line'} for x in undone]} if undone else log
def OPEN(violations, head=None, key=None, lines=None, undone=None):
    key = key or key_of(violations[0])
    b = body(key, violations, *(lines if lines is not None else [line_of(v, head=head) for v in violations]))
    return ({'action': 'open', 'key': key, 'title': title(key), 'body': b}, undone_of({'at': NOW, 'event': 'opened', 'key': key, 'violations': [{k: v for k, v in x.items() if k != 'line'} for x in violations]}, undone))
def WITH_NUMBER(action, event, number, violations, head=None, key=None, undone=None):
    key = key or key_of(violations[0])
    b = body(key, violations, *[line_of(v, head=head) for v in violations])
    return ({'action': action, 'key': key, 'number': number, 'title': title(key), 'body': b}, undone_of({'at': NOW, 'event': event, 'key': key, 'violations': violations}, undone))
def REOPEN(number, violations, **kw): return WITH_NUMBER('reopen', 'reopened', number, violations, **kw)
def UPDATE(number, violations, **kw): return WITH_NUMBER('update', 'changed', number, violations, **kw)
def CLOSE(key, number, duplicate=None, undone=None):
    text = (f'Duplicate of #{duplicate}.' if duplicate else RESOLVED)
    log = {'at': NOW, 'event': 'closed', 'key': key, **({'duplicate': duplicate} if duplicate else {}), 'violations': []}
    return ({'action': 'close', 'key': key, 'number': number, 'body': mark(key) + '\n' + text + '\n'}, undone_of(log, undone))


def PLAN(head, frm, judged, violations, acts=(), excused=0, undone=0):
    """`undone` is the number of violations that are undone: the run record has the key, after `excused`, only when it is above 0."""
    return {'run': {'at': NOW, 'head': head, 'from': frm, 'judged': judged, 'violations': violations, 'excused': excused, **({'undone': undone} if undone else {})}, 'failed': violations != 0,
            'issues': [a[0] for a in acts], 'log': [a[1] for a in acts]}


def issue(number, key, state='open', text=None, ttl=None, login='github-actions[bot]', kind='Bot', violations=None, head=None):
    """An issue of the repository as GitHub returns it; by default the very issue the audit would write for the violations."""
    auto = text is None and violations is not None   # the very body of the plan: the lines of the revert plan are added to it when the case is built
    if text is None:
        text = body(key, violations, *[line_of(v, head=head) for v in violations]) if violations is not None else mark(key) + '\n' + 'old text\n'
    return {'number': number, 'state': state, 'title': title(key) if ttl is None else ttl, 'body': text, 'user': None if login is None else {'login': login, 'type': kind}, **({'_auto': True} if auto else {})}


# ---- evidence ---------------------------------------------------------------------------------------------------------------------
def rv(uid, state='APPROVED', at='2026-11-09T10:00:00Z', commit_id=HEAD, rid=None):
    return {'id': rid or uid * 100 + len(state), 'user': {'id': uid}, 'state': state, 'commit_id': commit_id, 'submitted_at': at}
def entry(number=7, author=1001, merged='2026-11-09T12:00:00Z', started='2026-11-09T09:00:00Z', reviews=(), head=HEAD):
    return {'pull': {'number': number, 'user': None if author is None else {'id': author}, 'head': {'sha': head}, 'merged_at': merged}, 'started': started, 'reviews': list(reviews)}
NOPULL = {'pull': None, 'started': None, 'reviews': []}


def case(cid, note, commits, *, head=None, frm=None, adopted=False, since=None, evidence=None, evidence_raw=None, evidence_hex=None, issues=None, issues_raw=None,
         now=NOW, plan=None, error=None):
    """error: ('evidence' | 'issues', reason), or ('message', text)."""
    CASES.append(dict(id=cid, note=note, commits=commits, head=head, frm=frm, adopted=adopted, since=since, evidence=evidence, evidence_raw=evidence_raw, evidence_hex=evidence_hex,
                      issues=issues, issues_raw=issues_raw, now=now, plan=plan, error=error))


# ---- trees and changes ------------------------------------------------------------------------------------------------------------------
def owned(approvals=1, owners='[alice/1001, bob/1002]', extra=None, covers=None):
    return {**W, SET: f'owners: {owners}\napprovals: {approvals}\n' + (f'approval-covers: {covers}\n' if covers else ''), PIN: 'version: 1\n', **(extra or {})}
ROOT = lambda tree=None: commit('c0', dump(tree if tree is not None else owned()))
PINCHG = put(PIN, 'version: 2\n')
PULL7 = 'Merge pull request #7 from a/b'
TAMPER = rput(2, rec(2, 'accepted', True).replace('- Rule 2.', '- Rule 2, changed.'))
TAMPER2 = rput(2, rec(2, 'accepted', True).replace('- Rule 2.', '- Rule 2, changed twice.'))
EDIT4 = rput(4, rec(4, 'rejected', consequences='- Edited.'))
DEL3 = [drop(f'{D}/{name(3)}'), index([r for r in ROWS if r[0] != 3])]
TWO = f'{D}/{name(2)}'
SIMPLE = [ROOT(), commit('c1', [PINCHG], message=PULL7)]
PINDETAIL = lambda have='0', need='1': f'pin {PIN}: {have} of {need} approvals'
PINV = lambda detail: lv('@c1@', 'commit', None, 'A-03', detail)


def single(detail, judged=1):
    return PLAN('@c1@', '@c0@', judged, 1, [OPEN([PINV(detail)])])


def sim(cid, note, ev, plan, tree=None, **kw):
    case(cid, note, [ROOT(tree)] + [SIMPLE[1]], frm='c0', evidence={'@c1@': ev}, plan=plan, **kw)


# ---- group a: where the audit starts ------------------------------------------------------------------------------------------------------
SETTXT = 'owners: [alice/1001]\n'
A_HIST = lambda: [commit('c0', dump(W)), commit('c1', DEL3), commit('c2', [put(SET, SETTXT)]), commit('c3', [EDIT4])]
case('a01-adopted-starts-at-the-settings', 'Record 3 is deleted before the settings file exists. With --adopted the audit starts at the commit that adds the file: only the last commit is judged.',
     A_HIST(), adopted=True, plan=PLAN('@c3@', '@c2@', 1, 0))
V_DEL = [lv('@c1@', 'commit', None, 'V-08'), lv('@c1@', 'commit', '0003-third.md', 'P-01')]
case('a02-from-the-first-commit-judges-the-same-history', 'The same history from its first commit: the deletion is judged, one issue for the gap in the numbers and one for the record.',
     A_HIST(), frm='c0', plan=PLAN('@c3@', '@c0@', 3, 2, [OPEN([V_DEL[0]]), OPEN([V_DEL[1]])]))
case('a03-no-commit-holds-the-settings', 'A history in which the settings file never exists is not an adopted repository.', [commit('c0', dump(W)), commit('c1', [EDIT4])], adopted=True,
     error=('message', 'no commit of the history holds .github/record-keeper/settings.yml'))
case('a04-the-settings-are-in-the-first-commit', 'The first commit holds the file: it is the start, and it is not judged.', [ROOT(), commit('c1', [EDIT4])], adopted=True, plan=PLAN('@c1@', '@c0@', 1, 0))
case('a05-a-link-is-not-the-file', 'The file is first a symbolic link and then a file: the start is the commit where it is a file.',
     [commit('c0', dump(W)), commit('c1', [{'symlink': SET, 'target': 'elsewhere'}]), commit('c2', [put(SET, SETTXT)]), commit('c3', [EDIT4])], adopted=True, plan=PLAN('@c3@', '@c2@', 1, 0))
case('a06-deleted-and-added-again', 'The file is added, deleted and added again: the start is the first time.',
     [commit('c0', dump(W)), commit('c1', [put(SET, SETTXT)]), commit('c2', [drop(SET)]), commit('c3', [put(SET, SETTXT)]), commit('c4', [EDIT4])], adopted=True, plan=PLAN('@c4@', '@c1@', 3, 0))

# ---- group b: acts against the evidence -----------------------------------------------------------------------------------------------------
sim('b01-the-author-is-an-owner', 'The author is an owner: the author counts, so one approval of one is met.', entry(author=1001), PLAN('@c1@', '@c0@', 1, 0))
sim('b02-no-owner-approved', 'The author is nobody the settings name and nobody reviewed.', entry(author=9999), single(PINDETAIL()))
sim('b03-an-owner-approved-the-head', 'An owner approved the head commit of the pull request, before the merge.', entry(author=9999, reviews=[rv(1002)]), PLAN('@c1@', '@c0@', 1, 0))
sim('b04-approved-an-earlier-head', 'The approval names another commit than the head of the pull request.', entry(author=9999, reviews=[rv(1002, commit_id=OLD)]), single(PINDETAIL()))
sim('b05-approved-after-the-merge', 'The approval came one second after the merge: it does not count.', entry(author=9999, reviews=[rv(1002, at='2026-11-09T12:00:01Z')]), single(PINDETAIL()))
sim('b06-approved-at-the-second-of-the-merge', 'The approval came in the second of the merge: it counts.', entry(author=9999, reviews=[rv(1002, at='2026-11-09T12:00:00Z')]), PLAN('@c1@', '@c0@', 1, 0))
sim('b07-changes-requested-later', 'An owner approved and then asked for changes before the merge.', entry(author=9999, reviews=[rv(1002, at='2026-11-09T10:00:00Z'), rv(1002, 'CHANGES_REQUESTED', at='2026-11-09T11:00:00Z')]), single(PINDETAIL()))
sim('b08-changes-requested-after-the-merge', 'The request for changes came after the merge: it is left out, and the approval stands.',
    entry(author=9999, reviews=[rv(1002, at='2026-11-09T10:00:00Z'), rv(1002, 'CHANGES_REQUESTED', at='2026-11-09T13:00:00Z')]), PLAN('@c1@', '@c0@', 1, 0))
sim('b09-no-pull-request', 'The act reached the branch some other way: no pull request contains the commit.', NOPULL, single(f'pin {PIN}: no pull request'))
sim('b10-two-approvals-needed', 'Two approvals are needed and one owner gave one.', entry(author=9999, reviews=[rv(1002)]), single(PINDETAIL('1', '2')), tree=owned(approvals=2))
sim('b11-the-author-was-deleted', 'The account of the author is gone (user is null): nobody counts as the author.', entry(author=None), single(PINDETAIL()))
case('b12-two-acts-one-issue', 'A change of the pin and of the workflow, both unapproved: two violations of one key, so one issue with two lines.',
     [ROOT(), commit('c1', [PINCHG, put(WF, 'name: Records integrity\n')], message=PULL7)], frm='c0', evidence={'@c1@': entry(author=9999)},
     plan=PLAN('@c1@', '@c0@', 1, 2, [OPEN([PINV(PINDETAIL()), lv('@c1@', 'commit', None, 'A-03', f'workflow {WF}: 0 of 1 approvals')])]))

OWN3 = put(SET, 'owners: [alice/1001, bob/1002, carol/1003]\napprovals: 1\n')
def owners_case(cid, note, ev, plan):
    case(cid, note, [ROOT(), commit('c1', [OWN3], message=PULL7)], frm='c0', evidence={'@c1@': ev}, plan=plan)
BOB_LATE = [rv(1002, at='2026-11-09T11:00:00Z')]
OWNV = lambda reason: PLAN('@c1@', '@c0@', 1, 1, [OPEN([lv('@c1@', 'commit', None, 'A-03', f'owners {SET}: {reason}')])])
owners_case('b13-new-owner-all-approved-and-waited', 'A third owner is added: every owner of the base approved, and the last approval came more than seven days after the check started.',
            entry(author=1001, started='2026-11-01T00:00:00Z', reviews=BOB_LATE), PLAN('@c1@', '@c0@', 1, 0))
owners_case('b14-new-owner-exactly-seven-days', 'Exactly 168 hours between the start and the last approval.', entry(author=1001, started='2026-11-02T11:00:00Z', reviews=BOB_LATE), PLAN('@c1@', '@c0@', 1, 0))
owners_case('b15-new-owner-one-second-short', 'One second short of seven days: 167 whole hours.', entry(author=1001, started='2026-11-02T11:00:01Z', reviews=BOB_LATE), OWNV('167h of 168h'))
owners_case('b16-new-owner-too-soon', 'The owners approved two hours after the check started.', entry(author=1001, started='2026-11-09T09:00:00Z', reviews=BOB_LATE), OWNV('2h of 168h'))
owners_case('b17-new-owner-no-clock', 'The check never ran on the head: there is no start.', entry(author=1001, started=None, reviews=BOB_LATE), OWNV('no clock'))
owners_case('b18-new-owner-one-owner-missing', 'Only the author of the two owners counts.', entry(author=1001, started='2026-11-01T00:00:00Z'), OWNV('1 of 2 owners'))
case('b19-no-owners-no-bar', 'The settings of the base name nobody: the settings act is met by nobody either.', [ROOT(owned(approvals=1, owners='[]')), commit('c1', [OWN3], message=PULL7)], frm='c0',
     evidence={'@c1@': entry(author=1001, started='2026-11-01T00:00:00Z')},
     plan=PLAN('@c1@', '@c0@', 1, 2, [OPEN([lv('@c1@', 'commit', None, 'A-03', f'owners {SET}: no owners'), lv('@c1@', 'commit', None, 'A-03', f'settings {SET}: 0 of 1 approvals')])]))

def H(lines): return 'sha256:' + __import__('hashlib').sha256(('\n'.join(lines) + '\n').encode()).hexdigest()
def sl(n, status='accepted', **kw): return g1.seal_g1(rec(n, status, **kw).encode())
def ent(n, prev_hash, prev_seal, seal, reason='Fixed a typo.', date='2026-11-08'):
    return [f'### Erratum {n}', '', f'- date: {date}', f'- previous entry: {prev_hash}', f'- previous seal: {prev_seal}', f'- seal: {seal}', f'- reason: {reason}']
def dev(n, cite, reason='A one-off.', date='2026-11-08'): return [f'### Deviation {n}', '', f'- date: {date}', f'- case: {cite}', f'- reason: {reason}']
def txt(entries): return '\n\n'.join('\n'.join(e) for e in entries)
C1 = '- Effect 2, corrected.'
E1 = ent(1, 'none', sl(2), sl(2, consequences=C1))
ERRATUM = rput(2, rec(2, 'accepted', sl(2, consequences=C1), consequences=C1, errata=txt([E1])))
def erratum_case(cid, note, started, plan):
    case(cid, note, [ROOT(), commit('c1', [ERRATUM], message=PULL7)], frm='c0', evidence={'@c1@': entry(author=1001, started=started)}, plan=plan)
P13 = lambda detail: PLAN('@c1@', '@c0@', 1, 1, [OPEN([lv('@c1@', 'commit', name(2), 'P-13', detail)])])
erratum_case('b20-erratum-too-soon', 'An erratum that changes the seal, merged one hour after the check started: the 48 hours of the pull request check are judged again.', '2026-11-09T11:00:00Z', P13('1h of 48h'))
erratum_case('b21-erratum-exactly-48-hours', 'Exactly 48 hours is enough.', '2026-11-07T12:00:00Z', PLAN('@c1@', '@c0@', 1, 0))
erratum_case('b22-erratum-one-second-short', 'One second short of 48 hours: 47 whole hours.', '2026-11-07T12:00:01Z', P13('47h of 48h'))
erratum_case('b23-erratum-without-a-start', 'The check never ran on the head: no clock.', None, P13('no clock'))

def readme_gens(rows, gens):
    out = ['# Decision records', '', 'Some words about the records.', '', '## Generations', '', '| Generation | Record | Status |', '| - | - | - |']
    out += [f'| {g} | [{n:04d}]({name(n)}) | {status} |' for g, n, status in gens]
    out += ['', '## Index', '', '| # | Title | Status |', '| - | - | - |']
    out += [f'| {n:04d} | [{L.title(n)}]({name(n)}) | {status} |' for n, status in rows]
    return '\n'.join(out) + '\n'
GENS = [('g1', 1, 'accepted')]
AROWS = [(1, 'superseded by 0007'), (2, 'accepted'), (3, 'proposed'), (4, 'rejected'), (5, 'superseded by 0006'), (6, 'accepted'), (7, 'accepted')]
PROTO = owned(extra={f'{D}/README.md': readme_gens(ROWS, GENS)})
def amend(**kw): return [rput(1, with_status(1, 'superseded by 0007')), rput(7, rec(7, 'accepted', True, supersedes=[1], **kw)), put(f'{D}/README.md', readme_gens(AROWS, GENS))]
AMEND7 = f'{D}/{name(7)}'
def amend_case(cid, note, ev, plan, **kw):
    case(cid, note, [ROOT(PROTO), commit('c1', amend(**kw), message=PULL7)], frm='c0', evidence={'@c1@': ev}, plan=plan)
amend_case('b24-amendment-approved-and-waited', 'A record that replaces the protocol record: every owner approved, eight days after the start.', entry(author=1001, started='2026-11-01T00:00:00Z', reviews=BOB_LATE), PLAN('@c1@', '@c0@', 1, 0))
amend_case('b25-amendment-too-soon', 'The same, two days after the start: an act of a record, so the issue is that of record 7.', entry(author=1001, started='2026-11-09T09:00:00Z', reviews=BOB_LATE),
           PLAN('@c1@', '@c0@', 1, 1, [OPEN([lv('@c1@', 'commit', name(7), 'A-03', f'amendment {AMEND7}: 2h of 168h')])]))
amend_case('b26-amendment-waived', 'With the reason in emergency the seven days are waived, and a missing start does not matter; the owners must all approve.', entry(author=1001, started=None, reviews=BOB_LATE),
           PLAN('@c1@', '@c0@', 1, 0), keys='emergency: The hash function is broken.')
amend_case('b27-amendment-waived-one-owner-missing', 'Waived, but only the author of the two owners approved.', entry(author=1001, started=None),
           PLAN('@c1@', '@c0@', 1, 1, [OPEN([lv('@c1@', 'commit', name(7), 'A-03', f'amendment {AMEND7}: 1 of 2 owners')])]), keys='emergency: The hash function is broken.')

def amend_table(**kw): return amend(**kw)[:2] + [put(f'{D}/README.md', readme_gens(AROWS, GENS + [('g2', 7, 'accepted')]))]
case('b27a-the-waiver-is-for-one-act', 'The record that replaces the protocol record has the reason in emergency and the table of generations changes too: the first act is waived and the second is not, and without a start it has no clock. The reason is that of its own act, and the table is not a record, so the issue is that of no record.',
     [ROOT(PROTO), commit('c1', amend_table(keys='emergency: The hash function is broken.'), message=PULL7)], frm='c0', evidence={'@c1@': entry(author=1001, started=None, reviews=BOB_LATE)},
     plan=PLAN('@c1@', '@c0@', 1, 1, [OPEN([lv('@c1@', 'commit', None, 'A-03', f'amendment {D}/README.md: no clock')])]))

ACC7 = [rput(7, rec(7, 'accepted', True)), index(ROWS + [(7, 'accepted')])]
NOTE7 = rput(7, rec(7, 'accepted', True, deviations=txt([dev(1, 'commit @c1@')])))
ACC7_V = lv('@c1@', 'commit', name(7), 'A-03', f'accept {D}/{name(7)}: no pull request')
case('b28-an-acceptance-with-no-pull-request', 'A record is accepted by a push: the issue is that of the record.', [ROOT(), commit('c1', ACC7)], frm='c0', evidence={'@c1@': NOPULL},
     plan=PLAN('@c1@', '@c0@', 1, 1, [OPEN([ACC7_V])]))
case('b29-a-note-excuses-the-violation', 'The record gets a note that names the commit; the note itself is an act, approved by its author. The violation is excused and no issue is opened.',
     [ROOT(), commit('c1', ACC7), commit('c2', [NOTE7], message=PULL7)], frm='c0', evidence={'@c1@': NOPULL, '@c2@': entry(author=1001)},
     plan=PLAN('@c2@', '@c0@', 2, 0, excused=1))
case('b30-the-note-is-not-approved-either', 'The same, and the commit that adds the note was pushed too: the first violation is excused, the second is not.',
     [ROOT(), commit('c1', ACC7), commit('c2', [NOTE7])], frm='c0', evidence={'@c1@': NOPULL, '@c2@': NOPULL},
     plan=PLAN('@c2@', '@c0@', 2, 1, [OPEN([lv('@c2@', 'commit', name(7), 'A-03', f'deviation {D}/{name(7)}: no pull request')])], excused=1))
case('b31-evidence-for-a-commit-without-an-act-is-ignored', 'An entry for a commit that carries no act is not read for anything.', [ROOT(), commit('c1', [EDIT4])], frm='c0',
     evidence={'@c1@': entry(author=9999), '@c0@': NOPULL}, plan=PLAN('@c1@', '@c0@', 1, 0))
case('b32-no-act-no-evidence', 'An empty evidence file is enough when no commit carries an act.', [ROOT(), commit('c1', [EDIT4])], frm='c0', evidence={}, plan=PLAN('@c1@', '@c0@', 1, 0))
case('b33-an-entry-is-missing', 'A commit carries an act and the evidence has no entry for it: an error, not a violation.', SIMPLE, frm='c0', evidence={},
     error=('message', 'no evidence for the commit @c1@'))
case('b34-without-evidence-the-acts-are-not-judged', 'No evidence file: the audit lists the acts and judges nothing about them, as before.', SIMPLE, frm='c0', plan=PLAN('@c1@', '@c0@', 1, 0))

# ---- group c: an evidence file that does not fit --------------------------------------------------------------------------------------------
def bad(cid, note, reason, **kw):
    case(cid, note, SIMPLE, frm='c0', error=('evidence', reason), **kw)
GOOD = lambda **over: {'@c1@': {**entry(), **over}}
bad('c01-not-json', 'Not one JSON document.', 'is not one JSON document', evidence_raw='{')
bad('c02-not-utf-8', 'Not UTF-8.', 'is not one JSON document', evidence_hex='ff7b7d')
bad('c03-a-list', 'The document is a list.', 'is not an object', evidence_raw='[]')
bad('c04-null', 'The document is null.', 'is not an object', evidence_raw='null')
bad('c05-short-key', 'A key that is not a commit id.', 'abc: is not a full commit id', evidence={'abc': entry()})
bad('c06-upper-case-key', 'A commit id in upper case.', 'ABCDEFABCDEFABCDEFABCDEFABCDEFABCDEFABCD: is not a full commit id', evidence={'ABCDEFABCDEFABCDEFABCDEFABCDEFABCDEFABCD': entry()})
bad('c07-control-in-key', 'A key with a control character is shown escaped.', 'a\\u{a}b: is not a full commit id', evidence={'a\nb': entry()})
bad('c08-value-not-an-object', 'A value that is a number.', '@c1@: is not an object with the keys pull, reviews and started', evidence={'@c1@': 1})
bad('c09-key-missing', 'No started.', '@c1@: is not an object with the keys pull, reviews and started', evidence={'@c1@': {'pull': None, 'reviews': []}})
bad('c10-key-extra', 'A fourth key.', '@c1@: is not an object with the keys pull, reviews and started', evidence=GOOD(extra=1))
bad('c11-pull-not-an-object', 'pull is a number.', '@c1@: pull: is not null or an object', evidence=GOOD(pull=5))
bad('c12-number-zero', 'The number is 0.', '@c1@: pull: number is not a positive integer', evidence={'@c1@': {**entry(), 'pull': {**entry()['pull'], 'number': 0}}})
bad('c13-number-text', 'The number is text.', '@c1@: pull: number is not a positive integer', evidence={'@c1@': {**entry(), 'pull': {**entry()['pull'], 'number': '7'}}})
bad('c14-number-fraction', 'The number is not whole.', '@c1@: pull: number is not a positive integer', evidence={'@c1@': {**entry(), 'pull': {**entry()['pull'], 'number': 1.5}}})
bad('c15-user-text', 'user is text.', '@c1@: pull: user is neither null nor an object with a positive integer id', evidence={'@c1@': {**entry(), 'pull': {**entry()['pull'], 'user': 'alice'}}})
bad('c16-user-id-zero', 'The id of the user is 0.', '@c1@: pull: user is neither null nor an object with a positive integer id', evidence={'@c1@': {**entry(), 'pull': {**entry()['pull'], 'user': {'id': 0}}}})
bad('c17-head-missing', 'No head.', '@c1@: pull: head.sha is not a full commit id', evidence={'@c1@': {**entry(), 'pull': {k: v for k, v in entry()['pull'].items() if k != 'head'}}})
bad('c18-head-short', 'A short sha.', '@c1@: pull: head.sha is not a full commit id', evidence={'@c1@': {**entry(), 'pull': {**entry()['pull'], 'head': {'sha': 'abc123'}}}})
bad('c19-merged-at-missing', 'Not merged: no time.', '@c1@: pull: merged_at is not a time like 2026-11-07T12:00:00Z', evidence={'@c1@': {**entry(), 'pull': {**entry()['pull'], 'merged_at': None}}})
bad('c20-merged-at-not-a-day', 'A day that does not exist.', '@c1@: pull: merged_at is not a time like 2026-11-07T12:00:00Z', evidence={'@c1@': {**entry(), 'pull': {**entry()['pull'], 'merged_at': '2026-02-30T00:00:00Z'}}})
bad('c21-started-text', 'started is not a time.', '@c1@: started: is neither null nor a time like 2026-11-07T12:00:00Z', evidence=GOOD(started='yesterday'))
bad('c22-started-with-offset', 'A time with an offset instead of Z.', '@c1@: started: is neither null nor a time like 2026-11-07T12:00:00Z', evidence=GOOD(started='2026-11-09T09:00:00+00:00'))
bad('c23-reviews-not-a-list', 'reviews is an object.', '@c1@: reviews: is not a list', evidence=GOOD(reviews={}))
bad('c24-a-review-does-not-fit', 'A review without a state.', '@c1@: reviews: entry 2: state is not text', evidence=GOOD(reviews=[rv(1002), {'id': 5, 'user': {'id': 1}}]))
bad('c25-the-first-key-is-reported', 'Two bad entries: the one with the smaller key (as bytes) is reported.', '0000000000000000000000000000000000000000: started: is neither null nor a time like 2026-11-07T12:00:00Z',
    evidence={'ffffffffffffffffffffffffffffffffffffffff': {**entry(), 'pull': 5}, '0000000000000000000000000000000000000000': {**entry(), 'started': 5}})
case('c26-a-whole-number-written-with-a-fraction', 'The number 7.0 is a whole number.', SIMPLE, frm='c0', evidence_raw='{"@c1@": {"pull": {"number": 7.0, "user": {"id": 1001}, "head": {"sha": "%s"}, "merged_at": "2026-11-09T12:00:00Z"}, "started": null, "reviews": []}}' % HEAD,
     plan=PLAN('@c1@', '@c0@', 1, 0))
case('c27-reviews-in-pages', 'The reviews as a list of pages.', SIMPLE, frm='c0', evidence={'@c1@': {**entry(author=9999), 'reviews': [[rv(1002)], []]}}, plan=PLAN('@c1@', '@c0@', 1, 0))
bad('c28-invisible-characters-in-a-key', 'A key with a zero-width space, a word joiner and a soft hyphen is shown escaped: they have no mark of their own in a text, and `printable` writes all three.', 'a\\u{200b}b\\u{2060}c\\u{ad}d: is not a full commit id', evidence={'a\u200bb\u2060c\u00add': entry()})

# ---- group d: an issues file that does not fit ------------------------------------------------------------------------------------------------
def badi(cid, note, reason, **kw): case(cid, note, SIMPLE, frm='c0', error=('issues', reason), **kw)
OK_ISSUE = lambda **over: {'number': 1, 'state': 'open', 'title': 't', 'body': 'b', 'user': {'login': 'x', 'type': 'User'}, **over}
badi('d01-not-json', 'Not JSON.', 'is not one JSON document', issues_raw='[')
badi('d02-not-a-list', 'An object.', 'is not a list', issues_raw='{}')
badi('d03-mixed', 'A page and an issue.', 'mixes issues and pages', issues_raw='[[], {}]')
badi('d04-entry-not-an-object', 'A number as an entry.', 'entry 2: is not an object', issues=[OK_ISSUE(), 5])
badi('d05-number', 'A number of zero.', 'entry 1: number is not a positive integer', issues=[OK_ISSUE(number=0)])
badi('d06-state', 'A state that is neither.', 'entry 1: state is neither open nor closed', issues=[OK_ISSUE(state='all')])
badi('d07-title', 'A title that is not text.', 'entry 1: title is not text', issues=[OK_ISSUE(title=None)])
badi('d08-body', 'A body that is a number.', 'entry 1: body is neither null nor text', issues=[OK_ISSUE(body=5)])
badi('d09-user', 'A user without a type.', 'entry 1: user is neither null nor an object with the text login and type', issues=[OK_ISSUE(user={'login': 'x'})])
badi('d10-the-count-includes-pull-requests', 'A pull request comes first; the numbering still counts it.', 'entry 2: number is not a positive integer', issues=[{'pull_request': {}}, OK_ISSUE(number='x')])
case('d11-a-pull-request-need-not-fit', 'An entry with a pull_request key is not read any further.', SIMPLE, frm='c0', issues=[{'pull_request': {}, 'number': 'x'}], plan=PLAN('@c1@', '@c0@', 1, 0))
case('d12-issues-in-pages', 'Issues as a list of pages, an empty one among them.', SIMPLE, frm='c0', issues=[[OK_ISSUE()], []], plan=PLAN('@c1@', '@c0@', 1, 0))
case('d13-no-user-and-no-body', 'An issue of an account that is gone and without a body is read, and ignored.', SIMPLE, frm='c0', issues=[OK_ISSUE(user=None, body=None)], plan=PLAN('@c1@', '@c0@', 1, 0))

# ---- group e: what the plan does with the issues ------------------------------------------------------------------------------------------
TAMPERED = [ROOT(), commit('c1', [TAMPER])]
V02, V06 = lv('@c1@', 'commit', name(2), 'P-02', 'line 17'), lv('@c1@', 'commit', name(2), 'P-06', 'seal does not match')
K02, K06 = '0002:P-02', '0002:P-06'
def tamper_case(cid, note, issues, acts, **kw):
    case(cid, note, TAMPERED, frm='c0', issues=issues, plan=PLAN('@c1@', '@c0@', 1, 2, acts), **kw)
case('e01-nothing-found-nothing-planned', 'A clean history and no issues.', [ROOT(), commit('c1', [EDIT4])], frm='c0', issues=[], plan=PLAN('@c1@', '@c0@', 1, 0))
case('e02-no-from', 'Without a start every commit is judged, the first against an empty tree; the run record says there was no start.', [ROOT(), commit('c1', [EDIT4])], issues=[], plan=PLAN('@c1@', None, 2, 0))
tamper_case('e03-two-violations-two-issues', 'A sealed record edited by a push: two rules, so two issues, in the order of their keys.', [], [OPEN([V02]), OPEN([V06])])
tamper_case('e04-nothing-to-change', 'Both issues exist and say exactly what the audit would write: nothing is done, and the run still fails.',
            [issue(11, K02, violations=[V02]), issue(12, K06, violations=[V06])], [])
tamper_case('e05-the-body-differs', 'An open issue with an older body is updated; the other is left alone.', [issue(11, K02), issue(12, K06, violations=[V06])], [UPDATE(11, [V02])])
tamper_case('e06-the-title-differs', 'Only the title differs.', [issue(11, K02, violations=[V02], ttl='Records: old title'), issue(12, K06, violations=[V06])], [UPDATE(11, [V02])])
tamper_case('e07-closed-issues-are-reopened', 'Two closed issues of one key: the one with the lowest number is reopened; the other stays closed.',
            [issue(20, K02, 'closed'), issue(15, K02, 'closed'), issue(12, K06, violations=[V06])], [REOPEN(15, [V02])])
tamper_case('e08-a-closed-issue-with-the-right-text', 'A closed issue is reopened also when its text is right.', [issue(9, K02, 'closed', violations=[V02]), issue(12, K06, violations=[V06])], [REOPEN(9, [V02])])
tamper_case('e09-duplicates', 'Two open issues of one key: the lower number is kept, the other is closed as a duplicate.',
            [issue(11, K02, violations=[V02]), issue(13, K02, violations=[V02]), issue(12, K06, violations=[V06])], [CLOSE(K02, 13, duplicate=11)])
tamper_case('e10-duplicates-and-an-old-body', 'The same, and the issue that is kept is out of date: it is updated, and the duplicate closed.',
            [issue(14, K02, violations=[V02]), issue(13, K02), issue(12, K06, violations=[V06])], [UPDATE(13, [V02]), CLOSE(K02, 14, duplicate=13)])
tamper_case('e11-three-duplicates', 'Three open issues: two are closed, in the order of their numbers.', [issue(5, K02, violations=[V02]), issue(8, K02, violations=[V02]), issue(6, K02, violations=[V02]), issue(12, K06, violations=[V06])],
            [CLOSE(K02, 6, duplicate=5), CLOSE(K02, 8, duplicate=5)])
tamper_case('e12-a-stranger-with-the-marker', 'An issue with the marker written by a person is not read: the audit opens its own.',
            [issue(11, K02, violations=[V02], login='mallory', kind='User'), issue(12, K06, violations=[V06])], [OPEN([V02])])
tamper_case('e13-a-user-named-like-the-bot', 'Right name, wrong kind of account.', [issue(11, K02, violations=[V02], kind='User'), issue(12, K06, violations=[V06])], [OPEN([V02])])
tamper_case('e14-another-bot', 'A bot, but another one.', [issue(11, K02, violations=[V02], login='dependabot[bot]'), issue(12, K06, violations=[V06])], [OPEN([V02])])
tamper_case('e15-no-account', 'An issue of an account that is gone.', [issue(11, K02, violations=[V02], login=None), issue(12, K06, violations=[V06])], [OPEN([V02])])
tamper_case('e16-pull-requests-are-not-issues', 'An entry with a pull_request key that carries the marker and the right text is a pull request, and does not count.',
            [{**issue(11, K02, violations=[V02]), 'pull_request': {}}, issue(12, K06, violations=[V06])], [OPEN([V02])])
tamper_case('e17-a-carriage-return-after-the-marker', 'The editor of GitHub may have made the line ending CRLF: the marker is still read, and the body is written again with line feeds.',
            [issue(11, K02, text=body(K02, [V02], line_of(V02)).replace(mark(K02) + '\n', mark(K02) + '\r\n', 1)), issue(12, K06, violations=[V06])], [UPDATE(11, [V02])])
tamper_case('e18-the-marker-must-be-the-whole-line', 'A marker followed by a space is not the marker.', [issue(11, K02, text=mark(K02) + ' \nold\n'), issue(12, K06, violations=[V06])], [OPEN([V02])])
tamper_case('e19-the-marker-must-be-the-first-line', 'A marker on the second line is not the marker.', [issue(11, K02, text='Look:\n' + body(K02, [V02], line_of(V02))), issue(12, K06, violations=[V06])], [OPEN([V02])])
tamper_case('e20-a-marker-that-is-not-a-key', 'A marker with text that is not a key of the audit.', [issue(11, K02, text='<!-- record-keeper:incident 0002:P-2 -->\nx\n'), issue(12, K06, violations=[V06])], [OPEN([V02])])
tamper_case('e21-a-key-that-no-longer-stands-is-closed', 'An open issue of a key with no violation is closed with the resolved text; a closed one is left alone.',
            [issue(30, '0009:P-02'), issue(31, '0008:P-02', 'closed'), issue(12, K06, violations=[V06]), issue(11, K02, violations=[V02])], [CLOSE('0009:P-02', 30)])
tamper_case('e22-a-key-with-no-violation-and-two-open-issues', 'Both are closed with the resolved text, not as duplicates.',
            [issue(31, '0009:P-02'), issue(30, '0009:P-02'), issue(12, K06, violations=[V06]), issue(11, K02, violations=[V02])], [CLOSE('0009:P-02', 30), CLOSE('0009:P-02', 31)])
tamper_case('e23-an-issue-of-a-stranger-is-never-closed', 'An open issue with an unknown key written by a person is not touched.',
            [issue(30, '0009:P-02', login='mallory', kind='User'), issue(12, K06, violations=[V06]), issue(11, K02, violations=[V02])], [])
case('e24-an-excused-violation-closes-the-issue', 'A note names the commit that broke the seal: both violations are excused, and the issues are closed.',
     [ROOT(), commit('c1', [TAMPER]), commit('c2', [rput(2, rec(2, 'accepted', True, deviations=txt([dev(1, 'commit @c1@')])).replace('- Rule 2.', '- Rule 2, changed.'))])], frm='c0',
     issues=[issue(11, K02, violations=[V02]), issue(12, K06, violations=[V06])], plan=PLAN('@c2@', '@c0@', 2, 0, [CLOSE(K02, 11), CLOSE(K06, 12)], excused=2))
case('e25-the-same-record-twice', 'The record is edited by two pushes. The second edit is of a record that no longer verifies, so only P-06 is repeated: its issue has a line for each commit, in the order of the history.',
     [ROOT(), commit('c1', [TAMPER]), commit('c2', [TAMPER2])], frm='c0', issues=[],
     plan=PLAN('@c2@', '@c0@', 2, 3, [OPEN([V02]), OPEN([V06, lv('@c2@', 'commit', name(2), 'P-06', 'seal does not match')])]))
case('e26-the-history-was-rewritten', 'The start is a commit that is not in the history: A-01, a violation of no file, shown as the history.', [ROOT(), commit('c1', [EDIT4])], frm=HEX0, issues=[],
     plan=PLAN('@c1@', HEX0, 2, 1, [OPEN([lv('@c1@', 'history', None, 'A-01', f'from {HEX0}')])]))
case('e27-a-violation-of-the-tip', 'The loss of a file happened before --since: the tip reports it, with the id of the head in the line.',
     [ROOT({**W, 'README.md': 'r\n', 'lib/c.js': 'c\n', f'{D}/{name(2)}': rec(2, 'accepted', True, keys='applies-to:\n  - README.md\n  - lib/*.js')}), commit('c1', [drop('README.md')]), commit('c2', [EDIT4])],
     frm='c0', since='@c1@', issues=[], plan=PLAN('@c2@', '@c0@', 1, 1, [OPEN([lv('@c2@', 'state', name(2), 'P-19', 'README.md')], head='@c2@')]))
case('e28-a-problem-of-the-settings', 'A settings file with an unknown key: the place is the file and the line.', [ROOT(), commit('c1', [put(SET, 'branches: [a]\n')])], frm='c0', issues=[],
     plan=PLAN('@c1@', '@c0@', 1, 1, [OPEN([lv('@c1@', 'commit', None, 'S-05', 'branches')], lines=[vline('@c1@', SET + ':1', 'S-05', 'branches')])]))
case('e29-a-file-that-is-not-a-record', 'A row of the index for a record that does not exist: the file is README.md, so the key says other.',
     [ROOT(), commit('c1', [index(ROWS + [(9, 'proposed')])])], frm='c0', issues=[], plan=PLAN('@c1@', '@c0@', 1, 1, [OPEN([lv('@c1@', 'commit', 'README.md', 'V-32')])]))
case('e30-a-character-that-hides-text', 'A workflow with a right-to-left override in its name: the line shows it as \\u{202e}.',
     [ROOT(), commit('c1', [put('.github/workflows/x‮.yml', 'name: Records integrity\n')])], frm='c0', issues=[],
     plan=PLAN('@c1@', '@c0@', 1, 1, [OPEN([lv('@c1@', 'commit', None, 'P-15', '.github/workflows/x‮.yml')])]))


# ---- the sentence for a record that has no seal line at all, and what resolves a violation -------------------------------------------------
# A record that says accepted and has no seal at the tip is the violation P-06 `no seal` (a repository that has installed the kit and has records from before): its issue
# says where the answer is. The same detail at a commit is a violation that sealing the record later does not take away: its issue says that only a note does. A key that has
# another detail of P-06 among its violations has no sentence about the first seal.
UNSEALED = {**owned(), f'{D}/{name(3)}': rec(3, 'accepted')}   # the kit is adopted at c0, so that the whole audit run can be played from the history to the requests
FIRST = [commit('c0', dump(UNSEALED)), commit('c1', [rput(7, rec(7)), index(ROWS + [(7, 'proposed')])])]
NS3 = lv('@c1@', 'state', name(3), 'P-06', 'no seal')
case('e31-a-record-without-a-seal-is-told-where-its-first-seal-comes-from', 'A record that says accepted and has no seal line is in the tree at the start: its issue has the sentence about the first seal, after the text of every issue.',
     FIRST, frm='c0', issues=[], plan=PLAN('@c1@', '@c0@', 1, 1, [OPEN([NS3], head='@c1@')]))
UNSEALED2 = {**UNSEALED, f'{D}/{name(8)}': rec(8, 'superseded by 0003'), f'{D}/{name(9)}': rec(9, 'accepted')}
NS8, NS9 = lv('@c1@', 'state', name(8), 'P-06', 'no seal'), lv('@c1@', 'state', name(9), 'P-06', 'no seal')
case('e32-each-record-without-a-seal-has-its-own-issue-with-the-sentence', 'Three records without a seal (accepted, superseded and accepted): three issues, each with the sentence.',
     [commit('c0', dump(UNSEALED2)), commit('c1', [rput(7, rec(7)), index(ROWS + [(7, 'proposed')])])], frm='c0', issues=[],
     plan=PLAN('@c1@', '@c0@', 1, 3, [OPEN([NS3], head='@c1@'), OPEN([NS8], head='@c1@'), OPEN([NS9], head='@c1@')]))
K03 = '0003:P-06'
case('e33-an-issue-of-the-earlier-text-is-updated-once', 'The open issue of the key has the text that every incident had before the audit said where it found a violation (the three ways, and no sentence about the first seal): it is updated once, with the number and the title the same.',
     FIRST, frm='c0', issues=[issue(11, K03, text=old_body(K03, line_of(NS3, head='@c1@')))], plan=PLAN('@c1@', '@c0@', 1, 1, [UPDATE(11, [NS3], head='@c1@')]))
case('e34-an-issue-with-the-sentence-is-left-alone', 'The open issue of the key already has the text with the sentence: nothing is done, and the run still fails.',
     FIRST, frm='c0', issues=[issue(11, K03, violations=[NS3], head='@c1@')], plan=PLAN('@c1@', '@c0@', 1, 1, []))
case('e35-a-closed-issue-is-reopened-with-the-sentence', 'A closed issue of the key, with the earlier text and its sentence about the first seal, is reopened with the text that says where the audit found the violation.',
     FIRST, frm='c0', issues=[issue(11, K03, 'closed', text=old_body(K03, line_of(NS3, head='@c1@'), first_seal=True))], plan=PLAN('@c1@', '@c0@', 1, 1, [REOPEN(11, [NS3], head='@c1@')]))
case('e36-the-seals-are-merged-and-the-issue-is-closed', 'The record has its seal at the tip: no violation stands, and the open issue is closed with the resolved text.',
     [commit('c0', dump(UNSEALED)), commit('c1', [rput(3, rec(3, 'accepted', True)), index([(r[0], 'accepted') if r[0] == 3 else r for r in ROWS])])], frm='c0', issues=[issue(11, K03, violations=[NS3], head='@c1@')],
     plan=PLAN('@c1@', '@c0@', 1, 0, [CLOSE(K03, 11)]))
LOST = [ROOT(), commit('c1', [rput(2, rec(2, 'accepted'))])]
case('e37-a-record-that-lost-its-seal-in-a-change', 'A push removes the seal line of a sealed record. Its P-06 is a `no seal` too, but it is found at the commit and not at the tip: the key has the sentence for a commit (only a note excuses it), not the one about the first seal. So has the other key, P-02.',
     LOST, frm='c0', issues=[], plan=PLAN('@c1@', '@c0@', 1, 2, [OPEN([lv('@c1@', 'commit', name(2), 'P-02', 'line 6')]), OPEN([lv('@c1@', 'commit', name(2), 'P-06', 'no seal')])]))
case('e38-a-key-that-has-another-detail-of-p-06-has-no-sentence', 'The seal of a record is broken by a push (`seal does not match`), and the next push removes the seal line (`no seal`): the key holds both, and a record that once had a seal is not told that it has never been sealed.',
     [ROOT(), commit('c1', [TAMPER]), commit('c2', [rput(2, rec(2, 'accepted'))])], frm='c0', issues=[],
     plan=PLAN('@c2@', '@c0@', 2, 3, [OPEN([V02]), OPEN([V06, lv('@c2@', 'commit', name(2), 'P-06', 'no seal')])]))

ACCEPTED_BARE = rput(3, rec(3, 'accepted'))
ROWS_3 = index([(r[0], 'accepted') if r[0] == 3 else r for r in ROWS])
NB3 = lv('@c1@', 'commit', name(3), 'P-06', 'no seal')
case('e39-sealing-a-record-later-does-not-close-the-violation-at-its-commit', 'A push sets a record to accepted with no seal (P-06 at that commit) and a later commit gives it its seal: the tip is clean, the violation at the first commit stays, and the open issue is left as it is (the opposite of e36, where the record was unsealed before the kit).',
     [ROOT(), commit('c1', [ACCEPTED_BARE, ROWS_3]), commit('c2', [rput(3, rec(3, 'accepted', True))])], frm='c0', issues=[issue(11, K03, violations=[NB3])], plan=PLAN('@c2@', '@c0@', 2, 1, []))
def dev(n, case, reason='A one-off.', date='2026-11-08'): return [f'### Deviation {n}', '', f'- date: {date}', f'- case: {case}', f'- reason: {reason}']
def txt(entries): return '\n\n'.join('\n'.join(e) for e in entries)
case('e42-a-note-does-not-close-a-violation-of-the-tip', 'The record with no seal at the start (as in e31) gets a note that cites the commit after the start: the note is judged as a note and the record still has no seal at the tip, so the violation stands, nothing is excused and the open issue is left as it is. Only the seal closes it (e36).',
     [commit('c0', dump(UNSEALED)), commit('c1', [rput(7, rec(7)), index(ROWS + [(7, 'proposed')])]), commit('c2', [rput(3, rec(3, 'accepted', deviations=txt([dev(1, 'commit @c1@')]))), index([(r[0], 'accepted') if r[0] == 3 else r for r in ROWS + [(7, 'proposed')]])])],
     frm='c0', issues=[issue(11, K03, violations=[NS3], head='@c2@')], plan=PLAN('@c2@', '@c0@', 2, 1, []))
OTHER3 = f'{D}/{name(3, "other")}'
RENAMED_ROWS = [(n, s_, 'other') if n == 3 else (n, s_) for n, s_ in ROWS]
case('e40-a-number-comes-back-under-another-name', 'Record 3 is deleted (P-01 of a record, and the gap in the numbers, which has no record) and a record 3 with another name is added (A-02 of the register, at the commit that adds it): three keys, the first with the sentence for a violation that is not of a record, the other two with the one for a commit.',
     [ROOT(), commit('c1', DEL3), commit('c2', [put(OTHER3, rec(3)), index(RENAMED_ROWS)])], frm='c0', issues=[],
     plan=PLAN('@c2@', '@c0@', 2, 3, [OPEN([lv('@c1@', 'commit', None, 'V-08')]), OPEN([lv('@c2@', 'register', name(3, 'other'), 'A-02', f'0003: {name(3)} -> {name(3, "other")}')]), OPEN([lv('@c1@', 'commit', name(3), 'P-01')])]))
tamper_case('e41-an-open-issue-of-the-earlier-text-is-updated-once', 'An open issue of a violation at a commit has the text that every incident had before the audit said where it found a violation: it is updated once, and the other issue, which has the new text, is left alone.',
            [issue(11, K02, text=old_body(K02, line_of(V02))), issue(12, K06, violations=[V06])], [UPDATE(11, [V02])])


# ---- the text of a repository in a violation line: the place and the detail are each one code span, with the escapes of the revert writer (docs/audit-effects.md) ----------------
# No other case of this file has an @, a number or a backtick in a name or in a detail. The lines of the revert, which write the same texts in spans too, are added to each body by the
# builder, as for every case; the names and the lines of the settings below are invented.
STRAY_NAME = '@octocat #12 `x`.txt'
case('e43-a-stray-file-with-a-mention-a-number-and-a-backtick-in-its-name', 'A push adds a file to the records folder whose name has a mention, a number and a backtick (V-05): the place of the violation is one code span with the @ written \\u{40} and the backtick \\u{60}, and the number stays inside it.',
     [ROOT(), commit('c1', [put(f'{D}/{STRAY_NAME}', 'a\n')])], frm='c0', issues=[],
     plan=PLAN('@c1@', '@c0@', 1, 1, [OPEN([lv('@c1@', 'commit', STRAY_NAME, 'V-05')])]))
SET_LINE = 'not yaml #12 see [x](http://example.com)'
SET_HOSTILE = lambda tail='': f'owners: [alice/1001, bob/1002]\napprovals: 1\n{SET_LINE}\n{tail}'
case('e44-a-line-of-the-settings-that-is-not-yaml-has-a-number-and-a-link', 'A line of the settings that is no setting (S-03) has a number and a link in it, and a push changes the file: the detail is one code span, the same text in the violation line and in the line of the revert (the check refuses the revert for the same line of the settings of the first parent).',
     [ROOT(owned(extra={SET: SET_HOSTILE()})), commit('c1', [put(SET, SET_HOSTILE('# changed\n'))])], frm='c0', issues=[],
     plan=PLAN('@c1@', '@c0@', 1, 1, [OPEN([lv('@c1@', 'commit', None, 'S-03', SET_LINE)], lines=[vline('@c1@', SET + ':3', 'S-03', SET_LINE)])]))
WF_HOSTILE = '.github/workflows/@octocat-#12-`x`-records-integrity.yml'
case('e45-a-workflow-whose-name-has-a-mention-a-number-and-a-backtick', 'A workflow other than the kit\'s that names the check (P-15) has an @, a number and a backtick in its path: the detail is one code span, and so is the folder, which is the place of a violation that has no file.',
     [ROOT(), commit('c1', [put(WF_HOSTILE, 'name: Test\n')])], frm='c0', issues=[],
     plan=PLAN('@c1@', '@c0@', 1, 1, [OPEN([lv('@c1@', 'commit', None, 'P-15', WF_HOSTILE)])]))


# ---- the 20 code points that the library showed as they are until the kit had one `printable` (docs/revert.md, "The characters that `printable` writes") --------------------------------
# One name for each group of the 20, written with \u escapes so that this file holds no invisible character: the soft hyphen, the Mongolian vowel separator, the zero-width space and the
# two joiners, the word joiner with the invisible operators, the deprecated format characters, and the three annotation marks. Every name is a stray file of the records folder (V-05). U+2065 is in
# the line of the settings of e47 and not in a name: it is not assigned, and a file system (macOS) refuses it in a name, which the second implementation needs to write the file.
INVISIBLE = ['soft\u00adhyphen.txt', 'mongolian\u180evowel.txt', 'zero\u200bwidth\u200cnon\u200djoiner.txt', 'word\u2060joiner\u2061\u2062\u2063\u2064.txt',
             'deprecated\u206a\u206b\u206c\u206d\u206e\u206f.txt', 'annotation\ufff9\ufffa\ufffb.txt']
case('e46-a-stray-file-with-each-of-the-twenty-invisible-code-points-in-its-name', 'A push adds six files to the records folder (V-05), one for each group of the 20 code points that the library showed as they are before the kit had one `printable`: the place of each violation is one code span with the code points written \\u{hex}.',
     [ROOT(), commit('c1', [put(f'{D}/{n}', 'a\n') for n in INVISIBLE])], frm='c0', issues=[],
     plan=PLAN('@c1@', '@c0@', 1, 6, [OPEN([lv('@c1@', 'commit', n, 'V-05') for n in sorted(INVISIBLE)])]))
SET_INVISIBLE = 'not yaml a\u00adb c\u180ed e\u200bf g\u2060h i\u2065j k\u206al m\ufff9n'
SET_INVISIBLE_TREE = lambda tail='': f'owners: [alice/1001, bob/1002]\napprovals: 1\n{SET_INVISIBLE}\n{tail}'
case('e47-a-line-of-the-settings-with-invisible-code-points', 'A line of the settings that is no setting (S-03) holds one code point of each group, and a push changes the file: the detail is one code span with them written \\u{hex}, the same text in the violation line and in the line of the revert.',
     [ROOT(owned(extra={SET: SET_INVISIBLE_TREE()})), commit('c1', [put(SET, SET_INVISIBLE_TREE('# changed\n'))])], frm='c0', issues=[],
     plan=PLAN('@c1@', '@c0@', 1, 1, [OPEN([lv('@c1@', 'commit', None, 'S-03', SET_INVISIBLE)], lines=[vline('@c1@', SET + ':3', 'S-03', SET_INVISIBLE)])]))
WF_INVISIBLE = '.github/workflows/x\u200b-records-integrity\u2060.yml'
case('e48-a-workflow-with-invisible-code-points-in-its-name', 'A workflow other than the kit\'s that names the check (P-15) has a zero-width space and a word joiner in its path: the detail is one code span with both written \\u{hex}, and so is the folder, which is the place of a violation that has no file.',
     [ROOT(), commit('c1', [put(WF_INVISIBLE, 'name: Test\n')])], frm='c0', issues=[],
     plan=PLAN('@c1@', '@c0@', 1, 1, [OPEN([lv('@c1@', 'commit', None, 'P-15', WF_INVISIBLE)])]))
K_OTHER = 'other:V-05'
EARLIER_INVISIBLE = ''.join(f"- @c1@: `{earlier_unsafe_text(f'{D}/{n}')}`: [V-05] {TEXT['V-05']}\n" for n in sorted(INVISIBLE[:2]))
case('e49-an-open-issue-that-shows-an-invisible-code-point-is-updated-once', 'The open issue of the key has the text that the library wrote for two of those names until 2026-12-25 (the soft hyphen and the Mongolian vowel separator as they are, in the code span): the first run after the update rewrites it, once, with the number and the title the same.',
     [ROOT(), commit('c1', [put(f'{D}/{n}', 'a\n') for n in INVISIBLE[:2]])], frm='c0',
     issues=[issue(11, K_OTHER, text=mark(K_OTHER) + '\n' + says('V-05', [lv('@c1@', 'commit', n, 'V-05') for n in INVISIBLE[:2]]) + '\n\n' + EARLIER_INVISIBLE)],
     plan=PLAN('@c1@', '@c0@', 1, 2, [UPDATE(11, [lv('@c1@', 'commit', n, 'V-05') for n in sorted(INVISIBLE[:2])])]))


# ---- group k: an approval that is carried (approval-covers: change, docs/approvals.md) ---------------------------------------------------------
# A pull request that is merged with a merge commit: c0 -> b1 (the change) on the branch; m1 (EDIT4, a file that the change does not touch) on main;
# b2 merges main into the branch; b3 follows when `later` is given; m2 merges the branch into main. The owner approved b1. The audit judges m2 against m1.
def merged(cid, note, ev, plan, tree, change=(PINCHG,), later=None, final=None):
    commits = [ROOT(tree), commit('b1', list(change), parents=['c0']), commit('m1', [EDIT4], parents=['c0']), commit('b2', [EDIT4], parents=['b1', 'm1'])]
    if later: commits.append(commit('b3', list(later), parents=['b2']))
    commits.append(commit('m2', list(change) + list(later or []), message=PULL7, parents=['m1', 'b3' if later else 'b2']))
    case(cid, note, commits, frm='c0', evidence={'@m2@': ev}, plan=plan)
KV = lambda detail, kind='pin', path=PIN, file=None: PLAN('@m2@', '@c0@', 2, 1, [OPEN([lv('@m2@', 'commit', file, 'A-03', f'{kind} {path}: {detail}')])])
BOB_B1 = [rv(1002, commit_id='@b1@')]
CHANGE2 = owned(approvals=2, covers='change')
merged('k01-a-merge-commit-carries-the-approval', 'With approval-covers: change at the first parent, the owner approved b1, the base branch was merged into the branch (b2, the head of the pull request) and the pull request was merged with a merge commit: b1 is in the history, is an ancestor of b2 and holds the file that the change changed, so the approval is carried and the act is met.',
       entry(author=1001, head='@b2@', reviews=BOB_B1), PLAN('@m2@', '@c0@', 2, 0), CHANGE2)
merged('k02-the-same-with-head-is-not-met', 'The same history and the same reviews, with the default (head) in the settings of the first parent: the approval is of an earlier commit, and the act is not met.',
       entry(author=1001, head='@b2@', reviews=BOB_B1), KV('1 of 2 approvals'), owned(approvals=2))
merged('k03-explicit-head-is-not-met', 'The same with head written out.',
       entry(author=1001, head='@b2@', reviews=BOB_B1), KV('1 of 2 approvals'), owned(approvals=2, covers='head'))
merged('k04-edited-after-the-approval', 'The branch changes the same file again (b3) after the approval: the file differs in b1, so nothing is carried.',
       entry(author=1001, head='@b3@', reviews=BOB_B1), KV('1 of 2 approvals'), CHANGE2, later=[put(PIN, 'version: 3\n')])
merged('k05-the-head-itself-is-approved', 'The owner approved the head of the pull request: it is approved as before, whatever the setting says.',
       entry(author=1001, head='@b2@', reviews=[rv(1002, commit_id='@b2@')]), PLAN('@m2@', '@c0@', 2, 0), owned(approvals=2))
merged('k06-changes-requested-after-the-approval', 'The owner asked for changes after the approval: the approval is gone, carried or not.',
       entry(author=1001, head='@b2@', reviews=BOB_B1 + [rv(1002, 'CHANGES_REQUESTED', '2026-11-09T11:00:00Z', '@b1@')]), KV('1 of 2 approvals'), CHANGE2)
merged('k07-a-commit-that-is-not-in-the-clone', 'The review names a commit that the repository does not hold: nothing is carried and nothing fails.',
       entry(author=1001, head='@b2@', reviews=[rv(1002, commit_id=OLD)]), KV('1 of 2 approvals'), CHANGE2)
merged('k08-the-pull-request-head-is-not-in-the-clone', 'The head of the pull request is a commit that the repository does not hold (as for a branch that was never fetched): no commit is an ancestor of it, so nothing is carried.',
       entry(author=1001, head=HEAD, reviews=BOB_B1), KV('1 of 2 approvals'), CHANGE2)
merged('k09-a-deleted-file', 'The change deletes the pin: the file is absent in b1 and absent in the merge commit, so the approval carries.',
       entry(author=1001, head='@b2@', reviews=BOB_B1), PLAN('@m2@', '@c0@', 2, 0), CHANGE2, change=[drop(PIN)])
merged('k10-an-act-of-the-settings', 'The settings of the first parent say change; the change adds an owner. The act settings (approvals 2: the author and an owner whose approval is carried) is met, and the act owners is not, because the bar counts the approvals of the head only.',
       entry(author=1001, head='@b2@', reviews=BOB_B1, started='2026-11-01T00:00:00Z'),
       PLAN('@m2@', '@c0@', 2, 1, [OPEN([lv('@m2@', 'commit', None, 'A-03', f'owners {SET}: 1 of 2 owners')])]), CHANGE2, change=[put(SET, 'owners: [alice/1001, bob/1002, carol/1003]\napprovals: 2\napproval-covers: change\n')])
SIBLING = [commit('c0', dump(CHANGE2)), commit('b1', [PINCHG], parents=['c0']), commit('x1', [PINCHG], parents=['c0']), commit('m1', [EDIT4], parents=['c0']), commit('b2', [EDIT4], parents=['b1', 'm1']),
           commit('m2', [PINCHG], message=PULL7, parents=['m1', 'b2'])]
case('k15-a-commit-that-is-not-an-ancestor', 'The owner approved x1, a commit that is in the repository and holds the very file that the change changed, but is not an ancestor of the head of the pull request (b2): nothing is carried.',
     SIBLING, frm='c0', evidence={'@m2@': entry(author=1001, head='@b2@', reviews=[rv(1002, commit_id='@x1@')])}, plan=KV('1 of 2 approvals'))
SETCHANGE = lambda covers: put(SET, 'owners: [alice/1001, bob/1002]\napprovals: 2\n' + (f'approval-covers: {covers}\n' if covers else ''))
merged('k16-the-pull-request-turns-the-setting-on', 'The settings of the first parent say head (written out); the pull request adds approval-covers: change and changes the pin, and the owner approved b1, which has both changes. The settings of the first parent decide: nothing is carried, and the acts of the settings and of the pin are not met.',
       entry(author=1001, head='@b2@', reviews=BOB_B1),
       PLAN('@m2@', '@c0@', 2, 2, [OPEN([lv('@m2@', 'commit', None, 'A-03', f'pin {PIN}: 1 of 2 approvals'), lv('@m2@', 'commit', None, 'A-03', f'settings {SET}: 1 of 2 approvals')])]),
       owned(approvals=2, covers='head'), change=[SETCHANGE('change'), PINCHG])
merged('k17-the-pull-request-turns-the-setting-off', 'The settings of the first parent say change; the pull request takes the line away and changes the pin: the first parent decides, and the approval of b1 is carried for both acts.',
       entry(author=1001, head='@b2@', reviews=BOB_B1), PLAN('@m2@', '@c0@', 2, 0), CHANGE2, change=[SETCHANGE(None), PINCHG])
EB = [commit('c0', dump(owned(approvals=2, covers='change'))), commit('b1', [ERRATUM], parents=['c0']), commit('m1', [EDIT4], parents=['c0']), commit('b2', [EDIT4], parents=['b1', 'm1']), commit('m2', [ERRATUM], message=PULL7, parents=['m1', 'b2'])]
case('k11-an-erratum-is-met-by-a-carried-approval', 'An erratum that changes the seal, 48 hours open: the owner approved b1, the settings say change, and the approval is carried, so the act is met as the other acts are.',
     EB, frm='c0', evidence={'@m2@': entry(author=1001, head='@b2@', reviews=BOB_B1, started='2026-11-07T12:00:00Z')}, plan=PLAN('@m2@', '@c0@', 2, 0))
case('k12-an-erratum-with-head-is-not-met', 'The same history with head in the settings of the first parent: the approval is of an earlier commit, and the act is not met (1 of 2 approvals: the author).',
     [commit('c0', dump(owned(approvals=2))), *EB[1:]], frm='c0', evidence={'@m2@': entry(author=1001, head='@b2@', reviews=BOB_B1, started='2026-11-07T12:00:00Z')},
     plan=PLAN('@m2@', '@c0@', 2, 1, [OPEN([lv('@m2@', 'commit', name(2), 'A-03', f'erratum {D}/{name(2)}: 1 of 2 approvals')])]))
case('k12a-an-erratum-approved-at-the-head', 'The owner approved the head of the pull request: met, whatever the setting says.',
     EB, frm='c0', evidence={'@m2@': entry(author=1001, head='@b2@', reviews=[rv(1002, commit_id='@b2@')], started='2026-11-07T12:00:00Z')}, plan=PLAN('@m2@', '@c0@', 2, 0))
case('k12b-the-clock-is-the-one-of-the-evidence', 'The evidence says the check first ran two hours before the merge (the program of the audit writes the earliest first run of the commits that have the same change, docs/audit-run.md): P-13 counts from it, as for the pull request check.',
     EB, frm='c0', evidence={'@m2@': entry(author=1001, head='@b2@', reviews=BOB_B1, started='2026-11-09T10:00:00Z')},
     plan=PLAN('@m2@', '@c0@', 2, 1, [OPEN([lv('@m2@', 'commit', name(2), 'P-13', '2h of 48h')])]))
SQ = [commit('c0', dump(owned(approvals=2, covers='change'))), commit('b1', [PINCHG], parents=['c0']), commit('m1', [EDIT4], parents=['c0']), commit('b2', [EDIT4], parents=['b1', 'm1']),
      commit('s1', [PINCHG], message='The change (#7)', parents=['m1'])]
case('k13-a-squash-merge-whose-commits-are-not-in-the-clone', 'The pull request was squashed: the commit on main has the change, and the commits of the branch that the reviews name are not in the repository (the head of the pull request is a commit that it does not hold). Nothing is carried, and the act is not met.',
     [ROOT(CHANGE2), commit('m1', [EDIT4], parents=['c0']), commit('s1', [PINCHG], message='The change (#7)', parents=['m1'])], frm='c0',
     evidence={'@s1@': entry(author=1001, head=HEAD, reviews=[rv(1002, commit_id=OLD)])}, plan=PLAN('@s1@', '@c0@', 2, 1, [OPEN([lv('@s1@', 'commit', None, 'A-03', f'pin {PIN}: 1 of 2 approvals')])]))
case('k14-a-squash-merge-whose-branch-is-in-the-clone', 'The same, with the branch still in the clone (the commits are there, though not in the history of main): b1 is an ancestor of b2 and holds the changed file, so the approval is carried. This is the same rule, and the audit does not ask how the pull request was merged.',
     SQ, frm='c0', evidence={'@s1@': entry(author=1001, head='@b2@', reviews=BOB_B1)}, plan=PLAN('@s1@', '@c0@', 2, 0))



# ---- group u: undone violations (docs/revert.md, "What the audit does with an undone violation") -----------------------------------------------
# A violation of a commit whose paths are, at the tip, as they were at the first parent of the commit is undone: it is not counted, it does not keep its incident open, the log says it, and the
# run record has the key only when it is above 0. The violations that are excused are never also undone.
ORIGINAL2 = rput(2, rec(2, 'accepted', True))
BACK = [ROOT(), commit('c1', [TAMPER]), commit('c2', [ORIGINAL2])]
case('u01-an-edit-that-is-put-back-closes-its-issues', 'A sealed record is edited by a push and the next commit puts it back: the two violations of the first commit are undone and nothing stands. The open issues are closed with the text of a resolved issue, and the entry of the log for each key says what was undone. The run fails no more.',
     BACK, frm='c0', issues=[issue(11, K02, violations=[V02]), issue(12, K06, violations=[V06])], plan=PLAN('@c2@', '@c0@', 2, 0, [CLOSE(K02, 11, undone=[V02]), CLOSE(K06, 12, undone=[V06])], undone=2))
case('u02-an-undone-violation-opens-nothing', 'The same history with no issue: nothing is opened for an undone violation, the log has no entry, and the run record counts what was undone.',
     BACK, frm='c0', issues=[], plan=PLAN('@c2@', '@c0@', 2, 0, undone=2))
case('u03-a-closed-issue-is-left-alone', 'The same history with the issues closed already: nothing is done.',
     BACK, frm='c0', issues=[issue(11, K02, 'closed', violations=[V02]), issue(12, K06, 'closed', violations=[V06])], plan=PLAN('@c2@', '@c0@', 2, 0, undone=2))
TAMPER_B = rput(2, rec(2, 'accepted', True).replace('- Rule 2.', '- Rule 2, changed twice.'))
SERIES = [ROOT(), commit('c1', [TAMPER]), commit('c2', [TAMPER_B]), commit('c3', [TAMPER])]
V06_C2, V06_C3 = lv('@c2@', 'commit', name(2), 'P-06', 'seal does not match'), lv('@c3@', 'commit', name(2), 'P-06', 'seal does not match')
case('u04-one-key-with-standing-and-undone-violations-opens-with-both', 'A sealed record is edited, edited again and put back to the first edit: the violation of the second edit is undone, and those of the first edit and of the commit that put it back stand. The issue of P-06 lists the two that stand, and the entry of the log has the one that is undone after them.',
     SERIES, frm='c0', issues=[], plan=PLAN('@c3@', '@c0@', 3, 3, [OPEN([V02]), OPEN([V06, V06_C3], undone=[V06_C2])], undone=1))
case('u05-an-open-issue-with-standing-and-undone-violations-is-updated', 'The same history, and the open issue of P-06 has the text that a run wrote before the third commit: it is updated, and the entry says `changed` and has the violation that is undone.',
     SERIES, frm='c0', issues=[issue(11, K02, violations=[V02]), issue(12, K06, violations=[V06])], plan=PLAN('@c3@', '@c0@', 3, 3, [UPDATE(12, [V06, V06_C3], undone=[V06_C2])], undone=1))
case('u06-a-closed-issue-is-reopened-with-the-standing-violations', 'The same history, and the issue of P-06 was closed: it is reopened with the violations that stand, and the entry says `reopened` and has the one that is undone.',
     SERIES, frm='c0', issues=[issue(11, K02, violations=[V02]), issue(12, K06, 'closed', violations=[V06])], plan=PLAN('@c3@', '@c0@', 3, 3, [REOPEN(12, [V06, V06_C3], undone=[V06_C2])], undone=1))
case('u07-a-duplicate-of-a-key-with-undone-violations', 'The same history, with two open issues of P-06 that say what the audit says: the second is closed as a duplicate, and the entry of the log for it has the violation that is undone as well, as every entry of that key has.',
     SERIES, frm='c0', issues=[issue(11, K02, violations=[V02]), issue(12, K06, violations=[V06, V06_C3]), issue(13, K06, violations=[V06, V06_C3])], plan=PLAN('@c3@', '@c0@', 3, 3, [CLOSE(K06, 13, duplicate=12, undone=[V06_C2])], undone=1))
NOTE12 = txt([dev(1, 'issue 12')])
NOTED = lambda text: rput(2, rec(2, 'accepted', True, deviations=NOTE12).replace('- Rule 2.', text))
EX = [ROOT({**W, f'{D}/{name(2)}': rec(2, 'accepted', True, deviations=NOTE12)}), commit('c1', [NOTED('- Rule 2, changed.')], message='Edit rule 2 (#12)'), commit('c2', [NOTED('- Rule 2, changed twice.')], message='Edit rule 2 again'),
      commit('c3', [NOTED('- Rule 2, changed.')], message='Put it back (#12)')]
case('u08-excused-and-undone-violations-close-an-issue-together', 'The record has a note that cites issue 12 before the audit starts. Two edits that mention #12 are excused, and the edit between them, which does not, is undone by the third: no violation stands, so both incidents close. An excused violation is not also undone, and the key that has only excused violations has no `undone` in its entry.',
     EX, frm='c0', issues=[issue(11, K02, violations=[V02]), issue(12, K06, violations=[V06])],
     plan=PLAN('@c3@', '@c0@', 3, 0, [CLOSE(K02, 11), CLOSE(K06, 12, undone=[V06_C2])], excused=3, undone=1))
PINBACK = put(PIN, 'version: 1\n')
A03_PIN = lv('@c1@', 'commit', None, 'A-03', f'pin {PIN}: no pull request')
case('u09-an-act-that-was-not-approved-and-is-put-back', 'The pin is changed by a push (A-03: no pull request) and the next commit, a pull request that an owner approved, puts it back: the violation of the push is undone, the incident of the key `-:A-03` is closed, and the commit that undoes it has no violation.',
     [ROOT(), commit('c1', [PINCHG]), commit('c2', [PINBACK], message=PULL7)], frm='c0', evidence={'@c1@': NOPULL, '@c2@': entry(author=1001)}, issues=[issue(11, '-:A-03', violations=[A03_PIN])],
     plan=PLAN('@c2@', '@c0@', 2, 0, [CLOSE('-:A-03', 11, undone=[A03_PIN])], undone=1))
case('u10-the-commit-that-puts-it-back-by-a-push-has-its-own-violation', 'The same, and the commit that puts the pin back is a push too: the first violation is undone, and the second stands: undoing is not hiding. The one issue of the key lists the second only.',
     [ROOT(), commit('c1', [PINCHG]), commit('c2', [PINBACK])], frm='c0', evidence={'@c1@': NOPULL, '@c2@': NOPULL}, issues=[],
     plan=PLAN('@c2@', '@c0@', 2, 1, [OPEN([lv('@c2@', 'commit', None, 'A-03', f'pin {PIN}: no pull request')], undone=[A03_PIN])], undone=1))
WFTREE = {**owned(), WF: 'name: Records integrity\n'}
WF_EDIT = {**put(WF, 'name: Records integrity\n# edited\n'), 'mode': '100755'}
WF_BACK_EXEC = {**put(WF, 'name: Records integrity\n'), 'mode': '100755'}
WF_BACK = put(WF, 'name: Records integrity\n')
A03_WF = lv('@c1@', 'commit', None, 'A-03', f'workflow {WF}: no pull request')
case('u11-the-content-comes-back-and-the-mode-does-not', 'A workflow file is edited and made executable by a push (A-03). The next commit, approved, puts the content back and leaves the mode: the state of a path is its mode and its object, so the violation is not undone.',
     [ROOT(WFTREE), commit('c1', [WF_EDIT]), commit('c2', [WF_BACK_EXEC], message=PULL7)], frm='c0', evidence={'@c1@': NOPULL, '@c2@': entry(author=1001)}, issues=[],
     plan=PLAN('@c2@', '@c0@', 2, 1, [OPEN([A03_WF])]))
case('u12-the-content-and-the-mode-come-back', 'The same, and the approved commit puts back the mode as well: the file is as it was at the first parent of the push, and the violation is undone.',
     [ROOT(WFTREE), commit('c1', [WF_EDIT]), commit('c2', [WF_BACK], message=PULL7)], frm='c0', evidence={'@c1@': NOPULL, '@c2@': entry(author=1001)}, issues=[],
     plan=PLAN('@c2@', '@c0@', 2, 0, undone=1))
A03_PIN_TWO = lv('@c1@', 'commit', None, 'A-03', f'pin {PIN}: 1 of 2 approvals')
case('u13-too-few-approvals-and-put-back', 'The settings need two approvals. A change of the pin has one (A-03: 1 of 2 approvals) and a later pull request with two approvals puts it back: the violation is undone, and the log says so at the close of the incident.',
     [ROOT(owned(approvals=2)), commit('c1', [PINCHG], message=PULL7), commit('c2', [PINBACK], message='Merge pull request #8 from a/b')], frm='c0',
     evidence={'@c1@': entry(author=1001), '@c2@': entry(number=8, author=1001, reviews=[rv(1002)])}, issues=[issue(11, '-:A-03', violations=[A03_PIN_TWO])],
     plan=PLAN('@c2@', '@c0@', 2, 0, [CLOSE('-:A-03', 11, undone=[A03_PIN_TWO])], undone=1))
case('u14-a-violation-of-the-history-is-never-undone', 'A start that is not in the history (A-01) is no commit: it stands, with no path, whatever the tip is.', [ROOT(), commit('c1', [TAMPER]), commit('c2', [ORIGINAL2])], frm=HEX0, issues=[],
     plan=PLAN('@c2@', HEX0, 3, 1, [OPEN([lv('@c2@', 'history', None, 'A-01', f'from {HEX0}')])], undone=2))


# ---- run every case: build the history, run the reference, compare with the plan written above ---------------------------------------------------
def main():
    work = tempfile.mkdtemp(prefix='audit-effects-')
    out, bad_cases = [], 0
    try:
        for c in CASES:
            spec = copy.deepcopy(c)
            repo, ids = build(spec, work)
            head = ids[c['head'] or c['commits'][-1]['id']]
            fl = lambda x: fill(x, ids)
            frm = None if c['frm'] is None else ids.get(c['frm'], c['frm'])
            since = None if c['since'] is None else ids.get(c['since'].strip('@'), c['since'])
            if c['evidence'] is not None: ev_bytes = fl(json.dumps(c['evidence'])).encode()
            elif c['evidence_raw'] is not None: ev_bytes = fl(c['evidence_raw']).encode()
            elif c['evidence_hex'] is not None: ev_bytes = bytes.fromhex(c['evidence_hex'])
            else: ev_bytes = None
            texts = ref.rule_texts(os.path.join(ROOT_DIR, 'record-keeper.mjs'))
            got = None
            if ev_bytes is not None:
                kind, evidence = ref.read_evidence(ev_bytes)
                if kind == 'error': got = ('error', ('evidence', evidence))
            else: evidence = None
            # The lines of the revert plan (docs/revert.md) follow the violation lines of an issue. They are the words of the other family (test/fixtures/revert), made by the reference
            # here: this family says what the plan does with the issues, so the lines are added to the body that it expects, to the bodies of the issues that are the very body of the
            # plan (`issue` without a text) and nowhere else.
            blocks = {}
            if got is None and c['error'] is None:
                try: ref.plan(repo, head, c['adopted'], frm, since, evidence, [], c['now'], texts, blocks_out=blocks)
                except Exception as e: blocks = {}
            lab = labels(blocks, ids)
            if c['issues'] is not None:
                for i in (c['issues'] if isinstance(c['issues'], list) else []):
                    if isinstance(i, dict) and i.pop('_auto', None):
                        found = re.match(r'<!-- record-keeper:incident (\S+) -->', i['body'])
                        i['body'] += lab.get(found.group(1), '')
                is_bytes = fl(json.dumps(c['issues'])).encode()
            elif c['issues_raw'] is not None: is_bytes = fl(c['issues_raw']).encode()
            else: is_bytes = json.dumps([]).encode()
            if got is None:
                kind, issues = ref.read_issues(is_bytes)
                if kind == 'error': got = ('error', ('issues', issues))
            if got is None:
                kind, result = ref.plan(repo, head, c['adopted'], frm, since, evidence, issues, c['now'], texts)
                got = ('error', ('message', result)) if kind == 'error' else ('ok', result)
            if got[0] == 'ok': shown = ('ok', labels(got[1], ids))
            else: shown = ('error', (got[1][0], labels(got[1][1], ids)))
            if c['error'] is not None: want = ('error', tuple(c['error']))
            else:
                plan = copy.deepcopy(c['plan'])
                for a in plan['issues']:
                    if a['action'] in ('open', 'reopen', 'update'): a['body'] += lab.get(a['key'], '')
                want = ('ok', plan)
            if shown[0] == 'error': shown = ('error', tuple(shown[1]))
            if json.dumps(shown, sort_keys=True, default=list) != json.dumps(want, sort_keys=True, default=list):
                bad_cases += 1
                print('MISMATCH', c['id'], '\n  want', json.dumps(want, default=list)[:1500], '\n  got ', json.dumps(shown, default=list)[:1500])
            commits = [{'id': k['id'], 'parents': built['parents'], 'message': k['message'], 'changes': k['changes']} for k, built in zip(c['commits'], spec['commits'])]
            record = {'id': c['id'], 'note': c['note'], 'commits': commits}
            for key, field in (('head', 'head'), ('from', 'frm'), ('since', 'since')):
                if c[field] is not None: record[key] = c[field]
            if c['adopted']: record['adopted'] = True
            for key in ('evidence', 'evidence_raw', 'evidence_hex', 'issues', 'issues_raw'):
                if c[key] is not None: record[key.replace('_raw', 'Raw').replace('_hex', 'Hex')] = c[key]
            record['now'] = c['now']
            record['expect'] = ({'code': 2, **({'file': c['error'][0], 'reason': c['error'][1]} if c['error'][0] != 'message' else {'message': c['error'][1]})} if c['error'] is not None else {'code': 0, 'plan': want[1]})
            out.append(record)
    finally:
        shutil.rmtree(work, ignore_errors=True)
    if bad_cases:
        print(bad_cases, 'cases differ from the reference')
        sys.exit(1)
    ids = [r['id'] for r in out]
    assert len(set(ids)) == len(ids), 'ids are not unique'
    with open(OUT, 'w', encoding='utf-8') as f:
        json.dump({'cases': out}, f, ensure_ascii=True, indent=1)
        f.write('\n')
    print(len(out), 'cases')


main()
