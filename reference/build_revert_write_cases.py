"""Builds test/fixtures/revert-write/cases.json. Every case states the answer it was written to show, taken from docs/revert.md ("The part that opens the pull
request (slice 4)": the table of step 5, "What it prints", "The branch, the title and the body"), with the sentence of the page in its `note`. The Python reference
(revert_write_ref.py) computes the answer for each case and the builder stops when the two differ.
Usage: build_revert_write_cases.py <out.json>

The kinds of cases:
  names       the branch, the title and the marker of a commit
  args        the command line
  reverts     what counts as a revert pull request
  differences the reasons that the commit read back is not the commit of the plan (step 6.3)
  bodies      the body of a pull request, word for word, for an entry of the plan
  starts      a command line and an environment that stop a run before it asks anything: the output, the error output and the exit status
  runs        a whole run: the decisions of step 5 (the row of each candidate), the lines, the error output, the exit status, the word for $GITHUB_OUTPUT and the writes, for
              a script of events (the tip moves, a branch appears, the read-back differs, the push is refused, the creation answers 5xx or 4xx). `replay` says that the test
              makes the history of the case and runs the program on it.
The ids of the commits are made up (`fid`): a run lists, in `labels`, which id is which commit of the history that a replay makes."""
import hashlib, json, os, re, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import audit_effects_ref as effects
import revert_write_ref as ref

HERE = os.path.dirname(os.path.abspath(__file__))
TEXTS = effects.rule_texts(os.path.join(HERE, '..', 'record-keeper.mjs'))
V05 = 'is not README.md, template.md or a record file named NNNN-short-title.md in lower case with hyphens'   # the words of the page, "What it prints"
A03 = 'is an act that was not approved as the protocol asks'
assert TEXTS['V-05'] == V05 and TEXTS['A-03'] == A03

REPO, MAIN = 'o/r', 'main'   # the repository of the fake that the replays run against
ALICE, BOB = {'login': 'alice', 'id': 1001}, {'login': 'bob', 'id': 1002}
OWNERS = [ALICE, BOB]
WRITE_TOKEN = 'ghp_WriteTokenForTheTests0123456789abcdef'   # a made-up string
FOOT = 'Made by the Record Keeper revert workflow. It never merges, approves or pushes to the default branch.'
NOACT = 'The check accepts this pull request, and it carries no act, so it needs no approval.'
MEANT = ('If the change was meant, do not merge this pull request: add a note that names the commit to the Known deviations of the record, and close it. '
         'No other pull request is opened for this commit.')
CLOSE = 'If you do not want this revert, close this pull request. No other pull request is opened for this commit.'
FOUND = 'What the audit of the default branch found at that commit:'

cases = {'names': [], 'args': [], 'starts': [], 'reverts': [], 'differences': [], 'bodies': [], 'runs': []}


def fid(prefix, seed='', size=40):
    """A made-up id of `size` hex digits that starts with `prefix`."""
    out, n = prefix, 0
    while len(out) < size:
        out += hashlib.sha1(('%s/%s/%d' % (prefix, seed, n)).encode()).hexdigest()
        n += 1
    return out[:size]


# the commits of the page's worked outputs: the first is the page's own id
C = {1: 'ead0bc620bedd42227f31862f01260db7e2bad40'}
for n, p in ((2, '38026755a0a2'), (3, '5e50ffc03014'), (4, '11aba48117c0'), (5, 'd3ce3c3be73e')): C[n] = fid(p)
B = {1: '436ee0ea5e1e061000108c575ca1f4b824ff7f34', 2: fid('8289ec12ea65'), 3: fid('028f63b93375'), 4: fid('8ec32d60f3b9'), 5: fid('af95672ff5d5')}   # the commits that the plan built
BASE = fid('f9776b130cb8')
B2 = {1: fid('f1f1f1f1f1f1'), 2: fid('f2f2f2f2f2f2'), 3: fid('fe58c4cfd614'), 4: fid('21216bc1e6c2'), 5: fid('f5cd9d12448c')}   # what the plan builds when the tip is another one
TIP = fid('e512b9b4f7aa')


def short(i): return i[:12]


NUM = {}   # the number that a case gives a commit (c1 is the newest), for the rows and the writes of a case


# ---- the entries of the plan -------------------------------------------------------------------------------------------------------------------
def stray(n, commit=None, parent=None, built=None, status='offered'):
    """The entry of a commit that added one stray file to the records folder (V-05): the plan offers the revert, with no act."""
    commit = commit or C[n]
    path = 'docs/decisions/stray-%d.txt' % n
    entry = {'commit': commit, 'parent': parent if parent is not None else (C[n + 1] if n + 1 in C else BASE), 'status': status,
             'violations': [{'rule': 'V-05', 'kind': 'commit', 'file': 'stray-%d.txt' % n, 'detail': '', 'paths': [path], 'state': 'standing'}],
             'restore': [path], 'leftAlone': [], 'built': {'tree': fid('7e03d0996ff9', str(n)), 'problems': 0, 'acts': [], 'commit': built or B[n]}}
    if status == 'not-possible':
        entry['reason'] = {'code': 'later-change', 'text': 'later commits changed `%s`' % path, 'paths': [path]}
    if status in ('undone', 'excused'):
        entry['violations'][0]['state'] = status
        for k in ('restore', 'leftAlone'): del entry[k]
        del entry['built']
        if status == 'excused': entry['violations'][0]['note'] = {'file': '0001-first.md', 'number': 1, 'case': 'commit ' + commit}
    return entry


def pr(number, commit, user=1001, state='open', head=None, repo=REPO, base=MAIN, ref=None, body=None):
    """A pull request as the program reads it: head_repo, head_ref, base_ref, body, number, user, head (the id of the branch) and, for a pull request that was looked
    for by its branch, `state`."""
    return {'number': number, 'state': state, 'user': user, 'head_repo': repo, 'head_ref': ref if ref is not None else ref_branch(commit), 'base_ref': base,
            'body': body if body is not None else '<!-- record-keeper:revert %s -->\n\nThis pull request puts a file back.\n' % commit, 'head': head or fid('0d0d0d0d0d0d', '%d/%s' % (number, commit))}


def ref_branch(commit): return 'record-keeper/revert-' + commit[:12]


def rows_of(*pairs): return ['%s:%d' % p for p in pairs]


def world(entries, looked=None, open_prs=(), setting='pull-request', command='open', dry=False, tip=None, owners=OWNERS, cap=3, script=None, approvals=None, **more):
    entries = [dict(e) for e in entries]
    for k, e in enumerate(entries):   # the history of a run: each commit is the parent of the one before it in the plan, and the oldest one has the base
        e['parent'] = entries[k + 1]['commit'] if k + 1 < len(entries) else BASE
    w = {'setting': setting, 'command': command, 'dry_run': dry, 'repo': REPO, 'default_branch': MAIN, 'tip': tip or C[1], 'owners': owners, 'entries': entries,
         'open_prs': list(open_prs), 'looked': looked or {}, 'cap': cap, 'remote': 'origin', 'push_url': '@remote@', 'has_origin': True, 'checkout': {'state': 'clean'}, 'output_ok': True, 'body_limit': ref.BODY_MAX, 'token': WRITE_TOKEN,
         'texts': {'V-05': V05, 'A-03': A03}, 'approvals': approvals or {}, 'script': script or []}
    w.update(more)
    return w


def held(branch=None, *prs): return {'branch': branch, 'prs': list(prs)}


HEAD = lambda tip, offered, other=(0, 0, 0), K=0: [
    'revert: pull-request (the settings of the default branch at %s)' % short(tip),
    'plan: %d offered, %d not possible, %d undone, %d excused' % ((offered,) + tuple(other)),
    'open revert pull requests: %d (the limit is 3)' % K]


def replayable(w):
    """Whether the program can be run on the case, against a real history and a fake GitHub: the commits are strays (V-05, one file each, no act) and the settings are the ones of the fake."""
    if w['setting'] not in ('pull-request', 'report') or w['cap'] != 3 or not w['entries'] or len(w['entries']) > (60 if w.get('big') else 8) or w['owners'] != OWNERS or w.get('history'): return False
    for e in w['entries']:
        v = e['violations']
        if (e['status'] != 'offered' or e['built']['acts'] or len(e['commit']) != 40 or len(v) != 1 or v[0]['rule'] != 'V-05' or v[0]['state'] != 'standing' or v[0]['detail'] != ''
                or e['restore'] != v[0]['paths'] or len(e['restore']) != 1 or e['leftAlone'] or e['restore'][0] != 'docs/decisions/' + v[0]['file']): return False
    return True


def run_case(id, note, w, lines, exit_=0, output=None, rows=None, steps=None, replay=None, labels=None, tags=(), stderr=''):
    """rows: ['<n>:<row>', ...] the row of each looked-at candidate, written by hand. steps: the writes by hand, as 'push <n>', 'post <n>', 'wait', 'look <n>'."""
    if replay is None or replay: replay = replayable(w) or bool(w.get('history')) or bool(w.get('fixture'))
    cases['runs'].append({'id': id, 'note': note, 'world': w, 'expect': {'lines': lines, 'exit': exit_, 'stderr': stderr, 'output': output, 'rows': rows or [], 'steps': steps or []},
                          'replay': replay, 'tags': list(tags)})


def label_five(extra=None, built=None):
    """The labels of a replay of five commits: c1 is the newest, b1 is what the plan builds for it."""
    out = {BASE: 'c0'}
    for n in range(1, 6): out[C[n]] = 'c%d' % n
    for n in range(1, 6): out[(built or B)[n]] = 'b%d' % n
    if extra: out.update(extra)
    return out


# ================================================================================================================================ names
def name(id, note, commit, branch, title, marker):
    cases['names'].append({'id': id, 'note': note, 'commit': commit, 'expect': {'branch': branch, 'title': title, 'marker': marker}})


name('n01-page-example', 'The branch is `record-keeper/revert-` and the first 12 hex digits of the id, the title `revert: <12 hex digits>`, and the first line of the body `<!-- record-keeper:revert <full id> -->`.',
     C[1], 'record-keeper/revert-ead0bc620bed', 'revert: ead0bc620bed', '<!-- record-keeper:revert ead0bc620bedd42227f31862f01260db7e2bad40 -->')
name('n02-sha256', 'A repository that keeps its ids in 64 digits has the same name, made of the first 12 (the marker holds the full id).', fid('0123456789ab', 'x', 64),
     'record-keeper/revert-0123456789ab', 'revert: 0123456789ab', '<!-- record-keeper:revert %s -->' % fid('0123456789ab', 'x', 64))
name('n03-leading-zeros', 'The 12 digits are the first 12 of the id, whatever they are.', fid('000000000000'), 'record-keeper/revert-000000000000', 'revert: 000000000000',
     '<!-- record-keeper:revert %s -->' % fid('000000000000'))

# ================================================================================================================================ args
def arg(id, note, argv, expect): cases['args'].append({'id': id, 'note': note, 'argv': argv, 'expect': expect})


OK = lambda command, repo, dry: ['ok', {'command': command, 'repo': repo, 'dryRun': dry}]
arg('a01-plan', '`node revert.mjs plan --repo <owner/name>`', ['plan', '--repo', 'owner/name'], OK('plan', 'owner/name', False))
arg('a02-open', '`node revert.mjs open --repo <owner/name>`', ['open', '--repo', 'owner/name'], OK('open', 'owner/name', False))
arg('a03-plan-dry-run', '`plan --repo <owner/name> [--dry-run]`', ['plan', '--repo', 'owner/name', '--dry-run'], OK('plan', 'owner/name', True))
arg('a04-open-dry-run', '`open --repo <owner/name> [--dry-run]`: with --dry-run it is `plan`', ['open', '--repo', 'owner/name', '--dry-run'], OK('open', 'owner/name', True))
arg('a05-no-arguments', 'Anything else is the usage: no command.', [], ['usage'])
arg('a06-unknown-command', 'Two commands and no more.', ['write', '--repo', 'owner/name'], ['usage'])
arg('a07-no-repo', 'The option --repo is not optional.', ['plan'], ['usage'])
arg('a08-only-dry-run', 'A dry run alone is no repository.', ['open', '--dry-run'], ['usage'])
arg('a09-unknown-option', 'No option but these.', ['plan', '--repo', 'owner/name', '--verbose'], ['usage'])
arg('a10-repo-without-value', '--repo needs its value.', ['plan', '--repo'], ['usage'])
arg('a11-command-is-case-sensitive', 'The commands are `plan` and `open`.', ['Plan', '--repo', 'owner/name'], ['usage'])
arg('a12-two-commands', 'One command.', ['plan', 'open', '--repo', 'owner/name'], ['usage'])
arg('a14-merge-is-no-command', 'Two commands and no more: the program never merges, and a word for it is no command.', ['merge', '--repo', 'owner/name'], ['usage'])
arg('a13-the-repo-is-not-checked-here', 'A `--repo` that is not `owner/name` is a refusal of the run (step 1, exit 2), not of the command line.', ['plan', '--repo', 'owner'], OK('plan', 'owner', False))
arg('a15-dry-run-twice', 'Each option is given once: a second `--dry-run` is the usage.', ['plan', '--repo', 'owner/name', '--dry-run', '--dry-run'], ['usage'])
arg('a16-repo-twice', 'Each option is given once: a second `--repo` is the usage.', ['plan', '--repo', 'a/b', '--repo', 'c/d'], ['usage'])
arg('a17-repo-with-an-equals-sign', 'The option and its value are two words: `--repo=owner/name` is no option.', ['plan', '--repo=owner/name'], ['usage'])
arg('a18-dry-run-before-repo', 'The options come in either order.', ['open', '--dry-run', '--repo', 'owner/name'], OK('open', 'owner/name', True))
arg('a19-repo-takes-the-next-word', '`--repo` takes the next word, whatever it is, `--dry-run` too.', ['plan', '--repo', '--dry-run'], OK('plan', '--dry-run', False))
arg('a20-repo-takes-dry-run-and-dry-run-follows', 'The next word after `--repo` is its value; the word after that is an option again.', ['plan', '--repo', '--dry-run', '--dry-run'], OK('plan', '--dry-run', True))
arg('a21-repo-takes-repo', 'The value of `--repo` may be the word `--repo`.', ['plan', '--dry-run', '--repo', '--repo'], OK('plan', '--repo', True))
arg('a22-empty-repo', 'An empty value is a value (and a refusal of the run, step 1).', ['open', '--repo', ''], OK('open', '', False))
arg('a23-a-word-between', 'No word but the command and the options.', ['plan', 'x', '--repo', 'a/b'], ['usage'])
arg('a24-options-before-the-command', 'The command is the first word.', ['--repo', 'a/b', 'plan'], ['usage'])
arg('a25-trailing-word', 'No word after the options but the options.', ['plan', '--repo', 'a/b', 'now'], ['usage'])

# ================================================================================================================================ reverts
GOOD12 = C[1][:12]


def rv(id, note, p, expect): cases['reverts'].append({'id': id, 'note': note, 'repo': REPO, 'default_branch': MAIN, 'pr': p, 'expect': expect})


good = pr(41, C[1])
rv('r01-the-program-own', 'A revert pull request: the head is a branch of this repository, the branch is `record-keeper/revert-` and 12 lower-case hex digits, the base is the default branch, and the first line of the body is the marker of a full id that starts with those digits.', good, C[1])
rv('r02-fork', 'Its head is a branch of this repository: a fork with the same branch and the same marker is not ours.', pr(41, C[1], repo='someone/name'), None)
rv('r03-marker-and-another-branch', 'The marker of one commit on the branch of another: the branch is not the marker\'s 12 digits.', pr(41, C[1], ref=ref_branch(C[2])), None)
rv('r04-branch-and-another-marker', 'The branch of one commit with the marker of another.', pr(41, C[1], body=ref.marker_of(C[2]) + '\n\ntext'), None)
rv('r05-forged-title-only', 'A title is never read: anyone can write `revert: ...` in one. A pull request with the title and neither the branch nor the marker.',
   {**pr(41, C[1], ref='feature/x', body='Please revert.'), 'title': 'revert: ' + GOOD12}, None)
rv('r06-title-and-branch-no-marker', 'The title and the branch of a revert, and no marker.', pr(41, C[1], body='This reverts the commit.'), None)
rv('r07-marker-and-no-branch-form', 'The marker, and a branch that is not of the pattern.', pr(41, C[1], ref='fix/revert-' + GOOD12), None)
rv('r08-marker-is-not-the-first-line', 'The first line of its body is exactly the marker: a marker on the second line is not one.', pr(41, C[1], body='Please review.\n' + ref.marker_of(C[1])), None)
rv('r09-marker-after-a-blank-line', 'The same with an empty first line.', pr(41, C[1], body='\n' + ref.marker_of(C[1])), None)
rv('r10-another-base', 'Its base is the default branch.', pr(41, C[1], base='develop'), None)
rv('r11-no-body', 'A pull request that has no body (GitHub says null).', pr(41, C[1], body=''), None)
cases['reverts'][-1]['pr']['body'] = None
rv('r12-marker-with-more-on-the-line', 'The first line is exactly the marker: text after it on the same line is not it.', pr(41, C[1], body=ref.marker_of(C[1]) + ' please'), None)
rv('r13-marker-with-a-space-before', 'Exactly the marker: a space before it is not it.', pr(41, C[1], body=' ' + ref.marker_of(C[1])), None)
rv('r14-marker-in-capitals', 'The words of the marker are exact.', pr(41, C[1], body='<!-- Record-Keeper:revert %s -->' % C[1]), None)
rv('r15-short-id', 'The marker holds a full id: twelve digits are not one.', pr(41, C[1], body='<!-- record-keeper:revert %s -->' % GOOD12), None)
rv('r16-id-of-39-digits', 'The marker holds a full id of 40 or 64 digits.', pr(41, C[1], body='<!-- record-keeper:revert %s -->' % C[1][:39]), None)
rv('r17-id-in-capitals', 'The digits are lower-case hex.', pr(41, C[1], body='<!-- record-keeper:revert %s -->' % C[1].upper()), None)
rv('r18-branch-in-capitals', 'The branch has 12 lower-case hex digits.', pr(41, C[1], ref='record-keeper/revert-' + GOOD12.upper()), None)
rv('r32-id-with-a-capital-after-the-twelfth-digit', 'The digits are lower-case hex, all of them: the twelve of the branch are the first twelve of the marker, and a capital letter further on is no digit of the pattern.',
   pr(41, C[1], body='<!-- record-keeper:revert %s -->' % (C[1][:18] + C[1][18:19].upper() + C[1][19:])), None)
rv('r19-branch-of-11-digits', 'The branch has 12 digits.', pr(41, C[1], ref='record-keeper/revert-' + GOOD12[:11]), None)
rv('r20-branch-of-13-digits', 'The branch has 12 digits, no more.', pr(41, C[1], ref='record-keeper/revert-' + C[1][:13]), None)
rv('r21-branch-with-a-suffix', 'The branch is the pattern and nothing after it.', pr(41, C[1], ref='record-keeper/revert-' + GOOD12 + '-2'), None)
rv('r22-branch-with-a-prefix', 'The branch is the pattern and nothing before it.', pr(41, C[1], ref='x/record-keeper/revert-' + GOOD12), None)
rv('r23-the-same-12-digits-another-commit', 'The marker holds the full id and is matched on it: a pull request of another commit with the same 12 digits is a revert pull request, for that commit.',
   pr(41, fid(GOOD12, 'other')), fid(GOOD12, 'other'))
rv('r24-sha256', 'A repository that keeps its ids in 64 digits: the marker holds the 64 and the branch the first 12.', pr(41, fid('0123456789ab', 'x', 64)), fid('0123456789ab', 'x', 64))
rv('r25-marker-then-text', 'Text after the first line is the program\'s own words, and does not matter.', pr(41, C[1], body=ref.marker_of(C[1]) + '\n\nanything\nat all\n'), C[1])
rv('r26-no-line-feed', 'A body that is the marker alone.', pr(41, C[1], body=ref.marker_of(C[1])), C[1])
rv('r27-a-closed-pull-request-is-one-too', 'The state is not a condition: a merged or a closed pull request of the shape is a revert pull request.', pr(41, C[1], state='closed'), C[1])
rv('r28-another-default-branch', 'The base is the default branch, whatever it is called.', pr(41, C[1], base='trunk'), None)
cases['reverts'][-1]['default_branch'] = 'main'
cases['reverts'].append({'id': 'r29-a-default-branch-that-is-not-main', 'note': 'The base is the default branch: here it is called trunk.', 'repo': REPO, 'default_branch': 'trunk',
                         'pr': pr(41, C[1], base='trunk'), 'expect': C[1]})
cases['reverts'].append({'id': 'r30-main-when-the-default-is-trunk', 'note': 'A pull request to main when the default branch is trunk.', 'repo': REPO, 'default_branch': 'trunk',
                         'pr': pr(41, C[1], base='main'), 'expect': None})

