"""A second implementation of the part of docs/revert.md that opens the pull requests ("The program `revert.mjs`", from "What the program reads" to "The branch, the
title and the body"), written from the page and sharing no code with revert.mjs. It has no I/O, no GitHub, no git and no clock: the decisions of a run are functions of
what the run read, and the writes are a model that a script of events drives.

    parse_args(argv)                     ('ok', {command, repo, dryRun}) or ('usage',)
    repo_ok(text), token_ok(text)        whether text is `owner/name`, and whether a token is one word
    start_refusal(command, repo, dry, env)  the reason that a run does not start (step 1, before any request), or None
    branch_of(id), title_of(id), marker_of(id)
    revert_of(pr, repo, default_branch)  the full id that a revert pull request is for, or None when the pull request is not one
    counts_line, decide(...)             the plan line, the count, and for each candidate its row (1 to 7) with what the row needs
    row_words(...), named_words(...)     the words of a row, and of an open pull request of a commit that is no candidate
    differences(read, expected)          the reasons that the commit read back is not the commit of the plan (step 6.3)
    render_body(entry, texts, approvals) the body of a pull request, word for word, within the limit
    push_args(...), push_env(...)        the arguments and the added environment of the one push
    run(world)                           the lines, the exit status, the output and the writes of a whole run, for a script of events

Every place where the page was silent when this file was first written is settled now, and the page says what the program does there. The rules, in the order in which they
are found below:
- a text of an answer or of the repository that a line holds is made one line: white space (what `\\s` of JavaScript reads as white space) is collapsed into one space and
  trimmed at both ends, `printable` is applied, and then the text is cut to its limit (200 characters; 400 for the words of the plan; 300 for the reason of `cannot run`).
  The cut counts the characters of the text that `printable` made, and a character that is outside the Basic Multilingual Plane counts for two, as it does for JavaScript:
  this file cuts by the characters of Python, so no case puts a character of that kind near a cut;
- the rows are read in order, and a branch at the planned commit with no pull request (row 4) counts against the limit like row 7: when no place is left it is not made,
  and the line is the one of row 6, which names the limit and not the number of the pull requests that are open;
- of the pull requests of a commit in one state, the lowest number is the one that is named; a pull request is stale when its own head is not the planned commit;
- an open revert pull request that belongs to no commit that is shown as open is named after the lines of the commits, lowest number first, with what the plan says of its
  commit (which also holds for a candidate after the 50th);
- a violation line that has no path ends with its colon and a space, and a detail that is empty has no parentheses;
- the lines `and N more` of the violation lines have a bullet, and the cut of a list of names is ` and N more`;
- a body that is over its limit loses violation lines from the end, one at a time, and then names fewer paths, down to one, and with none of these there is no body;
- the verdict says `act` for one act and `acts` for more; the body has no line feed at its end."""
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
PLAN_MAX = 400           # characters of the words of the plan for an open pull request that is no candidate
CANNOT_MAX = 300         # characters of the reason that a run cannot start
WAIT = 5                 # seconds before the look after a 5xx
BOT = 'github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com>'
FULL_ID = re.compile(r'(?:[0-9a-f]{40}|[0-9a-f]{64})')
BRANCH = re.compile(r'record-keeper/revert-([0-9a-f]{12})')
RECORD_FILE = re.compile(r'[0-9]{4}-[a-z0-9]+(?:-[a-z0-9]+)*\.md')   # docs/record-format.md: "Record file"
OWNER_REPO = re.compile(r'[A-Za-z0-9._-]{1,100}/[A-Za-z0-9._-]{1,100}')
EVENTS = ('schedule', 'workflow_dispatch')
USAGE = 'Usage:\n  revert.mjs plan --repo <owner/name> [--dry-run]\n  revert.mjs open --repo <owner/name> [--dry-run]\n'
PUSH_CONFIG = ['-c', 'core.hooksPath=/dev/null', '-c', 'credential.helper=', '-c', 'core.fsmonitor=false']

