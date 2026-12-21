"""Reference implementation of the revert plan (docs/revert.md: "When a revert is offered", "The revert plan", "The lines in the incident issue"), in Python,
written from the page. It judges with audit_ref (the reference of the audit) and with check_ref (the reference of the pull request check) and does not share
code with the library. The commit is built another way than the library builds it (the page says: an index file, `update-index`, `write-tree`): the
leaves of the tip are a dictionary here, the revert is made in the dictionary, and the trees are written bottom-up with `git mktree`. The same tree comes out,
and the commit is made with the same identity and the same date, so the commit id is the same too. That id is `built.commit` of an entry: it is made here, by `git commit-tree`
from the fields that the page names, and is never read from the library.

revert_plan(repo, head, adopted, from_, since, evidence, texts) -> ('ok', {'head', 'from', 'reverts': [...]}) or ('error', message)
plan_reverts(repo, result, texts) -> the entries (newest commit first) for the result of audit_ref.audit
incident_blocks(entries, violations) -> {incident key: the text that follows the violation lines of its issue} for the keys that have lines

`texts` is what rule_texts of audit_effects_ref gives: the words of every rule, which are written nowhere else.

Decisions that the page leaves open, taken in the narrowest way (each is in the report of the slice):
- the detail of a rule of the format (V-) is left out everywhere that the plan shows a problem, as the log of the audit leaves it out;
- the paths of a text are joined with ", " and the cut after ten is " and N more" with no comma; the acts are cut the same way;
- a root commit has no first parent: the paths are put back as they are in the empty tree, `parent` is null, and the line says so;
- a path that is a folder at the first parent, or that has a folder (or a file that is in its way) at the tip, is put back as a whole: the state of a path
  is mode and object, and a folder has its tree, so the leaves below it, and the file that is in the way, belong to the path."""
import copy, os, re, shutil, subprocess, sys, tempfile
sys.path.insert(0, os.path.dirname(__file__))
import audit_ref, check_ref
import audit_effects_ref as effects
from commit_ref import git, listing, RECORD_FILE

LINK = 'https://github.com/gearsnlevers/record-keeper/blob/main/docs/revert.md#making-a-revert-pull-request-by-hand'
BOT = ('github-actions[bot]', '41898282+github-actions[bot]@users.noreply.github.com')
TEN = 10
BAR = {'owners': 1, 'amendment': 1}
THE_BAR = 'it would change the owners or the protocol, which needs every owner and seven days (the amendment bar)'
NO_PATH = 'the violation names no path of the commit'
printable = effects.printable


def key_bytes(text): return text.encode('utf-8', 'surrogateescape')
def by_bytes(paths): return sorted(set(paths), key=key_bytes)
def lines_of(repo, *args): return [l for l in git(repo, *args).decode('utf-8', 'replace').split('\n') if l]
def leaves(entries): return {p: (m, s) for p, (m, t, s) in entries.items() if t != 'tree'}
def state(entries, path):
    got = entries.get(path)
    return None if got is None else (got[0], got[2])


# ---- the words ---------------------------------------------------------------------------------------------------------------------------------
def safe(text):
    """A text of the repository as GitHub shows it: what `printable` writes, a backtick written \\u{60} and an @ written \\u{40}."""
    return printable(text).replace('`', '\\u{60}').replace('@', '\\u{40}')
def span(path): return '`' + safe(path) + '`'
# the words with which GitHub closes an issue: a detail that has one is written in a code span, where it does nothing
CLOSING = re.compile(r'(?<![A-Za-z0-9_])(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)(?![A-Za-z0-9_])', re.I | re.A)
def cut(items):
    """The first ten items joined with ", ", and ` and N more` for the rest."""
    return ', '.join(items[:TEN]) + (' and %d more' % (len(items) - TEN) if len(items) > TEN else '')
def paths_text(paths): return cut([span(p) for p in paths])
def acts_text(acts): return cut(['%s %s' % (a['kind'], span(a['path'])) for a in acts])


def problem_text(problem, texts):
    """A problem as the check words it, without the place: [rule] what is wrong (detail)."""
    rule, detail = problem['rule'], problem['detail']
    return '[%s] %s%s' % (rule, texts[rule], ' (%s)' % (span(detail) if CLOSING.search(detail) else safe(detail)) if detail else '')


# ---- building a revert -------------------------------------------------------------------------------------------------------------------------
def closure(tip, parent, restore):
    """The paths that a revert of the paths of `restore` sets to what the first parent has (or removes): each path, what is below it at the tip or at the first
    parent, and, when the first parent has the path, the files at the tip that stand in the way of it."""
    out = set(restore)
    for r in restore:
        under = lambda p: p == r or p.startswith(r + '/')
        out |= {p for p in tip if under(p)} | {p for p in parent if under(p)}
        if any(under(p) for p in parent): out |= {p for p in tip if r.startswith(p + '/')}
    return out