rv('r33-repository-in-capitals', 'The head is a branch of this repository: the names are compared without regard to capital letters.', pr(41, C[1], repo='O/R'), C[1])
cases['reverts'].append({'id': 'r34-the-repository-asked-in-capitals', 'note': 'The same when the repository of the run is written in capitals.', 'repo': 'O/R', 'default_branch': MAIN, 'pr': pr(41, C[1]), 'expect': C[1]})
rv('r35-carriage-return-after-the-marker', 'The first line is the text up to the first line feed: a carriage return is part of the line, which is then not the marker.', pr(41, C[1], body=ref.marker_of(C[1]) + '\r\n\ntext'), None)
rv('r36-carriage-return-alone', 'A body that is the marker and a carriage return.', pr(41, C[1], body=ref.marker_of(C[1]) + '\r'), None)
rv('r37-line-separator-after-the-marker', 'Only a line feed ends the first line: a line separator is text of it.', pr(41, C[1], body=ref.marker_of(C[1]) + '\u2028text'), None)
rv('r38-head-repository-is-gone', 'A pull request whose head repository was deleted has no head repository: it is not ours.', pr(41, C[1], repo=None), None)
rv('r39-other-repository-in-capitals', 'Another repository is another repository, in capitals or not.', pr(41, C[1], repo='SOMEONE/NAME'), None)

# ================================================================================================================================ starts: what stops a run before it asks anything
TOKENS = {'GITHUB_TOKEN': 'ghs_ReadTokenForTheTests0123456789abcdef', 'RECORD_KEEPER_TOKEN': WRITE_TOKEN, 'GITHUB_EVENT_NAME': 'schedule'}


def start(id, note, argv, env, reason):
    """A command line and an environment, and the words that stop the run (None: the usage). The run asks GitHub for nothing, writes nothing and prints nothing on its output."""
    parsed = ref.parse_args(argv)
    if reason is None:
        assert parsed == ('usage',), id
        expect = {'exit': 2, 'stdout': '', 'stderr': ref.USAGE}
    else:
        assert parsed[0] == 'ok', id
        assert ref.start_refusal(parsed[1]['command'], parsed[1]['repo'], parsed[1]['dryRun'], env) == reason, (id, ref.start_refusal(parsed[1]['command'], parsed[1]['repo'], parsed[1]['dryRun'], env))
        expect = {'exit': 2, 'stdout': '', 'stderr': ref.cannot_run(reason, [], ref.secrets_of(env))['stderr']}
    cases['starts'].append({'id': id, 'note': note, 'argv': argv, 'env': env, 'expect': expect})


def without(*names, **more): return {**{k: v for k, v in TOKENS.items() if k not in names}, **more}


USAGE_TEXT = 'Usage:\n  revert.mjs plan --repo <owner/name> [--dry-run]\n  revert.mjs open --repo <owner/name> [--dry-run]\n'
assert ref.USAGE == USAGE_TEXT
start('x01-usage', 'A command line that is none of the two forms prints the usage on the error output, nothing on the output, and exits with 2.', [], TOKENS, None)
start('x02-usage-for-an-unknown-option', 'The same for an option that is none of the two.', ['plan', '--repo', 'owner/name', '--verbose'], TOKENS, None)
start('x25-a-token-of-one-space-is-taken-out-of-the-line', 'Every line has both tokens taken out of it: the text of a token is written `***` wherever it occurs in the line. A token that is one space is not a token that the run can use, and its refusal says so in words with every space written `***`.', ['plan', '--repo', 'owner'], without('GITHUB_TOKEN', GITHUB_TOKEN=' '), '--repo must be owner/name')
for n, (token, what) in enumerate([('owner/nameQ', 'ten characters of the token'), ('wner/nameQ', 'nine characters'), ('ner/nameQ', 'eight characters'), ('er/nameQ', 'seven characters')], 26):
    start('x%d-the-start-of-a-token-at-the-end-of-a-line-%s' % (n, what.split()[0]), 'A cut can leave the start of a token at the end of a line: of eight characters or more, it is written `***`; of fewer, it stays (here %s are at the end of the line).' % what,
          ['plan', '--repo', 'owner'], without('GITHUB_TOKEN', GITHUB_TOKEN=token), '--repo must be owner/name')

def start_read(id, note, repo, status, body):
    """A run that starts and is refused by the first read: GitHub answers the read of the repository with `status` and `body`. The run says `GET /repos/<repo> answered <status>: <the first 200 characters of the body>`,
    and the whole reason is cut to 300 characters."""
    reason = 'GET /repos/%s answered %d: %s' % (repo, status, ref.said(body, ref.ANSWER_MAX))
    cases['starts'].append({'id': id, 'note': note, 'argv': ['plan', '--repo', repo], 'env': TOKENS, 'read': {'status': status, 'body': body},
                            'expect': {'exit': 2, 'stdout': '', 'stderr': ref.cannot_run(reason, [], ref.secrets_of(TOKENS))['stderr']}})


LONG_REPO = 'o' * 100 + '/' + 'r' * 100
start_read('x30-a-refused-read-is-cut-at-300-characters', 'The reason of a run that cannot go on is cut to 300 characters: a repository of the longest name, and a read that GitHub answers with 404 and 400 characters.', LONG_REPO, 404, 'Not Found ' * 40)
start_read('x31-a-refused-read-says-the-path-and-the-status', 'A read that GitHub answers with something else than 200: `GET <the path> answered <the status>: <the answer>`, on one line.', 'o/r', 404, '{\n  "message": "Not Found",\n  "documentation_url": "https://docs.github.com/rest"\n}')
start('x03-repo-without-slash', 'The repository is `owner/name`: a name with no slash is refused before anything is asked, with the exit status 2 and the words after `revert: cannot run: `.', ['plan', '--repo', 'owner'], TOKENS, '--repo must be owner/name')
start('x04-repo-with-three-parts', 'Three names are not `owner/name`.', ['plan', '--repo', 'a/b/c'], TOKENS, '--repo must be owner/name')
start('x05-repo-with-a-space', 'The names have letters, digits, dots, hyphens and underscores.', ['plan', '--repo', 'a/b c'], TOKENS, '--repo must be owner/name')
start('x06-repo-with-dot-dot', 'Neither name is `.` or `..`.', ['plan', '--repo', 'a/..'], TOKENS, '--repo must be owner/name')
start('x07-repo-with-a-dot', 'Neither name is `.`.', ['plan', '--repo', './b'], TOKENS, '--repo must be owner/name')
start('x08-repo-with-101-characters', 'A name has at most 100 characters.', ['plan', '--repo', 'a/' + 'b' * 101], TOKENS, '--repo must be owner/name')
start('x09-repo-empty', 'An empty repository is not `owner/name`.', ['open', '--repo', ''], TOKENS, '--repo must be owner/name')
start('x10-repo-with-100-characters', 'A name of 100 characters is a name: the next refusal shows that the repository was accepted.', ['plan', '--repo', 'a' * 100 + '/' + 'b' * 100], without('GITHUB_TOKEN'), 'GITHUB_TOKEN is not set, or has white space in it')
start('x11-repo-with-a-dot-name', 'A name may begin with a dot and have dots and underscores in it.', ['plan', '--repo', '.github/a_b.c-d'], without('GITHUB_TOKEN'), 'GITHUB_TOKEN is not set, or has white space in it')
start('x12-no-read-token', 'The read token is needed for every command.', ['plan', '--repo', 'o/r'], without('GITHUB_TOKEN'), 'GITHUB_TOKEN is not set, or has white space in it')
start('x13-empty-read-token', 'An empty token is no token.', ['plan', '--repo', 'o/r'], without('GITHUB_TOKEN', GITHUB_TOKEN=''), 'GITHUB_TOKEN is not set, or has white space in it')
start('x14-read-token-with-a-space', 'A token is one word: a space in it is refused.', ['plan', '--repo', 'o/r'], without('GITHUB_TOKEN', GITHUB_TOKEN='ghs_a b'), 'GITHUB_TOKEN is not set, or has white space in it')
start('x15-read-token-with-a-line-feed', 'A line feed at the end of a token is white space in it.', ['plan', '--repo', 'o/r'], without('GITHUB_TOKEN', GITHUB_TOKEN='ghs_abc\n'), 'GITHUB_TOKEN is not set, or has white space in it')
start('x16-read-token-with-a-no-break-space', 'White space is what JavaScript reads as white space, a no-break space too.', ['plan', '--repo', 'o/r'], without('GITHUB_TOKEN', GITHUB_TOKEN='ghs_a\u00a0b'), 'GITHUB_TOKEN is not set, or has white space in it')
start('x17-open-for-another-event', '`open` runs for the events `schedule` and `workflow_dispatch` only.', ['open', '--repo', 'o/r'], without(GITHUB_EVENT_NAME='push'), 'open runs for the events schedule and workflow_dispatch only')
start('x18-open-with-no-event', 'No event is no event of the two.', ['open', '--repo', 'o/r'], without('GITHUB_EVENT_NAME'), 'open runs for the events schedule and workflow_dispatch only')
start('x19-open-dry-run-for-another-event', 'A dry run of `open` is `open`: the event is checked.', ['open', '--repo', 'o/r', '--dry-run'], without(GITHUB_EVENT_NAME='pull_request'), 'open runs for the events schedule and workflow_dispatch only')
start('x20-open-without-the-secret', 'A run that writes needs the secret.', ['open', '--repo', 'o/r'], without('RECORD_KEEPER_TOKEN'), 'RECORD_KEEPER_TOKEN is not set, or has white space in it')
start('x21-secret-with-white-space', 'The secret is one word too.', ['open', '--repo', 'o/r'], without('RECORD_KEEPER_TOKEN', RECORD_KEEPER_TOKEN='ghp_a\tb'), 'RECORD_KEEPER_TOKEN is not set, or has white space in it')
start('x22-the-order-repo-first', 'The preconditions are read in order: the repository first.', ['open', '--repo', 'o'], without('GITHUB_TOKEN', 'RECORD_KEEPER_TOKEN', GITHUB_EVENT_NAME='push'), '--repo must be owner/name')
start('x23-the-order-read-token-second', 'The read token before the event.', ['open', '--repo', 'o/r'], without('GITHUB_TOKEN', 'RECORD_KEEPER_TOKEN', GITHUB_EVENT_NAME='push'), 'GITHUB_TOKEN is not set, or has white space in it')
start('x24-the-order-event-third', 'The event before the secret.', ['open', '--repo', 'o/r'], without('RECORD_KEEPER_TOKEN', GITHUB_EVENT_NAME='push'), 'open runs for the events schedule and workflow_dispatch only')

# ================================================================================================================================ differences
EXPECT = {'tip': TIP, 'tree': fid('7e03d0996ff9', 'tree'), 'date': '1767225600 +0000', 'commit': C[1], 'restore': ['docs/decisions/stray-1.txt']}
BOT = 'github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com>'
READ = {'parents': [TIP], 'tree': EXPECT['tree'], 'author': BOT + ' 1767225600 +0000', 'committer': BOT + ' 1767225600 +0000', 'message': 'revert: ' + GOOD12 + '\n', 'other': 0,
        'changed': ['docs/decisions/stray-1.txt']}
R0 = 'the commit has not exactly the tip as its parent'
R1 = 'the tree is not the tree that the check judged'
R2 = 'the identity or the date is not the one of the plan'
R3 = 'the message is not the subject of the plan'
R5 = 'the commit has a field that the commit of the plan has not'
R4 = 'the commit changes %d path(s) that are not in the restore set'


def diff(id, note, change, expect, expected=None):
    read = {**READ, **change}
    cases['differences'].append({'id': id, 'note': note, 'read': read, 'expected': expected or EXPECT, 'expect': expect})


diff('f01-nothing-differs', 'A commit that is what the plan says: one parent that is the tip, the tree that the check judged, the identity and the date, the subject, and only the restore set.', {}, [])
diff('f02-other-parent', 'Its one parent is the tip: another parent differs.', {'parents': [BASE]}, [R0])
diff('f03-two-parents', 'Exactly the tip as its parent: a second parent differs.', {'parents': [TIP, BASE]}, [R0])
diff('f04-no-parent', 'Exactly the tip as its parent: none differs.', {'parents': []}, [R0])
diff('f05-tip-as-second-parent', 'The tip must be the one parent.', {'parents': [BASE, TIP]}, [R0])
diff('f06-other-tree', 'Its tree is built.tree, the tree that the check judged.', {'tree': fid('0000000000aa')}, [R1])
diff('f07-other-author', 'The author and the committer are github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com> at the date of the tip: another author differs.',
     {'author': 'Someone <someone@example.com> 1767225600 +0000'}, [R2])
diff('f08-other-committer', 'The same for the committer.', {'committer': 'Someone <someone@example.com> 1767225600 +0000'}, [R2])
diff('f09-other-date', 'At the date of the tip: the seconds.', {'author': BOT + ' 1767225601 +0000', 'committer': BOT + ' 1767225601 +0000'}, [R2])
diff('f10-other-zone', 'At the date of the tip: the time zone.', {'author': BOT + ' 1767225600 +0100', 'committer': BOT + ' 1767225600 +0100'}, [R2])
diff('f11-date-of-the-author-only', 'The author\'s date is the date of the tip too.', {'author': BOT + ' 1767225500 +0000'}, [R2])
diff('f12-other-email', 'The identity is the name and the address.', {'author': 'github-actions[bot] <someone@example.com> 1767225600 +0000'}, [R2])
diff('f13-other-subject', 'The message is `revert: <12 hex digits>` and a line feed.', {'message': 'revert: ' + C[2][:12] + '\n'}, [R3])
diff('f14-more-in-the-message', 'The message is the subject and nothing more.', {'message': 'revert: ' + GOOD12 + '\n\nFixes #1\n'}, [R3])
diff('f15-empty-message', 'The message is the subject.', {'message': ''}, [R3])
diff('f32-no-line-feed', 'The message is the subject and its line feed: the subject alone is another message.', {'message': 'revert: ' + GOOD12}, [R3])
diff('f33-two-line-feeds', 'The message is the subject and one line feed: an empty line after it is another message.', {'message': 'revert: ' + GOOD12 + '\n\n'}, [R3])
diff('f34-another-field', 'A commit whose header has a line that is none of the tree, the parents, the author and the committer (a signature, an encoding, a second author) has a field that the commit of the plan has not.',
     {'other': 1}, [R5])
diff('f35-two-fields', 'How many lines there are does not matter.', {'other': 3}, [R5])
diff('f36-field-between-message-and-paths', 'The sixth reason stands after the message and before the paths.', {'message': 'x\n', 'other': 1, 'changed': ['q']}, [R3, R5, R4 % 1])
diff('f37-all-six', 'All six reasons, in order: the parent, the tree, the identity or the date, the message, the field and the paths.',
     {'parents': [BASE], 'tree': fid('1111111111aa'), 'author': 'X <x@y> 1 +0000', 'message': 'x\n', 'other': 2, 'changed': ['a', 'b', 'c', 'd']}, [R0, R1, R2, R3, R5, R4 % 4])
diff('f16-the-path-itself', 'Every path that differs from the tip is a path of the restore set: this one is.', {'changed': ['docs/decisions/stray-1.txt']}, [])
diff('f17-a-path-outside', 'A path that is not in the restore set.', {'changed': ['docs/decisions/stray-1.txt', 'docs/decisions/other.txt']}, [R4 % 1])
diff('f18-four-paths-outside', 'The commit changes 4 path(s) that are not in the restore set (the page\'s worked line).',
     {'changed': ['docs/decisions/stray-1.txt', 'a', 'b', 'c', 'd']}, [R4 % 4])
diff('f19-a-path-under-one', 'A path under one of the restore set is one of it (a folder at the tip that the revert takes away).', {'changed': ['docs/decisions/stray-1.txt/inner.txt']}, [])
diff('f20-a-file-in-the-way', 'A file that stood in its way: the first parent has a folder where the tip has a file.',
     {'changed': ['docs/decisions/stray-1.txt/a', 'docs/decisions/stray-1.txt']}, [])
diff('f21-in-the-way-of-a-deeper-path', 'A file that stood in the way of a path of the restore set: `x` is a file at the tip, the restore path is `x/y`.',
     {'changed': ['x/y', 'x']}, [], {**EXPECT, 'restore': ['x/y']})
diff('f22-a-sibling-is-not-in-the-way', 'A sibling of a restore path is outside.', {'changed': ['x/z']}, [R4 % 1], {**EXPECT, 'restore': ['x/y']})
diff('f23-a-prefix-that-is-not-a-folder', '`docs/decisions/stray-1.txt2` is not under `docs/decisions/stray-1.txt`.', {'changed': ['docs/decisions/stray-1.txt2']}, [R4 % 1])
diff('f24-a-parent-folder-name-that-is-not-a-prefix', '`docs/decisions/stray` is not a folder on the way to `docs/decisions/stray-1.txt`.', {'changed': ['docs/decisions/stray']}, [R4 % 1])
diff('f25-no-path-differs', 'A commit that changes nothing: the restore set is not a condition of its own.', {'changed': []}, [])
diff('f26-two-reasons', 'The reasons come in the order of the page: the parent, the tree, the identity, the message, the paths.',
     {'parents': [BASE], 'message': 'x'}, [R0, R3])
diff('f27-all-five', 'The page\'s worked line: the parent, the tree, the identity or the date, the message and 4 paths, in this order.',
     {'parents': [BASE], 'tree': fid('1111111111aa'), 'author': 'X <x@y> 1 +0000', 'message': 'x', 'changed': ['a', 'b', 'c', 'd']}, [R0, R1, R2, R3, R4 % 4])
diff('f28-tree-and-paths', 'Two of the five.', {'tree': fid('1111111111aa'), 'changed': ['q']}, [R1, R4 % 1])
diff('f29-identity-and-message', 'Two of the five.', {'committer': 'X <x@y> 1 +0000', 'message': 'revert'}, [R2, R3])
diff('f30-restore-of-several', 'The paths of a restore set of several, and a path that is in none.', {'changed': ['a/1', 'b', 'c/d/e', 'zz']},
     [R4 % 1], {**EXPECT, 'restore': ['a', 'b', 'c/d']})
diff('f31-a-moved-tip', 'The tip that the commit must have as its parent is the one that the run started from.', {'parents': [BASE]}, [], {**EXPECT, 'tip': BASE})

# ================================================================================================================================ bodies
def body_case(id, note, entry, vlines, puts, check, exits, texts=None, approvals=None, limit=None, tags=()):
    """The body that a person wrote by hand from the page: the frame of the page with `puts`, the violation lines, the verdict and the exits."""
    expect = '\n'.join(['<!-- record-keeper:revert %s -->' % entry['commit'], '', puts, '', FOUND, ''] + vlines + ['', check, '', exits, '', FOOT])
    cases['bodies'].append({'id': id, 'note': note, 'entry': entry, 'texts': texts or {'V-05': V05, 'A-03': A03}, 'approvals': approvals, 'limit': limit, 'tags': list(tags), 'expect': expect})


# the page's worked bodies
mention = {'commit': C[1], 'parent': C[2], 'status': 'offered',
           'violations': [{'rule': 'V-05', 'kind': 'commit', 'file': '@mention `x` #1 [1].txt', 'detail': '', 'paths': ['docs/decisions/@mention `x` #1 [1].txt'], 'state': 'standing'}],
           'restore': ['docs/decisions/@mention `x` #1 [1].txt'], 'leftAlone': [], 'built': {'tree': fid('aa'), 'problems': 0, 'acts': [], 'commit': B[1]}}
body_case('b01-page-backtick-mention-number', 'The page\'s first worked body: a stray file whose name has a backtick, a mention and a number (no act, so no approvals line). The two characters are written as escapes, the name is in a code span.',
          mention, ['- [V-05] %s: `docs/decisions/\\u{40}mention \\u{60}x\\u{60} #1 [1].txt`' % V05],
          'This pull request puts `docs/decisions/\\u{40}mention \\u{60}x\\u{60} #1 [1].txt` back as it was at 38026755a0a2, the first parent of commit %s.' % C[1], NOACT, CLOSE)
wf_commit = fid('5e50ffc03014', 'body')
workflow = {'commit': wf_commit, 'parent': fid('11aba48117c0', 'body'), 'status': 'offered',
            'violations': [{'rule': 'A-03', 'kind': 'commit', 'file': None, 'detail': 'workflow .github/workflows/records-audit.yml: no pull request', 'paths': ['.github/workflows/records-audit.yml'], 'state': 'standing'}],
            'restore': ['.github/workflows/records-audit.yml'], 'leftAlone': [], 'built': {'tree': fid('bb'), 'problems': 0, 'acts': [{'kind': 'workflow', 'path': '.github/workflows/records-audit.yml'}], 'commit': B[3]}}
