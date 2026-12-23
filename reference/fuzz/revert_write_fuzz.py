"""Random scenarios for the part of the revert writer that decides (docs/revert.md, "The program `revert.mjs`" and "The branch, the title and the body"): which row of
the table of step 5 each commit gets, the lines of the rows that write nothing, what the plan says of the commit of an open pull request that no line shows, the body of a pull
request, the reasons of the read-back, what counts as a revert pull request, the names, the command line and what stops a run before it asks anything. Usage:
revert_write_fuzz.py <dir> <count> <seed>
Writes <dir>/scenarios.json. A scenario is {id, kind, ...}: the inputs only. revert_write_ref_run.py gives the answers of the reference and revert_write_compare.mjs those of the
program. Nothing that the page decides is left out: several pull requests of a commit in one state, a branch that is not where the pull request is, a repository name in capitals,
more open pull requests than the limit, a candidate after the 50th with an open pull request, a violation with no path, and a body with no room even for one name. What no scenario
holds is a character outside the Basic Multilingual Plane near a cut (the reference cuts by the characters of Python, the program by those of JavaScript)."""
import json, os, random, sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
import revert_write_ref as ref

HEXD = '0123456789abcdef'
REPO = 'owner/name'
OWNERS = [{'login': 'alice', 'id': 1001}, {'login': 'bob', 'id': 1002}]
V05 = 'is not README.md, template.md or a record file named NNNN-short-title.md in lower case with hyphens'
A03 = 'is an act that was not approved as the protocol asks'
TEXTS = {'V-05': V05, 'A-03': A03}
NAMES = ['plain.txt', 'two words.txt', 'a`b.txt', '@mention.txt', '#12.txt', 'tab\tname.txt', "quote'd.txt", 'ünï.txt', 'e\u202e.txt', 'x' * 30 + '.txt', '0001-record.md', 'README.md', '-dash.txt', '*.txt', 'a:b.txt']
DETAILS = ['', '', '', 'a detail', 'closes #4 for @bob', 'x`y', 'line\nfeed', ' padded  and\tspaced ', 'e\u202e', 'y' * 300]


def hexid(rng, size=40): return ''.join(rng.choice(HEXD) for _ in range(size))


def pick(rng, items): return items[rng.randrange(len(items))]


def path_of(rng):
    return pick(rng, ['docs/decisions/', 'docs/decisions/', '.github/workflows/', 'docs/']) + pick(rng, NAMES)


def entry_of(rng, commit=None, size=40, status='offered', acts=None):
    commit = commit or hexid(rng, size)
    paths = [path_of(rng) for _ in range(pick(rng, [1, 1, 1, 2, 3, 11, 12]))]
    restore = sorted(set(paths))
    left = sorted({path_of(rng) for _ in range(pick(rng, [0, 0, 0, 1, 2, 11, 12]))} - set(restore))
    violations = []
    for _ in range(pick(rng, [1, 1, 1, 2, 3, 11, 12, 13])):
        rule = pick(rng, ['V-05', 'V-05', 'A-03'])
        v_paths = sorted({pick(rng, restore + left) for _ in range(pick(rng, [0, 1, 1, 2, 11]))})
        file = pick(rng, NAMES + [None])
        violations.append({'rule': rule, 'kind': 'commit', 'file': file, 'detail': pick(rng, DETAILS), 'paths': v_paths, 'state': pick(rng, ['standing', 'standing', 'standing', 'undone', 'excused'])})
    if not any(v['state'] == 'standing' for v in violations): violations[0]['state'] = 'standing'
    if acts is None: acts = [{'kind': pick(rng, ['workflow', 'record', 'settings']), 'path': pick(rng, restore + left)} for _ in range(pick(rng, [0, 0, 0, 1, 2, 11, 12]))]
    parent = None if rng.random() < 0.1 else hexid(rng, size)
    return {'commit': commit, 'parent': parent, 'status': status, 'violations': violations, 'restore': restore, 'leftAlone': left,
            'built': {'tree': hexid(rng, size), 'problems': 0, 'acts': acts, 'commit': hexid(rng, size)}}


