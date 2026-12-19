"""Builds test/fixtures/audit/cases.json: small histories (commits with parents, a message and changes to the tree of the first parent) and what
`audit` must return for them. Each history is built here with git, the answer is computed with audit_ref.py, and the generator stops when it
differs from the answer written for the case. A commit id that a later commit needs is written @label@ in its content and message, and in the file
the id itself stands there: ids are the same in any build, because the commits are made with a fixed committer and time.
Usage: build_audit_cases.py <out cases.json>"""
import json, os, re, subprocess, sys, tempfile, shutil
sys.path.insert(0, os.path.dirname(__file__))
import audit_lib as L
import audit_ref
from audit_lib import D, name, rec, rput, put, drop, index, ROWS, with_status, g1, TREES

OUT = sys.argv[1]
env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
HISTORIES = []
W = TREES['world']
AP = lambda items: 'applies-to:\n' + ''.join(f'  - {i}\n' for i in items).rstrip('\n')
HEX0 = '1' * 40


def commit(label, changes=(), message=None, parents=None):
    return {'id': label, 'changes': list(changes), 'message': message if message is not None else f'commit {label}', 'parents': parents}


def dump(tree): return [put(p, c) if isinstance(c, str) else {'symlink': p, 'target': c[1]} for p, c in tree.items()]


def history(hid, note, commits, *, head=None, frm=None, since=None, judged, violations=(), excused=(), undone=(), acts=(), cases=()):
    HISTORIES.append(dict(id=hid, note=note, commits=commits, head=head, frm=frm, since=since, want=dict(judged=judged, violations=list(violations), excused=list(excused), undone=list(undone), acts=list(acts), cases=list(cases))))


# What a history is written to show for a violation: the commit, the kind, the file, the rule, the detail and the line, and then, only when the history is written to show it,
# the paths of the violation as docs/revert.md ("The paths of a violation") says (the last element of the tuple). The fixture has the paths that the reference computed for all of them.
def v(c, rule, file=None, detail='', kind='commit', line=None, paths=None): return (c, kind, file, rule, detail, line) + (() if paths is None else (tuple(paths),))
def ex(c, rule, file, detail, note_file, number, case, kind='commit', paths=None): return (c, kind, file, rule, detail, None, note_file, number, case) + (() if paths is None else (tuple(paths),))
BASE = {6: 6, 9: 9}   # the length of a tuple without the paths: violation (6) and excused (9)
def ac(c, kind, path, pull=None, same=None): return (c, kind, path, pull) if same is None else (c, kind, path, pull, tuple(sorted(same)))
def cs(c, kind, number): return (c, kind, number)


def dev(n, case, reason='A one-off.', date='2026-11-08'): return [f'### Deviation {n}', '', f'- date: {date}', f'- case: {case}', f'- reason: {reason}']
def txt(entries): return '\n\n'.join('\n'.join(e) for e in entries)


def apply_tree(before, changes):
    t = dict(before)
    for op in changes:
        if 'write' in op: t[op['write']] = (op.get('mode', '100644'), op['content'])
        elif 'remove' in op: t.pop(op['remove'], None)
        elif 'symlink' in op: t[op['symlink']] = ('120000', op['target'])
        elif 'submodule' in op: t[op['submodule']] = ('160000', '0123456789012345678901234567890123456789')
    for path in list(t):
        parts = path.split('/')
        for i in range(1, len(parts)): t.pop('/'.join(parts[:i]), None)
    return t


def fill(text, ids): return re.sub(r'@([a-z0-9]+)@', lambda m: ids[m.group(1)], text)


def stream(label, tree, message, parents):
    def data(b): return b'data %d\n' % len(b) + b + b'\n'
    s = b'commit refs/heads/' + label.encode() + b'\ncommitter T <t@example.com> 0 +0000\n' + data(message.encode())
    if parents: s += b'from refs/heads/' + parents[0].encode() + b'\n' + b''.join(b'merge refs/heads/' + q.encode() + b'\n' for q in parents[1:])
    s += b'deleteall\n'
    for path, (mode, content) in sorted(tree.items()):
        pb = path.encode()
        if mode == '160000': s += b'M 160000 ' + content.encode() + b' ' + pb + b'\n'
        else: s += b'M ' + mode.encode() + b' inline ' + pb + b'\n' + data(content.encode())
    return s


def build(h, work):
    repo = os.path.join(work, h['id'] + '.git')
    subprocess.run(['git', 'init', '-q', '--bare', repo], check=True)
    trees, ids = {}, {}
    for index_, c in enumerate(h['commits']):
        c['parents'] = c['parents'] if c['parents'] is not None else ([h['commits'][index_ - 1]['id']] if index_ > 0 else [])
        before = trees[c['parents'][0]] if c['parents'] else {}
        c['changes'] = [{**op, **({'content': fill(op['content'], ids)} if 'content' in op else {})} for op in c['changes']]
        c['message'] = fill(c['message'], ids)
        trees[c['id']] = apply_tree(before, c['changes'])
        subprocess.run(['git', '-C', repo, 'fast-import', '--quiet'], input=stream(c['id'], trees[c['id']], c['message'], c['parents']), check=True, env=env)
        ids[c['id']] = subprocess.run(['git', '-C', repo, 'rev-parse', c['id']], capture_output=True, text=True, check=True, env=env).stdout.strip()
    return repo, ids


def lab(ids, cid): return next(k for k, val in ids.items() if val == cid)


def shown(result, ids):
    to = lambda c: lab(ids, c)
    swap = lambda text: re.sub(r'\b[0-9a-f]{40}\b', lambda m: '@%s@' % lab(ids, m.group(0)) if m.group(0) in ids.values() else m.group(0), text)
    plain = lambda q: (to(q['commit']), q['kind'], q['file'], q['rule'], '' if q['rule'].startswith('V-') else swap(q['detail']), q.get('line'))
    return dict(judged=result['judged'],
                violations=[plain(q) + (tuple(q['paths']),) for q in result['violations']],
                excused=[plain(q) + (q['note']['file'], q['note']['number'], swap(q['note']['case'])) + (tuple(q['paths']),) for q in result['excused']],
                undone=[plain(q) + (tuple(q['paths']),) for q in result['undone']],
                acts=[(to(a['commit']), a['kind'], a['path'], a['pull']) + ((tuple(sorted(to(x) for x in a['sameChange'])),) if 'sameChange' in a else ()) for a in result['acts']],
                cases=[(to(c['commit']), c['kind'], c['number']) for c in result['cases']])


def wanted(want): return {k: (sorted(val, key=repr) if isinstance(val, list) else val) for k, val in want.items()}


ROOT = lambda tree=W: commit('c0', dump(tree))
WORLD_ACTS = [ac('c0', 'accept', f'{D}/{name(n)}') for n in (1, 2, 5, 6)]
EDIT3 = rput(3, rec(3, consequences='- Edited.'))
PLAIN = [rput(7, rec(7)), index(ROWS + [(7, 'proposed')])]
TAMPER = rput(2, rec(2, 'accepted', True).replace('- Rule 2.', '- Rule 2, changed.'))
APP_FILES = {'src/a.ts': 'a\n', 'src/x/b.ts': 'b\n', 'README.md': 'r\n', 'lib/c.js': 'c\n'}
APP = {**W, **APP_FILES, f'{D}/{name(1)}': rec(1, 'accepted', True, keys=AP(['src/**'])), f'{D}/{name(2)}': rec(2, 'accepted', True, keys=AP(['README.md', 'lib/*.js']))}
R2 = lambda deviations, items=('README.md', 'lib/*.js'): rput(2, rec(2, 'accepted', True, keys=AP(items), deviations=deviations))
P18 = lambda c, item: v(c, 'P-18', name(2), item)
LOST = ('README.md',)

history('h01-clean-history-judged-from-the-root', 'A tree is created, a proposed record is edited, another added. The first commit is judged against an empty tree: four acceptances, nothing wrong.',
        [ROOT(), commit('c1', [EDIT3]), commit('c2', PLAIN)], judged=3, acts=WORLD_ACTS)
history('h02-from-the-first-commit', 'The same history from the first commit on: it is the base of the next one.', [ROOT(), commit('c1', [EDIT3]), commit('c2', PLAIN)], frm='c0', judged=2)
history('h03-direct-edit-of-a-sealed-record', 'A sealed record is edited in a direct push: P-02 and, as the seal no longer matches, P-06, at that commit; the tip does not repeat them.',
        [ROOT(), commit('c1', [TAMPER])], frm='c0', judged=1, violations=[v('c1', 'P-02', name(2), 'line 17', paths=[f'{D}/{name(2)}']), v('c1', 'P-06', name(2), 'seal does not match', paths=[f'{D}/{name(2)}'])])