# the characters that JavaScript reads as white space
WHITE = '\t\n\v\f\r \u00a0\u1680' + ''.join(chr(c) for c in range(0x2000, 0x200b)) + '\u2028\u2029\u202f\u205f\u3000\ufeff'
WHITE_RUN = re.compile('[' + re.escape(WHITE) + ']+')


def key_bytes(text): return text.encode('utf-8', 'surrogateescape')


# ---- the words of a text of the repository ------------------------------------------------------------------------------------------------------
def safe(text):
    """The text of a repository as GitHub shows it: what `printable` writes, then a backtick as \\u{60} and an @ as \\u{40}."""
    return printable(text).replace('`', '\\u{60}').replace('@', '\\u{40}')


def span(text): return '`' + safe(text) + '`'


def cut(items, most=TEN):
    """The first `most` items joined with ", ", and ` and N more` for the rest."""
    return ', '.join(items[:most]) + (' and %d more' % (len(items) - most) if len(items) > most else '')


def spans(paths, most=TEN): return cut([span(p) for p in paths], most)


def said(text, limit=ANSWER_MAX):
    """A text on one line: white space collapsed and trimmed, `printable`, and the first `limit` characters of that."""
    return printable(WHITE_RUN.sub(' ', text).strip(WHITE))[:limit]


# ---- the names ---------------------------------------------------------------------------------------------------------------------------------
def branch_of(commit): return 'record-keeper/revert-' + commit[:12]
def title_of(commit): return 'revert: ' + commit[:12]
def marker_of(commit): return '<!-- record-keeper:revert ' + commit + ' -->'


def revert_of(pr, repo, default_branch):
    """The full id of the commit that a pull request is a revert pull request for, or None. All of these: its head is a branch of this repository (the name of the
    repository is compared without regard to capital letters), the branch is `record-keeper/revert-` and 12 lower-case hex digits, its base is the default branch, and the
    first line of its body (the text up to the first line feed) is exactly the marker of a full id that starts with those 12 digits. A title is never read.
    `pr`: head_repo, head_ref, base_ref, body (None or a text)."""
    if not isinstance(pr['head_repo'], str) or pr['head_repo'].lower() != repo.lower(): return None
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


# ---- the command line, and the preconditions that stop a run before it asks anything ----------------------------------------------------------------
def parse_args(argv):
    """`plan|open` and then, in any order, `--repo <value>` once (the value is the next word, whatever it is) and `--dry-run` once; anything else is the usage."""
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


def repo_ok(text):
    """`owner/name`: two names of 1 to 100 letters, digits, dots, hyphens and underscores, and neither is `.` or `..`."""
    return OWNER_REPO.fullmatch(text) is not None and not any(p in ('.', '..') for p in text.split('/'))


def token_ok(text): return isinstance(text, str) and text != '' and WHITE_RUN.search(text) is None


def start_refusal(command, repo, dry, env):
    """The reason that a run does not start, or None: the first of these that holds. The repository is `owner/name`; GITHUB_TOKEN is one word; `open` runs for the events
    `schedule` and `workflow_dispatch` only (a dry run of `open` too); and a run that writes has RECORD_KEEPER_TOKEN, one word."""
    if not repo_ok(repo): return '--repo must be owner/name'
    if not token_ok(env.get('GITHUB_TOKEN')): return 'GITHUB_TOKEN is not set, or has white space in it'
    if command == 'open' and env.get('GITHUB_EVENT_NAME') not in EVENTS: return 'open runs for the events schedule and workflow_dispatch only'
    if command == 'open' and not dry and not token_ok(env.get('RECORD_KEEPER_TOKEN')): return 'RECORD_KEEPER_TOKEN is not set, or has white space in it'
    return None


def hide(text, secrets):
    """A line with every token taken out: the text of each token (and the text of the header that carries the secret, in base64) is written `***` wherever it occurs, and the
    start of a token, of eight characters or more, that a cut left at the end of the line is written `***` as well."""
    wanted = [s for s in secrets if isinstance(s, str) and s != '']
    out = text
    for secret in wanted: out = out.replace(secret, '***')
    for secret in wanted:
        for length in range(min(len(secret) - 1, len(out)), 7, -1):
            if out.endswith(secret[:length]):
                out = out[:len(out) - length] + '***'
                break
    return out