APPROVALS = {'login': 'alice', 'line': 'approvals: 1 of 2 (alice/1001: author, bob/1002: none)'}
body_case('b02-page-workflow', 'The page\'s second worked body: an unapproved change to a workflow file (the act workflow, two owners, the account of the token is one of them): the verdict with its act and the approvals line.',
          workflow, ['- [A-03] %s (`workflow .github/workflows/records-audit.yml: no pull request`): `.github/workflows/records-audit.yml`' % A03],
          'This pull request puts `.github/workflows/records-audit.yml` back as it was at %s, the first parent of commit %s.' % (workflow['parent'][:12], wf_commit),
          'The check accepts this pull request, and it carries the act workflow `.github/workflows/records-audit.yml`, which the owners must approve. As the check counts them for this pull request, with alice as its author: `approvals: 1 of 2 (alice/1001: author, bob/1002: none)`',
          CLOSE, approvals=APPROVALS)
sealed_commit = fid('f3fcec0c2352', 'body')
sealed = {'commit': sealed_commit, 'parent': fid('f9776b130cb8', 'p'), 'status': 'offered',
          'violations': [{'rule': 'P-04', 'kind': 'commit', 'file': '0003-use-the-records-folder.md', 'detail': 'superseded by 0009', 'paths': ['docs/decisions/0003-use-the-records-folder.md'], 'state': 'standing'},
                         {'rule': 'P-02', 'kind': 'commit', 'file': '0003-use-the-records-folder.md', 'detail': 'line 17', 'paths': ['docs/decisions/0003-use-the-records-folder.md'], 'state': 'standing'},
                         {'rule': 'P-06', 'kind': 'commit', 'file': '0003-use-the-records-folder.md', 'detail': 'seal does not match', 'paths': ['docs/decisions/0003-use-the-records-folder.md'], 'state': 'standing'}],
          'restore': ['docs/decisions/0003-use-the-records-folder.md'], 'leftAlone': ['good.txt'],
          'built': {'tree': fid('cc'), 'problems': 0, 'acts': [{'kind': 'accept', 'path': 'docs/decisions/0003-use-the-records-folder.md'}], 'commit': fid('7e03d0996ff9', 'b')}}
sealed_text = {'P-04': TEXTS['P-04'], 'P-02': TEXTS['P-02'], 'P-06': TEXTS['P-06']}
body_case('b03-page-sealed-record', 'The page: for an edit of a sealed record the exits line is the one that names the note; the three violation lines are [P-04], [P-02] and [P-06] with their details in code spans, and the verdict is the act accept with the same approvals line. The sentence that leaves a path alone is there when the commit changed other paths.',
          sealed, ['- [P-04] %s (`superseded by 0009`): `docs/decisions/0003-use-the-records-folder.md`' % TEXTS['P-04'],
                   '- [P-02] %s (`line 17`): `docs/decisions/0003-use-the-records-folder.md`' % TEXTS['P-02'],
                   '- [P-06] %s (`seal does not match`): `docs/decisions/0003-use-the-records-folder.md`' % TEXTS['P-06']],
          'This pull request puts `docs/decisions/0003-use-the-records-folder.md` back as it was at f9776b130cb8, the first parent of commit %s. It leaves `good.txt` alone.' % sealed_commit,
          'The check accepts this pull request, and it carries the act accept `docs/decisions/0003-use-the-records-folder.md`, which the owners must approve. As the check counts them for this pull request, with alice as its author: `approvals: 1 of 2 (alice/1001: author, bob/1002: none)`',
          MEANT, texts=sealed_text, approvals=APPROVALS)

# a commit with no first parent
root = {**stray(1), 'parent': None}
body_case('b04-no-first-parent', 'For a commit with no first parent, the words `in the empty tree, which a commit with no first parent is judged against` stand in place of `at <12 hex digits of the first parent>, the first parent of commit <the full id>`.',
          root, ['- [V-05] %s: `docs/decisions/stray-1.txt`' % V05], 'This pull request puts `docs/decisions/stray-1.txt` back as it was in the empty tree, which a commit with no first parent is judged against.', NOACT, CLOSE)

# several paths, and the plural
two = {**stray(1), 'restore': ['docs/decisions/a.txt', 'docs/decisions/b.txt'], 'leftAlone': ['x.txt'],
       'violations': [{'rule': 'V-05', 'kind': 'commit', 'file': 'a.txt', 'detail': '', 'paths': ['docs/decisions/a.txt'], 'state': 'standing'},
                      {'rule': 'V-05', 'kind': 'commit', 'file': 'b.txt', 'detail': '', 'paths': ['docs/decisions/b.txt'], 'state': 'standing'}]}
body_case('b05-two-paths', 'Two paths: `they were`, and the paths are listed with ", ".', two,
          ['- [V-05] %s: `docs/decisions/a.txt`' % V05, '- [V-05] %s: `docs/decisions/b.txt`' % V05],
          'This pull request puts `docs/decisions/a.txt`, `docs/decisions/b.txt` back as they were at %s, the first parent of commit %s. It leaves `x.txt` alone.' % (C[2][:12], C[1]), NOACT, CLOSE)

# the violations that stand, and only those
mixed = {**stray(1), 'violations': [{'rule': 'V-05', 'kind': 'commit', 'file': 'a.txt', 'detail': '', 'paths': ['docs/decisions/a.txt'], 'state': 'standing'},
                                    {'rule': 'V-05', 'kind': 'commit', 'file': 'b.txt', 'detail': '', 'paths': ['docs/decisions/b.txt'], 'state': 'undone'},
                                    {'rule': 'V-05', 'kind': 'commit', 'file': 'c.txt', 'detail': '', 'paths': ['docs/decisions/c.txt'], 'state': 'excused', 'note': {'file': '0001-x.md', 'number': 1, 'case': 'commit ' + C[1]}}],
         'restore': ['docs/decisions/a.txt'], 'leftAlone': []}
body_case('b06-only-the-violations-that-stand', 'The violations that stand, one line each: an undone one and an excused one have none.', mixed, ['- [V-05] %s: `docs/decisions/a.txt`' % V05],
          'This pull request puts `docs/decisions/a.txt` back as it was at %s, the first parent of commit %s.' % (C[2][:12], C[1]), NOACT, CLOSE)

# acts: several
acts2 = {**workflow, 'built': {**workflow['built'], 'acts': [{'kind': 'accept', 'path': 'docs/decisions/0002-second.md'}, {'kind': 'pin', 'path': '.github/record-keeper.yml'}]},
         'violations': [{'rule': 'A-03', 'kind': 'commit', 'file': None, 'detail': 'pin .github/record-keeper.yml: no pull request', 'paths': ['.github/record-keeper.yml'], 'state': 'standing'},
                        {'rule': 'P-02', 'kind': 'commit', 'file': '0002-second.md', 'detail': 'line 17', 'paths': ['docs/decisions/0002-second.md'], 'state': 'standing'}],
         'restore': ['.github/record-keeper.yml', 'docs/decisions/0002-second.md']}
body_case('b07-two-acts-and-a-violation-with-no-record', 'A violation with no record file stands next to one with a record file: no note excuses the first, so the exits line is the one that does not name a note (the page: when every violation that stands has a record file).',
          acts2, ['- [A-03] %s (`pin .github/record-keeper.yml: no pull request`): `.github/record-keeper.yml`' % A03, '- [P-02] %s (`line 17`): `docs/decisions/0002-second.md`' % TEXTS['P-02']],
          'This pull request puts `.github/record-keeper.yml`, `docs/decisions/0002-second.md` back as they were at %s, the first parent of commit %s.' % (workflow['parent'][:12], wf_commit),
          'The check accepts this pull request, and it carries the acts accept `docs/decisions/0002-second.md`, pin `.github/record-keeper.yml`, which the owners must approve. As the check counts them for this pull request, with alice as its author: `approvals: 0 of 2 (alice/1001: author, bob/1002: none)`',
          CLOSE, texts={'A-03': A03, 'P-02': TEXTS['P-02']}, approvals={'login': 'alice', 'line': 'approvals: 0 of 2 (alice/1001: author, bob/1002: none)'})

# a record file for every violation that stands: the note
meant = {**stray(1), 'violations': [{'rule': 'T-01', 'kind': 'commit', 'file': '0003-third.md', 'detail': '', 'paths': ['docs/decisions/0003-third.md'], 'state': 'standing'}],
         'restore': ['docs/decisions/0003-third.md']}
body_case('b08-a-record-file-names-a-note', 'When every violation that stands has a record file, the exits line names the note: a file `0003-third.md` is a record file.', meant,
          ['- [T-01] %s: `docs/decisions/0003-third.md`' % TEXTS['T-01']], 'This pull request puts `docs/decisions/0003-third.md` back as it was at %s, the first parent of commit %s.' % (C[2][:12], C[1]),
          NOACT, MEANT, texts={'T-01': TEXTS['T-01']})
notrec = {**meant, 'violations': [{'rule': 'T-01', 'kind': 'commit', 'file': 'notes.txt', 'detail': '', 'paths': ['docs/decisions/notes.txt'], 'state': 'standing'}], 'restore': ['docs/decisions/notes.txt']}
body_case('b09-a-file-that-is-no-record-names-no-note', 'A file that is no record file (`notes.txt`) has no note to excuse it: the other exits line.', notrec,
          ['- [T-01] %s: `docs/decisions/notes.txt`' % TEXTS['T-01']], 'This pull request puts `docs/decisions/notes.txt` back as it was at %s, the first parent of commit %s.' % (C[2][:12], C[1]),
          NOACT, CLOSE, texts={'T-01': TEXTS['T-01']})
readme = {**meant, 'violations': [{'rule': 'T-01', 'kind': 'commit', 'file': 'README.md', 'detail': '', 'paths': ['docs/decisions/README.md'], 'state': 'standing'}], 'restore': ['docs/decisions/README.md']}
body_case('b10-readme-is-no-record-file', 'README.md is not a record file.', readme, ['- [T-01] %s: `docs/decisions/README.md`' % TEXTS['T-01']],
          'This pull request puts `docs/decisions/README.md` back as it was at %s, the first parent of commit %s.' % (C[2][:12], C[1]), NOACT, CLOSE, texts={'T-01': TEXTS['T-01']})
sha256 = {**stray(1, commit=fid('0123456789ab', 'x', 64), parent=fid('fedcba987654', 'p', 64))}
body_case('b11-sha256', 'A repository that keeps its ids in 64 digits: the marker and the commit hold the full id, the parent only its first 12.', sha256,
          ['- [V-05] %s: `docs/decisions/stray-1.txt`' % V05],
          'This pull request puts `docs/decisions/stray-1.txt` back as it was at fedcba987654, the first parent of commit %s.' % fid('0123456789ab', 'x', 64), NOACT, CLOSE)

# a violation with no path ends with its colon and a space; no violation that stands
nopath = {**stray(1), 'violations': [{'rule': 'V-05', 'kind': 'commit', 'file': 'a.txt', 'detail': '', 'paths': [], 'state': 'standing'},
                                     {'rule': 'A-03', 'kind': 'commit', 'file': None, 'detail': 'a detail', 'paths': [], 'state': 'standing'}]}
body_case('b12-a-violation-with-no-path', 'A violation that has no path ends with its colon and a space; one with an empty detail has no parentheses.', nopath,
          ['- [V-05] %s: ' % V05, '- [A-03] %s (`a detail`): ' % A03], 'This pull request puts `docs/decisions/stray-1.txt` back as it was at %s, the first parent of commit %s.' % (C[2][:12], C[1]), NOACT, CLOSE)
none_stand = {**stray(1), 'violations': [{'rule': 'V-05', 'kind': 'commit', 'file': '0001-first.md', 'detail': '', 'paths': ['docs/decisions/0001-first.md'], 'state': 'undone'}]}
body_case('b13-no-violation-stands', 'When no violation stands there is no violation line, and the exits line does not name a note: the note is named when at least one violation stands and every one that stands has a record file.',
          none_stand, [], 'This pull request puts `docs/decisions/stray-1.txt` back as it was at %s, the first parent of commit %s.' % (C[2][:12], C[1]), NOACT, CLOSE)


# a body over its limit with no violation line left to drop: fewer paths are named, down to one; and then there is no body
def names_hand(items, m):
    """A list of names as the page writes it: the first m joined with ", ", and ` and N more` for the rest."""
    return ', '.join(items[:m]) + (' and %d more' % (len(items) - m) if len(items) > m else '')


RED_RESTORE = ['docs/decisions/r%02d.txt' % n for n in range(1, 13)]
RED_LEFT = ['docs/decisions/l%02d.txt' % n for n in range(1, 12)]
RED_ACTS = [{'kind': 'workflow', 'path': '.github/workflows/w%02d.yml' % n} for n in range(1, 12)]
RED_APPROVALS = {'login': 'alice', 'line': 'approvals: 1 of 2 (alice/1001: author, bob/1002: none)'}
red = {**workflow, 'restore': RED_RESTORE, 'leftAlone': RED_LEFT,
       'violations': [{'rule': 'A-03', 'kind': 'commit', 'file': None, 'detail': 'd%02d' % n, 'paths': [RED_RESTORE[n - 1]], 'state': 'standing'} for n in range(1, 13)],
       'built': {**workflow['built'], 'acts': RED_ACTS}}


def reduced(m):
    """The body with no violation line (`- and 12 more`) and at most m names in each list, as a person wrote it from the page."""
    sp = lambda p: '`%s`' % p
    puts = 'This pull request puts %s back as they were at %s, the first parent of commit %s. It leaves %s alone.' % (
        names_hand([sp(p) for p in RED_RESTORE], m), red['parent'][:12], red['commit'], names_hand([sp(p) for p in RED_LEFT], m))
    check = ('The check accepts this pull request, and it carries the acts %s, which the owners must approve. As the check counts them for this pull request, with alice as its author: `%s`'
             % (names_hand(['%s %s' % (a['kind'], sp(a['path'])) for a in RED_ACTS], m), RED_APPROVALS['line']))
    return '\n'.join(['<!-- record-keeper:revert %s -->' % red['commit'], '', puts, '', FOUND, '', '- and 12 more', '', check, '', CLOSE, '', FOOT])


def reduced_case(id, note, expect, limit):
    cases['bodies'].append({'id': id, 'note': note, 'entry': red, 'texts': {'A-03': A03}, 'approvals': RED_APPROVALS, 'limit': limit, 'tags': [], 'expect': expect})


reduced_case('b14-ten-paths-and-no-violation-line', 'When the body is too long with ten violation lines it loses them one at a time, from the end, down to none; with none the lists still name ten each and the body says `- and 12 more`.',
             reduced(10), len(reduced(10)))
reduced_case('b15-nine-names-in-each-list', 'Over the limit with no violation line left: the lists of the paths that are put back, of those left alone and of the acts name nine, and say ` and N more` for the rest.',
             reduced(9), len(reduced(9)))
reduced_case('b16-three-names-in-each-list', 'Fewer names, one at a time, while the body is too long: three.', reduced(3), len(reduced(3)))
reduced_case('b17-one-name-in-each-list', 'One name is the least.', reduced(1), len(reduced(1)))
reduced_case('b18-no-body-fits', 'When the body is too long with one name in each list and no violation line, there is no body, and the run refuses to push the commit.', None, len(reduced(1)) - 1)

# the hostile histories of test/fixtures/revert
HOSTILE = json.load(open(os.path.join(HERE, '..', 'test', 'fixtures', 'revert', 'cases.json')))['cases']
HOSTILE = {c['id']: c for c in HOSTILE}


def plan_entry(case_id, which=0):
    """An entry of the plan of a case of test/fixtures/revert, with made-up ids for its labels."""
    case = HOSTILE[case_id]
    labels = {'@c0@': BASE, '@c1@': C[1], '@c2@': C[2], '@m@': C[1]}
    text = json.dumps(case['expect']['reverts'])
    for k, v in labels.items(): text = text.replace(k, v)
    return json.loads(text)[which]


def hostile(id, note, case_id, vlines, puts_paths, left=None, check=NOACT, exits=CLOSE, texts=None, approvals=None):
    entry = plan_entry(case_id)
    puts = 'This pull request puts %s back as %s at %s, the first parent of commit %s.' % (puts_paths[0], puts_paths[1], entry['parent'][:12], entry['commit'])
    if left: puts += ' It leaves %s alone.' % left
    body_case(id, note, entry, vlines, puts, check, exits, texts=texts, approvals=approvals)


def v05(*spans_): return ['- [V-05] %s: %s' % (V05, s) for s in spans_]


hostile('h01-spaces-quotes-backslash', 'A file name is untrusted text: spaces, a double quote at the start and inside, and a backslash stay as they are inside a code span.', 'c01-spaces-quotes-backslash',
        v05('`docs/decisions/"lead.txt`', '`docs/decisions/a b.txt`', '`docs/decisions/back\\slash.txt`', '`docs/decisions/q"uote.txt`'),
        ('`docs/decisions/"lead.txt`, `docs/decisions/a b.txt`, `docs/decisions/back\\slash.txt`, `docs/decisions/q"uote.txt`', 'they were'))
hostile('h02-glob-characters', 'Glob characters are text.', 'c02-glob-characters', v05('`docs/decisions/*`', '`docs/decisions/[a-z]`', '`docs/decisions/what?`', '`docs/decisions/x[1]*?.txt`'),
        ('`docs/decisions/*`, `docs/decisions/[a-z]`, `docs/decisions/what?`, `docs/decisions/x[1]*?.txt`', 'they were'))
hostile('h03-leading-dash', 'A leading dash is text.', 'c03-leading-dash', v05('`docs/decisions/-`', '`docs/decisions/--help`', '`docs/decisions/-rf.txt`'),
        ('`docs/decisions/-`, `docs/decisions/--help`, `docs/decisions/-rf.txt`', 'they were'))
hostile('h04-line-feed-and-tab', 'A line feed, a tab and a carriage return in a name are written as `printable` writes them, so that no line of the body is cut: the body has the lines of its frame.', 'c04-line-feed-and-tab',
        v05('`docs/decisions/a\\u{9}b.txt`', '`docs/decisions/a\\u{a}b.txt`', '`docs/decisions/carriage\\u{d}return`'),
        ('`docs/decisions/a\\u{9}b.txt`, `docs/decisions/a\\u{a}b.txt`, `docs/decisions/carriage\\u{d}return`', 'they were'))
hostile('h05-backtick-mention-number', 'A backtick is written \\u{60} and an @ \\u{40}; a number sign and `Fixes #1` stay inside the span, so that they close and mention nothing.', 'c05-backtick-mention-and-number',
        v05('`docs/decisions/#1.txt`', '`docs/decisions/\\u{40}someone-please-look.txt`', '`docs/decisions/Fixes #1.txt`', '`docs/decisions/a\\u{60}b.txt`'),
        ('`docs/decisions/#1.txt`, `docs/decisions/\\u{40}someone-please-look.txt`, `docs/decisions/Fixes #1.txt`, `docs/decisions/a\\u{60}b.txt`', 'they were'))
hostile('h06-non-ascii-and-bidi', 'A byte order mark, an isolate, a line separator, a left-to-right mark and an override are written as `printable` writes them (\\u{feff}, \\u{2066}, \\u{2028}, \\u{200e}, \\u{202e}); letters outside ASCII stay.', 'c06-non-ascii-and-bidi',
        v05('`docs/decisions/b\\u{feff}om.txt`', '`docs/decisions/i\\u{2066}j.txt`', '`docs/decisions/l\\u{2028}s.txt`', '`docs/decisions/m\\u{200e}k.txt`', '`docs/decisions/x\\u{202e}y.txt`', '`docs/decisions/\u00fcn\u00ef.txt`'),
        ('`docs/decisions/b\\u{feff}om.txt`, `docs/decisions/i\\u{2066}j.txt`, `docs/decisions/l\\u{2028}s.txt`, `docs/decisions/m\\u{200e}k.txt`, `docs/decisions/x\\u{202e}y.txt`, `docs/decisions/\u00fcn\u00ef.txt`', 'they were'))
# the names of c12-invisible-code-points of the fixtures of the plan, in the order of the bytes of their real names, as `printable` writes them: one for each group of the 20 code points that the library
# showed as they are until the kit had one `printable` (docs/revert.md, "The characters that `printable` writes"). The revert writer took the stricter set before, so its body does not change.
INVISIBLE_SPANS = ['`docs/decisions/%s`' % n for n in ('annotation\\u{fff9}\\u{fffa}\\u{fffb}.txt', 'deprecated\\u{206a}\\u{206b}\\u{206c}\\u{206d}\\u{206e}\\u{206f}.txt', 'mongolian\\u{180e}vowel.txt',
                                                                  'soft\\u{ad}hyphen.txt', 'word\\u{2060}joiner\\u{2061}\\u{2062}\\u{2063}\\u{2064}.txt', 'zero\\u{200b}width\\u{200c}non\\u{200d}joiner.txt')]