history('h04-the-edit-is-reverted', 'The edit is reverted: the record has the bytes it had at the first parent of the edit, so the two violations of the first commit are undone and not counted; the commit that reverts seals the record again, which counts as an acceptance (an act for M2.9), and has no violation.',
        [ROOT(), commit('c1', [TAMPER]), commit('c2', [rput(2, rec(2, 'accepted', True))])], frm='c0', judged=2,
        undone=[v('c1', 'P-02', name(2), 'line 17', paths=[f'{D}/{name(2)}']), v('c1', 'P-06', name(2), 'seal does not match', paths=[f'{D}/{name(2)}'])], acts=[ac('c2', 'accept', f'{D}/{name(2)}')])
history('h05-a-sealed-record-is-deleted', 'A sealed record is deleted and the index follows: P-01 and the gap in the numbers.',
        [ROOT(), commit('c1', [drop(f'{D}/{name(2)}'), index([r for r in ROWS if r[0] != 2])])], frm='c0', judged=1, violations=[v('c1', 'P-01', name(2), paths=[f'{D}/{name(2)}']), v('c1', 'V-08', paths=[f'{D}/{name(2)}', f'{D}/README.md'])])
OTHER3 = f'{D}/{name(3, "other")}'
RENAMED_ROWS = [(n, s, 'other') if n == 3 else (n, s) for n, s in ROWS]
history('h06-a-number-comes-back-under-another-name', 'Record 3 is deleted, and later a record 3 with another name is added.',
        [ROOT(), commit('c1', [drop(f'{D}/{name(3)}'), index([r for r in ROWS if r[0] != 3])]), commit('c2', [put(OTHER3, rec(3)), index(RENAMED_ROWS)])],
        frm='c0', judged=2, violations=[v('c1', 'P-01', name(3)), v('c1', 'V-08'), v('c2', 'A-02', name(3, 'other'), f'0003: {name(3)} -> {name(3, "other")}', kind='register', paths=[OTHER3])])
history('h07-the-same-file-comes-back', 'Record 3 is deleted and the very same file is restored, with its row of the index: the number has its name again, and both violations of the deleting commit are undone. The paths of the gap in the numbers (V-08, a rule of the folder) are the paths that the commit changed in the folder: the record and the index.',
        [ROOT(), commit('c1', [drop(f'{D}/{name(3)}'), index([r for r in ROWS if r[0] != 3])]), commit('c2', [rput(3, rec(3)), index(ROWS)])],
        frm='c0', judged=2, undone=[v('c1', 'P-01', name(3), paths=[f'{D}/{name(3)}']), v('c1', 'V-08', paths=[f'{D}/{name(3)}', f'{D}/README.md'])])
history('h08-a-record-is-renamed', 'Record 3 is renamed: the old name is gone and the new name has the old number.',
        [ROOT(), commit('c1', [drop(f'{D}/{name(3)}'), put(OTHER3, rec(3)), index(RENAMED_ROWS)])],
        frm='c0', judged=1, violations=[v('c1', 'P-01', name(3)), v('c1', 'A-02', name(3, 'other'), f'0003: {name(3)} -> {name(3, "other")}', kind='register')])
history('h09-the-last-audited-commit-is-not-in-the-history', 'The commit that was audited last was on a branch that is no longer part of the history: A-01. The history is judged from the other bound.',
        [ROOT(), commit('c1', [EDIT3], parents=['c0']), commit('x1', [rput(3, rec(3, consequences='- Side.'))], parents=['c0']), commit('c2', PLAIN, parents=['c1'])],
        head='c2', frm='c0', since='@x1@', judged=2, violations=[v('c2', 'A-01', None, 'since @x1@', kind='history')])
history('h10-the-start-is-unknown', 'The commit the audit started from is not in the repository at all.',
        [ROOT(), commit('c1', [EDIT3])], frm=HEX0, judged=2, acts=WORLD_ACTS, violations=[v('c1', 'A-01', None, f'from {HEX0}', kind='history', paths=[])])
history('h11-the-start-is-not-an-ancestor', 'The start is a commit of another branch.',
        [ROOT(), commit('x1', [EDIT3], parents=['c0']), commit('c1', PLAIN, parents=['c0'])], head='c1', frm='@x1@', judged=2, acts=WORLD_ACTS, violations=[v('c1', 'A-01', None, 'from @x1@', kind='history')])
history('h12-the-last-file-of-an-item-goes', 'README.md is deleted: the only file the item of record 2 matches.', [ROOT(APP), commit('c1', [drop('README.md')])], frm='c0', judged=1, violations=[v('c1', 'P-18', name(2), 'README.md', paths=[])])
NOTE_C1 = lambda cite, **kw: commit('c2', [R2(txt([dev(1, cite)]))], **kw)
history('h13-excused-by-the-commit', 'A note on the record cites the commit that took the file away: the violation is excused, the note is an act.',
        [ROOT(APP), commit('c1', [drop('README.md')]), NOTE_C1('commit @c1@')], frm='c0', judged=2,
        excused=[ex('c1', 'P-18', name(2), 'README.md', name(2), 1, 'commit @c1@')], acts=[ac('c2', 'deviation', f'{D}/{name(2)}')])
history('h14-excused-by-the-merge-of-a-pull-request', 'The commit is the merge of pull request 7, and the note cites pull 7.',
        [ROOT(APP), commit('c1', [drop('README.md')], message='Merge pull request #7 from a/b'), NOTE_C1('pull 7')], frm='c0', judged=2,
        excused=[ex('c1', 'P-18', name(2), 'README.md', name(2), 1, 'pull 7')], acts=[ac('c1', 'workflow', 'x') for _ in ()] + [ac('c2', 'deviation', f'{D}/{name(2)}')], cases=[cs('c2', 'pull', 7)])
history('h15-excused-by-a-squash', 'The commit is a squash merge whose subject ends in (#9).',
        [ROOT(APP), commit('c1', [drop('README.md')], message='Delete the readme (#9)'), NOTE_C1('pull 9')], frm='c0', judged=2,
        excused=[ex('c1', 'P-18', name(2), 'README.md', name(2), 1, 'pull 9')], acts=[ac('c1', 'x', 'x') for _ in ()] + [ac('c2', 'deviation', f'{D}/{name(2)}')], cases=[cs('c2', 'pull', 9)])
history('h16-excused-by-an-issue-in-the-message', 'The message of the commit mentions #12 and the note cites issue 12.',
        [ROOT(APP), commit('c1', [drop('README.md')], message='Remove the readme\n\nFixes #12'), NOTE_C1('issue 12')], frm='c0', judged=2,
        excused=[ex('c1', 'P-18', name(2), 'README.md', name(2), 1, 'issue 12')], acts=[ac('c2', 'deviation', f'{D}/{name(2)}')], cases=[cs('c2', 'issue', 12)])
history('h17-an-issue-number-inside-a-longer-number', 'The message mentions #123 and the note cites issue 12: not the same issue.',
        [ROOT(APP), commit('c1', [drop('README.md')], message='Remove the readme (see #123)'), NOTE_C1('issue 12')], frm='c0', judged=2,
        violations=[P18('c1', 'README.md')], acts=[ac('c2', 'deviation', f'{D}/{name(2)}')], cases=[cs('c2', 'issue', 12)])
history('h18-an-issue-number-in-a-word', 'The message has a#12, which is no mention of #12.',
        [ROOT(APP), commit('c1', [drop('README.md')], message='Remove the readme, ticket a#12'), NOTE_C1('issue 12')], frm='c0', judged=2,
        violations=[P18('c1', 'README.md')], acts=[ac('c2', 'deviation', f'{D}/{name(2)}')], cases=[cs('c2', 'issue', 12)])
history('h19-a-pull-cite-needs-the-subject', 'The message mentions #7 in the body, and the note cites pull 7: only the subject names a pull request.',
        [ROOT(APP), commit('c1', [drop('README.md')], message='Remove the readme\n\nMerge pull request #7 from a/b'), NOTE_C1('pull 7')], frm='c0', judged=2,
        violations=[P18('c1', 'README.md')], acts=[ac('c2', 'deviation', f'{D}/{name(2)}')], cases=[cs('c2', 'pull', 7)])
history('h20-a-note-of-another-record-excuses-nothing', 'The violation is on record 1 and the note is on record 2.',
        [ROOT(APP), commit('c1', [drop('src/a.ts'), drop('src/x/b.ts')]), commit('c2', [R2(txt([dev(1, 'commit @c1@')]))])], frm='c0', judged=2,
        violations=[v('c1', 'P-18', name(1), 'src/**')], acts=[ac('c2', 'deviation', f'{D}/{name(2)}')])