def secrets_of(env):
    """The texts that a run takes out of every line: the read token, the write token and the base64 of `x-access-token:<the write token>`."""
    github, write = env.get('GITHUB_TOKEN'), env.get('RECORD_KEEPER_TOKEN')
    return [github, write] + ([base64.b64encode(('x-access-token:' + write).encode()).decode()] if isinstance(write, str) else [])


def cannot_run(reason, lines, secrets=()):
    """What a run that cannot run says: the lines that it printed before, and on the error output `revert: cannot run: <the reason, cut to 300 characters>`; exit 2. Both go
    through `hide` (the lines too: a run that printed lines has tokens, and they are taken out of them as of every line)."""
    return {'lines': [hide(line, secrets) for line in lines], 'exit': 2, 'output': None, 'writes': [], 'stderr': hide('revert: cannot run: ' + said(reason, CANNOT_MAX), secrets) + '\n'}


def checkout_refusal(checkout, tip):
    """The reason that the working directory is not the clean tip of the default branch, or None. checkout: {'state': 'clean' | 'none' | 'dirty' | 'moved', 'head'}."""
    state = checkout.get('state', 'clean')
    if state == 'none': return 'the working directory is not a repository that git can read'
    if state == 'moved': return 'the checkout is not the tip of the default branch: HEAD is %s and the tip is %s' % (checkout['head'][:12] if checkout.get('head') else 'not a commit', tip[:12])
    if state == 'dirty': return 'the checkout has changes that are not committed'
    return None


def address_of(printed):
    """The address of the push: what `git remote get-url --push origin` prints, without its final line feed and without the slashes at its end; None when there is none
    that the push can use (no text, or a line feed or a NUL in it)."""
    text = printed[:-1] if printed.endswith('\n') else printed
    if text == '' or '\n' in text or '\0' in text: return None
    return text.rstrip('/')


# ---- the reasons of the read-back (step 6.3) --------------------------------------------------------------------------------------------------------
REASONS = ['the commit has not exactly the tip as its parent', 'the tree is not the tree that the check judged', 'the identity or the date is not the one of the plan',
           'the message is not the subject of the plan', 'the commit has a field that the commit of the plan has not', 'the commit changes %d path(s) that are not in the restore set']


def allowed_path(path, restore):
    """A path that differs from the tip may be a path of the restore set, a path under one, or a file that stood in the way of one."""
    return any(path == r or path.startswith(r + '/') or r.startswith(path + '/') for r in restore)


def differences(read, expected):
    """read: parents, tree, author, committer ('Name <email> seconds zone'), message (the text of the message as the commit holds it, with its line feed), other (how many
    lines of the header are none of the one tree, the parents, the one author and the one committer: a second tree, a signature, an encoding), changed (the paths that differ
    from the tip). expected: tip, tree (built.tree), date ('seconds zone' of the committer of the tip), commit (the id that is reverted), restore.
    The reasons, in this order: the parent, the tree, the identity or date, the message, a field that the plan's commit has not, the paths."""
    out = []
    if read['parents'] != [expected['tip']]: out.append(REASONS[0])
    if read['tree'] != expected['tree']: out.append(REASONS[1])
    who = BOT + ' ' + expected['date']
    if read['author'] != who or read['committer'] != who: out.append(REASONS[2])
    if read['message'] != title_of(expected['commit']) + '\n': out.append(REASONS[3])
    if read.get('other', 0) > 0: out.append(REASONS[4])
    extra = sum(1 for p in read['changed'] if not allowed_path(p, expected['restore']))
    if extra: out.append(REASONS[5] % extra)
    return out


# ---- the body ---------------------------------------------------------------------------------------------------------------------------------
def standing_of(entry): return [v for v in entry['violations'] if v['state'] == 'standing']


