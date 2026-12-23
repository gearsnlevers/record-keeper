"""A second implementation of the part of docs/revert.md that opens the pull requests ("The program `revert.mjs`", from "What the program reads" to "The branch, the
title and the body"), written from the page and sharing no code with revert.mjs. It has no I/O, no GitHub, no git and no clock: the decisions of a run are functions of
what the run read, and the writes are a model that a script of events drives.

    parse_args(argv)                     ('ok', {command, repo, dryRun}) or ('usage',)
    repo_ok(text)                        whether text is `owner/name`
    branch_of(id), title_of(id), marker_of(id)
    revert_of(pr, repo, default_branch)  the full id that a revert pull request is for, or None when the pull request is not one
    counts_line, decide(...)             the plan line, the count, and for each candidate its row (1 to 7) with what the row needs
    row_words(...)                       the words of a row
    differences(read, expected)          the five differences that the commit read back can have (step 6.3)
    render_body(entry, texts, approvals) the body of a pull request, word for word, within the limit
    push_args(...), push_env(...)        the arguments and the added environment of the one push
    run(world)                           the lines, the exit status, the output and the writes of a whole run, for a script of events

Where the page says nothing the functions do not invent: they answer `None` (a line whose words the page does not give is `None` in a list of lines, so that a
comparison knows that a line stands there and does not compare its words), and `SILENT` below lists what the page leaves to the program.

Readings that the page leaves open, taken in the narrowest way (each is in the report of the slice):
- `and N more` of the violation lines is a line of its own, `and N more`, after the last violation line shown;
- the paths of a text are joined with ", " and the cut after ten is " and N more" with no comma, as the plan words them;
- the body has no line feed at its end that a comparison needs to know of: render_body gives it without one;
- of the rows, the first that applies wins: a branch that is at the planned commit with no pull request (row 4) gets its pull request also when the three places are
  used, and takes a place; row 7 needs a place;
- the limit that row 6 names is the limit (3), not the number of the pull requests that are open;
- the suffix ` (by account <id>, who is not an owner)` stands at the end of the line of its row;
- `its branch is at <id>` of row 1 is the head of the pull request, which is where the branch is when the pull request is read."""
import base64, os, re, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from audit_effects_ref import printable

CAP = 3                  # revert pull requests open at once
LOOKED_AT = 50           # candidates looked at in a run
PAGES = 50               # pages of open pull requests that are read, of PER_PAGE
PER_PAGE = 100
BODY_MAX = 60000         # characters of a body
TEN = 10                 # violations, paths and acts in a text
ANSWER_MAX = 200         # characters of an answer that is printed
WAIT = 5                 # seconds before the look after a 5xx
BOT = 'github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com>'
FULL_ID = re.compile(r'(?:[0-9a-f]{40}|[0-9a-f]{64})')
BRANCH = re.compile(r'record-keeper/revert-([0-9a-f]{12})')
RECORD_FILE = re.compile(r'[0-9]{4}-[a-z0-9]+(?:-[a-z0-9]+)*\.md')   # docs/record-format.md: "Record file"
OWNER_REPO = re.compile(r'[A-Za-z0-9._-]+/[A-Za-z0-9._-]+')

# What the page leaves to the program: the builder lists it, the fixtures do not hold it.
SILENT = {
    'usage': 'the words and the exit status of the usage',
    'repo-form': 'what exactly `owner/name` allows; the order, the repeats and the `--repo=` form of the options',
    'cannot-run': 'the reason after `revert: cannot run:`; the exit status of a failure before the first write is 2 only for the preconditions that step 1 names',
    'named-open': 'the words of the line for an open revert pull request of a commit that is not a candidate, but for the worked one (the plan says later-change)',
    'row-4-dry': 'the words of the dry run for a branch at the planned commit (row 4)',
    'plan-last': 'the last line of `plan` without --dry-run',
    'extra-reasons': 'the reasons of the read-back that the page does not list',
    'and-more': 'the shape of the line `and N more` of the violation lines (a bullet or none)',
    'final-line-feed': 'whether the body ends with a line feed',
    'no-approvals-line': 'a built commit that carries acts and a check that prints no approvals line',
    'too-long-with-no-violation': 'a body that is over the limit with no violation line left to drop',
    'empty-detail-no-paths': 'a violation line of a violation that has no path',
}