history('h21-a-note-citing-another-commit', 'The note cites the first commit, not the one that took the file away.',
        [ROOT(APP), commit('c1', [drop('README.md')]), commit('c2', [R2(txt([dev(1, 'commit @c0@')]))])], frm='c0', judged=2,
        violations=[P18('c1', 'README.md')], acts=[ac('c2', 'deviation', f'{D}/{name(2)}')])
history('h22-one-note-excuses-the-whole-commit-of-a-record', 'Two items of one record lose their files in one commit; one note excuses both.',
        [ROOT(APP), commit('c1', [drop('README.md'), drop('lib/c.js')]), NOTE_C1('commit @c1@')], frm='c0', judged=2,
        excused=[ex('c1', 'P-18', name(2), 'README.md', name(2), 1, 'commit @c1@'), ex('c1', 'P-18', name(2), 'lib/*.js', name(2), 1, 'commit @c1@')], acts=[ac('c2', 'deviation', f'{D}/{name(2)}')])
history('h23-a-later-violation-is-not-excused', 'The note excuses the first loss; a second item is lost later and is reported.',
        [ROOT(APP), commit('c1', [drop('README.md')]), NOTE_C1('commit @c1@'), commit('c3', [drop('lib/c.js')])], frm='c0', judged=3,
        excused=[ex('c1', 'P-18', name(2), 'README.md', name(2), 1, 'commit @c1@')], violations=[P18('c3', 'lib/*.js')], acts=[ac('c2', 'deviation', f'{D}/{name(2)}')])
history('h24-acts-and-their-pull-requests', 'Acts are listed with the number of the pull request that the subject names.',
        [ROOT(), commit('c1', [rput(7, rec(7, 'accepted', True)), index(ROWS + [(7, 'accepted')])], message='Merge pull request #5 from a/b'),
         commit('c2', [put('.github/record-keeper/settings.yml', 'extra-keys: [repos]\n')], message='Settings (#6)'), commit('c3', [put('record-keeper.mjs', '// x\n')], message='Code')], frm='c0', judged=3,
        acts=[ac('c1', 'accept', f'{D}/{name(7)}', 5), ac('c2', 'settings', '.github/record-keeper/settings.yml', 6), ac('c3', 'code', 'record-keeper.mjs', None)])
history('h25-since-skips-the-commits-up-to-it', 'The commit after --since is clean; the loss in the commit before it was reported earlier, so the tip reports it as a state.',
        [ROOT(APP), commit('c1', [drop('README.md')]), commit('c2', [EDIT3])], frm='c0', since='@c1@', judged=1, violations=[v('c2', 'P-19', name(2), 'README.md', kind='state', paths=[])])
history('h26-since-is-the-head', 'Nothing is left to judge; the tip is still read.', [ROOT(APP), commit('c1', [drop('README.md')])], frm='c0', since='@c1@', judged=0, violations=[v('c1', 'P-19', name(2), 'README.md', kind='state')])
BROKEN = rput(3, rec(3, 'accepted'))
history('h27-a-problem-that-predates-the-start', 'An accepted record without a seal is in the tree at the start: the tip reports it, since no judged commit did.',
        [commit('c0', dump({**W, f'{D}/{name(3)}': rec(3, 'accepted')})), commit('c1', [rput(7, rec(7)), index(ROWS + [(7, 'proposed')])])], frm='c0', judged=1,
        violations=[v('c1', 'P-06', name(3), 'no seal', kind='state')])
history('h28-a-vouching-that-predates-the-start', 'Record 5 is superseded by 6, which does not list it: P-04 at the tip.',
        [commit('c0', dump({**W, f'{D}/{name(6)}': rec(6, 'accepted', True)})), commit('c1', [EDIT3])], frm='c0', judged=1,
        violations=[v('c1', 'P-04', name(5), '0006: does not list this record', kind='state'), v('c1', 'P-05', name(6), '0005', kind='state')][:1])
history('h29-a-problem-of-the-settings', 'A settings file with an unknown setting is committed.',
        [ROOT(), commit('c1', [put('.github/record-keeper/settings.yml', 'branches: [a]\n')])], frm='c0', judged=1,
        violations=[v('c1', 'S-05', None, 'branches', line=1, paths=['.github/record-keeper/settings.yml'])], acts=[ac('c1', 'settings', '.github/record-keeper/settings.yml')])
history('h30-a-workflow-that-names-the-check', 'A workflow of someone else names the check.',
        [ROOT(), commit('c1', [put('.github/workflows/fake.yml', 'name: Records integrity\n')])], frm='c0', judged=1, violations=[v('c1', 'P-15', None, '.github/workflows/fake.yml', paths=['.github/workflows/fake.yml'])])
history('h31-a-deviation-citing-a-commit-that-is-not-in-the-history', 'The note cites a commit of another branch.',
        [ROOT(APP), commit('x1', [EDIT3], parents=['c0']), commit('c1', [R2(txt([dev(1, 'commit @x1@')]))], parents=['c0'])], head='c1', frm='c0', judged=1,
        violations=[v('c1', 'P-14', name(2), 'entry 1: case does not resolve')], acts=[ac('c1', 'deviation', f'{D}/{name(2)}')])
history('h32-the-first-parent-line', 'A pull request branch has a bad commit inside; the merge is judged by its net change, which is clean, and the commit inside is not judged.',
        [ROOT(), commit('c1', [EDIT3], parents=['c0']), commit('x1', [TAMPER], parents=['c0']), commit('x2', [rput(2, rec(2, 'accepted', True))], parents=['x1']),
         commit('m', [rput(3, rec(3, consequences='- Edited.'))], parents=['c1', 'x2'], message='Merge pull request #3 from a/b')], head='m', frm='c0', judged=2)
history('h33-a-merge-with-the-net-change-of-a-bad-branch', 'The merge keeps the edit of the sealed record: the net change of the merge is the violation.',
        [ROOT(), commit('c1', [EDIT3], parents=['c0']), commit('x1', [TAMPER], parents=['c0']), commit('m', [TAMPER], parents=['c1', 'x1'], message='Merge pull request #4 from a/b')], head='m', frm='c0', judged=2,
        violations=[v('m', 'P-02', name(2), 'line 17'), v('m', 'P-06', name(2), 'seal does not match')])
history('h34-no-records-folder', 'A repository that has no records folder.', [commit('c0', [put('src/a.js', 'x\n')]), commit('c1', [put('src/b.js', 'y\n')])], judged=2)
history('h35-erratum-and-note-with-assumed-facts', 'An erratum is not asked for 48 hours, and a note that cites an issue is not asked whether the issue exists.',
        [ROOT(), commit('c1', [rput(2, rec(2, 'accepted', g1.seal_g1(rec(2, "accepted", consequences="- Fixed.").encode()), consequences='- Fixed.', errata='### Erratum 1\n\n- date: 2026-11-08\n- previous entry: none\n- previous seal: ' + g1.seal_g1(rec(2).encode()) + '\n- seal: ' + g1.seal_g1(rec(2, "accepted", consequences="- Fixed.").encode()) + '\n- reason: Fixed.'))], message='Fix (#2)')],
        frm='c0', judged=1, acts=[ac('c1', 'erratum', f'{D}/{name(2)}', 2)])
history('h36-the-first-commit-with-a-bad-record', 'The first commit holds a record that breaks the format; with no start it is judged against nothing.',
        [commit('c0', dump({**W, f'{D}/{name(3)}': rec(3, makers='single')}))], judged=1, acts=WORLD_ACTS, violations=[v('c0', 'V-14', name(3))])
history('h37-a-violation-without-a-record-is-not-excused', 'A violation without a record cannot be excused: a note citing the commit does not help.',
        [ROOT(APP), commit('c1', [put('.github/workflows/fake.yml', 'name: Records integrity\n')]), commit('c2', [R2(txt([dev(1, 'commit @c1@')]))])], frm='c0', judged=2,
        violations=[v('c1', 'P-15', None, '.github/workflows/fake.yml')], acts=[ac('c2', 'deviation', f'{D}/{name(2)}')])