def puts_sentence(entry, most=TEN):
    restore, left = entry['restore'], entry['leftAlone']
    if entry['parent'] is None: where = 'in the empty tree, which a commit with no first parent is judged against'
    else: where = 'at %s, the first parent of commit %s' % (entry['parent'][:12], entry['commit'])
    text = 'This pull request puts %s back as %s %s.' % (spans(restore, most), 'it was' if len(restore) == 1 else 'they were', where)
    if left: text += ' It leaves %s alone.' % spans(left, most)
    return text


def violation_line(v, texts, most=TEN):
    """`- [RULE] words (detail): paths`; a detail that is empty has no parentheses, and a violation with no path ends with the colon and a space."""
    text = '- [%s] %s' % (v['rule'], texts[v['rule']])
    if v['detail']: text += ' (%s)' % span(v['detail'])
    return text + ': ' + spans(v['paths'], most)


def verdict(entry, approvals, most=TEN):
    """approvals: the line that `check-pr` prints for the built commit and the account of the token, {login, line}. None when the commit has acts and there is no such line."""
    acts = entry['built']['acts']
    if not acts: return 'The check accepts this pull request, and it carries no act, so it needs no approval.'
    if approvals is None: return None
    carried = cut(['%s %s' % (a['kind'], span(a['path'])) for a in acts], most)
    return ('The check accepts this pull request, and it carries the act%s %s, which the owners must approve. As the check counts them for this pull request, with %s as its author: %s'
            % ('' if len(acts) == 1 else 's', carried, safe(approvals['login']), span(approvals['line'])))


def exits_line(entry):
    """The note is named when at least one violation stands and each one that stands has a record file."""
    standing = standing_of(entry)
    meant = bool(standing) and all(v['file'] is not None and RECORD_FILE.fullmatch(v['file']) for v in standing)
    return ('If the change was meant, do not merge this pull request: add a note that names the commit to the Known deviations of the record, and close it.' if meant
            else 'If you do not want this revert, close this pull request.') + ' No other pull request is opened for this commit.'


def body_with(entry, texts, approvals, shown, most):
    """The body with the first `shown` violation lines that stand, then `- and N more` for the others, and at most `most` names in each list."""
    standing = standing_of(entry)
    lines = [marker_of(entry['commit']), '', puts_sentence(entry, most), '', 'What the audit of the default branch found at that commit:', '']
    lines += [violation_line(v, texts, most) for v in standing[:shown]]
    if shown < len(standing): lines.append('- and %d more' % (len(standing) - shown))
    lines += ['', verdict(entry, approvals, most), '', exits_line(entry), '', 'Made by the Record Keeper revert workflow. It never merges, approves or pushes to the default branch.']
    return '\n'.join(lines)


def render_body(entry, texts, approvals, limit=BODY_MAX):
    """The body of the pull request of an offered entry, without a line feed at its end, of at most `limit` characters. Ten violation lines at most and then `- and N more`.
    Over the limit, violation lines are dropped from the end, one at a time, down to none; then the lists of paths and of acts name 9, 8, ... down to 1 name each (and say
    ` and N more`), with no violation line. With none of these that fits, there is no body: None. A commit that has acts needs the approvals line (the caller refuses before)."""
    if entry['built']['acts'] and approvals is None: return None
    shown = min(len(standing_of(entry)), TEN)
    for count in range(shown, -1, -1):
        text = body_with(entry, texts, approvals, count, TEN)
        if len(text) <= limit: return text
    for most in range(TEN - 1, 0, -1):
        text = body_with(entry, texts, approvals, 0, most)
        if len(text) <= limit: return text
    return None


# ---- the push -----------------------------------------------------------------------------------------------------------------------------------
def push_args(remote, branch, commit):
    """The arguments of the one push, and no others: the three settings of git that it pins (no hook, no credential helper, no file system monitor), then the push. The
    expectation after the colon is empty: the push can only create the branch."""
    return PUSH_CONFIG + ['push', '--force-with-lease=refs/heads/%s:' % branch, remote, '%s:refs/heads/%s' % (commit, branch)]


