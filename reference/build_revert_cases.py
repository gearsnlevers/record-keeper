"""Builds test/fixtures/revert/cases.json: small histories (as for the audit), the evidence that goes with them, and the plan that `revert-plan` must print and the lines
that `audit-plan` must add to an incident issue (docs/revert.md: "The revert plan", "The lines in the incident issue"). Each history is built here with git; the plan is
written here by hand with the helpers below, in facts (the commit, its first parent, the violations as the audit has them, what is restored and what is left alone, what the
check says of the built commit) and in the words of the page; the lines are written from those facts by a second copy of the words, in this file. revert_ref.py computes
the plan again, and the generator stops when the two differ. A commit id is written @label@ everywhere, and its first twelve digits @label:12@; the ids are the same in any
build, because the commits are made with a fixed committer and time. The tree that a built commit has is deterministic, and so is part of the fixture: a case may say that it is
the tree of another commit (`tree='=c0'`), which is then asserted; otherwise the tree is the one that the reference built.
Usage: build_revert_cases.py <out cases.json>"""
import copy, json, multiprocessing, os, re, subprocess, sys, tempfile, shutil
sys.path.insert(0, os.path.dirname(__file__))
import audit_effects_ref as effects
import revert_ref as ref
import audit_lib as L
from audit_lib import D, name, rec, rput, put, drop, index, ROWS, with_status, g1, TREES

OUT = sys.argv[1]
ONLY = os.environ.get('ONLY')
ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TEXTS = effects.rule_texts(os.path.join(ROOT_DIR, 'record-keeper.mjs'))
env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
CASES = []
W = TREES['world']
SET, PIN, WF = '.github/record-keeper/settings.yml', '.github/record-keeper.yml', '.github/workflows/records-integrity.yml'
WF2 = '.github/workflows/records-audit.yml'
PROG = '.github/record-keeper/updater.mjs'
SKILL = '.claude/skills/record-a-decision/SKILL.md'
HEX0 = '1' * 40
HEAD = 'e' * 40
LINK = 'https://github.com/gearsnlevers/record-keeper/blob/main/docs/revert.md#making-a-revert-pull-request-by-hand'


# ---- building histories (as in build_audit_effects_cases.py; a path is quoted for `git fast-import` when it needs it) -------------------------------------------
def commit(label, changes=(), message=None, parents=None):
    return {'id': label, 'changes': list(changes), 'message': message if message is not None else f'commit {label}', 'parents': parents}


def dump(tree): return [put(p, c) if isinstance(c, str) else {'symlink': p, 'target': c[1]} for p, c in tree.items()]


def apply_tree(before, changes):
    t = dict(before)

    def put_(path, value):
        # what is in the way of a path that is written goes: a file that is a folder of it, and everything below it
        parts = path.split('/')
        for i in range(1, len(parts)): t.pop('/'.join(parts[:i]), None)
        for other in [q for q in t if q.startswith(path + '/')]: t.pop(other)
        t[path] = value
    for op in changes:
        if 'write' in op: put_(op['write'], (op.get('mode', '100644'), op['content']))
        elif 'remove' in op: t.pop(op['remove'], None)
        elif 'symlink' in op: put_(op['symlink'], ('120000', op['target']))
        elif 'submodule' in op: put_(op['submodule'], ('160000', '0123456789012345678901234567890123456789'))
    return t


def fill(text, ids):
    text = re.sub(r'@([a-z0-9]+):12@', lambda m: ids[m.group(1)][:12], text)
    return re.sub(r'@([a-z0-9]+)@', lambda m: ids[m.group(1)], text)


def quoted(path):
    """The path as `git fast-import` reads it: bare when it can be, C-quoted when it starts with a quote or holds a line feed."""
    if not (path.startswith('"') or '\n' in path): return path.encode('utf-8', 'surrogateescape')
    out = ['"']
    for byte in path.encode('utf-8', 'surrogateescape'):
        c = chr(byte)
        out.append({'"': '\\"', '\\': '\\\\', '\n': '\\n', '\t': '\\t'}.get(c, c if 0x20 <= byte < 0x7f else '\\%03o' % byte))
    out.append('"')
    return ''.join(out).encode()


def stream(label, tree, message, parents):
    def data(b): return b'data %d\n' % len(b) + b + b'\n'
    s = b'commit refs/heads/' + label.encode() + b'\ncommitter T <t@example.com> 0 +0000\n' + data(message.encode())
    if parents: s += b'from refs/heads/' + parents[0].encode() + b'\n' + b''.join(b'merge refs/heads/' + q.encode() + b'\n' for q in parents[1:])
    s += b'deleteall\n'
    for path, (mode, content) in sorted(tree.items(), key=lambda kv: kv[0].encode('utf-8', 'surrogateescape')):
        if mode == '160000': s += b'M 160000 ' + content.encode() + b' ' + quoted(path) + b'\n'
        else: s += b'M ' + mode.encode() + b' inline ' + quoted(path) + b'\n' + data(content.encode('utf-8', 'surrogateescape'))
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
    """The value with every commit id of the history written @label@, and the first twelve digits of one @label:12@."""
    back = {v: k for k, v in ids.items()}
    short = {v[:12]: k for k, v in ids.items()}
    text = re.sub(r'\b[0-9a-f]{40}\b', lambda m: '@%s@' % back[m.group(0)] if m.group(0) in back else m.group(0), json.dumps(value))
    text = re.sub(r'(?<![0-9a-f@])[0-9a-f]{12}(?![0-9a-f])', lambda m: '@%s:12@' % short[m.group(0)] if m.group(0) in short else m.group(0), text)
    return json.loads(text)


# ---- the plan, written by hand in facts -----------------------------------------------------------------------------------------------------------------
def V(rule, file=None, detail='', paths=(), state='standing', kind='commit', note=None):
    """A violation as an entry shows it; the detail of a rule of the format is left out."""
    out = {'rule': rule, 'kind': kind, 'file': file, 'detail': '' if rule.startswith('V-') else detail, 'paths': list(paths), 'state': state}
    if note is not None: out['note'] = note
    return out


def note_of(file, number, case): return {'file': file, 'number': number, 'case': case}
def acts_of(acts): return [{'kind': k, 'path': p} for k, p in acts]


def E(commit_, parent, status, vs, **more):
    return {'commit': '@%s@' % commit_, 'parent': None if parent is None else '@%s@' % parent, 'status': status, 'violations': list(vs), **more}


def OFFERED(c, p, vs, restore, left=(), acts=(), tree=None):
    return E(c, p, 'offered', vs, restore=list(restore), leftAlone=list(left), built={'tree': tree, 'problems': 0, 'acts': acts_of(acts), 'commit': None})


def REFUSED(c, p, vs, restore, problems, first, left=(), acts=(), tree=None):
    """`problems` is the list of (file, rule, detail) that the check finds, the first in the order of the check; `first` is the first of them in the words of the check."""
    more = ' (and %d more)' % (len(problems) - 1) if len(problems) > 1 else ''
    got = [{'file': f, 'rule': r, 'detail': '' if r.startswith('V-') else d} for f, r, d in problems]
    return E(c, p, 'not-possible', vs, restore=list(restore), leftAlone=list(left), built={'tree': tree, 'problems': len(problems), 'acts': acts_of(acts), 'commit': None},
             reason={'code': 'refused', 'text': 'the check refuses it: ' + first + more, 'problems': got})


def LATER(c, p, vs, restore, paths, left=()):
    paths = list(paths)
    text = 'later commits changed ' + ', '.join('`%s`' % x for x in paths[:10]) + (' and %d more' % (len(paths) - 10) if len(paths) > 10 else '')
    return E(c, p, 'not-possible', vs, restore=list(restore), leftAlone=list(left), reason={'code': 'later-change', 'text': text, 'paths': paths})


def BAR(c, p, vs, restore, acts, bar, left=(), tree=None):
    text = 'it would change the owners or the protocol, which needs every owner and seven days (the amendment bar)'
    return E(c, p, 'not-possible', vs, restore=list(restore), leftAlone=list(left), built={'tree': tree, 'problems': 0, 'acts': acts_of(acts), 'commit': None},
             reason={'code': 'needs-the-bar', 'text': text, 'acts': acts_of(bar)})


def NOPATH(c, p, vs, left=()):
    return E(c, p, 'not-possible', vs, restore=[], leftAlone=list(left), reason={'code': 'no-path', 'text': 'the violation names no path of the commit'})


def UNDONE(c, p, vs): return E(c, p, 'undone', vs)
def EXCUSED(c, p, vs): return E(c, p, 'excused', vs)


# ---- the lines of an incident issue, from the facts, in the words of the page ----------------------------------------------------------------------------------------
def many(items): return ', '.join(items[:10]) + (' and %d more' % (len(items) - 10) if len(items) > 10 else '')