SEALED_OTHER = rec(3, 'accepted', True)
RENAMED_ACC = [(n, 'accepted', 'other') if n == 3 else ((n, s, 'other') if False else (n, s)) for n, s in ROWS]
history('h38-a-number-reused-and-excused', 'A sealed record is added under a used number; a note on it cites that commit, and the violation of the register is excused.',
        [ROOT(), commit('c1', [drop(f'{D}/{name(3)}'), index([r for r in ROWS if r[0] != 3])]), commit('c2', [put(OTHER3, SEALED_OTHER), index(RENAMED_ACC)]),
         commit('c3', [put(OTHER3, rec(3, 'accepted', True, deviations=txt([dev(1, 'commit @c2@')])))])],
        frm='c0', judged=3, violations=[v('c1', 'P-01', name(3)), v('c1', 'V-08')], excused=[ex('c2', 'A-02', name(3, 'other'), f'0003: {name(3)} -> {name(3, "other")}', name(3, 'other'), 1, 'commit @c2@', kind='register')],
        acts=[ac('c2', 'accept', OTHER3), ac('c3', 'deviation', OTHER3)])


LINK3 = f'{D}/{name(3, "link")}'
history('h39-a-link-named-like-a-record-is-no-record-file', 'A symbolic link with the name of a record file under a used number is not a record file: V-04 and nothing in the register.',
        [ROOT(), commit('c1', [{'symlink': LINK3, 'target': name(3)}])], frm='c0', judged=1, violations=[v('c1', 'V-04', name(3, 'link'))])
history('h40-the-link-becomes-a-file', 'The link is replaced by a regular file of the same name: now it is a record file under a used number.',
        [ROOT(), commit('c1', [{'symlink': LINK3, 'target': name(3)}]), commit('c2', [put(LINK3, rec(3)), index(ROWS)])], frm='c0', judged=2,
        violations=[v('c1', 'V-04', name(3, 'link')), v('c2', 'V-30', name(3, 'link')), v('c2', 'V-07', name(3)), v('c2', 'A-02', name(3, 'link'), f'0003: {name(3)} -> {name(3, "link")}', kind='register')])


TAMPERED_NOTE = rput(2, rec(2, 'accepted', True, deviations=txt([dev(1, 'commit @c1@')])).replace('- Rule 2.', '- Rule 2, changed.'))
history('h41-a-note-excuses-a-broken-seal', 'A note on a record whose seal is already broken: it excuses the violations of the commit it cites, and the commit that adds it is judged as a note, which does not repeat the old problems of the record.',
        [ROOT(), commit('c1', [TAMPER]), commit('c2', [TAMPERED_NOTE])], frm='c0', judged=2,
        excused=[ex('c1', 'P-02', name(2), 'line 17', name(2), 1, 'commit @c1@'), ex('c1', 'P-06', name(2), 'seal does not match', name(2), 1, 'commit @c1@')],
        acts=[ac('c2', 'deviation', f'{D}/{name(2)}')])
ACCEPTED_BARE = rput(3, rec(3, 'accepted'))
ROWS_3 = index([(r[0], 'accepted') if r[0] == 3 else r for r in ROWS])
history('h47-a-note-excuses-an-acceptance-without-a-seal', 'A record is set to accepted by a push, without a seal. A note that cites that commit excuses its P-06, and the commit that adds the note is a note.',
        [ROOT(), commit('c1', [ACCEPTED_BARE, ROWS_3]), commit('c2', [rput(3, rec(3, 'accepted', deviations=txt([dev(1, 'commit @c1@')])))])], frm='c0', judged=2,
        excused=[ex('c1', 'P-06', name(3), 'no seal', name(3), 1, 'commit @c1@')],
        acts=[ac('c2', 'deviation', f'{D}/{name(3)}')])
G2 = 'sha256-g2:' + 'f' * 64
history('h48-a-note-on-a-seal-of-another-generation-is-refused', 'A push replaces the seal of a record with one of generation g2. The audit does not know where the sections of g2 are: the note that cites the push excuses its violations, and the commit that adds the note is not a note, so the record is reported again.',
        [ROOT(), commit('c1', [rput(2, rec(2, 'accepted', G2))]), commit('c2', [rput(2, rec(2, 'accepted', G2, deviations=txt([dev(1, 'commit @c1@')])))])], frm='c0', judged=2,
        violations=[v('c2', 'P-06', name(2), 'unknown generation g2')],
        excused=[ex('c1', 'P-02', name(2), 'line 6', name(2), 1, 'commit @c1@'), ex('c1', 'P-06', name(2), 'unknown generation g2', name(2), 1, 'commit @c1@')])


history('h49-a-note-on-a-broken-record-cites-a-pull-request', 'The note cites the pull request of the push that edited a sealed record. The audit takes the pull request to exist, matches it to the commit by its subject, and lists it for M2.9 to look up.',
        [ROOT(), commit('c1', [TAMPER], message='Edit rule 2 (#7)'), commit('c2', [rput(2, rec(2, 'accepted', True, deviations=txt([dev(1, 'pull 7')])).replace('- Rule 2.', '- Rule 2, changed.'))])], frm='c0', judged=2,
        excused=[ex('c1', 'P-02', name(2), 'line 17', name(2), 1, 'pull 7'), ex('c1', 'P-06', name(2), 'seal does not match', name(2), 1, 'pull 7')],
        acts=[ac('c2', 'deviation', f'{D}/{name(2)}')], cases=[cs('c2', 'pull', 7)])


DEL = lambda n: drop(f'{D}/{name(n)}')
history('h42-the-order-of-violations', 'Many violations in two commits: oldest commit first, then no file before a file, then the rule, then the detail, as bytes; a violation of the register among those of the commit.',
        [ROOT(), commit('c1', [DEL(4), DEL(2), put('.github/workflows/zzz.yml', 'Records integrity\n'), put('.github/workflows/aaa.yml', 'records-integrity\n'), index([r for r in ROWS if r[0] not in (2, 4)])]),
         commit('c2', [DEL(6), put(OTHER3, rec(3)), DEL(3), index([(1, 'accepted'), (3, 'proposed', 'other'), (5, 'superseded by 0006')])])], frm='c0', judged=2,
        violations=[v('c1', 'P-15', None, '.github/workflows/aaa.yml'), v('c1', 'P-15', None, '.github/workflows/zzz.yml'), v('c1', 'V-08'), v('c1', 'P-01', name(2)), v('c1', 'P-01', name(4)),
                    v('c2', 'A-02', name(3, 'other'), f'0003: {name(3)} -> {name(3, "other")}', kind='register'), v('c2', 'P-01', name(3)), v('c2', 'V-20', name(5)), v('c2', 'P-01', name(6))])
history('h43-the-pull-request-of-a-commit', 'Subjects that do and do not name a pull request: nine digits do, ten do not, the number must be at the end, the merge text at the start.',
        [ROOT(), commit('c1', [rput(7, rec(7, 'accepted', True)), index(ROWS + [(7, 'accepted')])], message='Merge pull request #123456789 from a/b'),
         commit('c2', [put('record-keeper.mjs', '// 1\n')], message='Merge pull request #1234567890 from a/b'), commit('c3', [put('record-keeper.mjs', '// 2\n')], message='Fix it (#12) now'),
         commit('c4', [put('record-keeper.mjs', '// 3\n')], message='See Merge pull request #5 from a/b'), commit('c5', [put('record-keeper.mjs', '// 4\n')], message='Fix it (#123456789)'),
         commit('c6', [put('record-keeper.mjs', '// 5\n')], message='Fix it (#1234567890)'), commit('c7', [put('record-keeper.mjs', '// 6\n')], message='Fix it (#12) '), commit('c8', [put('record-keeper.mjs', '// 7\n')], message='Merge pull request #0 from a/b')],
        frm='c0', judged=8, acts=[ac('c1', 'accept', f'{D}/{name(7)}', 123456789), ac('c2', 'code', 'record-keeper.mjs'), ac('c3', 'code', 'record-keeper.mjs'), ac('c4', 'code', 'record-keeper.mjs'), ac('c5', 'code', 'record-keeper.mjs', 123456789),
                                      ac('c6', 'code', 'record-keeper.mjs'), ac('c7', 'code', 'record-keeper.mjs'), ac('c8', 'code', 'record-keeper.mjs')])
history('h44-an-issue-number-next-to-a-zero', 'The message mentions #120 and 0#12, and the note cites issue 12: neither is #12.',
        [ROOT(APP), commit('c1', [drop('README.md')], message='Remove the readme, refs #120 and 0#12'), NOTE_C1('issue 12')], frm='c0', judged=2,
        violations=[P18('c1', 'README.md')], acts=[ac('c2', 'deviation', f'{D}/{name(2)}')], cases=[cs('c2', 'issue', 12)])