def body_scenario(rng):
    entry = entry_of(rng, size=pick(rng, [40, 40, 64]))
    approvals = None
    if entry['built']['acts']: approvals = {'login': pick(rng, ['alice', 'bob', 'github-actions[bot]', 'a-b']), 'line': 'approvals: ' + pick(rng, ['0 of 1 (alice, bob)', '1 of 1', 'a `tick` @mention #3'])}
    # a limit near the size of the body: the sizes of the bodies are found by the reference, so the limit is chosen at, one under and one over a size that it gives
    limit = ref.BODY_MAX
    kind = pick(rng, ['normal', 'normal', 'near', 'near', 'small', 'exact'])
    if kind != 'normal':
        sizes = sorted({len(b) for b in (ref.render_body(entry, TEXTS, approvals, n) for n in (10 ** 9, 5000, 3000, 2000, 1500, 1000, 800)) if b})
        if sizes:
            base = pick(rng, sizes)
            limit = base + pick(rng, [-1, 0, 1]) if kind in ('near', 'exact') else base // 2
    return {'kind': 'body', 'entry': entry, 'texts': TEXTS, 'approvals': approvals, 'limit': max(limit, 1)}


def differences_scenario(rng):
    size = pick(rng, [40, 40, 64])
    tip, tree, commit = hexid(rng, size), hexid(rng, size), hexid(rng, size)
    restore = sorted({path_of(rng) for _ in range(pick(rng, [1, 1, 2, 3]))})
    date = '%d +0000' % rng.randint(1700000000, 1800000000)
    ident = ref.BOT + ' ' + date
    read = {'parents': [tip], 'tree': tree, 'author': ident, 'committer': ident, 'message': 'revert: ' + commit[:12] + '\n', 'other': 0, 'changed': list(restore)}
    expected = {'tip': tip, 'tree': tree, 'date': date, 'commit': commit, 'restore': restore}
    for _ in range(pick(rng, [0, 0, 1, 1, 2, 3])):
        what = pick(rng, ['parent', 'parent2', 'noparent', 'tree', 'author', 'committer', 'date', 'zone', 'message', 'subject', 'nolf', 'twolf', 'other', 'path', 'under', 'sibling', 'prefix', 'inway'])
        if what == 'parent': read['parents'] = [hexid(rng, size)]
        elif what == 'parent2': read['parents'] = [tip, hexid(rng, size)]
        elif what == 'noparent': read['parents'] = []
        elif what == 'tree': read['tree'] = hexid(rng, size)
        elif what == 'author': read['author'] = 'Eve <e@example.com> ' + date
        elif what == 'committer': read['committer'] = 'Eve <e@example.com> ' + date
        elif what == 'date': read['author'] = ref.BOT + ' %d +0000' % rng.randint(1, 2 * 10 ** 9)
        elif what == 'zone': read['committer'] = ref.BOT + ' ' + date.split()[0] + ' +0100'
        elif what == 'message': read['message'] = 'revert: ' + commit[:12] + pick(rng, ['\n\nmore', ' \n', '\n\n', '\r\n', '\n\n\n'])
        elif what == 'subject': read['message'] = 'revert: ' + hexid(rng, 12) + '\n'
        elif what == 'nolf': read['message'] = 'revert: ' + commit[:12]
        elif what == 'twolf': read['message'] = 'revert: ' + commit[:12] + '\n\n'
        elif what == 'other': read['other'] = pick(rng, [1, 1, 2, 5])
        elif what == 'path': read['changed'] = read['changed'] + [path_of(rng) + str(rng.randint(0, 9)) for _ in range(pick(rng, [1, 1, 4]))]
        elif what == 'under': read['changed'] = read['changed'] + [pick(rng, restore) + '/deep/' + pick(rng, NAMES)]
        elif what == 'sibling': read['changed'] = read['changed'] + [pick(rng, restore) + 'x']
        elif what == 'prefix': read['changed'] = read['changed'] + [pick(rng, restore).rsplit('/', 1)[0]]
        elif what == 'inway': read['changed'] = read['changed'] + [pick(rng, restore) + '/inner/file']
    return {'kind': 'differences', 'read': read, 'expected': expected}