def say(e):
    if e['status'] == 'not-possible': return 'No revert pull request can be made: ' + e['reason']['text']
    r = e['restore']
    where = 'at @%s:12@, the first parent of the commit' % e['parent'].strip('@') if e['parent'] else 'in the empty tree, which a commit with no first parent is judged against'
    s = 'A revert pull request can be made: it puts %s back as %s %s.' % (many([code(x) for x in r]), 'it was' if len(r) == 1 else 'they were', where)
    if e['leftAlone']: s += ' It leaves %s alone.' % many([code(x) for x in e['leftAlone']])
    acts = e['built']['acts']
    s += ' The check accepts it, and %s.' % ('it carries no act' if not acts else 'it carries the act%s %s, which the owners must approve' % ('s' if len(acts) > 1 else '', many(['%s %s' % (a['kind'], code(a['path'])) for a in acts])))
    if all(v['file'] is not None and re.match(r'^[0-9]{4}-[a-z0-9]+(?:-[a-z0-9]+)*\.md$', v['file']) for v in e['violations'] if v['state'] == 'standing'):
        s += ' If the change was meant, do not make the revert: add a note that names the commit to the Known deviations of the record.'
    return s + ' By hand: ' + LINK


def key_of(v):
    f = v['file']
    return '%s:%s' % ('-' if f is None else f[:4] if re.match(r'^[0-9]{4}-', f) else 'other', v['rule'])


LINES_MAX = 25   # the commits of a key that have a line: the newest


def blocks_of(entries):
    """{key: the text after the violation lines}: the keys of the violations that stand at a commit with a line, the lines oldest commit first (the entries are newest first)."""
    keys = {}
    for e in entries:
        if e['status'] not in ('offered', 'not-possible'): continue
        for k in sorted({key_of(v) for v in e['violations'] if v['state'] == 'standing' and v['kind'] in ('commit', 'register')}):
            keys.setdefault(k, []).append(e)
    out = {}
    for k, es in keys.items():
        shown = list(reversed(es))[-LINES_MAX:]   # the newest ones, the oldest of them first
        older = len(es) - len(shown)
        count = '' if older == 0 else '- %d older commit%s of this key %s no line here. The command `revert-plan` lists every commit.\n' % (older, '' if older == 1 else 's', 'has' if older == 1 else 'have')
        out[k] = '\n' + ''.join('- %s: %s\n' % (e['commit'], say(e)) for e in shown) + count
    return out


# ---- evidence (as in build_audit_effects_cases.py) ----------------------------------------------------------------------------------------------------------------
def entry(number=7, author=1001, merged='2026-11-09T12:00:00Z', started='2026-11-09T09:00:00Z', reviews=(), head=HEAD):
    return {'pull': {'number': number, 'user': None if author is None else {'id': author}, 'head': {'sha': head}, 'merged_at': merged}, 'started': started, 'reviews': list(reviews)}
NOPULL = {'pull': None, 'started': None, 'reviews': []}


def case(cid, note, commits, *, head=None, frm='c0', adopted=False, since=None, evidence=None, reverts=(), want_head=None, want_from=..., blocks=None):
    """`reverts` is the plan written by hand; `blocks` the lines of the issues, written by hand when the case is written to show the words, else made from the facts."""
    CASES.append(dict(id=cid, note=note, commits=commits, head=head, frm=frm, adopted=adopted, since=since, evidence=evidence, reverts=list(reverts), want_head=want_head, want_from=want_from, blocks=blocks))


# ---- the trees --------------------------------------------------------------------------------------------------------------------------------------------------------
def owned(approvals=1, owners='[alice/1001, bob/1002]', extra=None):
    return {**W, SET: f'owners: {owners}\napprovals: {approvals}\n', PIN: 'version: 1\n', **(extra or {})}
ROOT = lambda tree=None: commit('c0', dump(tree if tree is not None else owned()))
P1, P2, P3, P4, P5, P6, P7 = (f'{D}/{name(n)}' for n in range(1, 8))
README = f'{D}/README.md'
TAMPER = rput(2, rec(2, 'accepted', True).replace('- Rule 2.', '- Rule 2, changed.'))
P_ERR = {'P-01': TEXTS['P-01'], 'P-02': TEXTS['P-02']}


def unsafe_text(path):
    """The page's rule for a path in a text, written again from docs/revert.md, "The characters that `printable` writes": the 102 code points of its table (the controls, which have the
    tab, the line feed and the carriage return among them; the soft hyphen; the Arabic letter mark; the Mongolian vowel separator; the zero-width characters and the marks of direction; the
    separators and the controls of direction; the word joiner, the invisible operators and the rest of that block; the byte order mark; the annotation marks; the last two code points of
    the plane) as \\u{hex}, a backtick as \\u{60} and an @ as \\u{40}."""
    out = []
    for ch in path:
        c = ord(ch)
        bad = (c <= 0x1f or 0x7f <= c <= 0x9f or c in (0xad, 0x61c, 0x180e, 0xfeff) or 0x200b <= c <= 0x200f or 0x2028 <= c <= 0x202e or 0x2060 <= c <= 0x206f or 0xfff9 <= c <= 0xfffb
               or c in (0xfffe, 0xffff) or ch in '`@')
        out.append('\\u{%x}' % c if bad else ch)
    return ''.join(out)


code = lambda path: '`' + unsafe_text(path) + '`'


def text_of(rule, detail=''):
    """A problem as the check words it: the rule, its words and, when it has a detail, the detail as ONE code span, always (docs/revert.md, "The revert plan"): `detail` is the real text."""
    return '[%s] %s%s' % (rule, TEXTS[rule], ' (%s)' % code(detail) if detail else '')
def vline(c, p, vs, restore, left=(), acts=(), tree=None): return OFFERED(c, p, vs, restore, left, acts, tree)
LINE17 = lambda f: V('P-02', f, 'line 17', [f'{D}/{f}'])
SEAL = lambda f: V('P-06', f, 'seal does not match', [f'{D}/{f}'])

# ---- a: one case for each row of the table "What a revert can undo" ---------------------------------------------------------------------------------------------------
case('a01-edit-of-sealed-text-seal-not-changed', 'A direct push edits the sealed text of record 2 and leaves the seal: P-02 and P-06 at the commit. The revert puts the record back, the check accepts it with the act accept, and the built tree is the tree of the first parent.',
     [ROOT(), commit('c1', [TAMPER])],
     reverts=[OFFERED('c1', 'c0', [LINE17(name(2)), SEAL(name(2))], [P2], acts=[('accept', P2)], tree='=c0')])
RESEAL = rput(2, rec(2, 'accepted', True, consequences='- Effect 2, changed.'))
case('a02-edit-of-sealed-text-with-a-new-seal', 'The same edit with the seal written again: the revert changes sealed text again, and the check refuses it with P-02.',
     [ROOT(), commit('c1', [RESEAL])],
     reverts=[REFUSED('c1', 'c0', [V('P-02', name(2), 'line 6', [P2])], [P2], [(name(2), 'P-02', 'line 6')], text_of('P-02', 'line 6'))])
case('a03-record-deleted', 'A sealed record is deleted and its row of the index stays: P-01, the gap in the numbers (V-08) and the row that points at nothing (V-32), whose paths are the record. The revert restores it with the act accept; one of the violations has no record file, so the line does not offer the note.',
     [ROOT(), commit('c1', [drop(P2)])],
     reverts=[OFFERED('c1', 'c0', [V('V-08', None, '', [P2]), V('P-01', name(2), '', [P2]), V('V-32', 'README.md', '', [P2])], [P2], acts=[('accept', P2)], tree='=c0')])
OTHER2 = f'{D}/{name(2, "other")}'
RENAMED_ROWS = [(n, s, 'other') if n == 2 else (n, s) for n, s in ROWS]
case('a04-record-renamed', 'A sealed record is renamed by a push (the new file counts as a record that is accepted, so its act has no pull request): A-02, A-03 and P-01. The revert would delete the record at the new name, and the check refuses it, first with P-01.',
     [ROOT(), commit('c1', [drop(P2), put(OTHER2, rec(2, 'accepted', True)), index(RENAMED_ROWS)])], evidence={'@c1@': NOPULL},
     reverts=[REFUSED('c1', 'c0', [V('A-02', name(2, 'other'), f'0002: {name(2)} -> {name(2, "other")}', [OTHER2], kind='register'),
                                   V('A-03', name(2, 'other'), f'accept {OTHER2}: no pull request', [OTHER2]), V('P-01', name(2), '', [P2])],
                      [OTHER2, P2], [(name(2, 'other'), 'P-01', ''), (name(2), 'V-30', ''), ('README.md', 'V-32', '')], text_of('P-01'), left=[README], acts=[('accept', P2)])])