APP_OLD = {**APP, f'{D}/{name(5)}': rec(5, 'superseded by 0006', True, keys=AP(['old/**'])), f'{D}/{name(3)}': rec(3, 'accepted', keys=AP(['gone.txt']))}
history('h45-dead-items-of-records-that-do-not-bind', 'A superseded record and an unsealed one have items that no file matches: only the unsealed one is reported, as a seal that is missing.',
        [commit('c0', dump(APP_OLD)), commit('c1', [EDIT3.__class__(EDIT3) if False else put('src/c.ts', 'c\n')])], frm='c0', judged=1, violations=[v('c1', 'P-06', name(3), 'no seal', kind='state')])
history('h46-a-note-cannot-excuse-the-state-of-the-tip', 'The tip reports an item without a file; the commit of the tip is the merge of pull request 7 and a note on the record cites pull 7: still reported.',
        [ROOT(APP), commit('c1', [drop('README.md')]), commit('c2', [R2(txt([dev(1, 'pull 7')]))], message='Merge pull request #7 from a/b')], frm='c0', since='@c1@', judged=1,
        violations=[v('c2', 'P-19', name(2), 'README.md', kind='state')], acts=[ac('c2', 'deviation', f'{D}/{name(2)}', 7)], cases=[cs('c2', 'pull', 7)])


# ---- the setting shared-changes: each commit is judged by the settings of its first parent ----------------------------------------------------------
SETP = '.github/record-keeper/settings.yml'
SHARED_FILES = {f'{D}/shared/0001-shared.md': rec(1, 'accepted', True), f'{D}/shared/README.md': '# shared\n'}
SH1 = f'{D}/shared/0001-shared.md'
SH_EDIT = put(SH1, rec(1, 'accepted', True, consequences='- Other.'))
SH_ADD = put(f'{D}/shared/0002-new.md', rec(2, 'accepted', True))
SH_WORLD = lambda settings: {**W, **SHARED_FILES, **({SETP: settings} if settings is not None else {})}
P08 = lambda c: v(c, 'P-08', 'shared/0001-shared.md')
history('h50-shared-changes-allow-at-the-base', 'The settings of the first parent say allow: an edit, an addition and a deletion in the shared folder are not violations.',
        [ROOT(SH_WORLD('shared-changes: allow\n')), commit('c1', [SH_EDIT]), commit('c2', [SH_ADD]), commit('c3', [drop(SH1)])], frm='c0', judged=3)
history('h51-shared-changes-refuse-at-the-base', 'The settings of the first parent say refuse: the same edit is P-08.',
        [ROOT(SH_WORLD('shared-changes: refuse\n')), commit('c1', [SH_EDIT])], frm='c0', judged=1, violations=[P08('c1')])
history('h52-shared-changes-no-key-at-the-base', 'The settings of the first parent are there and have no key for it: P-08, as with no settings at all.',
        [ROOT(SH_WORLD('extra-keys: [repos]\n')), commit('c1', [SH_EDIT])], frm='c0', judged=1, violations=[P08('c1')])
history('h53-shared-changes-no-settings-at-the-base', 'No settings at the first parent: the default, so P-08.',
        [ROOT(SH_WORLD(None)), commit('c1', [SH_EDIT])], frm='c0', judged=1, violations=[P08('c1')])
history('h54-shared-changes-allow-and-the-edit-in-one-commit', 'One commit adds allow to the settings and edits a file of the shared folder: the first parent decides, so it is P-08, and the settings are an act. The next commit is judged by the settings that this one made, and is clean.',
        [ROOT(SH_WORLD(None)), commit('c1', [put(SETP, 'shared-changes: allow\n'), SH_EDIT]), commit('c2', [SH_ADD])], frm='c0', judged=2, violations=[P08('c1')], acts=[ac('c1', 'settings', SETP)])
history('h55-shared-changes-allow-taken-away-and-the-edit-in-one-commit', 'One commit sets refuse and edits a file of the shared folder: the first parent says allow, so that commit is clean, and the next edit is P-08.',
        [ROOT(SH_WORLD('shared-changes: allow\n')), commit('c1', [put(SETP, 'shared-changes: refuse\n'), SH_EDIT]), commit('c2', [SH_ADD])], frm='c0', judged=2, violations=[v('c2', 'P-08', 'shared/0002-new.md')], acts=[ac('c1', 'settings', SETP)])
history('h56-shared-changes-allow-leaves-the-other-rules', 'allow at the base: an edit of a sealed record in the same commit as an edit in the shared folder is P-02 and P-06 and not P-08.',
        [ROOT(SH_WORLD('shared-changes: allow\n')), commit('c1', [SH_EDIT, TAMPER])], frm='c0', judged=1, violations=[v('c1', 'P-02', name(2), 'line 17'), v('c1', 'P-06', name(2), 'seal does not match')])
history('h57-shared-changes-allow-in-a-merge-commit-is-judged-by-the-first-parent', 'A merge commit is the net change against its first parent: a side branch sets refuse, the first parent says allow, so the edit in the shared folder on the first-parent line is clean, and the merge is the act of the settings.',
        [ROOT(SH_WORLD('shared-changes: allow\n')), commit('c1', [put(SETP, 'shared-changes: refuse\n')], parents=['c0']), commit('c2', [SH_EDIT], parents=['c0']), commit('c3', [put(SETP, 'shared-changes: refuse\n')], parents=['c2', 'c1'], message='Merge pull request #9 from a/b')],
        head='c3', frm='c0', judged=2, acts=[ac('c3', 'settings', SETP, 9)])


# ---- the commits of a pull request that have the same change, listed for an erratum (approval-covers: change, docs/audit-effects.md) ------------------------------
def sl(n, status='accepted', **kw): return g1.seal_g1(rec(n, status, **kw).encode())
def ent(n, prev_hash, prev_seal, seal, reason='Fixed a typo.', date='2026-11-08'):
    return [f'### Erratum {n}', '', f'- date: {date}', f'- previous entry: {prev_hash}', f'- previous seal: {prev_seal}', f'- seal: {seal}', f'- reason: {reason}']
EC1 = '- Effect 2, corrected.'
ERRATUM = rput(2, rec(2, 'accepted', sl(2, consequences=EC1), consequences=EC1, errata=txt([ent(1, 'none', sl(2), sl(2, consequences=EC1))])))
COVERS = lambda line: {**W, SETP: line}
MERGE7 = 'Merge pull request #7 from a/b'
MERGED_ERRATUM = lambda tree: [ROOT(tree), commit('b1', [ERRATUM], parents=['c0']), commit('m1', [EDIT3], parents=['c0']), commit('b2', [EDIT3], parents=['b1', 'm1']),
                                  commit('m2', [ERRATUM], parents=['m1', 'b2'], message=MERGE7)]
history('h60-erratum-merged-with-change-lists-the-commits-with-the-same-change', 'The settings of the first parent say approval-covers: change. An erratum is merged with a merge commit: the audit lists, with the act, the commits of the pull request that have the same change as the merge commit (b1, the commit before the merge of the base branch, and b2, the head of the pull request).',
        MERGED_ERRATUM(COVERS('approval-covers: change\n')), head='m2', frm='c0', judged=2, acts=[ac('m2', 'erratum', f'{D}/{name(2)}', 7, same=['b1', 'b2'])])
history('h61-the-same-with-head-lists-none', 'The same history with head in the settings of the first parent: the act has no list.', MERGED_ERRATUM(COVERS('approval-covers: head\n')), head='m2', frm='c0', judged=2, acts=[ac('m2', 'erratum', f'{D}/{name(2)}', 7)])
history('h62-the-same-without-the-setting-lists-none', 'The same history with no settings file: the act has no list.', MERGED_ERRATUM(W), head='m2', frm='c0', judged=2, acts=[ac('m2', 'erratum', f'{D}/{name(2)}', 7)])
history('h63-a-draft-is-not-the-change', 'The pull request has a draft of the erratum before the erratum: the draft does not have the change of the merge commit, so only the later commit is listed.',
        [ROOT(COVERS('approval-covers: change\n')), commit('b1', [rput(2, rec(2, 'accepted', sl(2, consequences=EC1), consequences=EC1, errata=txt([ent(1, 'none', sl(2), sl(2, consequences=EC1))])).replace('- Effect 2, corrected.', '- Effect 2, drafted.'))], parents=['c0']),
         commit('b2', [ERRATUM], parents=['b1']), commit('m2', [ERRATUM], parents=['c0', 'b2'], message=MERGE7)], head='m2', frm='c0', judged=1,
        acts=[ac('m2', 'erratum', f'{D}/{name(2)}', 7, same=['b2'])])