def pull_of(rng, number, commit, state, repo, default_branch, user, head, *, spoil=False):
    # the name of the repository of the head is compared without regard to capital letters; a line feed ends the first line of the body, a carriage return or U+2028 does not
    pr = {'number': number, 'state': state, 'user': user, 'head_repo': pick(rng, [repo, repo, repo, repo.upper(), repo.title()]), 'head_ref': ref.branch_of(commit), 'base_ref': default_branch,
          'body': ref.marker_of(commit) + pick(rng, ['', '', '\n\ntext', '\n']), 'head': head}
    if spoil:
        what = pick(rng, ['fork', 'base', 'branch', 'marker', 'marker-line', 'nobody', 'short', 'upper', 'other-commit', 'cr', 'line-separator', 'space'])
        if what == 'fork': pr['head_repo'] = 'someone/else'
        elif what == 'base': pr['base_ref'] = 'other'
        elif what == 'branch': pr['head_ref'] = 'record-keeper/revert-' + hexid(rng, 12)
        elif what == 'marker': pr['body'] = '<!-- record-keeper:revert ' + hexid(rng, 40) + ' -->'
        elif what == 'marker-line': pr['body'] = 'hello\n' + ref.marker_of(commit)
        elif what == 'nobody': pr['body'] = None
        elif what == 'short': pr['body'] = '<!-- record-keeper:revert ' + commit[:39] + ' -->'
        elif what == 'upper': pr['body'] = ref.marker_of(commit).upper()
        elif what == 'other-commit': pr['body'] = ref.marker_of(commit[:12] + hexid(rng, 28))
        elif what == 'cr': pr['body'] = ref.marker_of(commit) + '\r\ntext'
        elif what == 'line-separator': pr['body'] = ref.marker_of(commit) + '\u2028text'
        elif what == 'space': pr['body'] = ' ' + ref.marker_of(commit)
    return pr