ACC7 = [rput(7, rec(7, 'accepted', True)), index(ROWS + [(7, 'accepted')])]
case('a05-record-accepted-without-approval', 'A record is accepted by a push (A-03, accept). The revert would delete it and leave its row: P-01 and V-32, a record is never deleted.',
     [ROOT(), commit('c1', ACC7)], evidence={'@c1@': NOPULL},
     reverts=[REFUSED('c1', 'c0', [V('A-03', name(7), f'accept {P7}: no pull request', [P7])], [P7], [(name(7), 'P-01', ''), ('README.md', 'V-32', '')], text_of('P-01'), left=[README])])
BAD7 = [rput(7, rec(7).replace('## Consequences', '## Consequence')), index(ROWS + [(7, 'proposed')])]
case('a06-new-record-with-a-format-fault', 'A new proposed record has a section that is not one of the six (V-25) and lacks a required one (V-26). The revert would delete the record and leave its row.',
     [ROOT(), commit('c1', BAD7)],
     reverts=[REFUSED('c1', 'c0', [V('V-25', name(7), '', [P7]), V('V-26', name(7), '', [P7])], [P7], [(name(7), 'P-01', ''), ('README.md', 'V-32', '')], text_of('P-01'), left=[README])])
OTHER3 = f'{D}/{name(3, "other")}'
RENAMED3 = [(n, s, 'other') if n == 3 else (n, s) for n, s in ROWS]
case('a07-record-under-a-second-name', 'A record that is not sealed is renamed in a push: P-01 for the old name and A-02 for the new. The revert deletes the new record, and the check finds P-01, V-30 and V-32.',
     [ROOT(), commit('c1', [drop(P3), put(OTHER3, rec(3)), index(RENAMED3)])],
     reverts=[REFUSED('c1', 'c0', [V('A-02', name(3, 'other'), f'0003: {name(3)} -> {name(3, "other")}', [OTHER3], kind='register'), V('P-01', name(3), '', [P3])], [OTHER3, P3],
                      [(name(3, 'other'), 'P-01', ''), (name(3), 'V-30', ''), ('README.md', 'V-32', '')], text_of('P-01'), left=[README])])


def sl(n, status='accepted', **kw): return g1.seal_g1(rec(n, status, **kw).encode())
def ent(n, prev_hash, prev_seal, seal, reason='Fixed a typo.', date='2026-11-08'):
    return [f'### Erratum {n}', '', f'- date: {date}', f'- previous entry: {prev_hash}', f'- previous seal: {prev_seal}', f'- seal: {seal}', f'- reason: {reason}']
def dev(n, cite, reason='A one-off.', date='2026-11-08'): return [f'### Deviation {n}', '', f'- date: {date}', f'- case: {cite}', f'- reason: {reason}']
def txt(entries): return '\n\n'.join('\n'.join(e) for e in entries)
C1 = '- Effect 2, corrected.'
E1 = ent(1, 'none', sl(2), sl(2, consequences=C1))
ERRATUM = rput(2, rec(2, 'accepted', sl(2, consequences=C1), consequences=C1, errata=txt([E1])))
case('a08-erratum-merged-without-approval', 'An erratum is pushed to a sealed record (A-03, erratum). The revert takes it away: the check finds that an earlier entry changed (P-11) and that the seal changed without a clock (P-13).',
     [ROOT(), commit('c1', [ERRATUM])], evidence={'@c1@': NOPULL},
     reverts=[REFUSED('c1', 'c0', [V('A-03', name(2), f'erratum {P2}: no pull request', [P2])], [P2], [(name(2), 'P-11', 'earlier entry changed'), (name(2), 'P-13', 'no clock')], text_of('P-11', 'earlier entry changed'), acts=[('erratum', P2)])])
SUPER = [rput(2, with_status(2, 'superseded by 0004')), index([(n, 'superseded by 0004') if n == 2 else (n, s) for n, s in ROWS])]
case('a09-status-changed', 'The status of a sealed record is set to superseded by a record that is not sealed and does not list it (P-04). The revert would move the status back, which is not allowed, and the row of the index would say another status: P-03 and V-33.',
     [ROOT(), commit('c1', SUPER)],
     reverts=[REFUSED('c1', 'c0', [V('P-04', name(2), '0004: not sealed', [P2])], [P2], [(name(2), 'P-03', 'superseded by 0004 -> accepted'), (name(2), 'V-33', '')], text_of('P-03', 'superseded by 0004 -> accepted'), left=[README])])
EDIT_ROW = index([(n, 'in force') if n == 3 else (n, s) for n, s in ROWS])
case('a10-row-of-the-index-changed', 'The status cell of a row of the index is edited (V-33). The record is not what the commit changed, so the path of the violation is the index, and the revert needs no act.',
     [ROOT(), commit('c1', [EDIT_ROW])],
     reverts=[OFFERED('c1', 'c0', [V('V-33', name(3), '', [README])], [README], tree='=c0')])
EXEC3 = {**rput(3, rec(3)), 'mode': '100755'}
case('a11-executable-record', 'A record is made executable (T-01): the revert puts the mode back, with no act.',
     [ROOT(), commit('c1', [EXEC3])], reverts=[OFFERED('c1', 'c0', [V('T-01', name(3), '', [P3])], [P3], tree='=c0')])
ATTR3 = put(f'{D}/.gitattributes', '0003-* linguist-generated\n')
case('a12-attribute-on-a-record', 'A .gitattributes file in the records folder gives a record a git attribute (T-02): its path is the attribute file, and the revert removes it.',
     [ROOT(), commit('c1', [ATTR3])], reverts=[OFFERED('c1', 'c0', [V('T-02', name(3), 'linguist-generated: set', [f'{D}/.gitattributes'])], [f'{D}/.gitattributes'], tree='=c0')])
case('a13-second-folder-of-records', 'A README is added to another folder where tools look for records (T-03, no record, no note can excuse it): the revert removes the file, with no act.',
     [ROOT(), commit('c1', [put('docs/adr/README.md', '# adr\n')])], reverts=[OFFERED('c1', 'c0', [V('T-03', None, 'docs/adr', ['docs/adr/README.md'])], ['docs/adr/README.md'], tree='=c0')])
STRAY = f'{D}/notes.txt'
case('a14-file-that-is-no-record', 'A file that is no record is added to the records folder (V-05): the revert removes it. The file is not a record file, so the line does not offer the note.',
     [ROOT(), commit('c1', [put(STRAY, 'a\n')])], reverts=[OFFERED('c1', 'c0', [V('V-05', 'notes.txt', '', [STRAY])], [STRAY], tree='=c0')])
SHARED = f'{D}/shared/0001-x.md'
case('a15-change-in-the-shared-folder', 'A file is added to the shared folder, which the settings do not allow (P-08): the revert is a change in the shared folder too, and the check refuses it.',
     [ROOT(), commit('c1', [put(SHARED, 'x\n')])], reverts=[REFUSED('c1', 'c0', [V('P-08', 'shared/0001-x.md', '', [SHARED])], [SHARED], [('shared/0001-x.md', 'P-08', '')], text_of('P-08'))])
WFTREE = owned(extra={WF: 'name: Records integrity\n', WF2: 'name: Records audit\n', PROG: '// updater\n', SKILL: 'skill\n'})
WF_EDIT = put(WF, 'name: Records integrity\n# edited\n')
case('a16-workflow-pushed', 'A workflow file of the kit is edited by a push (A-03, workflow): the revert puts it back, and the owners must approve the act workflow. No record, so no note.',
     [ROOT(WFTREE), commit('c1', [WF_EDIT])], evidence={'@c1@': NOPULL},
     reverts=[OFFERED('c1', 'c0', [V('A-03', None, f'workflow {WF}: no pull request', [WF])], [WF], acts=[('workflow', WF)], tree='=c0')])
case('a17-program-pushed', 'A program is edited by a push (A-03, code): the act code.',
     [ROOT(WFTREE), commit('c1', [put(PROG, '// edited\n')])], evidence={'@c1@': NOPULL},
     reverts=[OFFERED('c1', 'c0', [V('A-03', None, f'code {PROG}: no pull request', [PROG])], [PROG], acts=[('code', PROG)], tree='=c0')])
case('a18-pin-pushed', 'The pin is changed by a push (A-03, pin): the act pin.',
     [ROOT(), commit('c1', [put(PIN, 'version: 2\n')])], evidence={'@c1@': NOPULL},
     reverts=[OFFERED('c1', 'c0', [V('A-03', None, f'pin {PIN}: no pull request', [PIN])], [PIN], acts=[('pin', PIN)], tree='=c0')])