# ---- what a later commit does to a violation (docs/audit.md, "What it does not do"; docs/revert.md, "What `undone` is") ---------------------------------------------------
# The audit judges every commit against its first parent, and a violation at a commit is undone when every path it concerns is, at the tip, as it was at that first parent. A revert is a commit like any
# other: it is judged against its own first parent, and what it undoes is listed as undone. A seal that comes later does not put the record back, so the violation stays; a violation of the tip, which no
# commit reported, closes when the tip is fixed.
SEVENTH_BARE = [rput(7, rec(7, 'accepted')), index(ROWS + [(7, 'accepted')])]
SEVENTH_GONE = [drop(f'{D}/{name(7)}'), index(ROWS)]
history('h64-the-revert-of-a-record-undoes-the-violation-and-adds-p-01', 'A push adds a record that says accepted and has no seal (P-06 at that commit), and a revert takes the file and its row away: the file is as it was at the first parent of the first commit (absent), so its violation is undone, and the revert is P-01, because a record is never removed: undoing is not hiding.',
        [ROOT(), commit('c1', SEVENTH_BARE), commit('c2', SEVENTH_GONE)], frm='c0', judged=2, violations=[v('c2', 'P-01', name(7), paths=[f'{D}/{name(7)}'])], undone=[v('c1', 'P-06', name(7), 'no seal', paths=[f'{D}/{name(7)}'])])
history('h65-the-revert-of-a-change-of-the-settings-undoes-the-violation', 'A settings file with an unknown setting is committed (S-05) and a revert takes the file away: the settings file is as it was at the first parent of the first commit (absent), so the violation is undone. Its path is the settings file.',
        [ROOT(), commit('c1', [put(SETP, 'branches: [a]\n')]), commit('c2', [drop(SETP)])], frm='c0', judged=2,
        undone=[v('c1', 'S-05', None, 'branches', line=1, paths=[SETP])], acts=[ac('c1', 'settings', SETP), ac('c2', 'settings', SETP)])
history('h66-sealing-a-record-later-keeps-the-violation-at-its-commit', 'A push sets a record to accepted with no seal (P-06 at that commit) and a later commit seals it: the tip is clean, and the violation of the first commit stays.',
        [ROOT(), commit('c1', [ACCEPTED_BARE, ROWS_3]), commit('c2', [rput(3, rec(3, 'accepted', True))])], frm='c0', judged=2,
        violations=[v('c1', 'P-06', name(3), 'no seal')], acts=[ac('c2', 'accept', f'{D}/{name(3)}')])
history('h67-a-violation-of-the-tip-closes-when-the-tip-is-fixed', 'A record that says accepted and has no seal is in the tree at the start (the tip reports it, as in h27) and the next commit seals it: nothing is reported.',
        [commit('c0', dump({**W, f'{D}/{name(3)}': rec(3, 'accepted')})), commit('c1', [rput(3, rec(3, 'accepted', True)), ROWS_3])], frm='c0', judged=1, acts=[ac('c1', 'accept', f'{D}/{name(3)}')])


# ---- undone (docs/revert.md, "What `undone` is" and "What was tried"): each history is a trial of the page; the paths are written by hand from its table "The paths of a violation" ------------
P2, P3, P6 = f'{D}/{name(2)}', f'{D}/{name(3)}', f'{D}/{name(6)}'
RD = f'{D}/README.md'
TAMPER_B = rput(2, rec(2, 'accepted', True).replace('- Rule 2.', '- Rule 2, changed twice.'))
ORIGINAL2 = rput(2, rec(2, 'accepted', True))
STRAY = f'{D}/notes.txt'
history('h68-a-stray-file-added-and-removed', 'A file that is no record is added to the records folder (V-05) and removed again: it is absent at the first parent and absent at the tip, so the violation is undone.',
        [ROOT(), commit('c1', [put(STRAY, 'a\n')]), commit('c2', [drop(STRAY)])], frm='c0', judged=2, undone=[v('c1', 'V-05', 'notes.txt', paths=[STRAY])])
history('h69-a-stray-file-added-edited-and-removed', 'The file is added (V-05), edited (V-05) and removed: the first violation is undone, and the second never is, because the state that the edit left is not at the tip.',
        [ROOT(), commit('c1', [put(STRAY, 'a\n')]), commit('c2', [put(STRAY, 'b\n')]), commit('c3', [drop(STRAY)])], frm='c0', judged=3,
        violations=[v('c2', 'V-05', 'notes.txt', paths=[STRAY])], undone=[v('c1', 'V-05', 'notes.txt', paths=[STRAY])])
history('h70-the-newest-of-two-edits-is-reverted', 'A sealed record is edited twice and the second edit is put back: the violation of the second edit is undone, the violations of the first stand, and the commit that puts back has its own (the record does not verify).',
        [ROOT(), commit('c1', [TAMPER]), commit('c2', [TAMPER_B]), commit('c3', [TAMPER])], frm='c0', judged=3,
        violations=[v('c1', 'P-02', name(2), 'line 17', paths=[P2]), v('c1', 'P-06', name(2), 'seal does not match', paths=[P2]), v('c3', 'P-06', name(2), 'seal does not match', paths=[P2])],
        undone=[v('c2', 'P-06', name(2), 'seal does not match', paths=[P2])])
history('h71-a-merge-commit-with-a-good-file', 'A merge commit whose pull request added a good file and edited a sealed record is judged by its net change against its first parent; the record is put back by the next commit and the good file is not touched: the violations are undone, and they concern the record only.',
        [ROOT(), commit('x1', [put('good.txt', 'good\n')], parents=['c0']), commit('m', [put('good.txt', 'good\n'), TAMPER], parents=['c0', 'x1'], message='Merge pull request #4 from a/b'), commit('c3', [ORIGINAL2], parents=['m'])],
        head='c3', frm='c0', judged=2, undone=[v('m', 'P-02', name(2), 'line 17', paths=[P2]), v('m', 'P-06', name(2), 'seal does not match', paths=[P2])], acts=[ac('c3', 'accept', P2)])
EXEC3 = rput(3, rec(3, consequences='- Edited.'))
EXEC3['mode'] = '100755'
BACK3 = rput(3, rec(3))
BACK3_EXEC = {**rput(3, rec(3)), 'mode': '100755'}
history('h72-the-content-comes-back-and-the-mode-does-not', 'A proposed record is edited and made executable (T-01), and the next commit puts the content back and leaves the mode: the state is the mode and the object, so the violation is not undone, and the commit has the same violation.',
        [ROOT(), commit('c1', [EXEC3]), commit('c2', [BACK3_EXEC])], frm='c0', judged=2, violations=[v('c1', 'T-01', name(3), paths=[P3]), v('c2', 'T-01', name(3), paths=[P3])])
history('h73-the-content-and-the-mode-come-back', 'The same, and the next commit puts back the mode too: the record is as it was, and the violation is undone.',
        [ROOT(), commit('c1', [EXEC3]), commit('c2', [BACK3])], frm='c0', judged=2, undone=[v('c1', 'T-01', name(3), paths=[P3])])
history('h74-a-record-is-renamed-and-renamed-back', 'Record 3 is renamed (the old name is gone, P-01, and the new name is a violation of the register, A-02) and a direct push renames it back: both violations of the rename are undone, and the push that renames back has a violation of its own, because the record with the new name is removed.',
        [ROOT(), commit('c1', [drop(P3), put(OTHER3, rec(3)), index(RENAMED_ROWS)]), commit('c2', [rput(3, rec(3)), drop(OTHER3), index(ROWS)])], frm='c0', judged=2,
        violations=[v('c2', 'P-01', name(3, 'other'), paths=[OTHER3])],
        undone=[v('c1', 'P-01', name(3), paths=[P3]), v('c1', 'A-02', name(3, 'other'), f'0003: {name(3)} -> {name(3, "other")}', kind='register', paths=[OTHER3])])
DROP3_ONLY = drop(P3)
history('h75-a-deleted-record-is-restored-byte-for-byte', 'A record is deleted and its row of the index stays: P-01, the gap in the numbers (V-08) and the row that points at nothing (V-32). The paths of the last two are the record that was deleted. The record is restored byte for byte: all three are undone.',
        [ROOT(), commit('c1', [DROP3_ONLY]), commit('c2', [rput(3, rec(3))])], frm='c0', judged=2,
        undone=[v('c1', 'P-01', name(3), paths=[P3]), v('c1', 'V-08', paths=[P3]), v('c1', 'V-32', 'README.md', paths=[P3])])