def decide_scenario(rng):
    default_branch = pick(rng, ['main', 'main', 'trunk'])
    size = 40
    n = rng.randint(0, 7) if rng.random() < 0.85 else pick(rng, [12, 49, 50, 51, 53, 60])
    reasons = ['the check refuses it: [V-05] ' + V05, 'later commits changed `docs/decisions/b.txt`', 'the words of a reason', ' padded\n and\t spaced  words ', 'e\u202e and a \u0007 bell', 'w ' * 250, 'x' * 399, 'x' * 400, 'x' * 401, 'x ' * 199 + 'yz']
    entries, seen = [], set()
    for _ in range(n):
        commit = hexid(rng, size)
        if commit[:12] in seen: continue
        seen.add(commit[:12])
        status = rng.choices(['offered', 'not-possible', 'undone', 'excused'], [80, 8, 6, 6])[0]
        e = entry_of(rng, commit, size, status, acts=[])
        if status == 'not-possible': e['reason'] = {'code': pick(rng, ['later-change', 'no-parent', 'check-refused']), 'text': pick(rng, reasons)}
        entries.append(e)
    candidates = [e for e in entries if e['status'] == 'offered']
    numbers = iter(rng.sample(range(1, 400), 300))
    looked, all_prs = {}, []
    strangers = [1003, 2000, 9999]
    owner_ids = [o['id'] for o in OWNERS]
    # most worlds have a place or two free, some have the three used: the rows 4 and 7 need a place, row 6 is the lack of one
    opens_left = pick(rng, [0, 0, 1, 1, 2, 2, 3, 4, 6])
    for entry in candidates[:ref.LOOKED_AT]:
        held = {'branch': None, 'prs': []}
        built = entry['built']['commit']
        kind = rng.choices(['none', 'branch-planned', 'branch-other', 'open', 'merged', 'closed', 'open+closed', 'merged+closed', 'noise', 'several'], [28, 16, 8, 14, 8, 8, 4, 2, 4, 6])[0]
        if kind in ('open', 'open+closed'):
            if opens_left == 0: kind = pick(rng, ['none', 'none', 'branch-planned', 'merged', 'closed'])
            else: opens_left -= 1
        user = lambda: pick(rng, owner_ids * 3 + strangers)
        head = rng.choice([built, built, hexid(rng, size)])
        if kind == 'branch-planned': held['branch'] = built
        elif kind == 'branch-other': held['branch'] = hexid(rng, size)
        elif kind == 'open':
            held['branch'] = head
            held['prs'].append(pull_of(rng, next(numbers), entry['commit'], 'open', REPO, default_branch, user(), head))
        elif kind in ('merged', 'merged+closed'):
            held['branch'] = pick(rng, [None, built, hexid(rng, size)])
            held['prs'].append(pull_of(rng, next(numbers), entry['commit'], 'merged', REPO, default_branch, user(), head))
            if kind == 'merged+closed': held['prs'].append(pull_of(rng, next(numbers), entry['commit'], 'closed', REPO, default_branch, user(), head))
        elif kind in ('closed', 'open+closed'):
            held['branch'] = pick(rng, [None, built, hexid(rng, size)])
            held['prs'].append(pull_of(rng, next(numbers), entry['commit'], 'closed', REPO, default_branch, user(), head))
            if kind == 'open+closed':
                held['branch'] = head
                held['prs'].append(pull_of(rng, next(numbers), entry['commit'], 'open', REPO, default_branch, user(), head))
        elif kind == 'several':
            # several pull requests of the commit, in each state, listed in the order of the numbers that GitHub gives (not the order of the states): the lowest number of the state is read
            held['branch'] = pick(rng, [None, built, hexid(rng, size)])
            for state in rng.sample(['open', 'merged', 'closed', 'closed', 'merged', 'open'], pick(rng, [2, 3, 4])):
                if state == 'open' and opens_left == 0: state = 'closed'
                elif state == 'open': opens_left -= 1
                held['prs'].append(pull_of(rng, next(numbers), entry['commit'], state, REPO, default_branch, user(), head))
            if any(p['state'] == 'open' for p in held['prs']): held['branch'] = head
        elif kind == 'noise':
            held['prs'].append(pull_of(rng, next(numbers), entry['commit'], pick(rng, ['open', 'closed']), REPO, default_branch, user(), head, spoil=True))
        looked[entry['commit']] = held
        all_prs += held['prs']
    # an open pull request of a candidate that is not looked at (the 51st on): it is named, with `a revert pull request can be made`
    for entry in candidates[ref.LOOKED_AT:]:
        if rng.random() < 0.4: all_prs.append(pull_of(rng, next(numbers), entry['commit'], 'open', REPO, default_branch, pick(rng, owner_ids * 2 + strangers), hexid(rng, size)))
    # open revert pull requests of commits that are not candidates (an entry of another status, or no entry), and pull requests that are no revert pull requests
    for entry in [e for e in entries if e['status'] != 'offered']:
        if rng.random() < 0.15: all_prs.append(pull_of(rng, next(numbers), entry['commit'], 'open', REPO, default_branch, pick(rng, owner_ids * 2 + strangers), hexid(rng, size)))
    for _ in range(pick(rng, [0, 0, 0, 0, 1, 2])):
        all_prs.append(pull_of(rng, next(numbers), hexid(rng, size), 'open', REPO, default_branch, pick(rng, owner_ids + strangers), hexid(rng, size)))
    for _ in range(pick(rng, [0, 0, 1, 3])):
        all_prs.append(pull_of(rng, next(numbers), hexid(rng, size), 'open', REPO, default_branch, pick(rng, owner_ids + strangers), hexid(rng, size), spoil=True))
    open_prs = [p for p in all_prs if p['state'] == 'open']
    # the order in which GitHub lists the pull requests of a branch, and the open ones of the repository, is not the order of the numbers: the program sorts
    for held in looked.values(): rng.shuffle(held['prs'])
    rng.shuffle(open_prs)
    return {'kind': 'decide', 'repo': REPO, 'default_branch': default_branch, 'owners': OWNERS, 'entries': entries, 'open_prs': open_prs, 'looked': looked, 'cap': ref.CAP}