hostile('h22-invisible-code-points', 'A soft hyphen, a Mongolian vowel separator, a zero-width space and joiners, a word joiner and invisible operators, deprecated format characters and annotation marks in names are written as `printable` writes them, \\u{hex}, in every span of the body.', 'c12-invisible-code-points',
        v05(*INVISIBLE_SPANS), (', '.join(INVISIBLE_SPANS), 'they were'))
long_name = 'docs/decisions/' + 'a' * 230 + '.txt'
hostile('h07-name-of-230-characters', 'A name longer than 200 characters is not cut.', 'c07-name-longer-than-200', v05('`%s`' % long_name), ('`%s`' % long_name, 'it was'))
hostile('h08-colon-in-a-name', 'A colon in a name is text.', 'c08-colon-in-a-name', v05('`docs/decisions/:top.txt`', '`docs/decisions/HEAD:x.txt`', '`docs/decisions/a:b.txt`'),
        ('`docs/decisions/:top.txt`, `docs/decisions/HEAD:x.txt`, `docs/decisions/a:b.txt`', 'they were'))
hostile('h09-thirteen-paths', 'Thirteen files: the sentence names ten and says `and 3 more`; there are thirteen violation lines, so the body shows ten and says `and 3 more` (at most ten violations and then `and N more`).', 'c09-more-than-ten-paths',
        v05(*['`docs/decisions/s%02d.txt`' % i for i in range(1, 11)]) + ['- and 3 more'],
        (', '.join('`docs/decisions/s%02d.txt`' % i for i in range(1, 11)) + ' and 3 more', 'they were'))
hostile('h10-ten-paths-exactly', 'Exactly ten files: no `and N more`.', 'c10-ten-paths-exactly', v05(*['`docs/decisions/t%02d.txt`' % i for i in range(1, 11)]),
        (', '.join('`docs/decisions/t%02d.txt`' % i for i in range(1, 11)), 'they were'))
hostile('h11-eleven-paths', 'Eleven files: ten and `and 1 more`.', 'c11-eleven-paths', v05(*['`docs/decisions/u%02d.txt`' % i for i in range(1, 11)]) + ['- and 1 more'],
        (', '.join('`docs/decisions/u%02d.txt`' % i for i in range(1, 11)) + ' and 1 more', 'they were'))
hostile('h12-symbolic-link', 'A mode: a symbolic link in the records folder is V-04 and the revert takes it away like any other file; V-04 is a rule of the format.', 'd01-symlink', ['- [V-04] %s: `docs/decisions/link`' % TEXTS['V-04']],
        ('`docs/decisions/link`', 'it was'), texts={'V-04': TEXTS['V-04']})
hostile('h13-submodule', 'A submodule (a gitlink).', 'd02-submodule', ['- [V-04] %s: `docs/decisions/sub`' % TEXTS['V-04']], ('`docs/decisions/sub`', 'it was'), texts={'V-04': TEXTS['V-04']})
hostile('h14-executable-file', 'A mode: a stray file made executable has two violations on one path, T-01 and V-05, and the path is listed once in the sentence.', 'd03-executable-file',
        ['- [T-01] %s: `docs/decisions/notes.txt`' % TEXTS['T-01'], '- [V-05] %s: `docs/decisions/notes.txt`' % V05], ('`docs/decisions/notes.txt`', 'it was'), texts={'T-01': TEXTS['T-01'], 'V-05': V05})
first = plan_entry('e01-first-commit')
ten_left = ', '.join('`%s`' % p for p in first['leftAlone'])
body_case('h15-first-commit', 'A commit with no first parent: the words of the empty tree; the ten files that it leaves alone are named.', first, v05('`docs/decisions/notes.txt`'),
          'This pull request puts `docs/decisions/notes.txt` back as it was in the empty tree, which a commit with no first parent is judged against. It leaves %s alone.' % ten_left, NOACT, CLOSE)
entry_a01 = plan_entry('a01-edit-of-sealed-text-seal-not-changed')
body_case('h16-edit-of-a-sealed-record', 'A sealed record edited by a push (P-02 and P-06): the act accept, and the note.', entry_a01,
          ['- [P-02] %s (`line 17`): `docs/decisions/0002-second.md`' % TEXTS['P-02'], '- [P-06] %s (`seal does not match`): `docs/decisions/0002-second.md`' % TEXTS['P-06']],
          'This pull request puts `docs/decisions/0002-second.md` back as it was at %s, the first parent of commit %s.' % (entry_a01['parent'][:12], entry_a01['commit']),
          'The check accepts this pull request, and it carries the act accept `docs/decisions/0002-second.md`, which the owners must approve. As the check counts them for this pull request, with alice as its author: `approvals: 1 of 2 (alice/1001: author, bob/1002: none)`',
          MEANT, texts={'P-02': TEXTS['P-02'], 'P-06': TEXTS['P-06']}, approvals=APPROVALS)
entry_h04 = plan_entry('h04-eleven-acts-in-one-push')
acts_text = ', '.join('%s `%s`' % (a['kind'], a['path']) for a in entry_h04['built']['acts'][:10]) + ' and 1 more'
rest_text = ', '.join('`%s`' % p for p in entry_h04['restore'][:10]) + ' and 1 more'
body_case('h17-eleven-acts', 'Eleven acts and eleven paths: ten and `and 1 more` in the verdict and in the sentence, and ten violation lines and `and 1 more`.', entry_h04,
          ['- [A-03] %s (`%s`): `%s`' % (A03, v['detail'], v['paths'][0]) for v in entry_h04['violations'][:10]] + ['- and 1 more'],
          'This pull request puts %s back as they were at %s, the first parent of commit %s.' % (rest_text, entry_h04['parent'][:12], entry_h04['commit']),
          'The check accepts this pull request, and it carries the acts %s, which the owners must approve. As the check counts them for this pull request, with alice as its author: `approvals: 1 of 2 (alice/1001: author, bob/1002: none)`' % acts_text,
          CLOSE, approvals=APPROVALS)
# a detail with a closing keyword and markdown goes in a code span, with the two characters written
kw = {**stray(1), 'violations': [{'rule': 'A-03', 'kind': 'commit', 'file': None, 'detail': 'Fixes #1 and closes @someone `x`', 'paths': ['x.txt'], 'state': 'standing'}], 'restore': ['x.txt']}
body_case('h18-a-detail-with-a-closing-keyword', 'The detail is in a code span, with the backtick and the @ written as escapes: a closing keyword in it closes nothing, and the body names no issue outside a span.', kw,
          ['- [A-03] %s (`Fixes #1 and closes \\u{40}someone \\u{60}x\\u{60}`): `x.txt`' % A03], 'This pull request puts `x.txt` back as it was at %s, the first parent of commit %s.' % (C[2][:12], C[1]),
          NOACT, CLOSE)
ctl = {**stray(1), 'violations': [{'rule': 'A-03', 'kind': 'commit', 'file': None, 'detail': 'a\nb\tc\u202ed', 'paths': ['x.txt'], 'state': 'standing'}], 'restore': ['x.txt']}
body_case('h19-a-detail-with-control-characters', 'A line feed, a tab and an override in a detail are written as `printable` writes them: the line of the violation is one line.', ctl,
          ['- [A-03] %s (`a\\u{a}b\\u{9}c\\u{202e}d`): `x.txt`' % A03], 'This pull request puts `x.txt` back as it was at %s, the first parent of commit %s.' % (C[2][:12], C[1]), NOACT, CLOSE)
login = {'login': 'alice', 'line': 'approvals: 1 of 1 (alice/1001: author)'}
act1 = {**workflow, 'built': {**workflow['built'], 'acts': [{'kind': 'code', 'path': '.github/record-keeper/a b`c@d.mjs'}]}}
body_case('h20-an-act-with-a-hostile-path', 'The path of an act is in a code span with the two characters written as escapes.', act1,
          ['- [A-03] %s (`workflow .github/workflows/records-audit.yml: no pull request`): `.github/workflows/records-audit.yml`' % A03],
          'This pull request puts `.github/workflows/records-audit.yml` back as it was at %s, the first parent of commit %s.' % (workflow['parent'][:12], wf_commit),
          'The check accepts this pull request, and it carries the act code `.github/record-keeper/a b\\u{60}c\\u{40}d.mjs`, which the owners must approve. As the check counts them for this pull request, with alice as its author: `approvals: 1 of 1 (alice/1001: author)`',
          CLOSE, approvals=login)
bad_line = {'login': 'alice', 'line': 'approvals: 1 of 1 (a`b@c: author)'}
body_case('h21-the-approvals-line-is-text-too', 'The approvals line is printed in a code span with the two characters written as escapes: it holds names.', act1,
          ['- [A-03] %s (`workflow .github/workflows/records-audit.yml: no pull request`): `.github/workflows/records-audit.yml`' % A03],
          'This pull request puts `.github/workflows/records-audit.yml` back as it was at %s, the first parent of commit %s.' % (workflow['parent'][:12], wf_commit),
          'The check accepts this pull request, and it carries the act code `.github/record-keeper/a b\\u{60}c\\u{40}d.mjs`, which the owners must approve. As the check counts them for this pull request, with alice as its author: `approvals: 1 of 1 (a\\u{60}b\\u{40}c: author)`',
          CLOSE, approvals=bad_line)

# the limit: a body is at most 60,000 characters; over it, violation lines are dropped from the end and the body says `and N more`
def limit_entry(count, detail_size, extra=0):
    """`count` violations of the rule A-03 whose details are `detail_size` characters, and `extra` more characters in the detail of the first."""
    vs = [{'rule': 'A-03', 'kind': 'commit', 'file': None, 'detail': ('%02d' % i) + 'x' * (detail_size - 2) + ('y' * extra if i == 0 else ''), 'paths': ['f%02d.txt' % i], 'state': 'standing'} for i in range(count)]
    return {**stray(1), 'violations': vs, 'restore': ['f00.txt'], 'leftAlone': []}


def full_length(entry): return len(ref.render_body(entry, {'A-03': A03}, None, limit=10**9))


def tuned(count, target):
    """An entry whose body, with every line that is shown (at most ten and the line `and N more`), has exactly `target` characters."""
    lo, hi = 3, 40000
    while lo < hi:
        mid = (lo + hi) // 2
        if full_length(limit_entry(count, mid)) <= target: lo = mid + 1
        else: hi = mid
    size = lo - 1
    entry = limit_entry(count, size, target - full_length(limit_entry(count, size)))
    assert full_length(entry) == target, (count, target, full_length(entry))
    return entry


def limit_body(id, note, entry, shown, more):
    """The body that a person wrote by hand: `shown` violation lines, then `and <more> more` when more is above 0, in the frame of the page."""
    vlines = ['- [A-03] %s (`%s`): `%s`' % (A03, v['detail'], v['paths'][0]) for v in entry['violations'][:shown]] + (['- and %d more' % more] if more else [])
    puts = 'This pull request puts `f00.txt` back as it was at %s, the first parent of commit %s.' % (entry['parent'][:12], entry['commit'])
    body_case(id, note, entry, vlines, puts, NOACT, CLOSE)


limit_body('l01-exactly-60000', 'A body of exactly 60,000 characters is not cut (at most 60,000).', tuned(10, 60000), 10, 0)
limit_body('l02-60001', 'A body of 60,001 characters is cut: the last violation line is dropped and the body says `and 1 more`.', tuned(10, 60001), 9, 1)
limit_body('l04-twelve-exactly-60000', 'Twelve violations: ten shown and `and 2 more` (at most ten violations); the body with these lines is exactly 60,000 characters and stays.', tuned(12, 60000), 10, 2)
big = limit_entry(10, 9500)
assert 60000 < full_length(big)
limit_body('l05-several-lines-dropped', 'Over the limit by more than one line: violation lines are dropped from the end, one at a time, until the body fits (here six of ten lines of 9,500 characters fit); `and N more` counts every violation that is not shown.', big, 6, 4)
huge = limit_entry(2, 3000)
huge['violations'][0]['detail'] = 'z' * 70000
body_case('l06-a-line-is-dropped-whole', 'The body is cut by dropping violation lines from the end and never inside a code span: a first line that is too long by itself is dropped whole, the line before it too, and the body says `and 2 more`.',
          huge, ['- and 2 more'],
          'This pull request puts `f00.txt` back as it was at %s, the first parent of commit %s.' % (huge['parent'][:12], huge['commit']), NOACT, CLOSE)

many = {**limit_entry(1, 3000), 'restore': ['t%02d.txt' % n for n in range(1, 11)]}
many['violations'][0]['detail'] = 'z' * 70000
body_case('l07-the-only-line-is-dropped-and-ten-paths-stay', 'Every violation line is dropped (the one line is too long by itself) and the body says `and 1 more`; the sentence still names the ten files that it puts back, with no `and N more`: only the violation lines are dropped.',
          many, ['- and 1 more'],
          'This pull request puts %s back as they were at %s, the first parent of commit %s.' % (', '.join('`t%02d.txt`' % n for n in range(1, 11)), many['parent'][:12], many['commit']), NOACT, CLOSE)

# ================================================================================================================================ runs: the table of step 5
def L(n, text): return '%s: %s' % (short(C[n]), text)


WOULD = lambda n: L(n, 'would push record-keeper/revert-%s (%s) and open a pull request' % (short(C[n]), short(B[n])))
PUSHED = lambda n, num, b=B: L(n, 'pushed record-keeper/revert-%s (%s) and opened pull request #%d' % (short(C[n]), short(b[n]), num))
NOTOPEN = lambda n: L(n, 'not opened: 3 revert pull requests are open (the limit)')
five = [stray(n) for n in range(1, 6)]
dry_looked = {C[n]: held() for n in range(1, 6)}

# the page: the same run as a dry run
run_case('s01-report', 'The setting `report` (also what a repository gets that does not name the key): two lines, no plan, nothing asked of GitHub but the default branch.',
         world(five, setting='report', command='open'), ['revert: report (the settings of the default branch at ead0bc620bed)', 'revert: report: nothing to do'], 0, None,
         replay=True, labels=label_five())
run_case('s02-report-plan-output', 'In the first step the setting `report` writes `write=no`.', world(five, setting='report', command='plan'),
         ['revert: report (the settings of the default branch at ead0bc620bed)', 'revert: report: nothing to do'], 0, 'write=no')
run_case('s03-dry-run', 'The same run as a dry run: the three that would be opened, and the two over the limit. Nothing is written.', world(five, dry_looked, dry=True),
         HEAD(C[1], 5) + [WOULD(1), WOULD(2), WOULD(3), NOTOPEN(4), NOTOPEN(5), 'dry run: nothing was written'], 0, None, rows_of((1, 7), (2, 7), (3, 7), (4, 6), (5, 6)),
         replay=True, labels=label_five())
run_case('s04-plan-command', 'The first step (`plan`) prints what it would do and writes `write=yes` when at least one pull request is to be opened and the run is not a dry run.',
         world(five, dry_looked, command='plan'), HEAD(C[1], 5) + [WOULD(1), WOULD(2), WOULD(3), NOTOPEN(4), NOTOPEN(5), 'dry run: nothing was written'], 0, 'write=yes', rows_of((1, 7), (2, 7), (3, 7), (4, 6), (5, 6)))
run_case('s05-plan-command-dry-run', 'With --dry-run the first step writes `write=no`.', world(five, dry_looked, command='plan', dry=True),
         HEAD(C[1], 5) + [WOULD(1), WOULD(2), WOULD(3), NOTOPEN(4), NOTOPEN(5), 'dry run: nothing was written'], 0, 'write=no', rows_of((1, 7), (2, 7), (3, 7), (4, 6), (5, 6)))
run_case('s06-plan-command-nothing-to-open', 'With nothing to open the first step writes `write=no`: step 4 is skipped.',
         world(five[:2], {C[1]: held(None, pr(41, C[1], state='merged')), C[2]: held(None, pr(42, C[2], state='closed'))}, command='plan'),
         HEAD(C[1], 2) + [L(1, 'pull request #41 was merged and the violation stands again: not opened again'), L(2, 'pull request #42 was closed without a merge: not opened again'), 'dry run: nothing was written'],
         0, 'write=no', rows_of((1, 2), (2, 3)))

# real: the newest three, and the older two wait for a place
real_steps = ['push 1', 'post 1', 'push 2', 'post 2', 'push 3', 'post 3']
real_script = [{'create': {'answers': [{'status': 201, 'number': 41}]}}, {'create': {'answers': [{'status': 201, 'number': 42}]}}, {'create': {'answers': [{'status': 201, 'number': 43}]}}]
run_case('s07-first-run', 'For real: the newest three, and the older two wait for a place.', world(five, dry_looked, script=real_script),
         HEAD(C[1], 5) + [PUSHED(1, 41), PUSHED(2, 42), PUSHED(3, 43), NOTOPEN(4), NOTOPEN(5), 'done: 3 opened'], 0, None, rows_of((1, 7), (2, 7), (3, 7), (4, 6), (5, 6)), real_steps,
         replay=True, labels=label_five())
# the next day: nothing changed, the run writes nothing; #43 by a stranger
day = {C[1]: held(B[1], pr(41, C[1], head=B[1])), C[2]: held(B[2], pr(42, C[2], head=B[2])), C[3]: held(B[3], pr(43, C[3], user=4242, head=B[3])),
       C[4]: held(), C[5]: held()}
open3 = [pr(41, C[1], head=B[1], state='open'), pr(42, C[2], head=B[2]), pr(43, C[3], user=4242, head=B[3])]
run_case('s08-next-day-stranger', 'The next day, nothing changed (the run is idempotent: it writes nothing). The same run when #43 was opened by an account outside `owners`: it is counted, left alone, and said in the line.',
         world(five, day, open3), HEAD(C[1], 5, K=3) + [L(1, 'pull request #41 is open already'), L(2, 'pull request #42 is open already'),
                                                      L(3, 'pull request #43 is open already (by account 4242, who is not an owner)'), NOTOPEN(4), NOTOPEN(5), 'done: 0 opened'],
         0, None, rows_of((1, 1), (2, 1), (3, 1), (4, 6), (5, 6)), [], replay=True, labels=label_five())
run_case('s09-next-day-plan-writes-nothing', 'The first step of the same day: nothing is to be opened, so `write=no`.', world(five, day, open3, command='plan'),
         HEAD(C[1], 5, K=3) + [L(1, 'pull request #41 is open already'), L(2, 'pull request #42 is open already'),
                               L(3, 'pull request #43 is open already (by account 4242, who is not an owner)'), NOTOPEN(4), NOTOPEN(5), 'dry run: nothing was written'], 0, 'write=no',
         rows_of((1, 1), (2, 1), (3, 1), (4, 6), (5, 6)))
# a person closed #42 without a merge: the place it freed goes to the next older commit
freed = {C[1]: held(B[1], pr(41, C[1], head=B[1])), C[2]: held(B[2], pr(42, C[2], state='closed', head=B[2])), C[3]: held(B[3], pr(43, C[3], head=B[3])), C[4]: held(), C[5]: held()}
run_case('s10-closed-frees-a-place', 'A person closed #42 without a merge. The next run never opens it again, and the place it freed goes to the next older commit (so closing pull requests walks the writer down the list, three at a time).',
         world(five, freed, [pr(41, C[1], head=B[1]), pr(43, C[3], head=B[3])], script=[{'create': {'answers': [{'status': 201, 'number': 44}]}}]),
         HEAD(C[1], 5, K=2) + [L(1, 'pull request #41 is open already'), L(2, 'pull request #42 was closed without a merge: not opened again'), L(3, 'pull request #43 is open already'),
                               PUSHED(4, 44), NOTOPEN(5), 'done: 1 opened'], 0, None, rows_of((1, 1), (2, 3), (3, 1), (4, 7), (5, 6)), ['push 4', 'post 4'], replay=True, labels=label_five())
merged = {C[1]: held(B[1], pr(41, C[1], head=B[1])), C[2]: held(B[2], pr(42, C[2], state='closed', head=B[2])), C[3]: held(B[3], pr(43, C[3], state='merged', head=B[3])),
          C[4]: held(B[4], pr(44, C[4], head=B[4])), C[5]: held()}
run_case('s11-merged-frees-a-place', 'Then #43 is merged, and its violation stands again (an approved change made it again): it is not opened a second time, and the place that the merge freed goes to the next older commit.',
         world(five, merged, [pr(41, C[1], head=B[1]), pr(44, C[4], head=B[4])], script=[{'create': {'answers': [{'status': 201, 'number': 45}]}}]),
         HEAD(C[1], 5, K=2) + [L(1, 'pull request #41 is open already'), L(2, 'pull request #42 was closed without a merge: not opened again'),
                               L(3, 'pull request #43 was merged and the violation stands again: not opened again'), L(4, 'pull request #44 is open already'), PUSHED(5, 45), 'done: 1 opened'],
         0, None, rows_of((1, 1), (2, 3), (3, 2), (4, 1), (5, 7)), ['push 5', 'post 5'], replay=True, labels=label_five())