NOTE_FOR_C1 = txt([dev(1, 'commit @c1@')])
history('h76-a-deleted-record-is-restored-with-other-bytes-and-a-note', 'The record is restored with other bytes, and carries a note that names the deleting commit: the note excuses P-01, and the gap and the row stand, because the record is not as it was and no note excuses a violation of the folder or of the index.',
        [ROOT(), commit('c1', [DROP3_ONLY]), commit('c2', [rput(3, rec(3, consequences='- Back, differently.', deviations=NOTE_FOR_C1))])], frm='c0', judged=2,
        violations=[v('c1', 'V-08', paths=[P3]), v('c1', 'V-32', 'README.md', paths=[P3])], excused=[ex('c1', 'P-01', name(3), '', name(3), 1, 'commit @c1@', paths=[P3])])
UNLISTED6 = rput(6, rec(6, 'accepted', True, supersedes=[5]).replace('supersedes:\n  - 0005\n', ''))
NOTE_ON_5 = rput(5, rec(5, 'superseded by 0006', True, deviations=NOTE_FOR_C1))
history('h77-an-excused-violation-is-not-also-undone', 'The record that supersedes record 5 is edited so that it no longer lists it: record 6 breaks P-02 and P-06, and record 5 breaks P-04 (a violation of a record whose file the commit did not change, so its path is the record that the commit changed). A note in record 5 names the commit, and a later commit puts record 6 back: the violations of record 6 are undone, and the P-04 is excused, and not also undone, although its path is as it was.',
        [ROOT(), commit('c1', [UNLISTED6]), commit('c2', [NOTE_ON_5]), commit('c3', [rput(6, rec(6, 'accepted', True, supersedes=[5]))])], frm='c0', judged=3,
        excused=[ex('c1', 'P-04', name(5), '0006: not sealed', name(5), 1, 'commit @c1@', paths=[P6])],
        undone=[v('c1', 'P-02', name(6), 'line 6', paths=[P6]), v('c1', 'P-06', name(6), 'seal does not match', paths=[P6])], acts=[ac('c2', 'deviation', f'{D}/{name(5)}'), ac('c3', 'accept', P6)])
UNSEALED_AT_START = {**W, f'{D}/{name(3)}': rec(3, 'accepted'), RD: L.readme([(r[0], 'accepted') if r[0] == 3 else r for r in ROWS])}
history('h78-undoing-is-not-hiding', 'A record that says accepted and has no seal is in the tree when the audit starts. An edit of it breaks P-06 at that commit, and the next commit puts it back: the violation of the edit is undone, and the commit that puts it back has the same violation of its own, which stands, because the record still has no seal. Undoing one commit does not make the next one clean.',
        [commit('c0', dump(UNSEALED_AT_START)), commit('c1', [rput(3, rec(3, 'accepted', consequences='- Edited.'))]), commit('c2', [rput(3, rec(3, 'accepted'))])], frm='c0', judged=2,
        violations=[v('c2', 'P-06', name(3), 'no seal', paths=[P3])], undone=[v('c1', 'P-06', name(3), 'no seal', paths=[P3])])
history('h79-a-violation-of-the-first-commit-is-undone', 'The first commit of the history holds a record that breaks the format (V-14). It is judged against an empty tree, so its record was absent at the first parent; a later commit removes the record, and the violation is undone (the commit that removes it has violations of its own).',
        [commit('c0', dump({**W, P3: rec(3, makers='single')})), commit('c1', [drop(P3), index([r for r in ROWS if r[0] != 3])])], judged=2, acts=WORLD_ACTS,
        violations=[v('c1', 'P-01', name(3), paths=[P3]), v('c1', 'V-08', paths=[P3, RD])], undone=[v('c0', 'V-14', name(3), paths=[P3])])
history('h80-a-folder-is-not-absent', 'A file is added to the records folder under a name (V-05), and later the name is a folder with a file in it (V-06): a path that is a folder at the tip is not absent, so the violation of the first commit is not undone, and the folder is not the file that the second commit found (it stands too).',
        [ROOT(), commit('c1', [put(f'{D}/sub', 'a\n')]), commit('c2', [put(f'{D}/sub/y.txt', 'b\n')])], frm='c0', judged=2, violations=[v('c1', 'V-05', 'sub', paths=[f'{D}/sub']), v('c2', 'V-06', 'sub', paths=[f'{D}/sub'])])
history('h81-a-second-folder-of-records-is-removed', 'A README is added to another folder where tools look for records (T-03, a violation of no record whose paths are the files that the commit put under that folder), and removed: undone.',
        [ROOT(), commit('c1', [put('docs/adr/README.md', '# adr\n')]), commit('c2', [drop('docs/adr/README.md')])], frm='c0', judged=2, undone=[v('c1', 'T-03', None, 'docs/adr', paths=['docs/adr/README.md'])])
history('h82-the-paths-of-a-second-folder-are-the-ones-under-it', 'The commit that adds the README of another folder where tools look for records adds a good file elsewhere too, and the next commit removes the README only. The paths of T-03 are the ones of the commit under that folder, so the violation is undone and the good file stays; a rule that took every path of the commit would not undo it.',
        [ROOT(), commit('c1', [put('docs/adr/README.md', '# adr\n'), put('good.txt', 'good\n')]), commit('c2', [drop('docs/adr/README.md')])], frm='c0', judged=2, undone=[v('c1', 'T-03', None, 'docs/adr', paths=['docs/adr/README.md'])])

P4 = f'{D}/{name(4)}'
DROP4 = drop(P4)
RESTORE3, RESTORE4 = rput(3, rec(3)), rput(4, rec(4, 'rejected'))
history('h83-two-records-are-deleted-and-one-is-restored', 'Two records are deleted and their rows of the index stay: each has its P-01, and the gap in the numbers (V-08) and the two rows that point at nothing (V-32) concern both records. One record is restored byte for byte: the P-01 of that record is undone, and the rest stands, because a violation with two paths is undone only when every one of them is back (the record that is still absent is not as it was).',
        [ROOT(), commit('c1', [DROP3_ONLY, DROP4]), commit('c2', [RESTORE3])], frm='c0', judged=2,
        violations=[v('c1', 'P-01', name(4), paths=[P4]), v('c1', 'V-08', paths=[P3, P4]), v('c1', 'V-32', 'README.md', paths=[P3, P4]), v('c1', 'V-32', 'README.md', paths=[P3, P4])],
        undone=[v('c1', 'P-01', name(3), paths=[P3])])
history('h84-two-records-are-deleted-and-both-are-restored', 'The same, and the next commit restores both records: every path of every violation is back, so all of them are undone.',
        [ROOT(), commit('c1', [DROP3_ONLY, DROP4]), commit('c2', [RESTORE3, RESTORE4])], frm='c0', judged=2,
        undone=[v('c1', 'P-01', name(3), paths=[P3]), v('c1', 'P-01', name(4), paths=[P4]), v('c1', 'V-08', paths=[P3, P4]), v('c1', 'V-32', 'README.md', paths=[P3, P4]), v('c1', 'V-32', 'README.md', paths=[P3, P4])])
ADR_README, ADR_SIBLING, ADR_OTHER = 'docs/adr/README.md', 'docs/adr.md', 'docs/adr-x/notes.txt'
history('h85-the-paths-of-a-second-folder-end-at-its-name', 'The commit that adds the README of another folder where tools look for records (docs/adr) also adds a file next to that folder that begins with its name (docs/adr.md) and a file in a folder whose name begins with it (docs/adr-x): they are not under docs/adr, so they are not paths of T-03. The next commit removes the README only: the violation is undone, and the two files stay.',
        [ROOT(), commit('c1', [put(ADR_README, '# adr\n'), put(ADR_SIBLING, 'a\n'), put(ADR_OTHER, 'b\n')]), commit('c2', [drop(ADR_README)])], frm='c0', judged=2,
        undone=[v('c1', 'T-03', None, 'docs/adr', paths=[ADR_README])])
ATTR = 'linguist-generated: set'
history('h86-an-attribute-file-at-the-root-is-added-and-removed', 'A .gitattributes file at the root of the repository gives record 3 a git attribute (T-02). The commit changed no file of that record, so the path of the violation is the attribute file; a file whose name only ends with the name of an attribute file (docs/x.gitattributes) is not one. The next commit removes the attribute file and leaves the other: the violation is undone.',
        [ROOT(), commit('c1', [put('.gitattributes', f'{D}/0003-* linguist-generated\n'), put('docs/x.gitattributes', 'x\n')]), commit('c2', [drop('.gitattributes')])], frm='c0', judged=2,
        undone=[v('c1', 'T-02', name(3), ATTR, paths=['.gitattributes'])])
history('h87-an-attribute-file-above-the-folder-is-added-and-removed', 'The attribute file is in the folder above the records folder (docs), not at the root and not in the records folder: any attribute file that the commit changed is the path, at any depth. Removing it undoes the violation.',
        [ROOT(), commit('c1', [put('docs/.gitattributes', 'decisions/0003-* linguist-generated\n')]), commit('c2', [drop('docs/.gitattributes')])], frm='c0', judged=2,
        undone=[v('c1', 'T-02', name(3), ATTR, paths=['docs/.gitattributes'])])
