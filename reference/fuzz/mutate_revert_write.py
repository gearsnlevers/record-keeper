"""Mutation test of the pure part of revert.mjs (decide, wordsOf, renderBody, differences, revertOf, parseArgs, the names) against test/revert-write-fixtures.test.mjs only.
Usage: mutate_revert_write.py <repo_dir> <workers> [--full] [--only <regex of the names of the mutants>]
Every mutant is a one-line change of a copy of the program (old text, new text, which occurrence, a note, and for a change in the runner the pattern of the names of the cases that
must kill it). The first stage runs the tests of the pure functions of the file and the starts (`runCli` with a `fetch` that fails at once); with --full a mutant that survives it also
runs the replays of the runs: the cases of its pattern, or all of them (minutes) when it has none. A mutant is killed when the file fails. A survivor is a case that is missing, or
a mutant that cannot change the answer (the note says why). The page follows the program: a mutant that changes a word, a number or an order of the program is a place where a case
is missing. At most three runs at a time. The script refuses to start (exit status 1, before any run) when the old text of a mutant is not in the program as often as its occurrence says,
for the mutants that --only leaves out too: a mutant that does not apply changes nothing, so it would be counted for no kill and no survivor."""
import concurrent.futures, os, re, shutil, subprocess, sys, tempfile

repo, workers = os.path.abspath(sys.argv[1]), min(int(sys.argv[2]), 3)
full = '--full' in sys.argv
FILE = 'revert.mjs'
TEST = 'test/revert-write-fixtures.test.mjs'
PURE = '^(the names|the command line|what stops a run|what counts|the read-back|the body|what a run decides|the cases)'
source = open(os.path.join(repo, FILE)).read()