other = {**merged, C[5]: held('8717a27f505a' + fid('8717a27f505a')[12:])}
run_case('s12-branch-with-other-content', 'A branch of the pattern that a person made, with other content and no pull request: the run does not touch it (nothing is pushed, the branch is left at its id).',
         world(five, other, [pr(41, C[1], head=B[1]), pr(44, C[4], head=B[4])]),
         HEAD(C[1], 5, K=2) + [L(1, 'pull request #41 is open already'), L(2, 'pull request #42 was closed without a merge: not opened again'),
                               L(3, 'pull request #43 was merged and the violation stands again: not opened again'), L(4, 'pull request #44 is open already'),
                               L(5, 'branch record-keeper/revert-%s exists at 8717a27f505a and has no pull request of this commit; the planned commit is %s: left as it is' % (short(C[5]), short(B[5]))),
                               'done: 0 opened'], 0, None, rows_of((1, 1), (2, 3), (3, 2), (4, 1), (5, 5)), [], replay=True, labels=label_five())

# the branch that a person makes between the look and the push (the page's worked output: the tip is e512b9b4f7aa)
five2 = [stray(n, built=B2[n]) for n in range(1, 6)]
appear_looked = {C[1]: held(B2[1], pr(40, C[1], state='merged', head=B2[1])), C[2]: held(B2[2], pr(41, C[2], state='closed', head=B2[2])), C[3]: held(), C[4]: held(), C[5]: held()}
appear_script = [{'push': {'refused': '! [rejected] stale info', 'after': TIP}}, {'create': {'answers': [{'status': 201, 'number': 51}]}}, {'create': {'answers': [{'status': 201, 'number': 52}]}}]
APPEARED = lambda n: L(n, 'branch record-keeper/revert-%s appeared: left as it is' % short(C[n]))
run_case('s13-branch-appears-before-the-push', 'A person makes the branch of the pattern, at the tip, between the look and the push: the guarded push is refused, the program looks once more, names the branch and goes on with the next commit. The branch is not replaced.',
         world(five2, appear_looked, tip=TIP, script=appear_script),
         HEAD(TIP, 5) + [L(1, 'pull request #40 was merged and the violation stands again: not opened again'), L(2, 'pull request #41 was closed without a merge: not opened again'),
                         APPEARED(3), PUSHED(4, 51, B2), PUSHED(5, 52, B2), 'done: 2 opened'], 0, None, rows_of((1, 2), (2, 3), (3, 7), (4, 7), (5, 7)),
         ['push 3', 'push 4', 'post 4', 'push 5', 'post 5'], replay=True, labels=label_five({TIP: 'tip'}, B2))
run_case('s14-branch-appears-before-the-second-look', 'For row 7 the program looks at the exact branch again before the push, and goes on to the next commit when it is there now: no push is made for it.',
         world(five2, appear_looked, tip=TIP, script=[{'second': TIP}, {'create': {'answers': [{'status': 201, 'number': 51}]}}, {'create': {'answers': [{'status': 201, 'number': 52}]}}]),
         HEAD(TIP, 5) + [L(1, 'pull request #40 was merged and the violation stands again: not opened again'), L(2, 'pull request #41 was closed without a merge: not opened again'),
                         APPEARED(3), PUSHED(4, 51, B2), PUSHED(5, 52, B2), 'done: 2 opened'], 0, None, rows_of((1, 2), (2, 3), (3, 7), (4, 7), (5, 7)),
         ['push 4', 'post 4', 'push 5', 'post 5'], replay=True, labels=label_five({TIP: 'tip'}, B2))
# a push that the remote refuses, and the branch is not there afterwards
REFUSED_TEXT = 'remote: the lab remote declines this push ! [remote rejected] fe58c4cfd614860ff9011de501171677cfd7905e -> record-keeper/revert-5e50ffc03014 (pre-receive hook declined) error: failed to push some refs'
run_case('s15-push-refused', 'A push that the remote refuses, and the branch is not there afterwards: the run stops at that commit, with exit 1, and writes nothing more. The text after `the push was refused:` is the first 200 characters of git\'s answer, on one line.',
         world(five2, appear_looked, tip=TIP, script=[{'push': {'refused': REFUSED_TEXT, 'after': None}}]),
         HEAD(TIP, 5) + [L(1, 'pull request #40 was merged and the violation stands again: not opened again'), L(2, 'pull request #41 was closed without a merge: not opened again'),
                         L(3, 'the push was refused: ' + REFUSED_TEXT), L(4, 'not written: the run stopped'), L(5, 'not written: the run stopped'),
                         'the run stopped at the first write that was refused: nothing more was written (0 opened)'], 1, None, rows_of((1, 2), (2, 3), (3, 7), (4, 7), (5, 7)), ['push 3'],
         replay=True, labels=label_five({TIP: 'tip'}, B2))
# a run that stopped after the push: the next run makes the pull request only
run_case('s16-branch-at-the-planned-commit', 'A run that stopped after the push (the branch is at the planned commit and there is no pull request): the next run makes the pull request only.',
         world(five[4:], {C[5]: held(B[5])}, tip=TIP, script=[{'create': {'answers': [{'status': 201, 'number': 46}]}}]),
         HEAD(TIP, 1) + [L(5, 'branch record-keeper/revert-%s is at the planned commit and has no pull request: opened pull request #46' % short(C[5])), 'done: 1 opened'], 0, None,
         rows_of((5, 4)), ['post 5'])
# the commit about to be pushed is not the commit that the plan judged
run_case('s17-read-back-differs', 'The commit about to be pushed is not the commit that the plan judged: nothing is pushed for it, and the run stops (the page\'s worked output, with the six reasons and 4 paths).',
         world(five, dry_looked, script=[{'readback': [0, 1, 2, 3, 'field', ('paths', 4)]}]),
         HEAD(C[1], 5) + [L(1, 'refused to push: %s; %s; %s; %s; %s; %s' % (R0, R1, R2, R3, R5, R4 % 4)), L(2, 'not written: the run stopped'), L(3, 'not written: the run stopped'), NOTOPEN(4), NOTOPEN(5),
                          'the run stopped at the first commit that was refused: nothing more was written (0 opened)'], 1, None, rows_of((1, 7), (2, 7), (3, 7), (4, 6), (5, 6)), [], labels=label_five())
run_case('y23-the-commit-cannot-be-read', 'A commit that cannot be read back at all is refused with the one reason `the commit cannot be read`, and the run stops as it does for a difference.',
         world([stray(1), stray(2)], {C[1]: held(), C[2]: held()}, script=[{'readback': ['unreadable']}]),
         HEAD(C[1], 2) + [L(1, 'refused to push: the commit cannot be read'), L(2, 'not written: the run stopped'), 'the run stopped at the first commit that was refused: nothing more was written (0 opened)'], 1, None, rows_of((1, 7), (2, 7)), [])
# the default branch moves while the run goes
run_case('s18-tip-moves', 'The default branch moves while the run goes (another merge): what was written stays, the rest waits; exit 0.',
         world(five, dry_looked, script=[{'create': {'answers': [{'status': 201, 'number': 47}]}}, {'tip': fid('aaaaaaaaaaaa', 'moved')}]),
         HEAD(C[1], 5) + [PUSHED(1, 47), L(2, 'not written: the default branch moved'), L(3, 'not written: the default branch moved'), NOTOPEN(4), NOTOPEN(5),
                          'the default branch moved while the run was going: nothing more was written (1 opened); the next run plans again'], 0, None,
         rows_of((1, 7), (2, 7), (3, 7), (4, 6), (5, 6)), ['push 1', 'post 1'], replay=True, labels=label_five())
run_case('s19-tip-moved-before-the-first-write', 'The tip is asked for before every write, the first included.', world(five, dry_looked, script=[{'tip': fid('aaaaaaaaaaaa', 'moved')}]),
         HEAD(C[1], 5) + [L(1, 'not written: the default branch moved'), L(2, 'not written: the default branch moved'), L(3, 'not written: the default branch moved'), NOTOPEN(4), NOTOPEN(5),
                          'the default branch moved while the run was going: nothing more was written (0 opened); the next run plans again'], 0, None, rows_of((1, 7), (2, 7), (3, 7), (4, 6), (5, 6)), [],
         replay=True, labels=label_five())
# the stale pull requests: three are open and every one is left alone (the page's worked output)
D752, D23D = fid('d752a49bea68', 'a'), fid('d23ddd4783cf', 'b')
stale_entries = [stray(1, status='undone'), stray(2, status='not-possible'), stray(3, built=B2[3]), stray(4, built=B2[4]), stray(5, built=B2[5])]
stale3 = world(stale_entries, {C[3]: held(D752, pr(49, C[3], head=D752)), C[4]: held(D23D, pr(50, C[4], head=D23D)), C[5]: held()},
               [pr(48, C[2], head=B[2]), pr(49, C[3], head=D752), pr(50, C[4], head=D23D)])
LATER = 'later commits changed `docs/decisions/stray-2.txt`'
run_case('s20-stale-pull-requests-fill-the-limit', 'Another merge makes every other open revert pull request stale. Three are open; the next run leaves all three alone, and the three count against the limit, so no older commit gets a pull request. A pull request of a commit that the plan now calls `later-change` is named.',
         stale3, HEAD(C[1], 3, (1, 1, 0), K=3) + [L(3, 'pull request #49 is open already; its branch is at d752a49bea68, not at the planned commit %s: left alone' % short(B2[3])),
                                                  L(4, 'pull request #50 is open already; its branch is at d23ddd4783cf, not at the planned commit %s: left alone' % short(B2[4])),
                                                  NOTOPEN(5), 'pull request #48 is open for %s, for which the plan says: %s: left alone' % (short(C[2]), LATER),
                                                  'done: 0 opened'], 0, None, rows_of((3, 1), (4, 1), (5, 6)), [])

# ================================================================================================================================ runs: the rows, each alone and in combination
def single_row(id, note, looked, open_prs, row, line, K=0, cap=3, entries=None, **more):
    entries = entries or [stray(1)]
    run_case(id, note, world(entries, {C[1]: looked}, open_prs, cap=cap, **more), HEAD(C[1], len(entries), K=K) + [line, 'done: 0 opened'], 0, None, rows_of((1, row)), [])


own41 = pr(41, C[1], head=B[1])
single_row('t01-row-1-open', 'Row 1: a revert pull request of this commit is open: nothing, whoever opened it.', held(B[1], own41), [own41], 1, L(1, 'pull request #41 is open already'), K=1)
run_case('t02-row-1-open-by-a-stranger', 'Row 1: when the account is not an owner, the line says so (the suffix ` (by account <id>, who is not an owner)`).',
         world([stray(1)], {C[1]: held(B[1], pr(41, C[1], user=4242, head=B[1]))}, [pr(41, C[1], user=4242, head=B[1])]),
         HEAD(C[1], 1, K=1) + [L(1, 'pull request #41 is open already (by account 4242, who is not an owner)'), 'done: 0 opened'], 0, None, rows_of((1, 1)), [])
run_case('t03-row-1-open-stale', 'Row 1: when its branch is not at the commit that the plan builds now (the tip has moved since, or a person changed the branch), the line says so, and the pull request is not repaired.',
         world([stray(1)], {C[1]: held(fid('d752a49bea68', 'a'), pr(41, C[1], head=fid('d752a49bea68', 'a')))}, [pr(41, C[1], head=fid('d752a49bea68', 'a'))]),
         HEAD(C[1], 1, K=1) + [L(1, 'pull request #41 is open already; its branch is at d752a49bea68, not at the planned commit %s: left alone' % short(B[1])), 'done: 0 opened'], 0, None, rows_of((1, 1)), [])
run_case('t04-row-1-stale-and-stranger', 'Row 1, both: the line of the row, and the suffix at its end.',
         world([stray(1)], {C[1]: held(fid('d752a49bea68', 'a'), pr(41, C[1], user=4242, head=fid('d752a49bea68', 'a')))}, [pr(41, C[1], user=4242, head=fid('d752a49bea68', 'a'))]),
         HEAD(C[1], 1, K=1) + [L(1, 'pull request #41 is open already; its branch is at d752a49bea68, not at the planned commit %s: left alone (by account 4242, who is not an owner)' % short(B[1])),
                               'done: 0 opened'], 0, None, rows_of((1, 1)), [])
single_row('t05-row-2-merged', 'Row 2: one was merged: nothing, a second pull request for the same commit is never opened.', held(B[1], pr(41, C[1], state='merged', head=B[1])), [], 2,
           L(1, 'pull request #41 was merged and the violation stands again: not opened again'))
single_row('t06-row-3-closed', 'Row 3: one was closed without a merge: nothing, for good.', held(B[1], pr(41, C[1], state='closed', head=B[1])), [], 3,
           L(1, 'pull request #41 was closed without a merge: not opened again'))
single_row('t07-row-2-before-row-3', 'The first row that applies: a merged and a closed pull request of the commit is row 2.', held(B[1], pr(41, C[1], state='closed', head=B[1]), pr(42, C[1], state='merged', head=B[1])), [], 2,
           L(1, 'pull request #42 was merged and the violation stands again: not opened again'))
single_row('t08-row-1-before-row-2', 'The first row that applies: an open and a merged pull request of the commit is row 1.', held(B[1], pr(41, C[1], state='merged', head=B[1]), pr(42, C[1], head=B[1])), [pr(42, C[1], head=B[1])], 1,
           L(1, 'pull request #42 is open already'), K=1)
single_row('t09-row-1-before-row-3', 'The first row that applies: an open and a closed pull request of the commit is row 1.', held(B[1], pr(41, C[1], state='closed', head=B[1]), pr(42, C[1], head=B[1])), [pr(42, C[1], head=B[1])], 1,
           L(1, 'pull request #42 is open already'), K=1)
run_case('t10-row-4-branch-at-the-planned-commit', 'Row 4: none, and the branch exists at exactly the planned commit: the pull request only.', world([stray(1)], {C[1]: held(B[1])}, script=[{'create': {'answers': [{'status': 201, 'number': 7}]}}]),
         HEAD(C[1], 1) + [L(1, 'branch record-keeper/revert-%s is at the planned commit and has no pull request: opened pull request #7' % short(C[1])), 'done: 1 opened'], 0, None, rows_of((1, 4)), ['post 1'],
         replay=True, labels=label_five())
run_case('t11-row-4-dry-run', 'Row 4 in a dry run: the line says that the pull request would be made, and nothing is written.', world([stray(1)], {C[1]: held(B[1])}, dry=True),
         HEAD(C[1], 1) + [L(1, 'branch record-keeper/revert-%s is at the planned commit and has no pull request: would open a pull request' % short(C[1])), 'dry run: nothing was written'], 0, None, rows_of((1, 4)), [])
run_case('t12-row-5-branch-at-another-id', 'Row 5: none, and the branch exists at any other id: nothing, and it is named. The program never replaces or moves a branch.', world([stray(1)], {C[1]: held(fid('8717a27f505a'))}),
         HEAD(C[1], 1) + [L(1, 'branch record-keeper/revert-%s exists at 8717a27f505a and has no pull request of this commit; the planned commit is %s: left as it is' % (short(C[1]), short(B[1]))), 'done: 0 opened'],
         0, None, rows_of((1, 5)), [])
run_case('t13-row-5-with-the-pull-request-of-a-fork', 'A pull request of a fork with the same branch and marker is not a revert pull request of ours: it is not counted and not looked at as the program\'s own, so for a branch at another id the row is 5.',
         world([stray(1)], {C[1]: held(fid('8717a27f505a'), pr(41, C[1], repo='someone/name', head=fid('8717a27f505a')))}, [pr(41, C[1], repo='someone/name', head=fid('8717a27f505a'))]),
         HEAD(C[1], 1) + [L(1, 'branch record-keeper/revert-%s exists at 8717a27f505a and has no pull request of this commit; the planned commit is %s: left as it is' % (short(C[1]), short(B[1]))), 'done: 0 opened'],
         0, None, rows_of((1, 5)), [])
run_case('t14-row-7-with-the-pull-request-of-a-fork', 'A fork\'s pull request with the same branch and marker is not counted: with the branch absent the row is 7.', world([stray(1)], {C[1]: held(None, pr(41, C[1], repo='someone/name'))},
                                                                                                                          [pr(41, C[1], repo='someone/name')], script=[{'create': {'answers': [{'status': 201, 'number': 42}]}}]),
         HEAD(C[1], 1) + [PUSHED(1, 42), 'done: 1 opened'], 0, None, rows_of((1, 7)), ['push 1', 'post 1'])
run_case('t15-row-7', 'Row 7: none: the branch and the pull request.', world([stray(1)], {C[1]: held()}, script=[{'create': {'answers': [{'status': 201, 'number': 42}]}}]),
         HEAD(C[1], 1) + [PUSHED(1, 42), 'done: 1 opened'], 0, None, rows_of((1, 7)), ['push 1', 'post 1'], replay=True, labels=label_five())

# the limit of three
NOENTRY = lambda number, commit, user: 'pull request #%d is open for %s, for which the plan says: there is no entry for the commit: left alone (by account %d, who is not an owner)' % (number, short(commit), user)
others3 = [pr(70 + i, fid('%012x' % (0xabc000000000 + i), 'o'), user=9000 + i) for i in range(3)]
named3 = [NOENTRY(70 + i, fid('%012x' % (0xabc000000000 + i), 'o'), 9000 + i) for i in range(3)]
run_case('t16-limit-other-authors-count', 'The limit is 3 minus the revert pull requests that are open, whoever opened them: three of other authors fill it. Their commits are not candidates, and are named.',
         world([stray(1)], {C[1]: held()}, others3),
         HEAD(C[1], 1, K=3) + [NOTOPEN(1)] + named3 + ['done: 0 opened'], 0, None, rows_of((1, 6)), [])
run_case('t17-limit-counts-stale-ones', 'A stale pull request counts against the limit like any other (row 1, stale, and open).',
         world([stray(1), stray(2), stray(3), stray(4)], {C[1]: held(fid('d752a49bea68', 'a'), pr(41, C[1], head=fid('d752a49bea68', 'a'))), C[2]: held(B[2], pr(42, C[2], head=B[2])),
                                                           C[3]: held(B[3], pr(43, C[3], head=B[3])), C[4]: held()},
               [pr(41, C[1], head=fid('d752a49bea68', 'a')), pr(42, C[2], head=B[2]), pr(43, C[3], head=B[3])]),
         HEAD(C[1], 4, K=3) + [L(1, 'pull request #41 is open already; its branch is at d752a49bea68, not at the planned commit %s: left alone' % short(B[1])), L(2, 'pull request #42 is open already'),
                               L(3, 'pull request #43 is open already'), NOTOPEN(4), 'done: 0 opened'], 0, None, rows_of((1, 1), (2, 1), (3, 1), (4, 6)), [])
run_case('t18-one-place-left-newest-first', 'Two open leave one place: the newest candidate gets it (plan order, newest first), the older waits.',
         world([stray(1), stray(2)], {C[1]: held(), C[2]: held()}, [pr(70, fid('abc000000001', 'o'), user=9001), pr(71, fid('abc000000002', 'o'), user=9002)], script=[{'create': {'answers': [{'status': 201, 'number': 80}]}}]),
         HEAD(C[1], 2, K=2) + [PUSHED(1, 80), NOTOPEN(2), NOENTRY(70, fid('abc000000001', 'o'), 9001), NOENTRY(71, fid('abc000000002', 'o'), 9002), 'done: 1 opened'], 0, None, rows_of((1, 7), (2, 6)), ['push 1', 'post 1'])
run_case('t19-four-are-open', 'The limit is 3 minus the number that is open, and no less than 0: with four open nothing is opened and no line says a negative number.',
         world([stray(1)], {C[1]: held()}, others3 + [pr(74, fid('abc000000009', 'o'), user=9009)]),
         HEAD(C[1], 1, K=4) + [NOTOPEN(1)] + named3 + [NOENTRY(74, fid('abc000000009', 'o'), 9009), 'done: 0 opened'], 0, None, rows_of((1, 6)), [])
run_case('t20-another-limit', 'The limit is the program\'s number (3); with a limit of 1 the second candidate waits.', world([stray(1), stray(2)], {C[1]: held(), C[2]: held()}, cap=1, script=[{'create': {'answers': [{'status': 201, 'number': 5}]}}]),
         ['revert: pull-request (the settings of the default branch at ead0bc620bed)', 'plan: 2 offered, 0 not possible, 0 undone, 0 excused', 'open revert pull requests: 0 (the limit is 1)', PUSHED(1, 5),
          L(2, 'not opened: 1 revert pull requests are open (the limit)'), 'done: 1 opened'], 0, None, rows_of((1, 7), (2, 6)), ['push 1', 'post 1'])