case('a19-settings-pushed', 'A setting is added by a push, not about the owners (A-03, settings): the act settings.',
     [ROOT(), commit('c1', [put(SET, 'owners: [alice/1001, bob/1002]\napprovals: 1\nwitnesses: [carol/1003]\n')])], evidence={'@c1@': NOPULL},
     reverts=[OFFERED('c1', 'c0', [V('A-03', None, f'settings {SET}: no pull request', [SET])], [SET], acts=[('settings', SET)], tree='=c0')])
case('a20-unknown-setting', 'An unknown key is added to the settings by a push: S-05 at the line, and A-03 for the act. The revert only puts the settings file back, which repairs it, so the check finds no problem of the settings.',
     [ROOT(), commit('c1', [put(SET, 'owners: [alice/1001, bob/1002]\napprovals: 1\nbranches: [a]\n')])], evidence={'@c1@': NOPULL},
     reverts=[OFFERED('c1', 'c0', [V('A-03', None, f'settings {SET}: no pull request', [SET]), {**V('S-05', None, 'branches', [SET])}], [SET], acts=[('settings', SET)], tree='=c0')])
case('a21-owners-changed', 'A push drops an owner and lowers the approvals (A-03 for owners and for settings). The built commit has no problem and carries the act owners, which needs the bar: not offered.',
     [ROOT(), commit('c1', [put(SET, 'owners: [alice/1001]\napprovals: 1\n')])], evidence={'@c1@': NOPULL},
     reverts=[BAR('c1', 'c0', [V('A-03', None, f'owners {SET}: no pull request', [SET]), V('A-03', None, f'settings {SET}: no pull request', [SET])], [SET],
                  [('settings', SET), ('owners', SET)], [('owners', SET)], tree='=c0')])
case('a22-instructions-pushed', 'The skill that agents read is edited by a push (A-03, instructions).',
     [ROOT(WFTREE), commit('c1', [put(SKILL, 'skill, edited\n')])], evidence={'@c1@': NOPULL},
     reverts=[OFFERED('c1', 'c0', [V('A-03', None, f'instructions {SKILL}: no pull request', [SKILL])], [SKILL], acts=[('instructions', SKILL)], tree='=c0')])
case('a23-pin-and-program-in-one-commit', 'The pin and a program are changed by one push: two violations, and the restore set holds both paths; the acts pin and code.',
     [ROOT(WFTREE), commit('c1', [put(PIN, 'version: 2\n'), put(PROG, '// edited\n')])], evidence={'@c1@': NOPULL},
     reverts=[OFFERED('c1', 'c0', [V('A-03', None, f'code {PROG}: no pull request', [PROG]), V('A-03', None, f'pin {PIN}: no pull request', [PIN])], [PIN, PROG], acts=[('pin', PIN), ('code', PROG)], tree='=c0')])


case('a24-a-record-and-the-pin-in-one-commit', 'A sealed record is edited and the pin is changed in one push: the violations are of a record (P-02, P-06) and of no record (A-03 pin). Both are put back; the line does not offer the note, because a note excuses a violation of a record only.',
     [ROOT(), commit('c1', [TAMPER, put(PIN, 'version: 2\n')])], evidence={'@c1@': NOPULL},
     reverts=[OFFERED('c1', 'c0', [V('A-03', None, f'pin {PIN}: no pull request', [PIN]), LINE17(name(2)), SEAL(name(2))], [PIN, P2], acts=[('accept', P2), ('pin', PIN)], tree='=c0')])

# ---- b: series, merges, no path, undone, excused ----------------------------------------------------------------------------------------------------------------
case('b01-series-of-two-commits-on-one-workflow-file', 'Two pushes change the same workflow file. The revert of the newer (put back what the first push left) is offered; the older cannot be made, because a later commit changed the file: the test is on the state. The two lines of the incident are in the order of the history, the older commit first.',
     [ROOT(WFTREE), commit('c1', [WF_EDIT]), commit('c2', [put(WF, 'name: Records integrity\n# edited twice\n')])], evidence={'@c1@': NOPULL, '@c2@': NOPULL},
     reverts=[OFFERED('c2', 'c1', [V('A-03', None, f'workflow {WF}: no pull request', [WF])], [WF], acts=[('workflow', WF)], tree='=c1'),
              LATER('c1', 'c0', [V('A-03', None, f'workflow {WF}: no pull request', [WF])], [WF], [WF])])
GOOD = put('good.txt', 'good\n')
case('b02-merge-commit-with-a-good-file', 'A merge commit whose pull request added a good file and edited a sealed record is judged by its net change against its first parent: only the violating path is restored and the good file is left alone. The tree of the revert is the tree of the side commit.',
     [ROOT(), commit('x1', [GOOD], parents=['c0']), commit('m', [GOOD, TAMPER], parents=['c0', 'x1'], message='Merge pull request #4 from a/b')], head='m',
     reverts=[OFFERED('m', 'c0', [LINE17(name(2)), SEAL(name(2))], [P2], left=['good.txt'], acts=[('accept', P2)], tree='=x1')])
case('b03-merge-commit-judged-against-its-first-parent-only', 'The pull request branch holds the edit of the sealed record and the merge commit has the branch as its second parent. The first-parent history has the merge commit only, and its first parent is the commit before it.',
     [ROOT(), commit('x1', [TAMPER], parents=['c0']), commit('m', [TAMPER], parents=['c0', 'x1'], message='Merge pull request #5 from a/b')], head='m',
     reverts=[OFFERED('m', 'c0', [LINE17(name(2)), SEAL(name(2))], [P2], acts=[('accept', P2)], tree='=c0')])
APP = {**W, 'src/a.ts': 'a\n', 'src/x/b.ts': 'b\n', 'README.md': 'r\n', 'lib/c.js': 'c\n', SET: 'owners: [alice/1001, bob/1002]\napprovals: 1\n', PIN: 'version: 1\n',
       f'{D}/{name(1)}': rec(1, 'accepted', True, keys='applies-to:\n  - src/**'), f'{D}/{name(2)}': rec(2, 'accepted', True, keys='applies-to:\n  - README.md\n  - lib/*.js')}
case('b04-a-violation-with-no-path', 'The last file that an applies-to item matches is deleted (P-18): the violation names the record, which the commit did not change, and the commit changed no path inside the records folder, so there is nothing to restore. The README that was deleted is not restored either.',
     [commit('c0', dump(APP)), commit('c1', [drop('README.md')])],
     reverts=[NOPATH('c1', 'c0', [V('P-18', name(2), 'README.md', [])], left=['README.md'])])
case('b05-no-path-next-to-a-path', 'The same deletion with a record made executable in the same commit (T-01): the paths of P-18 are the paths that the commit changed in the records folder, which is the record, so the restore set is the record, and the deleted README is left alone.',
     [commit('c0', dump(APP)), commit('c1', [drop('README.md'), {**rput(3, rec(3)), 'mode': '100755'}])],
     reverts=[OFFERED('c1', 'c0', [V('P-18', name(2), 'README.md', [P3]), V('T-01', name(3), '', [P3])], [P3], left=['README.md'], tree=None)])
case('b06-undone', 'A sealed record is edited and the next commit puts it back: the entry of the edit says undone and has no line; the commit that put it back has no violation, so it has no entry.',
     [ROOT(), commit('c1', [TAMPER]), commit('c2', [rput(2, rec(2, 'accepted', True))])],
     reverts=[UNDONE('c1', 'c0', [V('P-02', name(2), 'line 17', [P2], 'undone'), V('P-06', name(2), 'seal does not match', [P2], 'undone')])])
NOTE_C1 = txt([dev(1, 'commit @c1@')])
AP_ITEMS = lambda items: 'applies-to:\n' + ''.join(f'  - {i}\n' for i in items).rstrip('\n')
case('b07-excused', 'A note on a record names the commit that took the last file of an applies-to item away: the violation is excused, the entry says excused and has no line.',
     [commit('c0', dump(APP)), commit('c1', [drop('README.md')]), commit('c2', [rput(2, rec(2, 'accepted', True, keys=AP_ITEMS(['README.md', 'lib/*.js']), deviations=NOTE_C1))])],
     reverts=[EXCUSED('c1', 'c0', [V('P-18', name(2), 'README.md', [], 'excused', note=note_of(name(2), 1, 'commit @c1@'))])])
DROP3 = drop(P3)
case('b08-excused-next-to-standing', 'A record is deleted and restored with other bytes and a note that names the deleting commit: P-01 is excused; V-08 and V-32 stand. The restore set holds the paths of the violations that stand only; the record is at the tip, and it was absent at the commit, so a later commit changed it.',
     [ROOT(), commit('c1', [DROP3]), commit('c2', [rput(3, rec(3, consequences='- Back, differently.', deviations=NOTE_C1))])],
     reverts=[LATER('c1', 'c0', [V('V-08', None, '', [P3]), V('P-01', name(3), '', [P3], 'excused', note=note_of(name(3), 1, 'commit @c1@')), V('V-32', 'README.md', '', [P3])], [P3], [P3])])