def write_tree(repo, tree):
    """The id of the tree that holds the leaves {path: (mode, object)}, written bottom-up with `git mktree`."""
    root = {}
    for path, leaf in tree.items():
        parts = path.split('/')
        folder = root
        for part in parts[:-1]: folder = folder.setdefault(part, {})
        folder[parts[-1]] = leaf
    def write(folder):
        rows = []
        for name, value in folder.items():
            if isinstance(value, dict): rows.append(b'040000 tree ' + write(value).encode() + b'\t' + key_bytes(name))
            else: rows.append(('%s %s %s\t' % (value[0], 'commit' if value[0] == '160000' else 'blob', value[1])).encode() + key_bytes(name))
        return git(repo, 'mktree', '-z', '--missing', input=b''.join(r + b'\0' for r in rows)).decode().strip()
    return write(root)


def scratch_of(repo, tip, tmp):
    """A bare repository next to nothing of the user's: it reads the objects of `repo` (alternates) and holds the commits that are made, so that the check can clone it."""
    scratch = os.path.join(tmp, 'scratch.git')
    subprocess.run(['git', 'init', '-q', '--bare', scratch], check=True, capture_output=True)
    objects = os.path.join(git(repo, 'rev-parse', '--absolute-git-dir').decode().strip(), 'objects')
    with open(os.path.join(scratch, 'objects', 'info', 'alternates'), 'w') as f: f.write(objects + '\n')
    git(scratch, 'update-ref', 'refs/heads/tip', tip)
    return scratch


def commit_of(repo, tree, tip, commit):
    date = '@' + git(repo, 'log', '-1', '--format=%cd', '--date=raw', tip).decode().strip()
    env = {'GIT_AUTHOR_NAME': BOT[0], 'GIT_AUTHOR_EMAIL': BOT[1], 'GIT_COMMITTER_NAME': BOT[0], 'GIT_COMMITTER_EMAIL': BOT[1], 'GIT_AUTHOR_DATE': date, 'GIT_COMMITTER_DATE': date}
    return git(repo, '-c', 'commit.gpgsign=false', '-c', 'i18n.commitEncoding=utf-8', 'commit-tree', tree, '-p', tip, '-m', 'revert: ' + commit[:12], env=env).decode().strip()


# ---- the entries ---------------------------------------------------------------------------------------------------------------------------------
_MEMO = {}


def plan_reverts(repo, result, texts):
    """The entries for an audit result; asked twice for the same repository and result (as the builders do, once for the plan and once for the lines), it answers from memory."""
    key = (repo, repr(result), repr(sorted(texts.items())))
    if key not in _MEMO: _MEMO[key] = _plan_reverts(repo, result, texts)
    return copy.deepcopy(_MEMO[key])


def _plan_reverts(repo, result, texts):
    head = result['head']
    newest_first = {cid: i for i, cid in enumerate(lines_of(repo, 'rev-list', '--first-parent', head))}
    grouped = {}
    for label, name in (('standing', 'violations'), ('excused', 'excused'), ('undone', 'undone')):
        for v in result[name]:
            if v['kind'] in ('commit', 'register'): grouped.setdefault(v['commit'], []).append((label, v))
    tip_entries = listing(repo, head)
    out = []
    tmp = tempfile.mkdtemp(prefix='revert-ref-')
    try:
        scratch = scratch_of(repo, head, tmp)
        return _entries(repo, scratch, result, texts, grouped, newest_first, tip_entries, head)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def _entries(repo, scratch, result, texts, grouped, newest_first, tip_entries, head):
    out = []
    for cid in sorted(grouped, key=lambda c: newest_first[c]):
        parts = lines_of(repo, 'rev-list', '--parents', '-n', '1', cid)[0].split(' ')
        parent = parts[1] if len(parts) > 1 else None
        listed = sorted(grouped[cid], key=lambda sv: (sv[1]['file'] is not None, key_bytes(sv[1]['file'] or ''), key_bytes(sv[1]['rule']), key_bytes(sv[1]['detail'] or ''), sv[1].get('line') or 0))
        violations = []
        for label, v in listed:
            shown = {'rule': v['rule'], 'kind': v['kind'], 'file': v['file'], 'detail': '' if v['rule'].startswith('V-') else v['detail'], 'paths': v['paths'], 'state': label}
            if label == 'excused': shown['note'] = v['note']
            violations.append(shown)
        entry = {'commit': cid, 'parent': parent}
        standing = [v for label, v in listed if label == 'standing']
        if not standing:
            entry['status'] = 'undone' if any(label == 'undone' for label, v in listed) else 'excused'
            entry['violations'] = violations
            out.append(entry)
            continue
        restore = by_bytes(p for v in standing for p in v['paths'])
        commit_entries = listing(repo, cid)
        parent_entries = listing(repo, parent) if parent is not None else {}
        tip_leaves, commit_leaves, parent_leaves = leaves(tip_entries), leaves(commit_entries), leaves(parent_entries)
        changed = by_bytes(p for p in set(parent_leaves) | set(commit_leaves) if parent_leaves.get(p) != commit_leaves.get(p))
        revert = closure(tip_leaves, parent_leaves, restore)
        left = [p for p in changed if p not in revert]
        entry.update({'status': None, 'violations': violations, 'restore': restore, 'leftAlone': left})
        built = reason = None
        if not restore:
            reason = {'code': 'no-path', 'text': NO_PATH}
        else:
            later = [r for r in restore if state(tip_entries, r) != state(commit_entries, r)]
            if later:
                reason = {'code': 'later-change', 'text': 'later commits changed ' + paths_text(later), 'paths': later}
            else:
                tree = dict(tip_leaves)
                for p in revert:
                    if p in parent_leaves: tree[p] = parent_leaves[p]
                    else: tree.pop(p, None)
                tree_id = write_tree(scratch, tree)
                made = commit_of(scratch, tree_id, head, cid)
                git(scratch, 'update-ref', 'refs/heads/made', made)
                got = check_ref.check_pr(scratch, head, made)
                problems = [{'file': None, 'rule': rule, 'detail': '' if rule.startswith('V-') else detail or ''} for line, rule, detail in got['settings']]
                problems += [{'file': f, 'rule': rule, 'detail': '' if rule.startswith('V-') else detail or ''} for f, rule, detail in got['problems']]
                acts = [{'kind': kind, 'path': path} for kind, path in got['acts']]
                built = {'tree': tree_id, 'problems': len(problems), 'acts': acts, 'commit': made}
                if problems:
                    more = ' (and %d more)' % (len(problems) - 1) if len(problems) > 1 else ''
                    reason = {'code': 'refused', 'text': 'the check refuses it: ' + problem_text(problems[0], texts) + more, 'problems': problems}
                elif any(a['kind'] in BAR for a in acts):
                    reason = {'code': 'needs-the-bar', 'text': THE_BAR, 'acts': [a for a in acts if a['kind'] in BAR]}
        entry['status'] = 'not-possible' if reason else 'offered'
        if built: entry['built'] = built
        if reason: entry['reason'] = reason
        # the keys of an entry, in the order of the page
        entry = {k: entry[k] for k in ('commit', 'parent', 'status', 'violations', 'restore', 'leftAlone', 'built', 'reason') if k in entry}
        out.append(entry)
    return out