run_case('t21-a-closed-pull-request-does-not-take-a-place', 'The cap counts the pull requests that are open: a merged or a closed one takes none.',
         world([stray(1), stray(2), stray(3), stray(4)], {C[1]: held(B[1], pr(41, C[1], state='merged', head=B[1])), C[2]: held(B[2], pr(42, C[2], state='closed', head=B[2])), C[3]: held(), C[4]: held()},
               script=[{'create': {'answers': [{'status': 201, 'number': 50}]}}, {'create': {'answers': [{'status': 201, 'number': 51}]}}]),
         HEAD(C[1], 4) + [L(1, 'pull request #41 was merged and the violation stands again: not opened again'), L(2, 'pull request #42 was closed without a merge: not opened again'), PUSHED(3, 50), PUSHED(4, 51), 'done: 2 opened'],
         0, None, rows_of((1, 2), (2, 3), (3, 7), (4, 7)), ['push 3', 'post 3', 'push 4', 'post 4'])
run_case('t22-a-pull-request-that-is-no-revert-takes-no-place', 'A pull request that is not a revert pull request (a forged title, a marker that is not the first line, another base, a fork) is not counted.',
         world([stray(1)], {C[1]: held()}, [{**pr(70, C[1], ref='fix/x', body='revert'), 'title': 'revert: ' + short(C[1])}, pr(71, C[1], body='hi\n' + ref.marker_of(C[1])), pr(72, C[1], base='dev'), pr(73, C[1], repo='x/y')],
               script=[{'create': {'answers': [{'status': 201, 'number': 74}]}}]),
         HEAD(C[1], 1, K=0) + [PUSHED(1, 74), 'done: 1 opened'], 0, None, rows_of((1, 7)), ['push 1', 'post 1'])
run_case('t23-branch-at-the-planned-commit-takes-a-place', 'Row 4 counts against the limit: with a branch at the planned commit and two other candidates, the pull request only, and then two more pushes use the other two places... no: four open would pass the limit.',
         world([stray(1), stray(2), stray(3), stray(4)], {C[1]: held(B[1]), C[2]: held(), C[3]: held(), C[4]: held()}, script=[{'create': {'answers': [{'status': 201, 'number': 60}]}}, {'create': {'answers': [{'status': 201, 'number': 61}]}},
                                                                                                                          {'create': {'answers': [{'status': 201, 'number': 62}]}}]),
         HEAD(C[1], 4) + [L(1, 'branch record-keeper/revert-%s is at the planned commit and has no pull request: opened pull request #60' % short(C[1])), PUSHED(2, 61), PUSHED(3, 62), NOTOPEN(4), 'done: 3 opened'],
         0, None, rows_of((1, 4), (2, 7), (3, 7), (4, 6)), ['post 1', 'push 2', 'post 2', 'push 3', 'post 3'])
cases['runs'][-1]['note'] = 'Row 4 counts against the limit: the pull request only for the branch at the planned commit, then two more places for the two next, and the fourth waits.'

# the other statuses of the plan are no candidates
nonoffered = [stray(1), stray(2, status='not-possible'), stray(3, status='undone'), stray(4, status='excused'), stray(5)]
run_case('t24-only-offered-are-candidates', 'The candidates are the entries with the status `offered`, in plan order: no other status gets a pull request, and the plan line counts them all.',
         world(nonoffered, {C[1]: held(), C[5]: held()}, script=[{'create': {'answers': [{'status': 201, 'number': 1}]}}, {'create': {'answers': [{'status': 201, 'number': 2}]}}]),
         HEAD(C[1], 2, (1, 1, 1)) + [PUSHED(1, 1), PUSHED(5, 2), 'done: 2 opened'], 0, None, rows_of((1, 7), (5, 7)), ['push 1', 'post 1', 'push 5', 'post 5'])
run_case('t25-no-candidate', 'Nothing offered: the three lines of the plan and the end.', world([stray(2, status='not-possible')], {}), HEAD(C[1], 0, (1, 0, 0)) + ['done: 0 opened'], 0, None, [], [])
cases['runs'][-1]['world']['tip'] = C[1]
run_case('t26-no-entries', 'A plan with no entry.', world([], {}), HEAD(C[1], 0) + ['done: 0 opened'], 0, None, [], [])
run_case('t27-open-pull-request-of-a-commit-that-is-no-candidate', 'An open revert pull request of a commit that is not a candidate (the plan says `later-change`): left alone and named; it counts.',
         world([stray(1), stray(2, status='not-possible')], {C[1]: held()}, [pr(48, C[2], head=B[2])], script=[{'create': {'answers': [{'status': 201, 'number': 9}]}}]),
         HEAD(C[1], 1, (1, 0, 0), K=1) + [PUSHED(1, 9), 'pull request #48 is open for %s, for which the plan says: %s: left alone' % (short(C[2]), LATER), 'done: 1 opened'], 0, None, rows_of((1, 7)), ['push 1', 'post 1'])
cases['runs'][-1]['world']['looked'] = {C[1]: held()}

run_case('t28-branch-at-the-planned-commit-at-the-limit', 'Row 4 counts against the limit: when no place is left it is not made, and the line is that of row 6. With three open pull requests of other commits, a branch at the planned commit gets no pull request (the branch stays where it is), and neither does the next commit.',
         world([stray(1), stray(2)], {C[1]: held(B[1]), C[2]: held()}, others3),
         HEAD(C[1], 2, K=3) + [NOTOPEN(1), NOTOPEN(2)] + named3 + ['done: 0 opened'], 0, None, rows_of((1, 6), (2, 6)), [])
open3b = [pr(41, C[1], head=B[1]), pr(42, C[2], head=B[2]), pr(43, C[3], head=B[3])]
looked3b = {C[1]: held(B[1], open3b[0]), C[2]: held(B[2], open3b[1]), C[3]: held(B[3], open3b[2]), C[4]: held(B[4]), C[5]: held()}
run_case('t28b-row-4-at-the-limit-replayed', 'The same, replayed: three open pull requests of the commits before it, and then a branch at the planned commit and a commit with no branch: both are row 6, and nothing is written.',
         world(five, looked3b, open3b), HEAD(C[1], 5, K=3) + [L(1, 'pull request #41 is open already'), L(2, 'pull request #42 is open already'), L(3, 'pull request #43 is open already'), NOTOPEN(4), NOTOPEN(5), 'done: 0 opened'],
         0, None, rows_of((1, 1), (2, 1), (3, 1), (4, 6), (5, 6)), [], labels=label_five())
run_case('t28c-row-4-takes-the-last-place', 'Row 4 takes a place like row 7: with one place left a branch at the planned commit gets its pull request and the older commit with no branch waits (row 6).',
         world(five[:3], {C[1]: held(B[1], open3b[0]), C[2]: held(B[2], open3b[1]), C[3]: held(B[3])}, open3b[:2], script=[{'create': {'answers': [{'status': 201, 'number': 44}]}}]),
         HEAD(C[1], 3, K=2) + [L(1, 'pull request #41 is open already'), L(2, 'pull request #42 is open already'), L(3, 'branch record-keeper/revert-%s is at the planned commit and has no pull request: opened pull request #44' % short(C[3])), 'done: 1 opened'],
         0, None, rows_of((1, 1), (2, 1), (3, 4)), ['post 3'], labels=label_five())
run_case('t28d-row-4-then-row-6', 'With one place left the first of two commits that need one takes it, whichever row it is (here row 4), and the other waits.',
         world(five[:2], {C[1]: held(B[1]), C[2]: held()}, others3[:2], script=[{'create': {'answers': [{'status': 201, 'number': 45}]}}]),
         HEAD(C[1], 2, K=2) + [L(1, 'branch record-keeper/revert-%s is at the planned commit and has no pull request: opened pull request #45' % short(C[1])), NOTOPEN(2)] + named3[:2] + ['done: 1 opened'],
         0, None, rows_of((1, 4), (2, 6)), ['post 1'], labels=label_five())
undone_pr = pr(48, C[2], head=B[2])
run_case('t29-open-pull-request-of-an-undone-commit', 'An open revert pull request of a commit that is not a candidate (its violation is undone) is left alone and named; the program closes nothing.',
         world([stray(1), stray(2, status='undone')], {C[1]: held()}, [undone_pr], script=[{'create': {'answers': [{'status': 201, 'number': 9}]}}]),
         HEAD(C[1], 1, (0, 1, 0), K=1) + [PUSHED(1, 9), 'pull request #48 is open for %s, for which the plan says: the violations are undone: left alone' % short(C[2]), 'done: 1 opened'], 0, None, rows_of((1, 7)), ['push 1', 'post 1'])
run_case('t30-open-pull-request-of-an-excused-commit', 'The same for a violation that a note excuses.', world([stray(1), stray(2, status='excused')], {C[1]: held()}, [undone_pr], dry=True),
         HEAD(C[1], 1, (0, 0, 1), K=1) + [WOULD(1), 'pull request #48 is open for %s, for which the plan says: the violations are excused: left alone' % short(C[2]), 'dry run: nothing was written'], 0, None, rows_of((1, 7)), [])
other_id = fid(C[1][:12], 'other')
run_case('t31-another-commit-with-the-same-12-digits', 'A pull request on the branch of this commit that holds the marker of another commit with the same 12 digits (the marker holds the full id and is matched on it) is a revert pull request, and not of this commit: it counts, the branch is at another id, and the row is 5.',
         world([stray(1)], {C[1]: held(fid('8717a27f505a'), pr(41, other_id, head=fid('8717a27f505a')))}, [pr(41, other_id, head=fid('8717a27f505a'))]),
         HEAD(C[1], 1, K=1) + [L(1, 'branch record-keeper/revert-%s exists at 8717a27f505a and has no pull request of this commit; the planned commit is %s: left as it is' % (short(C[1]), short(B[1]))),
                               'pull request #41 is open for %s, for which the plan says: there is no entry for the commit: left alone' % short(other_id), 'done: 0 opened'],
         0, None, rows_of((1, 5)), [])
sha_c = [fid('0123456789ab', 's1', 64), fid('fedcba987654', 's2', 64)]
sha_b = [fid('aabbccddeeff', 'b1', 64), fid('112233445566', 'b2', 64)]
sha_entries = [{**stray(1, commit=sha_c[0], built=sha_b[0]), 'parent': sha_c[1]}, {**stray(2, commit=sha_c[1], built=sha_b[1]), 'parent': BASE}]
run_case('t32-sha256-ids', 'A repository that keeps its ids in 64 digits has the same names, made of the first 12 digits; the lines hold 12 digits and the marker the full id.',
         world(sha_entries, {sha_c[0]: held(), sha_c[1]: held(sha_b[1], pr(5, sha_c[1], state='closed', head=sha_b[1]))}, tip=sha_c[0], dry=True),
         ['revert: pull-request (the settings of the default branch at 0123456789ab)', 'plan: 2 offered, 0 not possible, 0 undone, 0 excused', 'open revert pull requests: 0 (the limit is 3)',
          '0123456789ab: would push record-keeper/revert-0123456789ab (aabbccddeeff) and open a pull request', 'fedcba987654: pull request #5 was closed without a merge: not opened again', 'dry run: nothing was written'],
         0, None, ['1:7', '2:3'], [])
cases['runs'][-1]['world']['looked'][sha_c[1]]['prs'][0]['number'] = 5
run_case('t33-no-owner-is-listed', 'With no owner in the settings every account is outside `owners`: the suffix is in the line.', world([stray(1)], {C[1]: held(B[1], pr(41, C[1], user=1001, head=B[1]))}, [pr(41, C[1], user=1001, head=B[1])], owners=[]),
         HEAD(C[1], 1, K=1) + [L(1, 'pull request #41 is open already (by account 1001, who is not an owner)'), 'done: 0 opened'], 0, None, rows_of((1, 1)), [])
C[6], C[7], B[6], B[7] = fid('6a6a6a6a6a6a'), fid('7b7b7b7b7b7b'), fid('6c6c6c6c6c6c'), fid('7d7d7d7d7d7d')
NUM.update({C[6]: 6, C[7]: 7})
seven = [stray(n) for n in range(1, 8)]
run_case('t34-every-row-in-one-run', 'Each row in one run: open (1), merged (2), closed (3), the branch at the planned commit (4, takes a place), the branch at another id (5), a free place (7) and then none (6).',
         world(seven, {C[1]: held(B[1], pr(41, C[1], head=B[1])), C[2]: held(B[2], pr(42, C[2], state='merged', head=B[2])), C[3]: held(B[3], pr(43, C[3], state='closed', head=B[3])),
                       C[4]: held(B[4]), C[5]: held(fid('8717a27f505a')), C[6]: held(), C[7]: held()}, [pr(41, C[1], head=B[1])],
               script=[{'create': {'answers': [{'status': 201, 'number': 92}]}}, {'create': {'answers': [{'status': 201, 'number': 93}]}}]),
         HEAD(C[1], 7, K=1) + [L(1, 'pull request #41 is open already'), L(2, 'pull request #42 was merged and the violation stands again: not opened again'),
                               L(3, 'pull request #43 was closed without a merge: not opened again'),
                               L(4, 'branch record-keeper/revert-%s is at the planned commit and has no pull request: opened pull request #92' % short(C[4])),
                               L(5, 'branch record-keeper/revert-%s exists at 8717a27f505a and has no pull request of this commit; the planned commit is %s: left as it is' % (short(C[5]), short(B[5]))),
                               PUSHED(6, 93), NOTOPEN(7), 'done: 2 opened'], 0, None, rows_of((1, 1), (2, 2), (3, 3), (4, 4), (5, 5), (6, 7), (7, 6)), ['post 4', 'push 6', 'post 6'])


# the token goes to the push as a header, and nowhere else
def token_case(id, note, token):
    c = [stray(1)]
    run_case(id, note, world(c, {C[1]: held()}, script=[{'create': {'answers': [{'status': 201, 'number': 77}]}}], token=token), HEAD(C[1], 1) + [PUSHED(1, 77), 'done: 1 opened'], 0, None, rows_of((1, 7)), ['push 1', 'post 1'],
             replay=True, labels=label_five(), tags=['token'])


token_case('k01-token-with-base64-characters', 'The header is `Authorization: basic <base64 of x-access-token:<the token>>`, whatever the characters of the token are (here the base64 holds `+`, `/` and `=`).', 'a+b/c=d_e-f~~??>>')
token_case('k02-another-token', 'Another token, another header; the token is in no argument and no other variable.', 'github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789')

# more than 50 candidates
many = [stray(1)]
ids50 = {}
for n in range(1, 56):
    ids50[n] = C[n] if n in C else fid('%012x' % (0x100000000000 + n), 'many')
fifty = []
for n in range(1, 56):
    e = stray(1, commit=ids50[n], parent=ids50.get(n + 1, BASE), built=fid('%012x' % (0x200000000000 + n), 'built'))
    path = 'docs/decisions/stray-%d.txt' % n
    e['violations'][0].update(file='stray-%d.txt' % n, paths=[path]); e['restore'] = [path]
    fifty.append(e)
for n in C: NUM[C[n]] = n
for n in range(1, 56): NUM[ids50[n]] = n
w51 = world(fifty[:51], {e['commit']: held() for e in fifty[:50]}, tip=ids50[1], script=[{'create': {'answers': [{'status': 201, 'number': 100 + k}]}} for k in range(3)])
run_case('u01-the-51st-candidate', 'Candidates after the first 50 are one line, `and <N> more offered commits are not looked at in this run`.', w51,
         HEAD(ids50[1], 51) + ['%s: pushed record-keeper/revert-%s (%s) and opened pull request #%d' % (short(fifty[k]['commit']), short(fifty[k]['commit']), short(fifty[k]['built']['commit']), 100 + k) for k in range(3)]
         + ['%s: not opened: 3 revert pull requests are open (the limit)' % short(fifty[k]['commit']) for k in range(3, 50)] + ['and 1 more offered commits are not looked at in this run', 'done: 3 opened'],
         0, None, ['%d:%d' % (k + 1, 7 if k < 3 else 6) for k in range(50)], ['push %d' % (k + 1) if i == 0 else 'post %d' % (k + 1) for k in range(3) for i in range(2)])
w55 = world(fifty, {e['commit']: held() for e in fifty[:50]}, tip=ids50[1], dry=True)
run_case('u02-five-more-candidates', 'Five more than 50: `and 5 more offered commits are not looked at in this run`.', w55,
         HEAD(ids50[1], 55) + ['%s: would push record-keeper/revert-%s (%s) and open a pull request' % (short(fifty[k]['commit']), short(fifty[k]['commit']), short(fifty[k]['built']['commit'])) for k in range(3)]
         + ['%s: not opened: 3 revert pull requests are open (the limit)' % short(fifty[k]['commit']) for k in range(3, 50)] + ['and 5 more offered commits are not looked at in this run', 'dry run: nothing was written'],
         0, None, ['%d:%d' % (k + 1, 7 if k < 3 else 6) for k in range(50)], [])
merged50 = {e['commit']: held(None, pr(500 + k, e['commit'], state='merged')) for k, e in enumerate(fifty[:50])}
run_case('u03-the-51st-with-free-places', 'Exactly 50 are looked at, even when every one of them is a closed matter and places are free: the 51st is not looked at.', world(fifty[:51], merged50, tip=ids50[1]),
         HEAD(ids50[1], 51) + ['%s: pull request #%d was merged and the violation stands again: not opened again' % (short(fifty[k]['commit']), 500 + k) for k in range(50)] + ['and 1 more offered commits are not looked at in this run', 'done: 0 opened'],
         0, None, ['%d:2' % (k + 1) for k in range(50)], [])
run_case('u04-exactly-50', 'Exactly 50 candidates: all are looked at and there is no line about the rest.', world(fifty[:50], merged50, tip=ids50[1]),
         HEAD(ids50[1], 50) + ['%s: pull request #%d was merged and the violation stands again: not opened again' % (short(fifty[k]['commit']), 500 + k) for k in range(50)] + ['done: 0 opened'],
         0, None, ['%d:2' % (k + 1) for k in range(50)], [])

# ================================================================================================================================ runs: the writes (the model)
two_cands = [stray(1), stray(2)]
tl = {C[1]: held(), C[2]: held()}
ok = lambda n: {'create': {'answers': [{'status': 201, 'number': n}]}}
run_case('w01-creation-5xx-and-the-pull-request-is-there', 'When GitHub answers 5xx, the run waits five seconds, looks for the pull request of the branch with the marker in every state, and uses it if there is one: no second request.',
         world(two_cands, tl, script=[{'create': {'answers': [{'status': 502, 'answer': 'Bad Gateway'}], 'found': 33}}, ok(34)]),
         HEAD(C[1], 2) + [PUSHED(1, 33), PUSHED(2, 34), 'done: 2 opened'], 0, None, rows_of((1, 7), (2, 7)), ['push 1', 'post 1', 'wait', 'look 1', 'push 2', 'post 2'], replay=True, labels=label_five())
run_case('w02-creation-5xx-and-none', 'The look finds none: the request is made once more, and its answer is the one that counts.',
         world(two_cands, tl, script=[{'create': {'answers': [{'status': 500, 'answer': 'oops'}, {'status': 201, 'number': 35}], 'found': None}}, ok(36)]),
         HEAD(C[1], 2) + [PUSHED(1, 35), PUSHED(2, 36), 'done: 2 opened'], 0, None, rows_of((1, 7), (2, 7)), ['push 1', 'post 1', 'wait', 'look 1', 'post 1', 'push 2', 'post 2'], replay=True, labels=label_five())
run_case('w03-creation-5xx-twice', 'The second request is the last: a 5xx again is a write that GitHub refused, and the run stops with exit 1.',
         world(two_cands, tl, script=[{'create': {'answers': [{'status': 503, 'answer': 'unavailable'}, {'status': 503, 'answer': 'still unavailable'}], 'found': None}}]),
         HEAD(C[1], 2) + [L(1, 'the pull request was refused: POST /repos/o/r/pulls answered 503: still unavailable'), L(2, 'not written: the run stopped'), 'the run stopped at the first write that was refused: nothing more was written (0 opened)'],
         1, None, rows_of((1, 7), (2, 7)), ['push 1', 'post 1', 'wait', 'look 1', 'post 1'], replay=True, labels=label_five())
run_case('w04-creation-4xx', 'A 4xx is not repeated: the pull request was refused, exit 1, the branch that was pushed stays.',
         world(two_cands, tl, script=[{'create': {'answers': [{'status': 422, 'answer': 'Validation Failed'}]}}]),
         HEAD(C[1], 2) + [L(1, 'the pull request was refused: Validation Failed'), L(2, 'not written: the run stopped'), 'the run stopped at the first write that was refused: nothing more was written (0 opened)'],
         1, None, rows_of((1, 7), (2, 7)), ['push 1', 'post 1'], replay=True, labels=label_five())
run_case('w05-creation-connection-lost', 'When the connection fails after the request may have gone, the run does what it does after a 5xx.',
         world(two_cands, tl, script=[{'create': {'answers': [{'lost': True, 'cause': 'read ECONNRESET', 'sent': True}], 'found': 37}}, ok(38)]),
         HEAD(C[1], 2) + [PUSHED(1, 37), PUSHED(2, 38), 'done: 2 opened'], 0, None, rows_of((1, 7), (2, 7)), ['push 1', 'post 1', 'wait', 'look 1', 'push 2', 'post 2'])