history('h88-an-attribute-file-that-stays-keeps-the-violation', 'The attribute file is added at the root and stays: the violation is not undone.',
        [ROOT(), commit('c1', [put('.gitattributes', f'{D}/0003-* linguist-generated\n')])], frm='c0', judged=1,
        violations=[v('c1', 'T-02', name(3), ATTR, paths=['.gitattributes'])])
history('h89-the-attribute-file-of-the-records-folder-and-a-stray-file', 'A commit adds an attribute file to the records folder and a stray file to it (V-05). The path of T-02 is the attribute file, and that of V-05 the stray file (it is no record the rule names, and the attribute file is not in the paths of a rule that is not about an attribute). The next commit removes the attribute file only: T-02 is undone, and V-05 stands.',
        [ROOT(), commit('c1', [put(f'{D}/.gitattributes', '0003-* linguist-generated\n'), put(STRAY, 'a\n')]), commit('c2', [drop(f'{D}/.gitattributes')])], frm='c0', judged=2,
        violations=[v('c1', 'V-05', 'notes.txt', paths=[STRAY])], undone=[v('c1', 'T-02', name(3), ATTR, paths=[f'{D}/.gitattributes'])])
EDITED3 = rput(3, rec(3, consequences='- Edited.'))
history('h90-a-record-that-the-commit-changed-keeps-its-file', 'A commit adds an attribute file at the root and edits record 3, which the attribute is set on: the commit changed the record, so the path of T-02 is the record and not the attribute file (the row "a file that the commit changed" comes first). The next commit puts the record back and leaves the attribute: the violation of the first commit is undone, and the second commit has the same violation of its own, which stands.',
        [ROOT(), commit('c1', [put('.gitattributes', f'{D}/0003-* linguist-generated\n'), EDITED3]), commit('c2', [rput(3, rec(3))])], frm='c0', judged=2,
        violations=[v('c2', 'T-02', name(3), ATTR, paths=[P3])], undone=[v('c1', 'T-02', name(3), ATTR, paths=[P3])])

TWO_ATTRIBUTES = [put('.gitattributes', f'{D}/0003-* linguist-generated\n'), put('docs/.gitattributes', 'decisions/0003-* linguist-vendored\n')]
BOTH_ATTRIBUTES, VENDORED_ONLY = 'linguist-generated: set, linguist-vendored: set', 'linguist-vendored: set'
history('h91-two-attribute-files-and-one-is-removed', 'One commit adds two attribute files that give record 3 an attribute each: a .gitattributes at the root (linguist-generated) and one in docs (linguist-vendored), T-02. Both files are paths of the violation. The next commit removes the root one only: the one in docs is not as it was, so the violation of the first commit is not undone. The commit that removes the root file has a violation of its own on purpose: the record still has an attribute, and it is another one than before (the detail of T-02 is part of the answer, so it is a new violation); its path is the root file, which is not as it was before that commit, so it stands.',
        [ROOT(), commit('c1', TWO_ATTRIBUTES), commit('c2', [drop('.gitattributes')])], frm='c0', judged=2,
        violations=[v('c1', 'T-02', name(3), BOTH_ATTRIBUTES, paths=['.gitattributes', 'docs/.gitattributes']), v('c2', 'T-02', name(3), VENDORED_ONLY, paths=['.gitattributes'])])
history('h92-two-attribute-files-and-both-are-removed', 'The same, and a third commit removes the one in docs too: both paths of the violation of the first commit are as they were, so it is undone. The violation of the commit that removed the root file still stands (that file is not as it was before that commit), and the third commit, which leaves the record with no attribute, has none.',
        [ROOT(), commit('c1', TWO_ATTRIBUTES), commit('c2', [drop('.gitattributes')]), commit('c3', [drop('docs/.gitattributes')])], frm='c0', judged=3,
        violations=[v('c2', 'T-02', name(3), VENDORED_ONLY, paths=['.gitattributes'])], undone=[v('c1', 'T-02', name(3), BOTH_ATTRIBUTES, paths=['.gitattributes', 'docs/.gitattributes'])])
history('h93-an-attribute-file-is-not-the-path-of-a-deleted-record', 'A commit deletes record 3 (P-01, and V-08 and V-32 whose paths are the record) and adds a .gitattributes at the root that has only the attribute text, which no rule refuses (so no T-02). The next commit removes the attribute file only. The record is still deleted: nothing is undone, and the paths of the three violations are the record and not the attribute file.',
        [ROOT(), commit('c1', [DROP3_ONLY, put('.gitattributes', '* text=auto\n')]), commit('c2', [drop('.gitattributes')])], frm='c0', judged=2,
        violations=[v('c1', 'P-01', name(3), paths=[P3]), v('c1', 'V-08', paths=[P3]), v('c1', 'V-32', 'README.md', paths=[P3])])


def same(want, got, base):
    """The answer of the reference is what the history was written to show: the tuples without their paths, and the paths of every tuple that states them."""
    if sorted((w[:base] for w in want), key=repr) != sorted((g[:base] for g in got), key=repr): return False
    return all(any(g[base] == w[base] for g in got if g[:base] == w[:base]) for w in want if len(w) > base)


def run():
    work = tempfile.mkdtemp(prefix='audit-cases-')
    out, failed = [], 0
    for h in HISTORIES:
        repo, ids = build(h, work)
        resolve = lambda s: None if s is None else (ids[s[1:-1]] if s.startswith('@') and s.endswith('@') else (ids[s[1:]] if s.startswith('@') else s))
        head = ids[h['head'] or h['commits'][-1]['id']]
        got = audit_ref.audit(repo, head, from_=resolve(h['frm'].replace('@', '') if False else (f"@{h['frm']}@" if h['frm'] in ids else h['frm'])) if h['frm'] else None,
                              since=resolve(f"@{h['since'].strip('@')}@" if h['since'] and h['since'].strip('@') in ids else h['since']) if h['since'] else None)
        mine = shown(got, ids)
        want = h['want']
        # expectations written with @label@ in details are compared as written
        bad = [k for k, base in (('violations', 6), ('excused', 9), ('undone', 6)) if not same(want[k], mine[k], base)]
        bad += [k for k in ('judged', 'acts', 'cases') if (sorted(want[k], key=repr) if isinstance(want[k], list) else want[k]) != (sorted(mine[k], key=repr) if isinstance(mine[k], list) else mine[k])]
        if bad:
            failed += 1
            print('DIFFERENT', h['id'])
            for k in bad: print('  ', k, '\n     want', sorted(want[k], key=repr) if isinstance(want[k], list) else want[k], '\n     got ', sorted(mine[k], key=repr) if isinstance(mine[k], list) else mine[k])
        out.append((h, mine))
    shutil.rmtree(work, ignore_errors=True)
    if failed:
        print(failed, 'histories differ from what they were written to show'); sys.exit(1)
    doc = {'histories': []}
    for h, mine in out:
        doc['histories'].append({'id': h['id'], 'note': h['note'], 'head': h['head'], 'from': h['frm'], 'since': h['since'],
                                 'commits': [{'id': c['id'], 'parents': c['parents'], 'message': c['message'], 'changes': c['changes']} for c in h['commits']],
                                 'expect': {'judged': mine['judged'],
                                            'violations': [dict(commit=q[0], kind=q[1], file=q[2], rule=q[3], detail=q[4], **({'line': q[5]} if q[5] else {}), paths=list(q[6])) for q in mine['violations']],
                                            'excused': [dict(commit=q[0], kind=q[1], file=q[2], rule=q[3], detail=q[4], **({'line': q[5]} if q[5] else {}), paths=list(q[9]), note={'file': q[6], 'number': q[7], 'case': q[8]}) for q in mine['excused']],
                                            'undone': [dict(commit=q[0], kind=q[1], file=q[2], rule=q[3], detail=q[4], **({'line': q[5]} if q[5] else {}), paths=list(q[6])) for q in mine['undone']],
                                            'acts': [dict(commit=q[0], kind=q[1], path=q[2], pull=q[3], **({'sameChange': list(q[4])} if len(q) > 4 else {})) for q in mine['acts']],
                                            'cases': [dict(commit=q[0], kind=q[1], number=q[2]) for q in mine['cases']]}})
    json.dump(doc, open(OUT, 'w'), indent=1, ensure_ascii=True)
    open(OUT, 'a').write('\n')
    print(len(HISTORIES), 'histories written to', OUT)


run()