# ---- the lines of an incident issue ---------------------------------------------------------------------------------------------------------------
def words(entry):
    """The words after `- <id>: ` for an entry whose status is offered or not-possible."""
    if entry['status'] == 'not-possible': return 'No revert pull request can be made: ' + entry['reason']['text']
    restore, left, acts = entry['restore'], entry['leftAlone'], entry['built']['acts']
    where = ('at %s, the first parent of the commit' % entry['parent'][:12]) if entry['parent'] is not None else 'in the empty tree, which a commit with no first parent is judged against'
    text = 'A revert pull request can be made: it puts %s back as %s %s.' % (paths_text(restore), 'it was' if len(restore) == 1 else 'they were', where)
    if left: text += ' It leaves %s alone.' % paths_text(left)
    carries = 'it carries no act' if not acts else 'it carries the act%s %s, which the owners must approve' % ('' if len(acts) == 1 else 's', acts_text(acts))
    text += ' The check accepts it, and %s.' % carries
    standing = [v for v in entry['violations'] if v['state'] == 'standing']
    if all(v['file'] is not None and RECORD_FILE.match(v['file']) for v in standing):
        text += ' If the change was meant, do not make the revert: add a note that names the commit to the Known deviations of the record.'
    return text + ' By hand: ' + LINK


LINES_MAX = 25   # the commits of a key that have a line: the newest (docs/revert.md, "The lines in the incident issue")


def incident_blocks(entries, violations):
    """{key: the text that follows the violation lines} for each key whose violations are at commits that have an entry offered or not possible. `violations` is
    the list of the violations that stand (audit_ref), whose keys are those of the issues."""
    position = {e['commit']: i for i, e in enumerate(entries)}
    by_commit = {e['commit']: e for e in entries}
    groups = {}
    for v in violations:
        if v['kind'] in ('commit', 'register'): groups.setdefault(effects.key_of(v), set()).add(v['commit'])
    blocks = {}
    for key, commits in groups.items():
        asked = [by_commit[c] for c in sorted(commits, key=lambda c: -position[c]) if c in by_commit and by_commit[c]['status'] in ('offered', 'not-possible')]
        if not asked: continue
        shown = asked[-LINES_MAX:]   # the newest ones, the oldest of them first
        older = len(asked) - len(shown)
        count = '' if older == 0 else '- %d older commit%s of this key %s no line here. The command `revert-plan` lists every commit.\n' % (older, '' if older == 1 else 's', 'has' if older == 1 else 'have')
        blocks[key] = '\n' + ''.join('- %s: %s\n' % (e['commit'], words(e)) for e in shown) + count
    return blocks


def revert_plan(repo, head_rev, adopted, from_, since, evidence, texts):
    if adopted:
        from_ = effects.adoption(repo, head_rev)
        if from_ is None: return ('error', 'no commit of the history holds %s' % effects.SETTINGS_PATH)
    try:
        result = audit_ref.audit(repo, head_rev, from_, since, evidence)
    except audit_ref.NoEvidence as e:
        return ('error', 'no evidence for the commit %s' % e.args[0])
    return ('ok', {'head': result['head'], 'from': from_, 'reverts': plan_reverts(repo, result, texts)})