def push_env(address, token):
    """What the push adds to the environment: the token in one header that is for the address of the repository, and no prompt."""
    header = 'Authorization: basic ' + base64.b64encode(('x-access-token:' + token).encode()).decode()
    return {'GIT_CONFIG_COUNT': '1', 'GIT_CONFIG_KEY_0': 'http.%s/.extraheader' % address, 'GIT_CONFIG_VALUE_0': header, 'GIT_TERMINAL_PROMPT': '0'}


# ---- the decisions of a run (step 5) -----------------------------------------------------------------------------------------------------------
def counts_line(entries):
    n = {s: sum(1 for e in entries if e['status'] == s) for s in ('offered', 'not-possible', 'undone', 'excused')}
    return 'plan: %d offered, %d not possible, %d undone, %d excused' % (n['offered'], n['not-possible'], n['undone'], n['excused'])


def plan_says(entry):
    """What the plan says of the commit of an open revert pull request that is shown by no line of its own."""
    if entry is None: return 'there is no entry for the commit'
    if entry['status'] == 'not-possible': return said(entry['reason']['text'], PLAN_MAX)
    if entry['status'] == 'undone': return 'the violations are undone'
    if entry['status'] == 'excused': return 'the violations are excused'
    return 'a revert pull request can be made'


def decide(entries, owners, open_prs, looked, repo, default_branch, cap=CAP):
    """The decisions of step 5.
    entries: the entries of the plan, newest first. owners: [{login, id}]. open_prs: the open pull requests of the repository that were read (head_repo, head_ref,
    base_ref, body, number, user, head). looked: {commit: {'branch': the id the exact branch is at or None, 'prs': the pull requests of its branch in every state, each
    with `state` ('open', 'merged' or 'closed') and the fields above}} for the first 50 candidates.
    Returns {'counts', 'open', 'limit', 'rows': [{commit, row, ...}], 'more', 'named': [{number, commit, user, stranger, says}]}. A row: 1 (number, stale: the id of the head
    of the pull request, or None; stranger: the id of the account, or None), 2 or 3 (number), 4 (branch), 5 (branch), 6, 7. The rows are read in this order: 1, 2, 3, then 5
    (a branch at another id), then 6 (no place left), then 4 (a branch at the planned commit) or 7 (no branch), each of which takes a place."""
    candidates = [e for e in entries if e['status'] == 'offered']
    open_reverts = [p for p in open_prs if revert_of(p, repo, default_branch) is not None]
    place = max(0, cap - len(open_reverts))
    owner_ids = {o['id'] for o in owners}
    rows = []
    for entry in candidates[:LOOKED_AT]:
        commit, planned = entry['commit'], entry['built']['commit']
        held = looked[commit]
        ours = sorted((p for p in held['prs'] if revert_of(p, repo, default_branch) == commit), key=lambda p: p['number'])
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
            if held['branch'] is not None and held['branch'] != planned:
                row.update(row=5, branch=held['branch'])
            elif place <= 0:
                row.update(row=6)
            else:
                place -= 1
                if held['branch'] is None: row.update(row=7)
                else: row.update(row=4, branch=held['branch'])
        rows.append(row)
    shown = {r['commit'] for r in rows if r['row'] == 1}
    by_commit = {e['commit']: e for e in entries}
    named = []
    for pr in sorted(open_reverts, key=lambda p: p['number']):
        commit = revert_of(pr, repo, default_branch)
        if commit in shown: continue
        named.append({'number': pr['number'], 'commit': commit, 'user': pr['user'], 'stranger': pr['user'] not in owner_ids, 'says': plan_says(by_commit.get(commit))})
    return {'counts': counts_line(entries), 'open': len(open_reverts), 'limit': cap, 'rows': rows, 'more': max(0, len(candidates) - LOOKED_AT), 'named': named}