# (name, old, new, occurrence (1-based), note for a mutant that cannot change an answer)
M = [
    # decide: the rows of step 5
    ('decide: one more place than the limit leaves', 'const room = Math.max(0, cap - open.length);', 'const room = Math.max(0, cap - open.length + 1);', 1, ''),
    ('decide: one place less than the limit leaves', 'const room = Math.max(0, cap - open.length);', 'const room = Math.max(0, cap - open.length - 1);', 1, ''),
    ('decide: the pull requests of other authors are not counted', 'const room = Math.max(0, cap - open.length);', 'const room = Math.max(0, cap - open.filter((pull) => owners.some((owner) => owner.id === pull.user)).length);', 1, ''),
    ('decide: the limit never applies', "else if (allocated >= room) items.push({ ...item, row: 'limit', count: cap });", "else if (false) items.push({ ...item, row: 'limit', count: cap });", 1, ''),
    ('decide: the 51st candidate is looked at', 'candidates.slice(0, looked)', 'candidates.slice(0, looked + 1)', 1, ''),
    ('decide: only the first 49 are looked at', 'candidates.slice(0, looked)', 'candidates.slice(0, looked - 1)', 1, ''),
    ('decide: the oldest first', 'for (const entry of candidates.slice(0, looked)) {', 'for (const entry of candidates.slice(0, looked).reverse()) {', 1, ''),
    ('decide: the older ones are looked at, not the newest 50', 'candidates.slice(0, looked)', 'candidates.slice(-looked)', 1, ''),
    ('decide: a pull request is never stale', 'stale: opened.sha !== entry.built.commit', 'stale: false', 1, ''),
    ('decide: a pull request is always stale', 'stale: opened.sha !== entry.built.commit', 'stale: true', 1, ''),
    ('decide: a branch at the planned commit is row 5', "here.branch !== null && here.branch !== entry.built.commit", 'here.branch !== null', 1, ''),
    ('decide: a branch at another id is not row 5', "else if (here.branch !== null && here.branch !== entry.built.commit) items.push({ ...item, row: 'other', at: here.branch });", "else if (false) items.push({ ...item, row: 'other', at: here.branch });", 1, ''),
    ('decide: rows 4 and 7 take no place', 'allocated += 1;', '', 1, ''),
    ('decide: a branch at the planned commit is row 7', "row: here.branch === null ? 'push' : 'pull'", "row: 'push'", 1, ''),
    ('decide: no branch is row 4', "row: here.branch === null ? 'push' : 'pull'", "row: 'pull'", 1, ''),
    ('decide: merged is not looked for', "if (merged !== undefined) items.push", "if (false) items.push", 1, ''),
    ('decide: closed is not looked for', "else if (closed !== undefined) items.push", "else if (false) items.push", 1, ''),
    ('decide: closed and merged swapped', "const merged = pick((pull) => !pull.open && pull.merged);", "const merged = pick((pull) => !pull.open && !pull.merged);", 1, ''),
    ('decide: a closed pull request is a merged one', "const closed = pick((pull) => !pull.open && !pull.merged);", "const closed = pick((pull) => !pull.open && pull.merged);", 1, ''),
    ('decide: the lowest number is not the one that counts', 'const mine = [...here.pulls].sort((a, b) => a.number - b.number);', 'const mine = [...here.pulls].sort((a, b) => b.number - a.number);', 1, ''),
    ('decide: more than 50, one too many', 'more: Math.max(0, candidates.length - looked)', 'more: Math.max(0, candidates.length - looked + 1)', 1, ''),
    ('decide: more than 50 are not told', 'more: Math.max(0, candidates.length - looked)', 'more: 0', 1, ''),
    ('decide: the open pull requests that are no candidates are in the other order', '.sort((a, b) => a.number - b.number)\n    .map((pull) => ({ pull, says: planSays(byCommit.get(pull.commit)) }));', '.sort((a, b) => b.number - a.number)\n    .map((pull) => ({ pull, says: planSays(byCommit.get(pull.commit)) }));', 1, ''),
    ('decide: the open pull requests that are no candidates are not named', '!shown.has(pull.commit)', 'false', 1, ''),
    ('decide: every open pull request is named, shown or not', '!shown.has(pull.commit)', 'true', 1, ''),
    ('decide: the count of the open ones', 'open: open.length,', 'open: open.length + 1,', 1, ''),
    ('decide: the words for a commit with no entry', "'there is no entry for the commit'", "'the commit is not in the plan'", 1, ''),
    ('decide: the words for an undone commit', "'the violations are undone'", "'the violations are not there'", 1, ''),
    ('decide: the words for an excused commit', "'the violations are excused'", "'the violations are noted'", 1, ''),
    # wordsOf: each line
    ('wordsOf: the account of a stranger is not named', '${stale}${byWho(item.user, owners)}`;', '${stale}`;', 1, ''),
    ('wordsOf: an owner is named as a stranger', "owners.some((owner) => owner.id === user) ? '' :", "owners.some((owner) => owner.id === user) ? ' (by account 0, who is not an owner)' :", 1, ''),
    ('wordsOf: nobody is a stranger', "(owners.some((owner) => owner.id === user) ? '' :", "(true ? '' :", 1, ''),
    ('wordsOf: the stale words say the planned commit twice', '; its branch is at ${short(item.pull.sha)}, not at the planned commit ${short(item.built)}: left alone', '; its branch is at ${short(item.built)}, not at the planned commit ${short(item.built)}: left alone', 1, ''),
    ('wordsOf: the merged line', 'was merged and the violation stands again: not opened again', 'was merged and the violation stands again', 1, ''),
    ('wordsOf: the closed line', 'was closed without a merge: not opened again', 'was closed without a merge', 1, ''),
    ('wordsOf: the line of row 5 names the planned commit as the branch', 'exists at ${short(item.at)} and has no pull request', 'exists at ${short(item.built)} and has no pull request', 1, ''),
    ('wordsOf: the line of the limit', 'not opened: ${item.count} revert pull requests are open (the limit)', 'not opened: ${item.count} revert pull requests are open', 1, ''),
    ('wordsOf: the number of the pull request in the open line', '${id}: pull request #${item.pull.number} is open already', '${id}: pull request #${item.pull.number + 1} is open already', 1, ''),
    # renderBody
    ('renderBody: the restore paths are not in a span', 'named(entry.restore.map(span), paths)', 'named(entry.restore, paths)', 1, ''),
    ('renderBody: the left alone paths are not in a span', 'named(entry.leftAlone.map(span), paths)', 'named(entry.leftAlone, paths)', 1, ''),
    ('renderBody: the paths of a violation are not in a span', 'named(violation.paths.map(span), paths)', 'named(violation.paths, paths)', 1, ''),
    ('renderBody: the path of an act is not in a span', '`${kind} ${span(actPath)}`', '`${kind} ${actPath}`', 1, ''),
    ('renderBody: the detail is not in a span', '(${span(violation.detail)})', '(${violation.detail})', 1, ''),
    ('renderBody: the approvals line is not in a span', '${span(approvals ?? \'\')}', '${approvals ?? \'\'}', 1, ''),
    # the escape of @ is in `safe` of updater.mjs now (revert.mjs takes `span` from there), not here: test/printable.test.mjs ('safe and span'), the cases b01, h05, h18, h20 and h21 of test/revert-write-fixtures.test.mjs and c05 of test/revert-run.test.mjs state it
    # the escape of the backtick is in `safe` of updater.mjs now, not here: the same tests state it (and 'every act is named' of test/revert-run.test.mjs)
    # `printable` of the text of a span is called by `safe` in updater.mjs now, not here (`said` below still calls it): test/printable.test.mjs ('safe and span'), the cases h04, h06, h19 and h22 of test/revert-write-fixtures.test.mjs and c06 of test/revert-run.test.mjs state it
    ('renderBody: the limit counted with one more character (violation lines)', 'if (body.length <= limit) return body;', 'if (body.length <= limit + 1) return body;', 1, ''),
    ('renderBody: the limit counted with one less character (violation lines)', 'if (body.length <= limit) return body;', 'if (body.length < limit) return body;', 1, ''),
    ('renderBody: the limit counted with one more character (paths)', 'if (body.length <= limit) return body;', 'if (body.length <= limit + 1) return body;', 2, ''),
    ('renderBody: the violation lines are not all dropped', 'violations >= 0; violations--', 'violations > 0; violations--', 1, ''),
    ('renderBody: the ten violations are eleven', 'const NAMED = 10;', 'const NAMED = 11;', 1, ''),
    ('renderBody: the ten violations are nine', 'const NAMED = 10;', 'const NAMED = 9;', 1, ''),
    ('renderBody: the violation lines are cut from the front', 'standing.slice(0, shownViolations).map', 'standing.slice(standing.length - shownViolations).map', 1, ''),
    ('renderBody: one violation line too many', 'standing.slice(0, shownViolations).map', 'standing.slice(0, shownViolations + 1).map', 1, ''),
    ('renderBody: the line of the rest when none is dropped', 'if (standing.length > shownViolations) lines.push', 'if (standing.length >= shownViolations) lines.push', 1, ''),
    ('renderBody: the number of the rest', '`- and ${standing.length - shownViolations} more`', '`- and ${standing.length - shownViolations + 1} more`', 1, ''),
    ('renderBody: the violations that are not standing are in', "const standing = entry.violations.filter((violation) => violation.state === 'standing');\n  const make", "const standing = entry.violations.filter((violation) => violation.state !== 'excused');\n  const make", 1, ''),
    ('renderBody: the rule words are the rule', '[${violation.rule}] ${ruleWords(violation.rule)}', '[${violation.rule}] ${violation.rule}', 1, ''),
    ('renderBody: an empty detail is shown', "violation.detail === '' ? '' :", "false ? '' :", 1, ''),
    ('renderBody: a commit with no parent is judged against the parent', "entry.parent === null ? 'in the empty tree", "entry.parent !== null ? 'in the empty tree", 1, ''),
    ('renderBody: the parent is the commit', 'at ${short(entry.parent)}, the first parent of commit ${entry.commit}', 'at ${short(entry.commit)}, the first parent of commit ${entry.commit}', 1, ''),
    ('renderBody: one path was "they were"', "entry.restore.length === 1 ? 'it was' : 'they were'", "entry.restore.length > 1 ? 'it was' : 'they were'", 1, ''),
    ('renderBody: nothing is left alone is said', 'if (entry.leftAlone.length > 0) puts +=', 'if (entry.leftAlone.length >= 0) puts +=', 1, ''),
    ('renderBody: several acts are "the act"', "acts.length === 1 ? '' : 's'", "''", 1, ''),
    ('renderBody: an act is not named when there is none', 'acts.length === 0 ?', 'acts.length < 0 ?', 1, ''),
    ('renderBody: the author is not the account of the token', 'with ${author} as its author', 'with someone as its author', 1, ''),
    ('renderBody: a note excuses with no standing violation', 'standing.length > 0 && standing.every', 'standing.every', 1, 'an offered entry has at least one standing violation, so `standing.length > 0` is always true for a body the page describes'),
    ('renderBody: a note excuses a file that is no record', 'violation.file !== null && RECORD_FILE.test(violation.file)', 'violation.file !== null', 1, ''),
    ('renderBody: a note excuses a violation with no file', 'violation.file !== null && RECORD_FILE.test(violation.file)', 'violation.file === null || RECORD_FILE.test(violation.file)', 1, ''),
    ('renderBody: the exit for a note', "'If the change was meant, do not merge this pull request: add a note that names the commit to the Known deviations of the record, and close it.'", "'If the change was meant, add a note that names the commit to the Known deviations of the record, and close it.'", 1, ''),
    ('renderBody: the exit without a note', "'If you do not want this revert, close this pull request.'", "'If you do not want this revert, close it.'", 1, ''),
    ('renderBody: the footer', "'Made by the Record Keeper revert workflow. It never merges, approves or pushes to the default branch.'", "'Made by the Record Keeper revert workflow.'", 1, ''),
    ('renderBody: the list of paths cut at nine', 'items.slice(0, limit).join', 'items.slice(0, limit - 1).join', 1, ''),
    ('renderBody: the rest of a list has a comma', '` and ${items.length - limit} more`', '`, and ${items.length - limit} more`', 1, ''),
    ('renderBody: the rest of a list is off by one', '` and ${items.length - limit} more`', '` and ${items.length - limit + 1} more`', 1, ''),
    # differences: each of the five reasons, and each of its conditions
    ('differences: the parent is not read', "fields.parents.length !== 1 || fields.parents[0] !== tip", 'false', 1, ''),
    ('differences: one parent of any id', "fields.parents.length !== 1 || fields.parents[0] !== tip", 'fields.parents.length !== 1', 1, ''),
    ('differences: the tip as one parent among several', "fields.parents.length !== 1 || fields.parents[0] !== tip", 'fields.parents[0] !== tip', 1, ''),
    ('differences: the tree is not read', 'fields.tree !== entry.built.tree', 'false', 1, ''),
    ('differences: the identity is not read', "fields.author !== `${BOT_PERSON} ${date}` || fields.committer !== `${BOT_PERSON} ${date}`", 'false', 1, ''),
    ('differences: the author is not read', "fields.author !== `${BOT_PERSON} ${date}` || fields.committer", "false || fields.committer", 1, ''),
    ('differences: the committer is not read', "|| fields.committer !== `${BOT_PERSON} ${date}`", '', 1, ''),
    ('differences: the date is not read', '`${BOT_PERSON} ${date}` ||', '`${BOT_PERSON} ${date}`.split(\' \')[0] ||', 1, 'the person is the same: the case with another date would still fail on the committer'),
    ('differences: the message is not read', "fields.message !== `revert: ${short(entry.commit)}\\n`", 'false', 1, ''),
    ('differences: the message may go on', "fields.message !== `revert: ${short(entry.commit)}\\n`", "!fields.message.startsWith(`revert: ${short(entry.commit)}`)", 1, ''),
    ('differences: the paths are not read', 'if (outside > 0)', 'if (false)', 1, ''),
    ('differences: one path outside is allowed', 'if (outside > 0)', 'if (outside > 1)', 1, ''),
    ('differences: a path under a restore path is not allowed', 'changed === target || changed.startsWith(`${target}/`) || target.startsWith(`${changed}/`)', 'changed === target || target.startsWith(`${changed}/`)', 1, ''),
    ('differences: a file in the way is not allowed', 'changed === target || changed.startsWith(`${target}/`) || target.startsWith(`${changed}/`)', 'changed === target || changed.startsWith(`${target}/`)', 1, ''),
    ('differences: a prefix that is not a folder is allowed', 'changed.startsWith(`${target}/`)', 'changed.startsWith(target)', 1, ''),
    ('differences: the path itself is not allowed', 'changed === target || changed', 'false || changed', 1, ''),
    ('differences: the number of paths is not told', '`the commit changes ${outside} path(s) that are not in the restore set`', '`the commit changes 1 path(s) that are not in the restore set`', 1, ''),
    # revertOf: each condition
    ('revertOf: a fork is ours', 'full.toLowerCase() !== repo.toLowerCase()', 'false', 1, ''),
    ('revertOf: another base is ours', 'base !== defaultBranch', 'false', 1, ''),
    ('revertOf: any branch is ours', 'if (branch === null) return null;', 'if (branch === null) return { commit: null };', 1, 'a branch that is not of the form fails on the marker too: the marker is read for the commit'),
    ('revertOf: the marker is read on any line', "MARKER_FORM.exec(body.split('\\n')[0])", 'MARKER_FORM.exec(body.split(\'\\n\').find((line) => MARKER_FORM.test(line)) ?? \'\')', 1, ''),
    ('revertOf: the marker of another commit is ours', 'marker !== null && marker[1].startsWith(branch[1])', 'marker !== null', 1, ''),
    ('revertOf: the marker may have text after it', 'MARKER_FORM = /^<!-- record-keeper:revert ([0-9a-f]{40}|[0-9a-f]{64}) -->$/', 'MARKER_FORM = /^<!-- record-keeper:revert ([0-9a-f]{40}|[0-9a-f]{64}) -->/', 1, ''),
    ('revertOf: the marker may be in capitals', 'MARKER_FORM = /^<!-- record-keeper:revert ([0-9a-f]{40}|[0-9a-f]{64}) -->$/', 'MARKER_FORM = /^<!-- record-keeper:revert ([0-9a-fA-F]{40}|[0-9a-f]{64}) -->$/', 1, ''),
    ('revertOf: the branch may be in capitals', 'BRANCH_FORM = /^record-keeper\\/revert-([0-9a-f]{12})$/', 'BRANCH_FORM = /^record-keeper\\/revert-([0-9a-fA-F]{12})$/', 1, 'the branch is compared with the marker by `startsWith`, which is case-sensitive: a branch with a capital letter fails there, as it fails the pattern'),
    ('revertOf: the branch may have a suffix', 'BRANCH_FORM = /^record-keeper\\/revert-([0-9a-f]{12})$/', 'BRANCH_FORM = /^record-keeper\\/revert-([0-9a-f]{12})/', 1, ''),
    ('revertOf: the branch may have a prefix', 'BRANCH_FORM = /^record-keeper\\/revert-([0-9a-f]{12})$/', 'BRANCH_FORM = /record-keeper\\/revert-([0-9a-f]{12})$/', 1, ''),
    ('revertOf: a sha-256 id is not an id', 'MARKER_FORM = /^<!-- record-keeper:revert ([0-9a-f]{40}|[0-9a-f]{64}) -->$/', 'MARKER_FORM = /^<!-- record-keeper:revert ([0-9a-f]{40}) -->$/', 1, ''),
    # parseArgs
    ('parseArgs: a third command', "!['plan', 'open'].includes(words[0])", "!['plan', 'open', 'merge'].includes(words[0])", 1, ''),
    ('parseArgs: no repository is fine', 'return opts.repo === null ? null : opts;', 'return opts;', 1, ''),
    ('parseArgs: a repeated dry run is fine', "words[at] === '--dry-run' && !opts.dryRun", "words[at] === '--dry-run'", 1, ''),
    ('parseArgs: a repeated repository is fine', "words[at] === '--repo' && opts.repo === null && at + 1 < words.length", "words[at] === '--repo' && at + 1 < words.length", 1, ''),
    ('parseArgs: an unknown word is fine', '    else return null;\n  }\n  return opts.repo', '    else continue;\n  }\n  return opts.repo', 1, ''),
    ('parseArgs: no command is fine', 'words.length === 0 || ', '', 1, 'the guard is redundant: with no word, `words[0]` is undefined and is no command'),
    ('parseArgs: a word that is no text is fine', '!words.every(isText) || ', '', 1, 'a list of texts is the only list that the page has: the case would need a number in the list'),
    # the names
    ('branchOf: the prefix', "export const BRANCH_PREFIX = 'record-keeper/revert-';", "export const BRANCH_PREFIX = 'record-keeper/revert/';", 1, ''),
    ('branchOf: eleven digits', 'const short = (id) => id.slice(0, 12);', 'const short = (id) => id.slice(0, 11);', 1, ''),
    ('titleOf: the title', "export const titleOf = (commit) => `revert: ${short(commit)}`;", "export const titleOf = (commit) => `revert ${short(commit)}`;", 1, ''),
    ('titleOf: the whole id', "export const titleOf = (commit) => `revert: ${short(commit)}`;", "export const titleOf = (commit) => `revert: ${commit}`;", 1, ''),
    ('markerOf: the marker has the short id', "export const markerOf = (commit) => `<!-- record-keeper:revert ${commit} -->`;", "export const markerOf = (commit) => `<!-- record-keeper:revert ${short(commit)} -->`;", 1, ''),
    ('markerOf: the marker words', "export const markerOf = (commit) => `<!-- record-keeper:revert ${commit} -->`;", "export const markerOf = (commit) => `<!-- record-keeper:revert: ${commit} -->`;", 1, ''),
]
# the runner mutants (name, old, new, nth, note, pattern of the cases that must kill it)
R = [
    ('decide: the line of the limit says how many are open, not the cap', "row: 'limit', count: cap", "row: 'limit', count: open.length", 1, '', None),
    ('decide: a pull request is stale when its branch is not at the planned commit', 'stale: opened.sha !== entry.built.commit', 'stale: (here.branch ?? opened.sha) !== entry.built.commit', 1, '', None),
    ('decide: what the plan says is cut at 399', 'const PLAN_WORDS = 400;', 'const PLAN_WORDS = 399;', 1, '', None),
    ('decide: what the plan says is cut at 401', 'const PLAN_WORDS = 400;', 'const PLAN_WORDS = 401;', 1, '', None),
    ('decide: what the plan says is not put on one line', 'return said(entry.reason, PLAN_WORDS);', 'return printable(entry.reason).slice(0, PLAN_WORDS);', 1, '', None),
    ('decide: what the plan says of an offered commit', "return 'a revert pull request can be made';", "return 'a revert pull request can be opened';", 1, '', None),
    ('said: the white space is not collapsed', "String(text).replace(/\\s+/g, ' ').trim()", 'String(text).trim()', 1, '', None),
    ('said: the white space at the ends is kept', "String(text).replace(/\\s+/g, ' ').trim()", "String(text).replace(/\\s+/g, ' ')", 1, '', None),
    ('said: cut before printable', "printable(String(text).replace(/\\s+/g, ' ').trim()).slice(0, limit)", "printable(String(text).replace(/\\s+/g, ' ').trim().slice(0, limit))", 1, '', None),
    ('said: not printable', "printable(String(text).replace(/\\s+/g, ' ').trim()).slice(0, limit)", "String(text).replace(/\\s+/g, ' ').trim().slice(0, limit)", 1, '', None),
    ('said: the answer is cut at 199', 'const SAID = 200;', 'const SAID = 199;', 1, '', None),
    ('said: the answer is cut at 201', 'const SAID = 200;', 'const SAID = 201;', 1, '', None),
    ('step 1: a dry run of `open` needs no event', "if (command === 'open' && !EVENTS.includes(eventName))", 'if (writing && !EVENTS.includes(eventName))', 1, '', None),
    ('step 1: a dry run needs the secret', 'if (writing && !isToken(writeToken))', "if (command === 'open' && !isToken(writeToken))", 1, '', '^(y21)'),
    ('step 1: an empty token is a token', "const isToken = (value) => typeof value === 'string' && /^\\S+$/.test(value);", "const isToken = (value) => typeof value === 'string' && /^\\S*$/.test(value);", 1, '', None),
    ('step 1: a token may have white space in it', "const isToken = (value) => typeof value === 'string' && /^\\S+$/.test(value);", "const isToken = (value) => typeof value === 'string' && value !== '';", 1, '', None),
    ('step 1: the checkout may have files that git does not track', "'--untracked-files=all'", "'--untracked-files=no'", 1, '', '^(y10)'),
    ('step 1: the checkout words', "'the checkout has changes that are not committed'", "'the checkout has changes'", 1, '', '^(y10)'),
    ('step 1: the line feed of the address stays', ".toString('utf8').replace(/\\n$/, '');", ".toString('utf8');", 1, '', '^(y1[3-9]|s03|t15)'),
    ('step 1: the slashes at the end of the address stay', "return address.replace(/\\/+$/, '');", 'return address;', 1, '', '^(y1[3-9]|s03|t15)'),
    ('step 1: an address with a line feed is fine', "/[\\n\\0]/.test(address)", "/[\\0]/.test(address)", 1, '', '^(y1[3-9])'),
    ('step 1: an empty address is fine', "address === '' || /[\\n\\0]/.test(address)", "/[\\n\\0]/.test(address)", 1, 'git never prints an empty line for the address of a push: for a remote with an empty address it prints the name of the remote (tried), so no case can make one', '^(y1[3-9])'),
    ('the push: no file system monitor option', "'-c', 'core.fsmonitor=false']", "]", 1, '', '^(t15|s15)'),
    ('the push: no hooks option', "'-c', 'core.hooksPath=/dev/null', ", '', 1, '', '^(t15|s15)'),
    ('the push: a lease with an expectation', '`--force-with-lease=refs/heads/${name}:`', '`--force-with-lease=refs/heads/${name}`', 1, '', '^(t15|s15)'),
    ('the push: the remote is not origin', "export const REMOTE = 'origin';", "export const REMOTE = 'upstream';", 1, '', '^(t15|s15)'),
    ('the pull request: a 4xx is not an answer', 'ok: [201, ...REFUSALS]', 'ok: [201]', 1, '', '^(w0[4-9]|w2|w3)'),
    ('the pull request: the highest number found is used', '.sort((a, b) => a.number - b.number);\n    } catch (lookup)', '.sort((a, b) => b.number - a.number);\n    } catch (lookup)', 1, '', '^(w32|w01)'),
    ('the pull request: the look that failed is not said', ', and the look for the pull request that GitHub may have made all the same failed too: ${lookup.message}', '', 1, '', '^(w31)'),
    ('the pull request: the answer that is no pull request', "'the answer is not a pull request'", "'no pull request'", 1, '', '^(w30)'),
    ('the pull request: the second answer is not read', 'answer = await ask1();\n    } catch (second) {\n      return { number: null, said: answerOf(second.message) };', 'answer = await ask1();\n    } catch (second) {\n      return { number: null, said: answerOf(first.message) };', 1, '', '^(w03|w2)'),
    ('the pull request: a 4xx says its words uncollapsed', "return { number: null, said: answerOf(answer.bytes.toString('utf8')) };", "return { number: null, said: answer.bytes.toString('utf8').slice(0, 200) };", 1, '', '^(w04|w09|w2)'),
    ('the run: the lines of the pull requests that no line shows come before the line of the commits not looked at', "if (decided.more > 0) say(`and ${decided.more} more offered commits are not looked at in this run`);\n  for (const { pull, says } of decided.others) say(`pull request #${pull.number} is open for ${short(pull.commit)}, for which the plan says: ${says}: left alone${byWho(pull.user, owners)}`);", "for (const { pull, says } of decided.others) say(`pull request #${pull.number} is open for ${short(pull.commit)}, for which the plan says: ${says}: left alone${byWho(pull.user, owners)}`);\n  if (decided.more > 0) say(`and ${decided.more} more offered commits are not looked at in this run`);", 1, '', '^(y05|u0)'),
    ('the run: the account that is not an owner is not named for a pull request that no line shows', "for which the plan says: ${says}: left alone${byWho(pull.user, owners)}`", 'for which the plan says: ${says}: left alone`', 1, '', '^(y0|t1)'),
    ('the run: the words for a pull request that no line shows', 'for which the plan says: ${says}: left alone', 'for which the plan says ${says}: left alone', 1, '', '^(y0|t1)'),
    ('the run: a dry run of row 4 says what row 7 says', "`${id}: branch ${name} is at the planned commit and has no pull request: would open a pull request`", "`${id}: would push ${name} (${short(item.built)}) and open a pull request`", 1, '', '^(t11)'),
    ('the run: a dry run of row 7', '`${id}: would push ${name} (${short(item.built)}) and open a pull request`', '`${id}: would push ${name} and open a pull request`', 1, '', '^(s03)'),
    ('the run: `plan` with --dry-run says yes', "output(!dryRun && wants.length > 0 ? 'yes' : 'no');", "output(wants.length > 0 ? 'yes' : 'no');", 1, '', '^(s0[3-6])'),
    ('the run: `plan` says yes for nothing to open', "output(!dryRun && wants.length > 0 ? 'yes' : 'no');", "output(!dryRun ? 'yes' : 'no');", 1, '', '^(s0[3-6])'),
    ('the run: `plan` without --dry-run does not end with the line of a dry run', "say('dry run: nothing was written');", "if (dryRun) say('dry run: nothing was written');", 1, '', '^(s04|s06)'),
    ('the run: the body that is too long', "refused to push: the body of the pull request would be longer than ${bodyLimit} characters", "refused to push: the body would be longer than ${bodyLimit} characters", 1, '', '^(y08|y09)'),
    ('the run: no approvals line', 'refused to push: the check gives no approvals line for the commit', 'refused to push: the check gives no approvals', 1, '', '^(y07)'),
    ('the run: a commit that cannot be read', "reasons = ['the commit cannot be read'];", "reasons = ['the commit cannot be read back'];", 1, '', '^(y23)'),
    ('the read-back: a field that the plan has not is not counted', 'else fields.other += 1;', 'else fields.other += 0;', 1, '', '^(s17)'),
    ('the read-back: the line feed of the message is dropped', "message: cut < 0 ? '' : raw.slice(cut + 2)", "message: cut < 0 ? '' : raw.slice(cut + 2).trimEnd()", 1, '', '^(s15|t15)'),
    ('the read-back: the last author counts', "else if (key === 'author' && fields.author === null) fields.author = value;", "else if (key === 'author') fields.author = value;", 1, 'git writes one author, and the case would need a commit with two: not made by git, so no replay can make one', None),
    ('hide: a start of seven characters is a start', 'for (let length = Math.min(secret.length - 1, out.length); length >= 8; length--) {', 'for (let length = Math.min(secret.length - 1, out.length); length >= 7; length--) {', 1, '', '^(x2)'),
    ('hide: a start of nine characters is a start', 'for (let length = Math.min(secret.length - 1, out.length); length >= 8; length--) {', 'for (let length = Math.min(secret.length - 1, out.length); length >= 9; length--) {', 1, '', '^(x2)'),
    ('hide: the secret is not taken out of the line', 'let out = redact(text, secrets);', 'let out = text;', 1, '', '^(x2)'),
    ('the refusal is cut at 299', 'said(error.message, 300)', 'said(error.message, 299)', 1, '', None),
    ('the refusal is cut at 301', 'said(error.message, 300)', 'said(error.message, 301)', 1, '', None),
    ('the usage: the words', "const USAGE = 'Usage:\\n  revert.mjs plan", "const USAGE = 'Use:\\n  revert.mjs plan", 1, '', None),
    ('revertOf: the repository is compared as it is written', 'full.toLowerCase() !== repo.toLowerCase()', 'full !== repo', 1, '', None),
    ('revertOf: the first line ends at a carriage return as well', "MARKER_FORM.exec(body.split('\\n')[0])", "MARKER_FORM.exec(body.split(/\\r?\\n/)[0])", 1, '', None),
    ('renderBody: the names are cut to eight at the most when the body is too long', 'for (let paths = NAMED - 1; paths >= 1; paths--)', 'for (let paths = NAMED - 2; paths >= 1; paths--)', 1, '', None),
    ('renderBody: not even one name is tried', 'for (let paths = NAMED - 1; paths >= 1; paths--)', 'for (let paths = NAMED - 1; paths >= 2; paths--)', 1, '', None),
    ('renderBody: the names are not cut when the body is too long', 'const body = make(0, paths);', 'const body = make(0, NAMED);', 1, '', None),
]
M += R