case('b09-two-commits-in-two-issues', 'A sealed record is edited by two pushes in a row, without a new seal: the issue of P-02 has the first commit, the issue of P-06 has both. The older cannot be made (a later commit changed the record); the newer would put back a text whose seal does not verify, and the check refuses it with P-06. The lines are in the order of the history, the older first.',
     [ROOT(), commit('c1', [TAMPER]), commit('c2', [rput(2, rec(2, 'accepted', True).replace('- Rule 2.', '- Rule 2, changed twice.'))])],
     reverts=[REFUSED('c2', 'c1', [SEAL(name(2))], [P2], [(name(2), 'P-06', 'seal does not match')], text_of('P-06', 'seal does not match')),
              LATER('c1', 'c0', [LINE17(name(2)), SEAL(name(2))], [P2], [P2])])
case('b10-the-tip-is-never-an-entry', 'A record that says accepted and has no seal is in the tree when the audit starts: the tip reports it (kind state), and no commit has the violation. There is no entry and no line.',
     [commit('c0', dump({**W, P3: rec(3, 'accepted')})), commit('c1', [put('other.txt', 'x\n')])], reverts=[])
case('b11-a-record-with-a-closing-keyword', 'The text of the record that a push edits says "Fixes #1" and "closes #2", and the commit message too: neither is read, so no closing keyword is in the plan or in the lines.',
     [ROOT(), commit('c1', [rput(2, rec(2, 'accepted', True, consequences='- Fixes #1, closes #2, resolves #3.'))], message='Fixes #1\n\nCloses #2, resolves #3. @someone please look.')],
     reverts=[REFUSED('c1', 'c0', [V('P-02', name(2), 'line 6', [P2])], [P2], [(name(2), 'P-02', 'line 6')], text_of('P-02', 'line 6'))])
AV = lambda c: V('A-03', None, f'workflow {WF}: no pull request', [WF])
case('b12-a-later-commit-leaves-the-path-as-the-commit-left-it', 'Three pushes change the same workflow file: the first edits it, the second edits it again, the third puts it back as the first left it. The state of the file at the tip is what the first commit left, so the first commit is offered although two later commits touched the file (the test is on the state, not on the history); the second is undone (the file is as the first commit left it, which is how it was before the second).',
     [ROOT(WFTREE), commit('c1', [WF_EDIT]), commit('c2', [put(WF, 'name: Records integrity\n# other\n')]), commit('c3', [WF_EDIT])], evidence={'@c1@': NOPULL, '@c2@': NOPULL, '@c3@': NOPULL},
     reverts=[OFFERED('c3', 'c2', [AV('c3')], [WF], acts=[('workflow', WF)], tree='=c2'),
              UNDONE('c2', 'c1', [V('A-03', None, f'workflow {WF}: no pull request', [WF], 'undone')]),
              OFFERED('c1', 'c0', [AV('c1')], [WF], acts=[('workflow', WF)], tree='=c0')])
case('b13-only-one-of-two-paths-changed-later', 'The pin and a program are changed by one push, and a second push changes the program again. The restore set of the first commit holds both paths, and the plan names only the one that changed later (the pin is as the first commit left it).',
     [ROOT(WFTREE), commit('c1', [put(PIN, 'version: 2\n'), put(PROG, '// edited\n')]), commit('c2', [put(PROG, '// edited again\n')])], evidence={'@c1@': NOPULL, '@c2@': NOPULL},
     reverts=[OFFERED('c2', 'c1', [V('A-03', None, f'code {PROG}: no pull request', [PROG])], [PROG], acts=[('code', PROG)], tree='=c1'),
              LATER('c1', 'c0', [V('A-03', None, f'code {PROG}: no pull request', [PROG]), V('A-03', None, f'pin {PIN}: no pull request', [PIN])], [PIN, PROG], [PROG])])
case('b14-a-violation-of-the-tip-has-no-line-though-the-tip-has-one', 'The tip has a record that says accepted and has no seal (kind state: the issue of 0003:P-06 has no line), and the commit that is the tip is itself a push that edits a sealed record, so that it has an entry. The lines are for the keys that have a violation at that commit (the issues of 0002:P-02 and 0002:P-06), and the key of the tip has none.',
     [ROOT(owned(extra={P3: rec(3, 'accepted')})), commit('c1', [TAMPER])],
     reverts=[OFFERED('c1', 'c0', [LINE17(name(2)), SEAL(name(2))], [P2], acts=[('accept', P2)], tree='=c0')])


# ---- c: names that people can commit; every file is a V-05 (a file in the records folder that is no record) -------------------------------------------------------------------
# (`unsafe_text` and `code`, the page's rule for a text in a code span, are defined above `text_of`, which uses them)


def strays(cid, note, names, make=None, tree=None, rule='V-05', **more):
    """A push adds files with these names to the records folder (each is a V-05) and the revert takes them away: offered, with no act."""
    make = make or (lambda n: put(f'{D}/{n}', 'x\n'))
    ordered = sorted(names, key=lambda n: n.encode('utf-8', 'surrogateescape'))
    paths = [f'{D}/{n}' for n in ordered]
    case(cid, note, [ROOT(), commit('c1', [make(n) for n in names])],
         reverts=[OFFERED('c1', 'c0', [V(rule, n, '', [f'{D}/{n}']) for n in ordered], paths, tree='=c0')], **more)


strays('c01-spaces-quotes-backslash', 'Names with a space, a double quote inside and at the start, and a backslash.', ['a b.txt', 'q"uote.txt', '"lead.txt', 'back\\slash.txt'])
strays('c02-glob-characters', 'Names that a shell or a pathspec would read as patterns: [ ] * ?.', ['x[1]*?.txt', '[a-z]', '*', 'what?'])
strays('c03-leading-dash', 'Names that begin with a dash, so that a tool that takes them as options would be fooled.', ['-rf.txt', '--help', '-'])
strays('c04-line-feed-and-tab', 'A line feed and a tab inside a name: the paths in the fields are the real ones, the paths in the texts are written \\u{a} and \\u{9}.', ['a\nb.txt', 'a\tb.txt', 'carriage\rreturn'])
strays('c05-backtick-mention-and-number', 'A backtick, an @ that names a person, and a number sign: in a text a backtick is \\u{60} and an @ is \\u{40}, and the name is in a code span.', ['a`b.txt', '@someone-please-look.txt', '#1.txt', 'Fixes #1.txt'])
strays('c06-non-ascii-and-bidi', 'Letters outside ASCII, a right-to-left override, a left-to-right mark, an isolate, a byte order mark and a line separator in names.', ['ünï.txt', 'x‮y.txt', 'm‎k.txt', 'i⁦j.txt', 'b﻿om.txt', 'l s.txt'])
strays('c07-name-longer-than-200', 'A name of 230 letters: nothing is cut.', ['a' * 230 + '.txt'])
strays('c08-colon-in-a-name', 'A colon in a name, which a revision syntax would read as a path.', ['a:b.txt', ':top.txt', 'HEAD:x.txt'])
strays('c09-more-than-ten-paths', 'Thirteen files: the text names ten and says `and 3 more`; the lists in the fields hold all thirteen.', ['s%02d.txt' % i for i in range(1, 14)])
strays('c10-ten-paths-exactly', 'Exactly ten files: no `and N more`.', ['t%02d.txt' % i for i in range(1, 11)])
strays('c11-eleven-paths', 'Eleven files: ten and `and 1 more`.', ['u%02d.txt' % i for i in range(1, 12)])
strays('c12-invisible-code-points', 'One name for each group of the 20 code points that the library showed as they are until the kit had one `printable` (the soft hyphen, the Mongolian vowel separator, the zero-width space and joiners, the word joiner with the invisible operators, the deprecated format characters, the annotation marks): in a text each is written \\u{hex}, in the fields the names are the real ones.',
       ['soft\u00adhyphen.txt', 'mongolian\u180evowel.txt', 'zero\u200bwidth\u200cnon\u200djoiner.txt', 'word\u2060joiner\u2061\u2062\u2063\u2064.txt', 'deprecated\u206a\u206b\u206c\u206d\u206e\u206f.txt', 'annotation\ufff9\ufffa\ufffb.txt'])