def row_words(row, entry, cap, dry):
    """The words after `<12 hex digits>: ` for a row. `row` as decide gives it, plus `number` for row 4 and row 7 when the pull request was made. `dry`: the run writes
    nothing (a dry run, or `plan`), so rows 4 and 7 say what they would do."""
    kind, planned = row['row'], entry['built']['commit']
    if kind == 1:
        text = 'pull request #%d is open already' % row['number']
        if row['stale'] is not None: text += '; its branch is at %s, not at the planned commit %s: left alone' % (row['stale'][:12], planned[:12])
        if row['stranger'] is not None: text += ' (by account %s, who is not an owner)' % row['stranger']
        return text
    if kind == 2: return 'pull request #%d was merged and the violation stands again: not opened again' % row['number']
    if kind == 3: return 'pull request #%d was closed without a merge: not opened again' % row['number']
    if kind == 4:
        if dry: return 'branch %s is at the planned commit and has no pull request: would open a pull request' % branch_of(entry['commit'])
        return 'branch %s is at the planned commit and has no pull request: opened pull request #%d' % (branch_of(entry['commit']), row['number'])
    if kind == 5:
        return ('branch %s exists at %s and has no pull request of this commit; the planned commit is %s: left as it is'
                % (branch_of(entry['commit']), row['branch'][:12], planned[:12]))
    if kind == 6: return 'not opened: %d revert pull requests are open (the limit)' % cap
    if dry: return 'would push %s (%s) and open a pull request' % (branch_of(entry['commit']), planned[:12])
    return 'pushed %s (%s) and opened pull request #%d' % (branch_of(entry['commit']), planned[:12], row['number'])


def named_words(item):
    """The line of an open revert pull request of a commit that is shown by no line of its own: `pull request #N is open for <12 hex digits>, for which the plan says:
    <words>: left alone`, and the suffix of an account that is not an owner."""
    text = 'pull request #%d is open for %s, for which the plan says: %s: left alone' % (item['number'], item['commit'][:12], item['says'])
    if item['stranger']: text += ' (by account %s, who is not an owner)' % item['user']
    return text