def revert_scenario(rng):
    commit = hexid(rng, pick(rng, [40, 40, 64]))
    pr = pull_of(rng, rng.randint(1, 99), commit, pick(rng, ['open', 'closed', 'merged']), REPO, 'main', 1001, hexid(rng, 40), spoil=rng.random() < 0.6)
    return {'kind': 'revert', 'repo': REPO, 'default_branch': 'main', 'pr': pr}


def names_scenario(rng): return {'kind': 'names', 'commit': hexid(rng, pick(rng, [40, 64]))}


def args_scenario(rng):
    base = pick(rng, [['plan', '--repo', 'owner/name'], ['open', '--repo', 'owner/name'], ['plan', '--repo', 'owner/name', '--dry-run'], ['open', '--repo', 'o/r', '--dry-run'],
                      ['--repo', 'a/b', 'open'], ['open', '--dry-run', '--repo', 'a/b'], ['merge', '--repo', 'a/b'], ['plan'], [], ['open', '--repo', 'a/b', '--force'], ['open', '--repo', 'a/b', '--dry-run', '--dry-run'],
                      ['open', '--repo', 'a/b', '--repo', 'c/d'], ['open', '--repo'], ['plan', 'x', '--repo', 'a/b'], ['plan', '--repo=a/b'], ['plan', '--repo', '--dry-run'], ['plan', '--repo', ''],
                      ['plan', '--repo', 'a/b', 'extra'], ['open', '--dry-run', '--repo', 'a/b', '--dry-run'], ['Plan', '--repo', 'a/b'], ['plan', '--dry-run'], ['--dry-run', 'plan', '--repo', 'a/b'],
                      ['plan', '--repo', 'a/b', '--repo'], ['open', '--repo', 'a/b', '--repo', 'a/b']])
    return {'kind': 'args', 'argv': base}


WHITES = ['a b', ' ', 'a\tb', 'a\nb', 'a\u00a0b', 'a\u2028b', 'a\ufeffb', 'a\u3000b', 'a\u1680b', 'a\u200ab', 'a\u180eb', 'a\u200bb', 'a\u0085b', 'a\u001cb']
REPOS = ['owner/name', 'a/b', 'o/r', 'a-b_c.d/e.f-g_h', 'a', 'a/b/c', '/b', 'a/', 'a/..', '../b', './b', 'a/.', 'a b/c', 'a/b c', 'a/b\n', 'a\u00e9/b', 'a/' + 'x' * 100, 'a/' + 'x' * 101, 'x' * 100 + '/b', 'x' * 101 + '/b', 'a//b', '']


def start_scenario(rng):
    """A command line and an environment: what stops the run before it asks anything (or that nothing does). The words that stop it are one of six."""
    argv = [pick(rng, ['plan', 'open', 'open', 'plan', 'merge']), '--repo', pick(rng, REPOS)] + pick(rng, [[], [], ['--dry-run']])
    if rng.random() < 0.08: argv = pick(rng, [[], ['--repo', 'a/b'], ['plan'], ['plan', '--repo']])
    def token(): return pick(rng, ['ghs_' + hexid(rng, 20)] * 6 + [None, '', pick(rng, WHITES), 'a-b', 'x' * 400])
    env = {'GITHUB_TOKEN': token(), 'RECORD_KEEPER_TOKEN': token(), 'GITHUB_EVENT_NAME': pick(rng, ['schedule', 'workflow_dispatch', 'schedule', 'push', 'pull_request', '', None, 'Schedule', 'schedule '])}
    return {'kind': 'start', 'argv': argv, 'env': env}


def main():
    d, count, seed = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
    os.makedirs(d, exist_ok=True)
    out = []
    makers = [(decide_scenario, 40), (body_scenario, 24), (differences_scenario, 14), (revert_scenario, 12), (names_scenario, 4), (args_scenario, 6), (start_scenario, 10)]
    for i in range(count):
        rng = random.Random(seed * 1000003 + i)
        make = rng.choices([m for m, _ in makers], [w for _, w in makers])[0]
        s = make(rng)
        s['id'] = i
        out.append(s)
    json.dump(out, open(os.path.join(d, 'scenarios.json'), 'w'))
    print('%d scenarios in %s' % (len(out), d))


main()