run_case('w06-push-refused-after-an-opened-one', 'A write that GitHub refuses stops the run: what was opened stays, the commits that are not written are the next run\'s.',
         world(two_cands + [stray(3)], {C[1]: held(), C[2]: held(), C[3]: held()}, script=[ok(61), {'push': {'refused': 'remote: denied', 'after': None}}]),
         HEAD(C[1], 3) + [PUSHED(1, 61), L(2, 'the push was refused: remote: denied'), L(3, 'not written: the run stopped'), 'the run stopped at the first write that was refused: nothing more was written (1 opened)'],
         1, None, rows_of((1, 7), (2, 7), (3, 7)), ['push 1', 'post 1', 'push 2'])
run_case('w07-push-refused-answer-is-cut', 'The text after `the push was refused:` is the first 200 characters of the answer.',
         world([stray(1)], {C[1]: held()}, script=[{'push': {'refused': 'remote: ' + 'e' * 292, 'after': None}}]),
         HEAD(C[1], 1) + [L(1, 'the push was refused: remote: ' + 'e' * 192), 'the run stopped at the first write that was refused: nothing more was written (0 opened)'], 1, None, rows_of((1, 7)), ['push 1'])
run_case('w08-push-refused-answer-is-printable', 'The answer is on one line, through `printable`: a control character is written as it writes it.',
         world([stray(1)], {C[1]: held()}, script=[{'push': {'refused': 'remote: denied \u202e now', 'after': None}}]),
         HEAD(C[1], 1) + [L(1, 'the push was refused: remote: denied \\u{202e} now'), 'the run stopped at the first write that was refused: nothing more was written (0 opened)'], 1, None, rows_of((1, 7)), ['push 1'])
run_case('w09-pull-request-refused-answer-is-cut', 'For the creation of the pull request: `the pull request was refused: <the first 200 characters of the answer>`.',
         world([stray(1)], {C[1]: held()}, script=[{'create': {'answers': [{'status': 403, 'answer': 'q' * 250}]}}]),
         HEAD(C[1], 1) + [L(1, 'the pull request was refused: ' + 'q' * 200), 'the run stopped at the first write that was refused: nothing more was written (0 opened)'], 1, None, rows_of((1, 7)), ['push 1', 'post 1'])
run_case('w10-read-back-parent', 'The read-back: the parent is not the tip.', world([stray(1)], {C[1]: held()}, script=[{'readback': [0]}]),
         HEAD(C[1], 1) + [L(1, 'refused to push: ' + R0), 'the run stopped at the first commit that was refused: nothing more was written (0 opened)'], 1, None, rows_of((1, 7)), [])
run_case('w11-read-back-tree', 'The read-back: the tree.', world([stray(1)], {C[1]: held()}, script=[{'readback': [1]}]),
         HEAD(C[1], 1) + [L(1, 'refused to push: ' + R1), 'the run stopped at the first commit that was refused: nothing more was written (0 opened)'], 1, None, rows_of((1, 7)), [])
run_case('w12-read-back-identity', 'The read-back: the identity or the date.', world([stray(1)], {C[1]: held()}, script=[{'readback': [2]}]),
         HEAD(C[1], 1) + [L(1, 'refused to push: ' + R2), 'the run stopped at the first commit that was refused: nothing more was written (0 opened)'], 1, None, rows_of((1, 7)), [])
run_case('w13-read-back-message', 'The read-back: the message.', world([stray(1)], {C[1]: held()}, script=[{'readback': [3]}]),
         HEAD(C[1], 1) + [L(1, 'refused to push: ' + R3), 'the run stopped at the first commit that was refused: nothing more was written (0 opened)'], 1, None, rows_of((1, 7)), [])
run_case('w14-read-back-paths', 'The read-back: a path that is not in the restore set.', world([stray(1)], {C[1]: held()}, script=[{'readback': [('paths', 1)]}]),
         HEAD(C[1], 1) + [L(1, 'refused to push: ' + R4 % 1), 'the run stopped at the first commit that was refused: nothing more was written (0 opened)'], 1, None, rows_of((1, 7)), [])
run_case('w15-read-back-at-the-second-write', 'A commit that is refused after one that was opened: the first stays, the run stops, exit 1.',
         world(two_cands, tl, script=[ok(70), {'readback': [1]}]),
         HEAD(C[1], 2) + [PUSHED(1, 70), L(2, 'refused to push: ' + R1), 'the run stopped at the first commit that was refused: nothing more was written (1 opened)'], 1, None, rows_of((1, 7), (2, 7)), ['push 1', 'post 1'])
run_case('w16-read-back-for-the-branch-at-the-planned-commit', 'The read-back is made for row 4 too: no push, and the commit is refused.',
         world([stray(1)], {C[1]: held(B[1])}, script=[{'readback': [3]}]),
         HEAD(C[1], 1) + [L(1, 'refused to push: ' + R3), 'the run stopped at the first commit that was refused: nothing more was written (0 opened)'], 1, None, rows_of((1, 4)), [])
run_case('w17-tip-moved-for-row-4', 'The tip is asked for before every write, the pull request of row 4 included.', world([stray(1)], {C[1]: held(B[1])}, script=[{'tip': fid('aaaaaaaaaaaa', 'moved')}]),
         HEAD(C[1], 1) + [L(1, 'not written: the default branch moved'), 'the default branch moved while the run was going: nothing more was written (0 opened); the next run plans again'], 0, None, rows_of((1, 4)), [])
run_case('w18-tip-moves-after-a-skipped-commit', 'A commit that is skipped (its branch appeared) is no write; the tip is asked before the next one.',
         world(two_cands, tl, tip=C[1], script=[{'second': TIP}, {'tip': fid('aaaaaaaaaaaa', 'moved')}]),
         HEAD(C[1], 2) + [APPEARED(1), L(2, 'not written: the default branch moved'), 'the default branch moved while the run was going: nothing more was written (0 opened); the next run plans again'], 0, None,
         rows_of((1, 7), (2, 7)), [])
run_case('w19-refused-read-back-then-no-more', 'After a refused commit nothing more is written: later rows 4 and 7 say `not written: the run stopped`.',
         world([stray(1), stray(2), stray(3)], {C[1]: held(B[1]), C[2]: held(), C[3]: held(B[3])}, script=[{'readback': [0]}]),
         HEAD(C[1], 3) + [L(1, 'refused to push: ' + R0), L(2, 'not written: the run stopped'), L(3, 'not written: the run stopped'), 'the run stopped at the first commit that was refused: nothing more was written (0 opened)'],
         1, None, rows_of((1, 4), (2, 7), (3, 4)), [])
run_case('w20-branch-appears-then-push-refused-for-another-reason', 'A refused push with the branch not there afterwards is a refused write; a refused push with the branch there is `appeared`.',
         world(two_cands, tl, script=[{'push': {'refused': 'remote: no', 'after': None}}]),
         HEAD(C[1], 2) + [L(1, 'the push was refused: remote: no'), L(2, 'not written: the run stopped'), 'the run stopped at the first write that was refused: nothing more was written (0 opened)'], 1, None,
         rows_of((1, 7), (2, 7)), ['push 1'])
run_case('w21-the-two-looks', 'A branch that appears for a commit does not count as opened.', world(two_cands, tl, script=[{'push': {'refused': 'stale info', 'after': TIP}}, ok(5)], tip=C[1]),
         HEAD(C[1], 2) + [APPEARED(1), PUSHED(2, 5), 'done: 1 opened'], 0, None, rows_of((1, 7), (2, 7)), ['push 1', 'push 2', 'post 2'])
run_case('w22-the-dry-run-writes-nothing', 'A dry run (open --dry-run) writes nothing: no push, no request, and the last line says so.', world(two_cands, tl, dry=True),
         HEAD(C[1], 2) + [WOULD(1), WOULD(2), 'dry run: nothing was written'], 0, None, rows_of((1, 7), (2, 7)), [])


# ================================================================================================================================ runs: what the program does where the page was silent
LL = lambda commit, text: '%s: %s' % (short(commit), text)
NAMED = lambda number, commit, says, user=None: 'pull request #%d is open for %s, for which the plan says: %s: left alone%s' % (number, short(commit), says, '' if user is None else ' (by account %d, who is not an owner)' % user)

# several pull requests of one commit in one state: the lowest number is the one that the line names
same_open = [pr(46, C[1], head=B[1]), pr(42, C[1], head=B[1])]
run_case('t35-two-open-pull-requests-the-lowest-number', 'When a commit has several pull requests in one state, the lowest number is the one that the line names; both open ones count against the limit.',
         world([stray(1)], {C[1]: held(B[1], *same_open)}, same_open), HEAD(C[1], 1, K=2) + [L(1, 'pull request #42 is open already'), 'done: 0 opened'], 0, None, rows_of((1, 1)), [])
stale_low = [pr(46, C[1], head=B[1]), pr(42, C[1], head=fid('d752a49bea68', 'low'))]
run_case('t36-the-lowest-open-one-is-the-one-that-is-judged', 'The lowest-numbered open pull request is the one that is stale or not: here #42 is stale and #46 is not, so the line says that #42 is stale.',
         world([stray(1)], {C[1]: held(B[1], *stale_low)}, stale_low),
         HEAD(C[1], 1, K=2) + [L(1, 'pull request #42 is open already; its branch is at d752a49bea68, not at the planned commit %s: left alone' % short(B[1])), 'done: 0 opened'], 0, None, rows_of((1, 1)), [])
single_row('t37-two-merged-the-lowest-number', 'Two merged pull requests of the commit: the lowest number.', held(B[1], pr(50, C[1], state='merged', head=B[1]), pr(45, C[1], state='merged', head=B[1])), [], 2,
           L(1, 'pull request #45 was merged and the violation stands again: not opened again'))
single_row('t38-two-closed-the-lowest-number', 'Two closed pull requests of the commit: the lowest number.', held(B[1], pr(50, C[1], state='closed', head=B[1]), pr(45, C[1], state='closed', head=B[1])), [], 3,
           L(1, 'pull request #45 was closed without a merge: not opened again'))
run_case('t39-the-pull-request-head-says-stale', 'A pull request is stale when its own head is not the planned commit, whatever the branch is at: here the branch is at the planned commit and the head of the pull request is not.',
         world([stray(1)], {C[1]: held(B[1], pr(41, C[1], head=fid('d752a49bea68', 'head')))}, [pr(41, C[1], head=fid('d752a49bea68', 'head'))]),
         HEAD(C[1], 1, K=1) + [L(1, 'pull request #41 is open already; its branch is at d752a49bea68, not at the planned commit %s: left alone' % short(B[1])), 'done: 0 opened'], 0, None, rows_of((1, 1)), [])
run_case('t40-the-pull-request-head-says-not-stale', 'The same the other way round: the head of the pull request is the planned commit and the branch is at another id: the pull request is not stale.',
         world([stray(1)], {C[1]: held(fid('8717a27f505a'), pr(41, C[1], head=B[1]))}, [pr(41, C[1], head=B[1])]), HEAD(C[1], 1, K=1) + [L(1, 'pull request #41 is open already'), 'done: 0 opened'], 0, None, rows_of((1, 1)), [])
run_case('t41-repository-in-capitals', 'The repository of the head is compared without regard to capital letters: a pull request of `O/R` is a revert pull request of `o/r`.',
         world([stray(1)], {C[1]: held(B[1], pr(41, C[1], repo='O/R', head=B[1]))}, [pr(41, C[1], repo='O/R', head=B[1])]), HEAD(C[1], 1, K=1) + [L(1, 'pull request #41 is open already'), 'done: 0 opened'], 0, None, rows_of((1, 1)), [])
run_case('t42-the-marker-line-ends-at-the-line-feed', 'The first line of the body ends at the line feed: a marker with a carriage return is no marker, and the pull request is not a revert pull request (not counted, not looked at).',
         world([stray(1)], {C[1]: held(None, pr(41, C[1], body=ref.marker_of(C[1]) + '\r\n\ntext'))}, [pr(41, C[1], body=ref.marker_of(C[1]) + '\r\n\ntext')], script=[{'create': {'answers': [{'status': 201, 'number': 42}]}}]),
         HEAD(C[1], 1) + [PUSHED(1, 42), 'done: 1 opened'], 0, None, rows_of((1, 7)), ['push 1', 'post 1'], labels=label_five())

# the open pull requests that no line of a commit shows, with what the plan says of their commits (real histories)
FILES = lambda *names: [{'write': 'docs/decisions/' + n, 'content': 'x\n'} for n in names]


def stray_many(commit, names, built):
    paths = ['docs/decisions/' + n for n in names]
    return {'commit': commit, 'parent': BASE, 'status': 'offered', 'violations': [{'rule': 'V-05', 'kind': 'commit', 'file': n, 'detail': '', 'paths': [p], 'state': 'standing'} for n, p in zip(names, paths)],
            'restore': paths, 'leftAlone': [], 'built': {'tree': fid('7e03d0996ff9', commit), 'problems': 0, 'acts': [], 'commit': built}}


def other_entry(commit, status, text=None):
    entry = {'commit': commit, 'parent': BASE, 'status': status, 'violations': []}
    if text is not None: entry['reason'] = {'code': 'later-change', 'text': text}
    return entry


REFUSED = 'the check refuses it: [V-05] ' + V05
A1, A2, A3 = fid('a1a1a1a1a1a1', 'h'), fid('a2a2a2a2a2a2', 'h'), fid('a3a3a3a3a3a3', 'h')
HIST_A = [[{'write': 'docs/decisions/b.txt', 'content': 'one\n'}], [{'write': 'docs/decisions/b.txt', 'content': 'two\n'}], FILES('c.txt')]
ent_a = [stray_many(A3, ['c.txt'], fid('b3b3b3b3b3b3', 'h')), other_entry(A2, 'not-possible', REFUSED), other_entry(A1, 'not-possible', 'later commits changed `docs/decisions/b.txt`')]
prs_a = [pr(48, A2), pr(49, A1), pr(50, fid('abc0000000ff', 'o'), user=4242)]
run_case('y01-open-pull-requests-of-commits-the-plan-calls-not-possible', 'Three places are used by pull requests of commits that are no candidate: one the plan calls refused (its words), one `later-change` and one that has no entry (made by an account that is not an owner). They are named after the lines of the commits, lowest number first, and the one candidate is row 6.',
         world(ent_a, {A3: held()}, prs_a, dry=True, history=HIST_A),
         HEAD(C[1], 1, (2, 0, 0), K=3) + [LL(A3, 'not opened: 3 revert pull requests are open (the limit)'), NAMED(48, A2, REFUSED), NAMED(49, A1, 'later commits changed `docs/decisions/b.txt`'),
                                           NAMED(50, fid('abc0000000ff', 'o'), 'there is no entry for the commit', 4242), 'dry run: nothing was written'], 0, None, rows_of((1, 6)), [])
B1, B3 = fid('b1b1b1b1b1b1', 'h'), fid('b3b3b3b3b3b3', 'g')
HIST_B = [FILES('a.txt'), [{'remove': 'docs/decisions/a.txt'}], FILES('c.txt')]
run_case('y02-open-pull-request-of-an-undone-commit', 'An open pull request of a commit whose violations are undone is named with `the violations are undone`; `plan` ends with `dry run: nothing was written` and says `write=yes` for the commit that is to be opened.',
         world([stray_many(B3, ['c.txt'], fid('b4b4b4b4b4b4', 'h')), other_entry(B1, 'undone')], {B3: held()}, [pr(60, B1)], command='plan', history=HIST_B),
         HEAD(C[1], 1, (0, 1, 0), K=1) + [LL(B3, 'would push record-keeper/revert-%s (%s) and open a pull request' % (short(B3), short(fid('b4b4b4b4b4b4', 'h')))), NAMED(60, B1, 'the violations are undone'), 'dry run: nothing was written'],
         0, 'write=yes', rows_of((1, 7)), [])
EX1, NP1 = fid('e1e1e1e1e1e1', 'h'), fid('e2e2e2e2e2e2', 'h')
run_case('y03-open-pull-request-of-an-excused-commit', 'An open pull request of a commit whose violation a note excuses is named with `the violations are excused`.',
         world([other_entry(NP1, 'not-possible', 'the check refuses it: [P-14] has a deviation entry that is not allowed (`earlier entry changed`)'), other_entry(EX1, 'excused')], {}, [pr(61, EX1)], fixture='b07-excused'),
         HEAD(C[1], 0, (1, 0, 1), K=1) + [NAMED(61, EX1, 'the violations are excused'), 'done: 0 opened'], 0, None, [], [])
W12 = ['long-name-for-a-stray-file-number-%02d.txt' % n for n in range(1, 13)]
C1h, C2h = fid('c1c1c1c1c1c1', 'h'), fid('c2c2c2c2c2c2', 'h')
LATER_LONG = 'later commits changed ' + ', '.join('`docs/decisions/%s`' % n for n in W12[:10]) + ' and 2 more'
REFUSED_LONG = REFUSED + ' (and 11 more)'
assert len(LATER_LONG) > 400 and len(REFUSED_LONG) < 400
HIST_C = [[{'write': 'docs/decisions/' + n, 'content': 'one\n'} for n in W12], [{'write': 'docs/decisions/' + n, 'content': 'two\n'} for n in W12]]
D1x, D2x = fid('d3d3d3d3d3d3', 'h'), fid('d4d4d4d4d4d4', 'h')
HIST_E = [[{'write': 'docs/decisions/two  spaces.txt', 'content': 'one\n'}], [{'write': 'docs/decisions/two  spaces.txt', 'content': 'two\n'}]]
run_case('y24-the-words-of-the-plan-are-on-one-line', 'What the plan says of the commit is on one line: the white space of the words is collapsed (a file name with two spaces in it is named with one).',
         world([other_entry(D2x, 'not-possible', REFUSED), other_entry(D1x, 'not-possible', 'later commits changed `docs/decisions/two  spaces.txt`')], {}, [pr(72, D1x)], history=HIST_E),
         HEAD(C[1], 0, (2, 0, 0), K=1) + [NAMED(72, D1x, 'later commits changed `docs/decisions/two spaces.txt`'), 'done: 0 opened'], 0, None, [], [])
run_case('y04-the-words-of-the-plan-are-cut-at-400-characters', 'What the plan says of the commit is taken from the words of the plan, on one line, and cut to 400 characters: the reason of a commit that later commits changed names ten paths and is longer.',
         world([other_entry(C2h, 'not-possible', REFUSED_LONG), other_entry(C1h, 'not-possible', LATER_LONG)], {}, [pr(70, C1h), pr(71, C2h, user=1002)], history=HIST_C),
         HEAD(C[1], 0, (2, 0, 0), K=2) + [NAMED(70, C1h, LATER_LONG[:400]), NAMED(71, C2h, REFUSED_LONG), 'done: 0 opened'], 0, None, [], [])
w51p = world(fifty[:51], {e['commit']: held() for e in fifty[:50]}, [pr(900, ids50[51], user=1001)], tip=ids50[1], dry=True, big=True)
run_case('y05-the-pull-request-of-the-51st-candidate', 'A candidate after the 50th is not looked at, and an open pull request of it counts against the limit and is named after the lines of the commits, with `a revert pull request can be made`.', w51p,
         HEAD(ids50[1], 51, K=1) + ['%s: would push record-keeper/revert-%s (%s) and open a pull request' % (short(fifty[k]['commit']), short(fifty[k]['commit']), short(fifty[k]['built']['commit'])) for k in range(2)]
         + ['%s: not opened: 3 revert pull requests are open (the limit)' % short(fifty[k]['commit']) for k in range(2, 50)]
         + ['and 1 more offered commits are not looked at in this run', NAMED(900, ids50[51], 'a revert pull request can be made'), 'dry run: nothing was written'],
         0, None, ['%d:%d' % (k + 1, 7 if k < 2 else 6) for k in range(50)], [])

# acts: two of them, with the approvals line of the check; and a check that gives none
D1, BD1 = fid('d1d1d1d1d1d1', 'h'), fid('b5b5b5b5b5b5', 'h')
HIST_D = [[{'write': '.github/workflows/records-audit.yml', 'content': 'name: Records audit\n# edited\n'}, {'write': '.github/workflows/records-integrity.yml', 'content': 'name: Records integrity\n# edited\n'}]]
ent_d = {'commit': D1, 'parent': BASE, 'status': 'offered',
         'violations': [{'rule': 'A-03', 'kind': 'commit', 'file': None, 'detail': 'workflow .github/workflows/%s: no pull request' % n, 'paths': ['.github/workflows/%s' % n], 'state': 'standing'} for n in ('records-audit.yml', 'records-integrity.yml')],
         'restore': ['.github/workflows/records-audit.yml', '.github/workflows/records-integrity.yml'], 'leftAlone': [],
         'built': {'tree': fid('cc', 'd'), 'problems': 0, 'acts': [{'kind': 'workflow', 'path': '.github/workflows/records-audit.yml'}, {'kind': 'workflow', 'path': '.github/workflows/records-integrity.yml'}], 'commit': BD1}}