# ---- d: kinds of entry that a name can have, folders and files that take each other's place, the first commit -------------------------------------------------------------------
strays('d01-symlink', 'A symbolic link (mode 120000) in the records folder is V-04, and the revert takes it away like any other file.', ['link'], make=lambda n: {'symlink': f'{D}/{n}', 'target': '../../README.md'}, rule='V-04')
strays('d02-submodule', 'A gitlink (mode 160000, the object need not exist) in the records folder is V-04 too.', ['sub'], make=lambda n: {'submodule': f'{D}/{n}'}, rule='V-04')
case('d03-executable-file', 'A file that is no record is added with the executable mode: V-05 and T-01 at the same path; the revert takes the file away.',
     [ROOT(), commit('c1', [put(STRAY, 'a\n', mode='100755')])],
     reverts=[OFFERED('c1', 'c0', [V('T-01', 'notes.txt', '', [STRAY]), V('V-05', 'notes.txt', '', [STRAY])], [STRAY], tree='=c0')])
case('d04-a-file-gives-way-to-a-folder', 'A file of the records folder is replaced by a folder in a push (V-06 for the folder; its path is the path that the commit changed, the file that is gone). The revert puts the whole path back: the folder is taken away and the file is put back, so the tree is the tree of the first parent. The check refuses it, because the file is a file that is no record (V-05) and the tip has none.',
     [commit('c0', dump({**owned(), f'{D}/thing': 'a file\n'})), commit('c1', [put(f'{D}/thing/inner.txt', 'in\n')])],
     reverts=[REFUSED('c1', 'c0', [V('V-06', 'thing', '', [f'{D}/thing'])], [f'{D}/thing'], [('thing', 'V-05', '')], text_of('V-05'), tree='=c0')])
case('d05-a-folder-gives-way-to-a-file', 'A folder of the records folder is replaced by a file with its name (V-05, the path is the file). The revert puts the whole path back: the folder with its file at the first parent, and the file taken away; the tree is the tree of the first parent, and the check refuses it, because a folder in the records folder is V-06 and the tip has none.',
     [commit('c0', dump({**owned(), f'{D}/dir/f.txt': 'in\n'})), commit('c1', [put(f'{D}/dir', 'now a file\n')])],
     reverts=[REFUSED('c1', 'c0', [V('V-05', 'dir', '', [f'{D}/dir'])], [f'{D}/dir'], [('dir', 'V-06', '')], text_of('V-06'), tree='=c0')])
case('d06-a-later-commit-puts-a-folder-where-the-file-was', 'A stray file is added, and a later commit replaces it with a folder of the same name: the state of the path at the tip is a folder, which the first commit did not leave, so the older cannot be made. The newer would put the file back, and the check refuses it with V-05.',
     [ROOT(), commit('c1', [put(f'{D}/thing', 'a file\n')]), commit('c2', [put(f'{D}/thing/inner.txt', 'in\n')])],
     reverts=[REFUSED('c2', 'c1', [V('V-06', 'thing', '', [f'{D}/thing'])], [f'{D}/thing'], [('thing', 'V-05', '')], text_of('V-05'), tree='=c1'),
              LATER('c1', 'c0', [V('V-05', 'thing', '', [f'{D}/thing'])], [f'{D}/thing'], [f'{D}/thing'])])
case('d07-a-later-commit-puts-a-file-where-the-folder-was', 'A stray folder with a file is added, and a later commit replaces the folder with a file of the same name: the first commit names the file inside the folder, which is not at the tip, as it was not at the first parent: its violation is undone, and it has no line. The newer would put the folder back, and the check refuses it with V-06.',
     [ROOT(), commit('c1', [put(f'{D}/dir/f.txt', 'in\n')]), commit('c2', [put(f'{D}/dir', 'now a file\n')])],
     reverts=[REFUSED('c2', 'c1', [V('V-05', 'dir', '', [f'{D}/dir'])], [f'{D}/dir'], [('dir', 'V-06', '')], text_of('V-06'), tree='=c1'),
              UNDONE('c1', 'c0', [V('V-06', 'dir', '', [f'{D}/dir/f.txt'], 'undone')])])
case('d08-a-workflow-file-becomes-a-folder', 'Outside the records folder nothing refuses a folder: the workflow file of the kit is replaced by a folder with a file in it (act workflow). The revert puts the whole path back, taking the folder away: the tree is the tree of the first parent, the check accepts it with the act workflow, and the narrowest honest answer for a path that was a file and is a folder is the one for any other path.',
     [ROOT(WFTREE), commit('c1', [put(f'{WF}/inner.yml', 'x: 1\n')])], evidence={'@c1@': NOPULL},
     reverts=[OFFERED('c1', 'c0', [V('A-03', None, f'workflow {WF}: no pull request', [WF])], [WF], acts=[('workflow', WF)], tree='=c0')])
case('d09-a-workflow-folder-becomes-a-file', 'The other way: the first parent has a folder where the workflow file is and the commit replaces it by the file. The revert puts the folder back with its file and takes the file away.',
     [commit('c0', dump({k: v for k, v in WFTREE.items() if k != WF} | {f'{WF}/inner.yml': 'x: 1\n'})), commit('c1', [put(WF, 'name: Records integrity\n')])], evidence={'@c1@': NOPULL},
     reverts=[OFFERED('c1', 'c0', [V('A-03', None, f'workflow {WF}: no pull request', [WF])], [WF], acts=[('workflow', WF)], tree='=c0')])
case('d10-the-first-parent-has-an-executable-file', 'A push makes the workflow file executable, and a second push edits it as a normal file. The revert of the second puts back what the first left: the content and the executable mode. The tree is the tree of the first commit, which says that the mode of a file is put back too.',
     [ROOT(WFTREE), commit('c1', [put(WF, 'name: Records integrity\n', mode='100755')]), commit('c2', [put(WF, 'name: Records integrity\n# edited\n')])], evidence={'@c1@': NOPULL, '@c2@': NOPULL},
     reverts=[OFFERED('c2', 'c1', [V('A-03', None, f'workflow {WF}: no pull request', [WF])], [WF], acts=[('workflow', WF)], tree='=c1'),
              LATER('c1', 'c0', [V('A-03', None, f'workflow {WF}: no pull request', [WF])], [WF], [WF])])
SYM = f'{D}/link'
case('d11-the-first-parent-has-a-symbolic-link', 'A push adds a symbolic link to the records folder and a second push changes where it points (V-04 both times). The revert of the second puts back the link as it was, with its mode (120000), so its tree is the tree of the first commit; the check refuses it, because a link in the records folder is not allowed.',
     [ROOT(), commit('c1', [{'symlink': SYM, 'target': '../../README.md'}]), commit('c2', [{'symlink': SYM, 'target': '../../other.md'}])],
     reverts=[REFUSED('c2', 'c1', [V('V-04', 'link', '', [SYM])], [SYM], [('link', 'V-04', '')], text_of('V-04'), tree='=c1'),
              LATER('c1', 'c0', [V('V-04', 'link', '', [SYM])], [SYM], [SYM])])
ROOT_FILES = sorted((p for p in owned() if p != STRAY), key=lambda q: q.encode())   # every file of the first commit is a change against the empty tree
case('e01-first-commit', 'The first commit of the history has a file that is no record in the records folder: it is judged against the empty tree, so it has no first parent. The revert puts the path back as it is in the empty tree (absent); the entry has `parent` null and the line says so.',
     [commit('c0', dump({**owned(), STRAY: 'a\n'}))], frm=None,
     reverts=[OFFERED('c0', None, [V('V-05', 'notes.txt', '', [STRAY])], [STRAY], left=ROOT_FILES, tree=None)])
case('e02-first-commit-and-a-later-one', 'The same with a commit after it that changes another file: the state of the path at the tip is what the first commit left.',
     [commit('c0', dump({**owned(), STRAY: 'a\n'})), commit('c1', [put('other.txt', 'x\n')])], frm=None,
     reverts=[OFFERED('c0', None, [V('V-05', 'notes.txt', '', [STRAY])], [STRAY], left=ROOT_FILES, tree=None)])
case('e03-empty-tree', 'The history starts with a commit that has no file; a push adds a file to the records folder. The revert is the empty tree (the tree of the first parent), which has no records folder, and the check refuses it (V-01).',
     [commit('c0', []), commit('c1', [put(STRAY, 'a\n')])],
     reverts=[REFUSED('c1', 'c0', [V('V-02', 'README.md', '', [STRAY]), V('V-05', 'notes.txt', '', [STRAY]), V('V-03', 'template.md', '', [STRAY])], [STRAY], [(None, 'V-01', '')], text_of('V-01'), tree='=c0')])
case('e04-attributes-for-a-restored-path', 'The root has a .gitattributes file that sets a filter and the line ending for every text file: git attributes are read from the tree, nothing is run, and the added file has the attribute `filter` (T-02) and is no record (V-05).',
     [commit('c0', dump({**owned(), '.gitattributes': '*.txt filter=evil eol=crlf text\n'})), commit('c1', [put(f'{D}/x.txt', 'a\n')])],
     reverts=[OFFERED('c1', 'c0', [V('T-02', 'x.txt', 'filter: evil', [f'{D}/x.txt']), V('V-05', 'x.txt', '', [f'{D}/x.txt'])], [f'{D}/x.txt'], tree='=c0')])