def key_bytes(text): return text.encode('utf-8', 'surrogateescape')


# ---- the words of a text of the repository ------------------------------------------------------------------------------------------------------
def safe(text):
    """The text of a repository as GitHub shows it: what `printable` writes, then a backtick as \\u{60} and an @ as \\u{40}."""
    return printable(text).replace('`', '\\u{60}').replace('@', '\\u{40}')


def span(text): return '`' + safe(text) + '`'


def cut(items):
    """The first ten items joined with ", ", and ` and N more` for the rest."""
    return ', '.join(items[:TEN]) + (' and %d more' % (len(items) - TEN) if len(items) > TEN else '')


def spans(paths): return cut([span(p) for p in paths])


def line_of(text, limit):
    """A text of an answer on one line, through `printable`, the first `limit` characters (the cut is made on the text that was read)."""
    return printable(' '.join(text.split())[:limit])


# ---- the names ---------------------------------------------------------------------------------------------------------------------------------
def branch_of(commit): return 'record-keeper/revert-' + commit[:12]
def title_of(commit): return 'revert: ' + commit[:12]
def marker_of(commit): return '<!-- record-keeper:revert ' + commit + ' -->'


def revert_of(pr, repo, default_branch):
    """The full id of the commit that a pull request is a revert pull request for, or None. All of these: its head is a branch of this repository, the branch is
    `record-keeper/revert-` and 12 lower-case hex digits, its base is the default branch, and the first line of its body is exactly the marker of a full id that starts
    with those 12 digits. A title is never read. `pr`: head_repo, head_ref, base_ref, body (None or a text)."""
    if pr['head_repo'] != repo: return None
    made = BRANCH.fullmatch(pr['head_ref'] or '')
    if made is None or pr['base_ref'] != default_branch: return None
    body = pr['body']
    if not isinstance(body, str): return None
    first = body.split('\n', 1)[0]
    prefix, suffix = '<!-- record-keeper:revert ', ' -->'
    if not (first.startswith(prefix) and first.endswith(suffix)) or len(first) < len(prefix) + len(suffix): return None
    commit = first[len(prefix):len(first) - len(suffix)]
    if FULL_ID.fullmatch(commit) is None or commit[:12] != made.group(1): return None
    return commit


# ---- the command line --------------------------------------------------------------------------------------------------------------------------
def parse_args(argv):
    """`plan|open --repo <owner/name> [--dry-run]`; anything else is the usage."""
    if not argv or argv[0] not in ('plan', 'open'): return ('usage',)
    repo, dry, i = None, False, 1
    while i < len(argv):
        if argv[i] == '--repo' and repo is None and i + 1 < len(argv):
            repo = argv[i + 1]
            i += 2
        elif argv[i] == '--dry-run' and not dry:
            dry = True
            i += 1
        else:
            return ('usage',)
    if repo is None: return ('usage',)
    return ('ok', {'command': argv[0], 'repo': repo, 'dryRun': dry})


def repo_ok(text): return OWNER_REPO.fullmatch(text) is not None and text.count('/') == 1 and not any(p in ('.', '..') for p in text.split('/'))


# ---- the five differences of the read-back (step 6.3) --------------------------------------------------------------------------------------------
REASONS = ['the commit has not exactly the tip as its parent', 'the tree is not the tree that the check judged', 'the identity or the date is not the one of the plan',
           'the message is not the subject of the plan', 'the commit changes %d path(s) that are not in the restore set']


def allowed_path(path, restore):
    """A path that differs from the tip may be a path of the restore set, a path under one, or a file that stood in the way of one."""
    return any(path == r or path.startswith(r + '/') or r.startswith(path + '/') for r in restore)