# a mutant that does not apply (its old text is in the program fewer times than its occurrence needs) changes nothing: refuse to start, whatever --only selects
stale = []
for name, old, new, nth, *rest in M:
    found = len(re.findall(re.escape(old), source))
    if found < nth: stale.append(name); print('REFUSED   %s: %s has its old text %d time(s) and the mutant needs %d: %s' % (name, FILE, found, nth, old))
if stale: sys.exit('%d of %d mutants do not apply to %s' % (len(stale), len(M), FILE))


def one(copy, index):
    name, old, new, nth, note, *rest = M[index]
    cases = rest[0] if rest else None
    path = os.path.join(copy, FILE)
    positions = [m.start() for m in re.finditer(re.escape(old), source)]
    if len(positions) < nth: return index, 'NOT FOUND', '', ''
    at = positions[nth - 1]
    open(path, 'w').write(source[:at] + new + source[at + len(old):])
    try:
        result = subprocess.run(['node', '--test', '--test-name-pattern', PURE, TEST], cwd=copy, capture_output=True, text=True)
        stage = 'pure'
        if result.returncode == 0 and full:
            result = subprocess.run(['node', '--test'] + (['--test-name-pattern', cases] if cases else []) + [TEST], cwd=copy, capture_output=True, text=True)
            stage = 'full'
    finally:
        open(path, 'w').write(source)
    failing = [m.group(1) for m in re.finditer(r'^\s*✖ (\S.*?) \(', result.stdout, re.M)]
    leaves = [f for f in failing if not f.startswith(('what a run decides', 'the body of', 'the names', 'the command line', 'what stops a run', 'what counts', 'the read-back', 'the runs of', 'the cases'))]
    count = re.search(r'^ℹ fail (\d+)', result.stdout, re.M)
    status = 'killed' if result.returncode != 0 else ('SURVIVED' + (' (equivalent: %s)' % note if note else ''))
    return index, status, '%s: %s' % (stage, count.group(1) if count else '?'), ', '.join(leaves[:3])