BROKEN_SET = {**owned(), SET: 'owners: [alice/1001, bob/1002]\napprovals: 1\nbranches: [a]\n'}
case('f01-a-problem-of-the-settings-counts', 'The settings of the tip have an unknown key (S-05), and a push adds a file that is no record. The violation of the settings is reported at the commit and counted as undone (the settings file is as it was at the first parent, still broken: the test of the page is on the state); putting the file back does not repair the settings, and the check names the problem of the settings, which counts.',
     [commit('c0', dump(BROKEN_SET)), commit('c1', [put(STRAY, 'a\n')])],
     reverts=[REFUSED('c1', 'c0', [V('S-05', None, 'branches', [SET], 'undone'), V('V-05', 'notes.txt', '', [STRAY])], [STRAY], [(None, 'S-05', 'branches')], text_of('S-05', 'branches'), tree=None)])

HOSTILE_LINE = 'Fixes #2 @someone `x` *[y](http://a.b)*'
BROKEN_SET_H = {**owned(), SET: 'owners: [alice/1001, bob/1002]\napprovals: 1\n' + HOSTILE_LINE + '\n'}
case('f03-a-problem-detail-with-markdown-and-a-mention', 'The settings of the tip have a line that is no setting (S-03), and the line is text that would mention a person, link, emphasise and close an issue. The detail of the problem is in the reason of the entry as ONE code span, whatever it holds: an @ is written \\u{40} and a backtick \\u{60} inside it.',
     [commit('c0', dump(BROKEN_SET_H)), commit('c1', [put(STRAY, 'a\n')])],
     reverts=[REFUSED('c1', 'c0', [V('S-03', None, HOSTILE_LINE, [SET], 'undone'), V('V-05', 'notes.txt', '', [STRAY])], [STRAY], [(None, 'S-03', HOSTILE_LINE)], text_of('S-03', HOSTILE_LINE), tree=None)])
TAB_LINE = 'not a setting, a tab\there'
BROKEN_SET_T = {**owned(), SET: 'owners: [alice/1001, bob/1002]\napprovals: 1\n' + TAB_LINE + '\n'}
case('f04-a-problem-detail-with-control-characters', 'The settings of the tip have a line that is no setting (S-03), with a tab in it. The reason shows the character as `printable` writes it, and the field `detail` of the violation has the real ones.',
     [commit('c0', dump(BROKEN_SET_T)), commit('c1', [put(STRAY, 'a\n')])],
     reverts=[REFUSED('c1', 'c0', [V('S-03', None, TAB_LINE, [SET], 'undone'), V('V-05', 'notes.txt', '', [STRAY])], [STRAY], [(None, 'S-03', TAB_LINE)], text_of('S-03', TAB_LINE), tree=None)])
INVISIBLE_LINE = 'not yaml a\u00adb c\u180ed e\u200bf g\u2060h i\u2065j k\u206al m\ufff9n'
BROKEN_SET_I = {**owned(), SET: 'owners: [alice/1001, bob/1002]\napprovals: 1\n' + INVISIBLE_LINE + '\n'}
case('f08-a-problem-detail-with-invisible-code-points', 'The settings of the tip have a line that is no setting (S-03) with one code point of each group of the 20 in it (the soft hyphen, the Mongolian vowel separator, the zero-width space, the word joiner, a deprecated format character, an annotation mark). The reason writes each \\u{hex} inside the code span, and the field `detail` of the violation has the real ones.',
     [commit('c0', dump(BROKEN_SET_I)), commit('c1', [put(STRAY, 'a\n')])],
     reverts=[REFUSED('c1', 'c0', [V('S-03', None, INVISIBLE_LINE, [SET], 'undone'), V('V-05', 'notes.txt', '', [STRAY])], [STRAY], [(None, 'S-03', INVISIBLE_LINE)], text_of('S-03', INVISIBLE_LINE), tree=None)])
MID_LINE = 'not a setting; it resolves #3, FIXED #4'
BROKEN_SET_M = {**owned(), SET: 'owners: [alice/1001, bob/1002]\napprovals: 1\n' + MID_LINE + '\n'}
case('f05-a-closing-keyword-in-the-middle-of-a-detail', 'The line that is no setting has closing keywords in the middle of it, one in lower case and one in capitals: the whole detail is one code span, as any detail is.',
     [commit('c0', dump(BROKEN_SET_M)), commit('c1', [put(STRAY, 'a\n')])],
     reverts=[REFUSED('c1', 'c0', [V('S-03', None, MID_LINE, [SET], 'undone'), V('V-05', 'notes.txt', '', [STRAY])], [STRAY], [(None, 'S-03', MID_LINE)], text_of('S-03', MID_LINE), tree=None)])
NEAR_LINE = 'a prefixed, disclosed fixture of #5'
BROKEN_SET_N = {**owned(), SET: 'owners: [alice/1001, bob/1002]\napprovals: 1\n' + NEAR_LINE + '\n'}
case('f06-words-that-only-contain-a-closing-keyword', 'The line that is no setting has words that contain a closing keyword inside a longer word (prefixed, disclosed, fixture): they are no keywords, and the detail is one code span all the same, as any detail is (the rule has no list of words).',
     [commit('c0', dump(BROKEN_SET_N)), commit('c1', [put(STRAY, 'a\n')])],
     reverts=[REFUSED('c1', 'c0', [V('S-03', None, NEAR_LINE, [SET], 'undone'), V('V-05', 'notes.txt', '', [STRAY])], [STRAY], [(None, 'S-03', NEAR_LINE)], text_of('S-03', NEAR_LINE), tree=None)])
SET_LINE = 'not yaml #12 see [x](http://example.com)'
BROKEN_SET_L = {**owned(), SET: 'owners: [alice/1001, bob/1002]\napprovals: 1\n' + SET_LINE + '\n'}
case('f07-a-line-with-a-number-and-a-link-stands-and-the-revert-is-refused-for-it', 'The line of the settings that is no setting has a number and a link in it, and a push changes the file (a comment line is added): S-03 stands at the commit, and the revert, which puts the settings of the first parent back, is refused by the check for the same line. The detail is one code span in the reason, the same text as in the violation line of the incident issue (the cases of audit-effects).',
     [commit('c0', dump(BROKEN_SET_L)), commit('c1', [put(SET, BROKEN_SET_L[SET] + '# changed\n')])],
     reverts=[REFUSED('c1', 'c0', [V('S-03', None, SET_LINE, [SET])], [SET], [(None, 'S-03', SET_LINE)], text_of('S-03', SET_LINE), acts=[('settings', SET)], tree='=c0')])

def series(cid, note, count):
    """`count` pushes, each of which adds one file to the records folder: one key, `other:V-05`, `count` commits, each offered. Only the newest 25 have a line."""
    names = ['v%02d.txt' % k for k in range(1, count + 1)]
    commits = [ROOT()] + [commit('c%d' % k, [put(f'{D}/{names[k - 1]}', 'x\n')]) for k in range(1, count + 1)]
    reverts = [OFFERED('c%d' % k, 'c%d' % (k - 1), [V('V-05', names[k - 1], '', [f'{D}/{names[k - 1]}'])], [f'{D}/{names[k - 1]}']) for k in range(count, 0, -1)]
    case(cid, note, commits, **{'reverts': reverts})


series('h01-twenty-five-commits-of-one-key', 'Twenty-five pushes, each adds a stray file: every commit has a line and there is no count line.', 25)
series('h02-twenty-six-commits-of-one-key', 'Twenty-six pushes: the 25 newest have a line (the oldest of them first), and one line says that 1 older commit has none ("1 older commit ... has no line here").', 26)
series('h03-twenty-seven-commits-of-one-key', 'Twenty-seven pushes: the 25 newest have a line, and one line says that 2 older commits have none.', 27)
ACTS11 = ['.github/workflows/records-integrity.yml', '.github/workflows/records-audit.yml', '.github/workflows/records-setup-check.yml', '.github/workflows/records-updater.yml',
          '.github/workflows/records-review-signal.yml', '.github/workflows/records-rerun.yml'] + [f'.github/record-keeper/{n}' for n in ['record-keeper.mjs', 'check-pull-request.mjs', 'run-audit.mjs', 'setup-check.mjs', 'updater.mjs']]