def differences(read, expected):
    """read: parents, tree, author, committer ('Name <email> seconds zone'), message (without its last line feed), changed (the paths that differ from the tip).
    expected: tip, tree (built.tree), date ('seconds zone' of the committer of the tip), commit (the id that is reverted), restore."""
    out = []
    if read['parents'] != [expected['tip']]: out.append(REASONS[0])
    if read['tree'] != expected['tree']: out.append(REASONS[1])
    who = BOT + ' ' + expected['date']
    if read['author'] != who or read['committer'] != who: out.append(REASONS[2])
    if read['message'] != title_of(expected['commit']): out.append(REASONS[3])
    extra = sum(1 for p in read['changed'] if not allowed_path(p, expected['restore']))
    if extra: out.append(REASONS[4] % extra)
    return out


# ---- the body ---------------------------------------------------------------------------------------------------------------------------------
def standing_of(entry): return [v for v in entry['violations'] if v['state'] == 'standing']


def puts_sentence(entry):
    restore, left = entry['restore'], entry['leftAlone']
    if entry['parent'] is None: where = 'in the empty tree, which a commit with no first parent is judged against'
    else: where = 'at %s, the first parent of commit %s' % (entry['parent'][:12], entry['commit'])
    text = 'This pull request puts %s back as %s %s.' % (spans(restore), 'it was' if len(restore) == 1 else 'they were', where)
    if left: text += ' It leaves %s alone.' % spans(left)
    return text


def violation_line(v, texts):
    text = '- [%s] %s' % (v['rule'], texts[v['rule']])
    if v['detail']: text += ' (%s)' % span(v['detail'])
    return text + ': ' + spans(v['paths'])


def verdict(entry, approvals):
    """approvals: None, or {login, line}: the line that `check-pr` prints for the built commit, and the account of the token. None when the page does not say."""
    acts = entry['built']['acts']
    if not acts: return 'The check accepts this pull request, and it carries no act, so it needs no approval.'
    if approvals is None: return None
    carried = cut(['%s %s' % (a['kind'], span(a['path'])) for a in acts])
    return ('The check accepts this pull request, and it carries the act%s %s, which the owners must approve. As the check counts them for this pull request, with %s as its author: `%s`'
            % ('' if len(acts) == 1 else 's', carried, safe(approvals['login']), safe(approvals['line'])))


def exits_line(entry):
    meant = all(v['file'] is not None and RECORD_FILE.fullmatch(v['file']) for v in standing_of(entry))
    return ('If the change was meant, do not merge this pull request: add a note that names the commit to the Known deviations of the record, and close it.' if meant
            else 'If you do not want this revert, close this pull request.') + ' No other pull request is opened for this commit.'


def render_body(entry, texts, approvals, limit=BODY_MAX, bullet=False):
    """The body of the pull request of an offered entry, without a line feed at its end. At most ten violation lines and then `and N more`; over the limit the
    violation lines are dropped from the end, one at a time, and the line says how many are not shown. None when the page does not say what the body is (a body that is
    over the limit with no violation line left to drop). `bullet`: the other reading of the page, in which the line `and N more` of the violation lines has a bullet."""
    standing = standing_of(entry)
    verdict_line = verdict(entry, approvals)
    if verdict_line is None: return None
    shown = min(len(standing), TEN)
    while True:
        lines = [marker_of(entry['commit']), '', puts_sentence(entry), '', 'What the audit of the default branch found at that commit:', '']
        lines += [violation_line(v, texts) for v in standing[:shown]]
        if shown < len(standing): lines.append(('- and %d more' if bullet else 'and %d more') % (len(standing) - shown))
        lines += ['', verdict_line, '', exits_line(entry), '', 'Made by the Record Keeper revert workflow. It never merges, approves or pushes to the default branch.']
        text = '\n'.join(lines)
        if len(text) <= limit: return text
        if shown == 0: return None
        shown -= 1