# ---- a whole run ------------------------------------------------------------------------------------------------------------------------------
def run(world):
    """The lines, the exit status, the error output, the one word for $GITHUB_OUTPUT (`plan` only) and the writes of a run.
    world: setting ('report' or 'pull-request'), command, dry_run, repo, default_branch, tip, owners, entries, open_prs, looked, cap, remote, has_origin,
    checkout ({'state': 'clean' | 'none' | 'dirty' | 'moved', 'head'}), output_ok, body_limit, texts, approvals ({commit: {login, line}} for the commits whose built commit
    carries acts), push_url (what `git remote get-url --push origin` prints, without its line feed: `@remote@` is the address of the remote) and token (what the header of the
    push is made of), script.
    script: a list with an item for each write that the run makes (the commits of rows 4 and 7, in plan order); an item may have
      tip       the id that GitHub gives for the tip before this write (the id of the start when it is left out)
      second    the id that the branch is at when the program looks at it again before the push (row 7), or None (left out: None)
      readback  the differences that the commit read back has: a subset of the reasons, as a list of 0..3, 'field' and ('paths', n); or 'unreadable' (the commit cannot be read at all)
      push      'ok' (left out) or {'refused': the answer of git, 'after': the id the branch is at afterwards or None}
      create    {'answers': [the first answer, the second], 'found': the number (or the numbers) of the pull request that the look after a 5xx finds, or None, 'look': None or
                an answer that the look gets instead of a list}
                an answer: {'status': 201, 'number': n}, {'status': 5xx or 4xx or other, 'answer': text} or {'lost': True, 'cause': text}
    """
    tip12 = world['tip'][:12]
    writing = world['command'] == 'open' and not world['dry_run']
    out = {'lines': [], 'exit': 0, 'output': None, 'writes': [], 'stderr': ''}
    state = world.get('checkout', {'state': 'clean'})
    refusal = checkout_refusal(state, world['tip'])
    if refusal is not None: return cannot_run(refusal, [])
    if writing and not world.get('has_origin', True): return cannot_run('the checkout has no remote named origin', [])
    address = address_of(world.get('push_url', '@remote@') + '\n')
    if writing and address is None: return cannot_run('the remote origin has no address that the push can use', [])
    head = 'revert: %s (the settings of the default branch at %s)' % (world['setting'], tip12)
    unwritable = not world.get('output_ok', True)
    if world['setting'] == 'report':
        lines = [head, 'revert: report: nothing to do']
        if world['command'] == 'plan' and unwritable: return cannot_run('GITHUB_OUTPUT cannot be written', lines)
        out['lines'] = lines
        if world['command'] == 'plan': out['output'] = 'write=no'
        return out
    cap = world.get('cap', CAP)
    limit = world.get('body_limit', BODY_MAX)
    decided = decide(world['entries'], world['owners'], world['open_prs'], world['looked'], world['repo'], world['default_branch'], cap)
    by_commit = {e['commit']: e for e in world['entries']}
    lines = [head, decided['counts'], 'open revert pull requests: %d (the limit is %d)' % (decided['open'], cap)]
    wants = [r for r in decided['rows'] if r['row'] in (4, 7)]
    results = {}
    opened, stopped = 0, None
    if writing:
        script, index = world.get('script') or [], 0
        for row in wants:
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
                results[commit] = 'refused to push: ' + '; '.join(readback_reasons(step['readback']))
                stopped = 'commit'
                continue
            approvals = world['approvals'].get(commit)
            if entry['built']['acts'] and approvals is None:
                results[commit] = 'refused to push: the check gives no approvals line for the commit'
                stopped = 'commit'
                continue
            body = render_body(entry, world['texts'], approvals, limit)
            if body is None:
                results[commit] = 'refused to push: the body of the pull request would be longer than %d characters' % limit
                stopped = 'commit'
                continue
            if row['row'] == 7:
                push = step.get('push', 'ok')
                out['writes'].append({'push': push_args(world['remote'], branch, entry['built']['commit']), 'env': push_env(address, world['token'])})
                if push != 'ok':
                    if push.get('after') is not None:
                        results[commit] = 'branch %s appeared: left as it is' % branch
                        continue
                    results[commit] = 'the push was refused: ' + said(push['refused'], ANSWER_MAX)
                    stopped = 'write'
                    continue
            number, failed = create(world, entry, body, step.get('create') or {'answers': [{'status': 201, 'number': 1}]}, out['writes'])
            if failed is not None:
                results[commit] = 'the pull request was refused: ' + failed
                stopped = 'write'
                continue
            row['number'] = number
            opened += 1
    for row in decided['rows']:
        commit = row['commit']
        if commit in results: lines.append('%s: %s' % (commit[:12], results[commit]))
        elif row['row'] in (4, 7) and writing and 'number' not in row: raise AssertionError('a write that has no result')
        else: lines.append('%s: %s' % (commit[:12], row_words(row, by_commit[commit], cap, not writing)))
    if decided['more']: lines.append('and %d more offered commits are not looked at in this run' % decided['more'])
    for item in decided['named']: lines.append(named_words(item))
    if not writing:
        lines.append('dry run: nothing was written')
        if world['command'] == 'plan':
            if unwritable: return cannot_run('GITHUB_OUTPUT cannot be written', lines)
            out['output'] = 'write=yes' if wants and not world['dry_run'] else 'write=no'
        out['lines'] = lines
        return out
    if stopped is None: lines.append('done: %d opened' % opened)
    elif stopped == 'moved': lines.append('the default branch moved while the run was going: nothing more was written (%d opened); the next run plans again' % opened)
    elif stopped == 'commit': lines.append('the run stopped at the first commit that was refused: nothing more was written (%d opened)' % opened)
    else: lines.append('the run stopped at the first write that was refused: nothing more was written (%d opened)' % opened)
    out['lines'] = lines
    out['exit'] = 1 if stopped in ('commit', 'write') else 0
    return out


def readback_reasons(codes):
    """The words of the reasons that a script gives, in the order of the page whatever the order of the script."""
    if 'unreadable' in codes: return ['the commit cannot be read']
    wanted = {c for c in codes if not isinstance(c, (tuple, list))}
    paths = [c[1] for c in codes if isinstance(c, (tuple, list))]
    names = [0, 1, 2, 3, 'field']
    out = [REASONS[names.index(c)] for c in names if c in wanted]
    if paths: out.append(REASONS[5] % paths[0])
    return out