run_case('y06-two-acts', 'A commit with two acts: the body says `the acts` with both, and the approvals line of the check; the run pushes and opens the pull request.',
         world([ent_d], {D1: held()}, script=[{'create': {'answers': [{'status': 201, 'number': 81}]}}], approvals={D1: {'login': 'alice', 'line': 'approvals: 1 of 1 (alice/1001: author, bob/1002: none)'}}, history=HIST_D),
         HEAD(C[1], 1) + [LL(D1, 'pushed record-keeper/revert-%s (%s) and opened pull request #81' % (short(D1), short(BD1))), 'done: 1 opened'], 0, None, rows_of((1, 7)), ['push 1', 'post 1'])
WF1, BW1 = fid('f1f1f1f1f1f1', 'h'), fid('b6b6b6b6b6b6', 'h')
ent_w = {**ent_d, 'commit': WF1, 'violations': ent_d['violations'][:1], 'restore': ent_d['restore'][:1],
         'built': {**ent_d['built'], 'acts': ent_d['built']['acts'][:1], 'commit': BW1}}
run_case('y07-the-check-gives-no-approvals-line', 'A commit with an act, and a check of the built commit that prints no approvals line: the run refuses to push it, with `the check gives no approvals line for the commit`, nothing is written, and the exit status is 1.',
         world([ent_w], {WF1: held()}, history=[HIST_D[0][:1]]),
         HEAD(C[1], 1) + [LL(WF1, 'refused to push: the check gives no approvals line for the commit'), 'the run stopped at the first commit that was refused: nothing more was written (0 opened)'], 1, None, rows_of((1, 7)), [])

# a body that does not fit: the run refuses to push the commit
run_case('y08-the-body-is-longer-than-its-limit', 'A body that does not fit in the limit with one name in each list and no violation line: the run refuses to push the commit, says the limit, writes nothing, and exits with 1.',
         world([stray(1), stray(2)], {C[1]: held(), C[2]: held()}, body_limit=100),
         HEAD(C[1], 2) + [L(1, 'refused to push: the body of the pull request would be longer than 100 characters'), L(2, 'not written: the run stopped'),
                          'the run stopped at the first commit that was refused: nothing more was written (0 opened)'], 1, None, rows_of((1, 7), (2, 7)), [], labels=label_five())
E1 = fid('e2e2e2e2e2e2', 'h')
BE1 = fid('b7b7b7b7b7b7', 'h')
ent_e = stray_many(E1, W12, BE1)


def hand_stray_body(entry, shown, m):
    sp = lambda p: '`%s`' % p
    puts = 'This pull request puts %s back as they were at %s, the first parent of commit %s.' % (names_hand([sp(p) for p in entry['restore']], m), entry['parent'][:12], entry['commit'])
    vl = ['- [V-05] %s: %s' % (V05, sp(p)) for p in entry['restore'][:shown]] + (['- and %d more' % (len(entry['restore']) - shown)] if shown < len(entry['restore']) else [])
    return '\n'.join(['<!-- record-keeper:revert %s -->' % entry['commit'], '', puts, '', FOUND, ''] + vl + ['', NOACT, '', CLOSE, '', FOOT])


E_LIMIT = len(hand_stray_body(ent_e, 0, 6))
assert len(hand_stray_body(ent_e, 0, 7)) > E_LIMIT
cases['bodies'].append({'id': 'b19-twelve-strays-six-names', 'note': 'Twelve violations, and a limit that no violation line and no more than six names fit in.', 'entry': ent_e, 'texts': {'V-05': V05}, 'approvals': None, 'limit': E_LIMIT, 'tags': [],
                        'expect': hand_stray_body(ent_e, 0, 6)})
run_case('y09-fewer-names-until-the-body-fits', 'The body is made with fewer names when it is too long: the pull request that the run makes has the body with six names, and no violation line.',
         world([ent_e], {E1: held()}, body_limit=E_LIMIT, script=[{'create': {'answers': [{'status': 201, 'number': 82}]}}], history=[FILES(*W12)]),
         HEAD(C[1], 1) + [LL(E1, 'pushed record-keeper/revert-%s (%s) and opened pull request #82' % (short(E1), short(BE1))), 'done: 1 opened'], 0, None, rows_of((1, 7)), ['push 1', 'post 1'])

# the remote, the checkout and the output
run_case('y10-the-checkout-has-changes', 'The checkout must have no change that is not committed: the run cannot run, prints nothing on its output and `revert: cannot run: <the reason>` on the error output, and exits with 2.',
         world([stray(1)], {C[1]: held()}, checkout={'state': 'dirty'}), [], 2, None, [], [], stderr='revert: cannot run: the checkout has changes that are not committed\n')
HEAD_ID = fid('eeeeeeeeeeee', 'head')
run_case('y11-the-checkout-is-not-the-tip', 'The checkout must be the tip of the default branch: the reason names the two, in twelve digits.',
         world([stray(1)], {C[1]: held()}, checkout={'state': 'moved', 'head': HEAD_ID}), [], 2, None, [], [],
         stderr='revert: cannot run: the checkout is not the tip of the default branch: HEAD is %s and the tip is %s\n' % (short(HEAD_ID), short(C[1])))
run_case('y12-the-directory-is-no-repository', 'A working directory that git cannot read as a repository.', world([stray(1)], {C[1]: held()}, checkout={'state': 'none'}), [], 2, None, [], [],
         stderr='revert: cannot run: the working directory is not a repository that git can read\n')
run_case('y13-no-remote-named-origin', 'A run that writes needs the remote `origin`: without one it cannot run.', world([stray(1)], {C[1]: held()}, has_origin=False), [], 2, None, [], [],
         stderr='revert: cannot run: the checkout has no remote named origin\n')
run_case('y14-a-dry-run-needs-no-remote', 'A dry run does not read the remote: with no `origin` it runs.', world([stray(1)], {C[1]: held()}, has_origin=False, dry=True),
         HEAD(C[1], 1) + [WOULD(1), 'dry run: nothing was written'], 0, None, rows_of((1, 7)), [])
run_case('y15-the-address-of-the-push', 'The address that the header of the push is for is what `git remote get-url --push origin` prints, without its final line feed and without the slashes at its end (the address that `fetch` uses is not read).',
         world([stray(1)], {C[1]: held()}, push_url='@remote@//', script=[{'create': {'answers': [{'status': 201, 'number': 77}]}}]), HEAD(C[1], 1) + [PUSHED(1, 77), 'done: 1 opened'], 0, None, rows_of((1, 7)), ['push 1', 'post 1'])
run_case('y16-an-address-the-push-cannot-use', 'An address with a line feed in it is no address that the push can use: the run cannot run.', world([stray(1)], {C[1]: held()}, push_url='a\nb'), [], 2, None, [], [],
         stderr='revert: cannot run: the remote origin has no address that the push can use\n')
run_case('y17-the-output-cannot-be-written', 'When `plan` cannot write `$GITHUB_OUTPUT`, it has printed its lines already: the run cannot run, with the reason on the error output.',
         world([stray(1)], {C[1]: held()}, command='plan', output_ok=False), HEAD(C[1], 1) + [WOULD(1), 'dry run: nothing was written'], 2, None, rows_of((1, 7)), [], stderr='revert: cannot run: GITHUB_OUTPUT cannot be written\n')
run_case('y18-the-output-of-a-report-cannot-be-written', 'The same for the report.', world(five, setting='report', command='plan', output_ok=False), ['revert: report (the settings of the default branch at ead0bc620bed)', 'revert: report: nothing to do'],
         2, None, [], [], stderr='revert: cannot run: GITHUB_OUTPUT cannot be written\n')
run_case('y19-open-for-workflow-dispatch', '`open` runs for `workflow_dispatch` as for `schedule`.', world([stray(1)], {C[1]: held()}, event='workflow_dispatch', script=[{'create': {'answers': [{'status': 201, 'number': 78}]}}]),
         HEAD(C[1], 1) + [PUSHED(1, 78), 'done: 1 opened'], 0, None, rows_of((1, 7)), ['push 1', 'post 1'])
run_case('y20-plan-for-any-event', '`plan` is not bound to an event.', world([stray(1)], {C[1]: held()}, command='plan', event='push'), HEAD(C[1], 1) + [WOULD(1), 'dry run: nothing was written'], 0, 'write=yes', rows_of((1, 7)), [])
run_case('y21-a-dry-run-needs-no-secret', 'A dry run does not read `RECORD_KEEPER_TOKEN`.', world([stray(1)], {C[1]: held()}, dry=True, token=None), HEAD(C[1], 1) + [WOULD(1), 'dry run: nothing was written'], 0, None, rows_of((1, 7)), [])
run_case('y22-plan-needs-no-secret', 'Nor does `plan`.', world([stray(1)], {C[1]: held()}, command='plan', token=None), HEAD(C[1], 1) + [WOULD(1), 'dry run: nothing was written'], 0, 'write=yes', rows_of((1, 7)), [])

# the answers to the creation of the pull request
run_case('w23-refusal-text-is-on-one-line', 'The text of a 4xx is the body of the answer on one line: white space is collapsed into one space and trimmed at both ends.',
         world([stray(1)], {C[1]: held()}, script=[{'create': {'answers': [{'status': 422, 'answer': '  Validation\n   Failed \t (x)  '}]}}]),
         HEAD(C[1], 1) + [L(1, 'the pull request was refused: Validation Failed (x)'), 'the run stopped at the first write that was refused: nothing more was written (0 opened)'], 1, None, rows_of((1, 7)), ['push 1', 'post 1'])
run_case('w24-refusal-text-is-cut-after-printable', 'The cut to 200 characters is made after `printable`: a character that it writes as `\\u{202e}` takes eight of them.',
         world([stray(1)], {C[1]: held()}, script=[{'create': {'answers': [{'status': 422, 'answer': 'a' * 195 + '\u202e' + 'bbbb'}]}}]),
         HEAD(C[1], 1) + [L(1, 'the pull request was refused: ' + 'a' * 195 + '\\u{20'), 'the run stopped at the first write that was refused: nothing more was written (0 opened)'], 1, None, rows_of((1, 7)), ['push 1', 'post 1'])
run_case('w25-5xx-twice-with-no-body', 'The words of the request alone when the body says nothing: `POST <where> answered <status>`.',
         world(two_cands, tl, script=[{'create': {'answers': [{'status': 502, 'answer': ''}, {'status': 502, 'answer': ''}], 'found': None}}]),
         HEAD(C[1], 2) + [L(1, 'the pull request was refused: POST /repos/o/r/pulls answered 502'), L(2, 'not written: the run stopped'), 'the run stopped at the first write that was refused: nothing more was written (0 opened)'],
         1, None, rows_of((1, 7), (2, 7)), ['push 1', 'post 1', 'wait', 'look 1', 'post 1'])
run_case('w26-5xx-then-4xx', 'The second answer is read as the first is: a 4xx is its body.',
         world(two_cands, tl, script=[{'create': {'answers': [{'status': 500, 'answer': 'oops'}, {'status': 422, 'answer': 'Validation Failed'}], 'found': None}}]),
         HEAD(C[1], 2) + [L(1, 'the pull request was refused: Validation Failed'), L(2, 'not written: the run stopped'), 'the run stopped at the first write that was refused: nothing more was written (0 opened)'],
         1, None, rows_of((1, 7), (2, 7)), ['push 1', 'post 1', 'wait', 'look 1', 'post 1'])
run_case('w27-connection-lost-twice', 'A connection that fails twice: the words of the request and the reason that the connection gave.',
         world(two_cands, tl, script=[{'create': {'answers': [{'lost': True, 'cause': 'read ECONNRESET', 'sent': False}, {'lost': True, 'cause': 'connect ETIMEDOUT', 'sent': False}], 'found': None}}]),
         HEAD(C[1], 2) + [L(1, 'the pull request was refused: POST /repos/o/r/pulls failed: connect ETIMEDOUT'), L(2, 'not written: the run stopped'), 'the run stopped at the first write that was refused: nothing more was written (0 opened)'],
         1, None, rows_of((1, 7), (2, 7)), ['push 1', 'post 1', 'wait', 'look 1', 'post 1'])
run_case('w28-the-whole-refusal-is-cut-at-200-characters', 'The refusal for a request that failed is cut to 200 characters with the words of the request in them.',
         world([stray(1)], {C[1]: held()}, script=[{'create': {'answers': [{'status': 503, 'answer': 'z' * 300}, {'status': 503, 'answer': 'y' * 300}], 'found': None}}]),
         HEAD(C[1], 1) + [L(1, 'the pull request was refused: ' + ('POST /repos/o/r/pulls answered 503: ' + 'y' * 200)[:200]), 'the run stopped at the first write that was refused: nothing more was written (0 opened)'],
         1, None, rows_of((1, 7)), ['push 1', 'post 1', 'wait', 'look 1', 'post 1'])
run_case('w29-an-answer-that-is-no-201-and-no-4xx', 'Any other answer is a refusal in the words of the request, and the request is not repeated.',
         world([stray(1)], {C[1]: held()}, script=[{'create': {'answers': [{'status': 200, 'answer': 'ok'}]}}]),
         HEAD(C[1], 1) + [L(1, 'the pull request was refused: POST /repos/o/r/pulls answered 200: ok'), 'the run stopped at the first write that was refused: nothing more was written (0 opened)'], 1, None, rows_of((1, 7)), ['push 1', 'post 1'])
run_case('w30-a-201-that-is-no-pull-request', 'A 201 whose answer has no number of a pull request.',
         world([stray(1)], {C[1]: held()}, script=[{'create': {'answers': [{'status': 201, 'number': None}]}}]),
         HEAD(C[1], 1) + [L(1, 'the pull request was refused: the answer is not a pull request'), 'the run stopped at the first write that was refused: nothing more was written (0 opened)'], 1, None, rows_of((1, 7)), ['push 1', 'post 1'])
run_case('w31-the-look-fails', 'When the look for the pull request that GitHub may have made fails too, the refusal says both, the second in the words of its own request, and the run stops.',
         world([stray(1)], {C[1]: held()}, script=[{'create': {'answers': [{'status': 502, 'answer': 'Bad Gateway from the proxy'}], 'look': {'status': 404, 'answer': 'Not Found'}}}]),
         HEAD(C[1], 1) + [L(1, 'the pull request was refused: ' + ('POST /repos/o/r/pulls answered 502: Bad Gateway from the proxy, and the look for the pull request that GitHub may have made all the same failed too: '
                                                                 'GET /repos/o/r/pulls?state=all&head=o%%3Arecord-keeper%%2Frevert-%s&per_page=100 answered 404: Not Found' % short(C[1]))[:200]),
                          'the run stopped at the first write that was refused: nothing more was written (0 opened)'], 1, None, rows_of((1, 7)), ['push 1', 'post 1', 'wait', 'look 1'])
run_case('w32-the-look-finds-several', 'When the look finds several pull requests of the branch with the marker, the one with the lowest number is the pull request that the run opened.',
         world([stray(1)], {C[1]: held()}, script=[{'create': {'answers': [{'status': 502, 'answer': 'Bad Gateway'}], 'found': [37, 35]}}]),
         HEAD(C[1], 1) + [PUSHED(1, 35), 'done: 1 opened'], 0, None, rows_of((1, 7)), ['push 1', 'post 1', 'wait', 'look 1'])
run_case('w33-a-refusal-with-invisible-code-points-in-the-answer', 'The answer of a refused push holds a zero-width space, a word joiner and a soft hyphen: they are written `\\u{hex}` as `printable` writes them, and each takes as many characters as its escape has.',
         world([stray(1)], {C[1]: held()}, script=[{'push': {'refused': 'remote: denied a\u200bb\u2060c\u00add now', 'after': None}}]),
         HEAD(C[1], 1) + [L(1, 'the push was refused: remote: denied a\\u{200b}b\\u{2060}c\\u{ad}d now'), 'the run stopped at the first write that was refused: nothing more was written (0 opened)'], 1, None, rows_of((1, 7)), ['push 1'])


# ================================================================================================================================ the checks of the builder
def step_names(writes, w):
    """The writes that the reference made, in the words of the cases: `push 3`, `post 3`, `wait`, `look 3`, with the index of the commit among the candidates of the case."""
    out = []
    by_branch = {ref.branch_of(e['commit']): e['commit'] for e in w['entries']}
    for item in writes:
        if 'push' in item:
            lease = [a for a in item['push'] if a.startswith('--force-with-lease=refs/heads/')][0]
            out.append('push %s' % label_of(by_branch[lease.split('refs/heads/')[1].rstrip(':')], w))
        elif 'post' in item:
            out.append('post %s' % label_of(by_branch[item['post']['head']], w))
        elif 'wait' in item: out.append('wait')
        elif 'look' in item: out.append('look %s' % label_of(by_branch[item['look']], w))
    return out


def label_of(commit, w):
    """The number that a case gives a commit: the one of the page's worked outputs (c1 is the newest), else its place in the plan."""
    if commit in NUM: return str(NUM[commit])
    for k, e in enumerate(w['entries']):
        if e['commit'] == commit: return str(k + 1)


for kind, items in cases.items():
    ids = [c['id'] for c in items]
    assert len(ids) == len(set(ids)), kind

for c in cases['names']:
    got = {'branch': ref.branch_of(c['commit']), 'title': ref.title_of(c['commit']), 'marker': ref.marker_of(c['commit'])}
    assert got == c['expect'], (c['id'], got)
for c in cases['args']:
    got = list(ref.parse_args(c['argv']))
    assert got == c['expect'], (c['id'], got)
for c in cases['reverts']:
    got = ref.revert_of(c['pr'], c['repo'], c['default_branch'])
    assert got == c['expect'], (c['id'], got)
for c in cases['differences']:
    got = ref.differences(c['read'], c['expected'])
    assert got == c['expect'], (c['id'], got)
for c in cases['bodies']:
    got = ref.render_body(c['entry'], c['texts'], c['approvals'], c['limit'] if c['limit'] else ref.BODY_MAX)
    assert got == c['expect'], (c['id'], '\n'.join(('%r' % x) for x in (got, c['expect'])))
for c in cases['runs']:
    w = c['world']
    got = ref.run(w)
    assert got['lines'] == c['expect']['lines'], (c['id'], '\n'.join(str(x) for x in got['lines']), '\n--\n', '\n'.join(str(x) for x in c['expect']['lines']))
    assert got['exit'] == c['expect']['exit'], c['id']
    assert got['stderr'] == c['expect']['stderr'], (c['id'], got['stderr'], c['expect']['stderr'])
    assert got['output'] == c['expect']['output'], c['id']
    if w['setting'] == 'report' or not got['lines']:   # a report has no plan, and a run that cannot run before its first line has made no decision
        assert not c['expect']['rows'] and not got['writes'], c['id']
        c['expect']['writes'], c['expect']['row_commits'] = [], []
        continue
    decided = ref.decide(w['entries'], w['owners'], w['open_prs'], w['looked'], w['repo'], w['default_branch'], w['cap'])
    rows = ['%s:%d' % (label_of(r['commit'], w), r['row']) for r in decided['rows']]
    assert rows == c['expect']['rows'], (c['id'], rows, c['expect']['rows'])
    assert step_names(got['writes'], w) == c['expect']['steps'], (c['id'], step_names(got['writes'], w), c['expect']['steps'])
    c['expect']['writes'] = got['writes']
    c['expect']['row_commits'] = [[r['commit'], r['row']] for r in decided['rows']]
    c['expect']['decided'] = {'open': decided['open'], 'limit': decided['limit'], 'more': decided['more'], 'counts': decided['counts'],
                              'named': [{'number': n['number'], 'commit': n['commit'], 'says': n['says']} for n in decided['named']]}

# what the cases must show: every row of the table, every reason of the read-back, every limit
seen = {int(r.split(':')[1]) for c in cases['runs'] for r in c['expect']['rows']}
assert seen == {1, 2, 3, 4, 5, 6, 7}, seen

with open(sys.argv[1], 'w') as out:
    # The file keeps letters and the like as they are. The 20 code points that nothing shows (the soft hyphen, U+180E, the zero-width characters, U+2060 to U+2065, U+206A to U+206F and the
    # annotation marks) are written as escapes of JSON, so that a name that holds one can be read in the file.
    text = json.dumps(cases, indent=1, ensure_ascii=False)
    out.write(re.sub('[\u00ad\u180e\u200b-\u200d\u2060-\u2065\u206a-\u206f\ufff9-\ufffb]', lambda m: '\\u%04x' % ord(m.group(0)), text))
    out.write('\n')
print(', '.join('%d %s' % (len(v), k) for k, v in cases.items()))