# ---- the push -----------------------------------------------------------------------------------------------------------------------------------
def push_args(remote, branch, commit):
    """The arguments of the one push, and no others. The expectation after the colon is empty: the push can only create the branch."""
    return ['push', '--force-with-lease=refs/heads/%s:' % branch, remote, '%s:refs/heads/%s' % (commit, branch)]


def push_env(address, token):
    """What the push adds to the environment: the token in one header that is for the address of the repository, and no prompt."""
    header = 'Authorization: basic ' + base64.b64encode(('x-access-token:' + token).encode()).decode()
    return {'GIT_CONFIG_COUNT': '1', 'GIT_CONFIG_KEY_0': 'http.%s/.extraheader' % address, 'GIT_CONFIG_VALUE_0': header, 'GIT_TERMINAL_PROMPT': '0'}


# ---- the decisions of a run (step 5) -----------------------------------------------------------------------------------------------------------
def counts_line(entries):
    n = {s: sum(1 for e in entries if e['status'] == s) for s in ('offered', 'not-possible', 'undone', 'excused')}
    return 'plan: %d offered, %d not possible, %d undone, %d excused' % (n['offered'], n['not-possible'], n['undone'], n['excused'])


def decide(entries, owners, open_prs, looked, repo, default_branch, cap=CAP, limit_first=False):
    """The decisions of step 5.
    entries: the entries of the plan, newest first. owners: [{login, id}]. open_prs: the open pull requests of the repository that were read (head_repo, head_ref,
    base_ref, body, number, user, head). looked: {commit: {'branch': the id the exact branch is at or None, 'prs': the pull requests of its branch in every state, each
    with `state` ('open', 'merged' or 'closed') and the fields above}} for the first 50 candidates.
    Returns {'counts', 'open', 'limit', 'rows': [{commit, row, ...}], 'more', 'named': [{number, commit, user}]}. A row: 1 (number, stale: the id of the branch or
    None, stranger: the id of the account or None), 2 or 3 (number), 4 (branch), 5 (branch), 6, 7."""
    candidates = [e for e in entries if e['status'] == 'offered']
    open_reverts = [p for p in open_prs if revert_of(p, repo, default_branch) is not None]
    place = max(0, cap - len(open_reverts))
    owner_ids = {o['id'] for o in owners}
    rows = []
    for entry in candidates[:LOOKED_AT]:
        commit, planned = entry['commit'], entry['built']['commit']
        held = looked[commit]
        ours = [p for p in held['prs'] if revert_of(p, repo, default_branch) == commit]
        row = {'commit': commit}
        for state, number in (('open', 1), ('merged', 2), ('closed', 3)):
            found = [p for p in ours if p['state'] == state]
            if found:
                row.update(row=number, number=found[0]['number'])
                if number == 1:
                    row['stale'] = found[0]['head'] if found[0]['head'] != planned else None
                    row['stranger'] = found[0]['user'] if found[0]['user'] not in owner_ids else None
                break
        else:
            if held['branch'] == planned and not (limit_first and place <= 0):   # limit_first: the other reading, in which the cap keeps row 4 back
                row.update(row=4, branch=held['branch'])
                place -= 1
            elif held['branch'] is not None and held['branch'] != planned:
                row.update(row=5, branch=held['branch'])
            elif place > 0:
                row.update(row=7)
                place -= 1
            else:
                row.update(row=6)
        rows.append(row)
    named = []
    asked = {e['commit'] for e in candidates}
    for pr in open_reverts:
        commit = revert_of(pr, repo, default_branch)
        if commit not in asked: named.append({'number': pr['number'], 'commit': commit, 'user': pr['user']})
    by_commit = {e['commit']: e for e in entries}
    for item in named:
        item['plan'] = by_commit.get(item['commit'])
        item['stranger'] = item['user'] not in owner_ids
    return {'counts': counts_line(entries), 'open': len(open_reverts), 'limit': cap, 'rows': rows, 'more': max(0, len(candidates) - LOOKED_AT), 'named': named}