def main():
    copies = []
    for n in range(workers):
        copy = tempfile.mkdtemp(prefix='mutate-revert-write-')
        for item in os.listdir(repo):
            if item in ('.git', 'node_modules'): continue
            src = os.path.join(repo, item)
            (shutil.copytree if os.path.isdir(src) else shutil.copy2)(src, os.path.join(copy, item), **({'symlinks': True} if os.path.isdir(src) else {}))
        copies.append(copy)
    only = sys.argv[sys.argv.index('--only') + 1] if '--only' in sys.argv else None
    todo = [i for i in range(len(M)) if only is None or re.search(only, M[i][0])]
    results = {}
    with concurrent.futures.ThreadPoolExecutor(workers) as pool:
        def worker(n):
            while True:
                try: index = todo.pop(0)
                except IndexError: return
                results[index] = one(copies[n], index)
        list(pool.map(worker, range(workers)))
    killed = survived = missing = 0
    for index in sorted(results):
        _, status, count, first = results[index]
        print('%3d %-9s %-12s %s%s' % (index, status.split(' ')[0], count, M[index][0], '  -> ' + first if first else ''), ('  [' + status + ']') if status.startswith('SURV') and '(' in status else '')
        killed += status == 'killed'
        survived += status.startswith('SURVIVED')
        missing += status == 'NOT FOUND'
    print('%d mutants, %d killed, %d survived, %d not found' % (len(M), killed, survived, missing))
    for copy in copies: shutil.rmtree(copy, ignore_errors=True)


main()