case('h04-eleven-acts-in-one-push', 'A direct push edits six workflow files and five programs: eleven acts. The line names ten and says `and 1 more`; the field `acts` of `built` has all eleven.',
     [ROOT(owned(extra={f: 'x\n' for f in ACTS11})), commit('c1', [put(f, 'x\n# edited\n') for f in ACTS11])], evidence={'@c1@': NOPULL},
     reverts=[OFFERED('c1', 'c0', sorted([V('A-03', None, f'{"workflow" if "workflows" in f else "code"} {f}: no pull request', [f]) for f in ACTS11], key=lambda v: v['detail'].encode()),
                      sorted(ACTS11, key=lambda f: f.encode()), acts=[('workflow', f) for f in sorted(ACTS11[:6], key=lambda f: f.encode())] + [('code', f) for f in sorted(ACTS11[6:], key=lambda f: f.encode())], tree='=c0')])

BROKEN_SET_B = {**owned(), SET: 'owners: [alice/1001, bob/1002]\napprovals: 1\nbranches: [b]\n'}
case('g01-the-settings-are-still-broken', 'The settings of the base have an unknown key, and a push changes the settings file to another unknown key (S-05, A-03 for the settings): the file is not as it was, so the violation stands. The revert puts the first broken file back, and the check names the problem of the settings, which counts: nothing is offered.',
     [commit('c0', dump(BROKEN_SET)), commit('c1', [put(SET, 'owners: [alice/1001, bob/1002]\napprovals: 1\nbranches: [b]\n')])], evidence={'@c1@': NOPULL},
     reverts=[REFUSED('c1', 'c0', [V('A-03', None, f'settings {SET}: no pull request', [SET]), V('S-05', None, 'branches', [SET])], [SET], [(None, 'S-05', 'branches')], text_of('S-05', 'branches'), acts=[('settings', SET)], tree='=c0')])
def readme_gens(rows, gens):
    out = ['# Decision records', '', 'Some words about the records.', '', '## Generations', '', '| Generation | Record | Status |', '| - | - | - |']
    out += [f'| {g} | [{n:04d}]({name(n)}) | {status} |' for g, n, status in gens]
    out += ['', '## Index', '', '| # | Title | Status |', '| - | - | - |']
    out += [f'| {n:04d} | [{L.title(n)}]({name(n)}) | {status} |' for n, status in rows]
    return '\n'.join(out) + '\n'
GENS = [('g1', 1, 'accepted')]
PROTO = owned(extra={README: readme_gens(ROWS, GENS)})
case('f02-the-protocol-table-changes', 'The table of generations of the index names another record as a protocol record, in a push: act `amendment` for the index. The revert changes the protocol again, so the built commit carries the act amendment and is not offered.',
     [ROOT(PROTO), commit('c1', [put(README, readme_gens(ROWS, GENS + [('g2', 6, 'accepted')]))])], evidence={'@c1@': NOPULL},
     reverts=[BAR('c1', 'c0', [V('A-03', None, f'amendment {README}: no pull request', [README])], [README], [('amendment', README)], [('amendment', README)], tree='=c0')])


BOT = 'github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com>'


def by_hand(repo, tip, tree, commit):
    """The id of the commit that the plan builds, written here as the bytes of the commit object that docs/revert.md describes ("What the program reads"), and hashed by
    `git hash-object` (the tree need not be in this repository: the reference builds in a copy): one parent, the tip; the tree that the check judged; the author and the committer the
    bot, at the committer time of the tip as its object writes it (seconds and time zone); the message `revert: <12 hex digits of the commit>`. It is what a case is written to show for `built.commit`; the reference makes
    the id with `git commit-tree` and the generator stops when the two differ."""
    header = subprocess.run(['git', '-C', repo, 'cat-file', 'commit', tip], capture_output=True, text=True, check=True, env=env).stdout.split('\n\n')[0]
    when = re.search(r'^committer .*> ([0-9]+ [+-][0-9]{4})$', header, re.M).group(1)
    body = f'tree {tree}\nparent {tip}\nauthor {BOT} {when}\ncommitter {BOT} {when}\n\nrevert: {commit[:12]}\n'
    return subprocess.run(['git', '-C', repo, 'hash-object', '-t', 'commit', '--stdin'], input=body, capture_output=True, text=True, check=True, env=env).stdout.strip()


def one(cid):
    """The record of a case for the fixture and the lines to print when what the reference says is not what was written. Runs in a process of its own."""
    c = next(x for x in CASES if x['id'] == cid)
    work = tempfile.mkdtemp(prefix='revert-')
    try:
        spec = copy.deepcopy(c)
        repo, ids = build(spec, work)
        head = ids[c['head'] or c['commits'][-1]['id']]
        fl = lambda x: fill(x, ids)
        frm = None if c['frm'] is None or c['adopted'] else ids.get(c['frm'], c['frm'])
        since = None if c['since'] is None else ids.get(c['since'].strip('@'), c['since'])
        evidence = None
        if c['evidence'] is not None:
            kind, evidence = effects.read_evidence(fl(json.dumps(c['evidence'])).encode())
            assert kind == 'ok', evidence
        kind, doc = ref.revert_plan(repo, head, c['adopted'], frm, since, evidence, TEXTS)
        assert kind == 'ok', doc
        got = labels(doc, ids)
        want_entries = copy.deepcopy(c['reverts'])
        for w, g in zip(want_entries, got['reverts']):
            if 'built' not in w: continue
            tree = w['built']['tree']
            if tree is None: w['built']['tree'] = g['built']['tree'] if 'built' in g else None
            elif tree.startswith('='): w['built']['tree'] = subprocess.run(['git', '-C', repo, 'rev-parse', ids[tree[1:]] + '^{tree}'], capture_output=True, text=True, check=True, env=env).stdout.strip()
            if w['built']['tree'] is not None: w['built']['commit'] = by_hand(repo, head, w['built']['tree'], ids[w['commit'].strip('@')])
        want_blocks = c['blocks'] if c['blocks'] is not None else blocks_of(want_entries)
        got_blocks = {}
        kind, plan = effects.plan(repo, head, c['adopted'], frm, since, evidence, [], '2026-11-10T03:00:00Z', TEXTS, blocks_out=got_blocks)
        assert kind == 'ok', plan
        want_head = '@%s@' % (c['head'] or c['commits'][-1]['id'])
        want_from = (None if c['frm'] is None else '@%s@' % c['frm']) if c['want_from'] is ... else c['want_from']
        mismatch = []
        if got['head'] != want_head: mismatch.append(('head', want_head, got['head']))
        if got['from'] != want_from: mismatch.append(('from', want_from, got['from']))
        if got['reverts'] != want_entries: mismatch.append(('reverts', want_entries, got['reverts']))
        if labels(got_blocks, ids) != want_blocks: mismatch.append(('blocks', want_blocks, labels(got_blocks, ids)))
        said = []
        if mismatch:
            said.append('MISMATCH ' + c['id'])
            for what, want, have in mismatch:
                if what == 'reverts':
                    for i in range(max(len(want), len(have))):
                        a, b = (want[i] if i < len(want) else None), (have[i] if i < len(have) else None)
                        if a != b: said.append('  entry %d\n    want %s\n    got  %s' % (i, json.dumps(a)[:1800], json.dumps(b)[:1800]))
                else: said.append('  %s\n    want %s\n    got  %s' % (what, json.dumps(want)[:1500], json.dumps(have)[:1500]))
        commits = [{'id': k['id'], 'parents': built['parents'], 'message': k['message'], 'changes': k['changes']} for k, built in zip(c['commits'], spec['commits'])]
        record = {'id': c['id'], 'note': c['note'], 'commits': commits}
        if c['head'] is not None: record['head'] = c['head']
        if c['adopted']: record['adopted'] = True
        elif c['frm'] is not None: record['from'] = c['frm']
        if c['since'] is not None: record['since'] = c['since']
        if c['evidence'] is not None: record['evidence'] = c['evidence']
        record['expect'] = {'head': got['head'], 'from': got['from'], 'reverts': got['reverts'], 'blocks': labels(got_blocks, ids)}
        return record, said
    finally:
        shutil.rmtree(work, ignore_errors=True)


def run_cases():
    wanted = [c['id'] for c in CASES if not ONLY or any(c['id'].startswith(o) for o in ONLY.split(','))]
    with multiprocessing.Pool(int(os.environ.get('JOBS', '4'))) as pool: done = pool.map(one, wanted, chunksize=1)
    bad_cases = sum(1 for record, said in done if said)
    for record, said in done:
        for line in said: print(line)
    out = [record for record, said in done]
    if bad_cases:
        print(bad_cases, 'cases differ from what they were written to show')
        sys.exit(1)
    if ONLY:
        print(len(out), 'cases tried, nothing written')
        return
    ids = [r['id'] for r in out]
    assert len(set(ids)) == len(ids), 'ids are not unique'
    with open(OUT, 'w', encoding='utf-8') as f:
        json.dump({'cases': out}, f, ensure_ascii=True, indent=1)
        f.write('\n')
    print(len(out), 'cases')


if __name__ == '__main__': run_cases()