def row_words(row, entry, cap, dry):
    """The words after `<12 hex digits>: ` for a row, or None when the page does not word it (the dry run of row 4). `row` as decide gives it, plus `number` for row 4
    when the pull request was made."""
    kind, planned = row['row'], entry['built']['commit']
    if kind == 1:
        text = 'pull request #%d is open already' % row['number']
        if row['stale'] is not None: text += '; its branch is at %s, not at the planned commit %s: left alone' % (row['stale'][:12], planned[:12])
        if row['stranger'] is not None: text += ' (by account %s, who is not an owner)' % row['stranger']
        return text
    if kind == 2: return 'pull request #%d was merged and the violation stands again: not opened again' % row['number']
    if kind == 3: return 'pull request #%d was closed without a merge: not opened again' % row['number']
    if kind == 4:
        if dry: return None
        return 'branch %s is at the planned commit and has no pull request: opened pull request #%d' % (branch_of(entry['commit']), row['number'])
    if kind == 5:
        return ('branch %s exists at %s and has no pull request of this commit; the planned commit is %s: left as it is'
                % (branch_of(entry['commit']), row['branch'][:12], planned[:12]))
    if kind == 6: return 'not opened: %d revert pull requests are open (the limit)' % cap
    if dry: return 'would push %s (%s) and open a pull request' % (branch_of(entry['commit']), planned[:12])
    return 'pushed %s (%s) and opened pull request #%d' % (branch_of(entry['commit']), planned[:12], row['number'])


def named_words(item):
    """The line of an open revert pull request of a commit that is not a candidate. The page words one: the plan says later-change, the author is an owner."""
    plan = item['plan']
    if plan is not None and plan['status'] == 'not-possible' and plan['reason']['code'] == 'later-change' and not item['stranger']:
        return 'pull request #%d is open for %s, for which the plan says: %s: left alone' % (item['number'], item['commit'][:12], plan['reason']['text'])
    return None