def request_failure(answer, where):
    """A request that did not give the answer that makes a pull request, in the words of the request: `<METHOD> <where> answered <status>[: <what the body said>]` for
    an answer that is no 201 and no 4xx, and `<METHOD> <where> failed: <why the connection failed>` for a connection that failed. The body, on one line, is cut to 200
    characters before it is put there; the cause is cut to 200 as well."""
    if answer.get('lost'): return 'POST %s failed: %s' % (where, printable(answer.get('cause') or 'fetch failed')[:200])
    body = printable(WHITE_RUN.sub(' ', answer.get('answer', '')))[:200]
    return 'POST %s answered %d%s' % (where, answer['status'], '' if body == '' else ': ' + body)


def classify(answer, where):
    """('made', number) for a 201 with a number, ('refused', text) for an answer that says that it was not made (a 4xx: its body; a 201 that is no pull request), ('unknown', words)
    for a connection that failed or a 5xx (the pull request may have been made all the same), ('failed', words) for any other answer."""
    if answer.get('lost'): return 'unknown', request_failure(answer, where)
    status = answer['status']
    if status == 201:
        number = answer.get('number')
        if isinstance(number, int) and not isinstance(number, bool) and 0 < number < 10 ** 15: return 'made', number
        return 'refused', 'the answer is not a pull request'
    if 400 <= status <= 499: return 'refused', said(answer.get('answer', ''), ANSWER_MAX)
    return ('unknown' if status >= 500 else 'failed'), request_failure(answer, where)


def went(answer):
    """Whether the request reached GitHub: it did, unless the connection failed before it (`sent` false); a script says so for a connection that failed."""
    return not answer.get('lost') or bool(answer.get('sent', False))


def create(world, entry, body, plan, writes):
    """The creation of a pull request (step 6.5): (the number, None) or (None, the text that follows `the pull request was refused: `).
    One request. A 201 is the pull request; a 4xx says that it was not made (its body, on one line, is the refusal), and is not repeated; any other answer that is no 5xx
    is a refusal in the words of the request. After a 5xx or a connection that failed the run waits five seconds, looks for the pull requests of the branch in every state
    that have the marker of the commit and uses the lowest number if there is one; if the look fails, the refusal says both failures; with none it asks once more, and
    the second answer is the last: a 201, a 4xx (its body) or, for anything else, the words of the request, cut to 200 characters like every refusal."""
    commit = entry['commit']
    where = '/repos/%s/pulls' % world['repo']
    payload = {'title': title_of(commit), 'body': body, 'head': branch_of(commit), 'base': world['default_branch'], 'maintainer_can_modify': False}
    answers = list(plan['answers'])
    writes.append({'post': payload, 'sent': went(answers[0])})
    kind, value = classify(answers[0], where)
    if kind == 'made': return value, None
    if kind in ('refused', 'failed'): return None, said(value, ANSWER_MAX)
    writes.append({'wait': WAIT})
    writes.append({'look': branch_of(commit)})
    if plan.get('look') is not None:
        words = 'GET /repos/%s/pulls?state=all&head=%s%%3A%s&per_page=100 answered %d' % (world['repo'], world['repo'].split('/')[0], branch_of(commit).replace('/', '%2F'), plan['look']['status'])
        if plan['look'].get('answer'): words += ': ' + printable(WHITE_RUN.sub(' ', plan['look']['answer']))[:200]
        return None, said('%s, and the look for the pull request that GitHub may have made all the same failed too: %s' % (value, words), ANSWER_MAX)
    found = plan.get('found')
    if isinstance(found, int): found = [found]
    if found: return min(found), None
    writes.append({'post': payload, 'sent': went(answers[1])})
    kind, value = classify(answers[1], where)
    if kind == 'made': return value, None
    return None, said(value, ANSWER_MAX)