# ---- a whole run ------------------------------------------------------------------------------------------------------------------------------
def run(world):
    """The lines (a line that the page does not word is None), the exit status, the one word for $GITHUB_OUTPUT (plan only) and the writes of a run.
    world: setting ('report' or 'pull-request'), command, dry_run, repo, default_branch, tip, owners, entries, open_prs, looked, cap, remote,
    texts, approvals ({commit: {login, line}} for the commits whose built commit carries acts), address and token (what the header of the push is made of), script.
    script: a list with an item for each write that the run makes (the commits of rows 4 and 7, in plan order); an item may have
      tip       the id that GitHub gives for the tip before this write (the id of the start when it is left out)
      second    the id that the branch is at when the program looks at it again before the push (row 7), or None (left out: None)
      readback  the differences that the commit read back has: a subset of the five, as a list of 0..4 and ('paths', n)
      push      'ok' (left out) or {'refused': the answer of git, 'after': the id the branch is at afterwards or None}
      create    {'answers': [the first answer, the second], 'found': the number of the pull request that the look after a 5xx finds, or None}
                an answer: {'status': 201, 'number': n}, {'status': 5xx or 4xx, 'answer': text} or {'lost': True}
    """
    tip12 = world['tip'][:12]
    dry = world['command'] == 'plan' or world['dry_run']
    out = {'lines': [], 'exit': 0, 'output': None, 'writes': []}
    head = 'revert: %s (the settings of the default branch at %s)' % (world['setting'], tip12)
    if world['setting'] == 'report':
        out['lines'] = [head, 'revert: report: nothing to do']
        if world['command'] == 'plan': out['output'] = 'write=no'
        return out
    cap = world.get('cap', CAP)
    decided = decide(world['entries'], world['owners'], world['open_prs'], world['looked'], world['repo'], world['default_branch'], cap, world.get('limit_first', False))
    by_commit = {e['commit']: e for e in world['entries']}
    lines = [head, decided['counts'], 'open revert pull requests: %d (the limit is %d)' % (decided['open'], cap)]
    writes = [r for r in decided['rows'] if r['row'] in (4, 7)]
    if world['command'] == 'plan': out['output'] = 'write=yes' if writes and not world['dry_run'] else 'write=no'
    results = {}
    opened, stopped, last = 0, None, None
    if not dry:
        script, index = world.get('script') or [], 0
        for row in writes:
            commit = row['commit']
            entry = by_commit[commit]
            if stopped is not None:
                results[commit] = 'not written: ' + ('the default branch moved' if stopped == 'moved' else 'the run stopped')
                continue
            step = script[index] if index < len(script) else {}
            index += 1
            if step.get('tip', world['tip']) != world['tip']:
                stopped = 'moved'
                results[commit] = 'not written: the default branch moved'
                continue
            branch = branch_of(commit)
            if row['row'] == 7 and step.get('second') is not None:
                results[commit] = 'branch %s appeared: left as it is' % branch
                continue
            if step.get('readback'):
                why = [REASONS[i] if isinstance(i, int) else REASONS[4] % i[1] for i in step['readback']]
                results[commit] = 'refused to push: ' + '; '.join(why)
                stopped = 'commit'
                continue
            if row['row'] == 7:
                push = step.get('push', 'ok')
                out['writes'].append({'push': push_args(world['remote'], branch, entry['built']['commit']), 'env': push_env(world['address'], world['token'])})
                if push != 'ok':
                    if push.get('after') is not None:
                        results[commit] = 'branch %s appeared: left as it is' % branch
                        continue
                    results[commit] = 'the push was refused: ' + line_of(push['refused'], ANSWER_MAX)
                    stopped = 'write'
                    continue
            number, failed = create(world, entry, step.get('create') or {'answers': [{'status': 201, 'number': 1}]}, out['writes'])
            if failed is not None:
                results[commit] = 'the pull request was refused: ' + failed
                stopped = 'write'
                continue
            row['number'] = number
            opened += 1
    for row in decided['rows']:
        commit = row['commit']
        if commit in results: lines.append('%s: %s' % (commit[:12], results[commit]))
        else:
            text = row_words(row, by_commit[commit], cap, dry)
            lines.append(None if text is None else '%s: %s' % (commit[:12], text))
    if decided['more']: lines.append('and %d more offered commits are not looked at in this run' % decided['more'])
    for item in decided['named']:
        text = named_words(item)
        lines.append(None if text is None else text)
    if dry: last = 'dry run: nothing was written' if world['dry_run'] else None
    elif stopped is None: last = 'done: %d opened' % opened
    elif stopped == 'moved': last = 'the default branch moved while the run was going: nothing more was written (%d opened); the next run plans again' % opened
    elif stopped == 'commit': last = 'the run stopped at the first commit that was refused: nothing more was written (%d opened)' % opened
    else: last = 'the run stopped at the first write that was refused: nothing more was written (%d opened)' % opened
    lines.append(last)
    out['lines'] = lines
    out['exit'] = 1 if stopped in ('commit', 'write') else 0
    return out


def create(world, entry, plan, writes):
    """The creation of a pull request (step 6.5): (the number, None) or (None, the text that follows `the pull request was refused: `)."""
    commit = entry['commit']
    payload = {'title': title_of(commit), 'body': render_body(entry, world['texts'], world['approvals'].get(commit)), 'head': branch_of(commit), 'base': world['default_branch'],
               'maintainer_can_modify': False}
    answers = list(plan['answers'])
    writes.append({'post': payload})
    first = answers[0]
    if not first.get('lost') and 200 <= first['status'] < 300: return first['number'], None
    if not first.get('lost') and first['status'] < 500: return None, line_of(first['answer'], ANSWER_MAX)
    writes.append({'wait': WAIT})
    writes.append({'look': branch_of(commit)})
    if plan.get('found') is not None: return plan['found'], None
    second = answers[1]
    writes.append({'post': payload})
    if not second.get('lost') and 200 <= second['status'] < 300: return second['number'], None
    return None, line_of(second.get('answer', ''), ANSWER_MAX)
