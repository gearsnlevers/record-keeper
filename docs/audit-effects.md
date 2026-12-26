# What the audit does with what it finds

Status: describes the released kit (as of v1.5.0; written in M2.9a, with the approvals that are carried (A-03 below) added in the release v1.4.0); [record 0002](decisions/0002-an-approval-can-follow-the-change-when-a-repository-chooses-it.md), which states their rule, is accepted. This page is the offline half of the audit's effects. [The audit](audit.md) reads the history and lists violations and acts. This page says how the acts are checked against the reviews of the pull requests that merged them, and how the violations become a **plan**: which incident issues to open, update, reopen or close, which lines to append to the incident log, and what to write as the record of the run. It is plain code that reads git and files and prints a plan. It reads nothing from GitHub and writes nothing anywhere. The program that asks GitHub for the evidence and carries the plan out, and the workflow that runs it every night, are M2.9b; the announcements are M2.9c. This page is not part of the protocol. It is read with [the audit](audit.md), whose rules it extends, and with [the owners' approval](approvals.md), whose counting it reuses.

## How the pieces fit

M2.9b runs, in this order, in a full clone of the default branch:

1. `record-keeper audit --json --adopted --head HEAD`: the violations and **the acts**, with the commit that carries each.
2. For each commit that carries an act, ask GitHub which merged pull request contains it, what its reviews are and when the check first ran on its head. Write that down as the **evidence file**.
3. `record-keeper audit-plan ...` with the evidence and the **issues** that exist: the plan.
4. Do what the plan says, and exit with a failure while a violation stands.

Steps 1 and 3 are this page. Between them there is only a file, so every rule below can be tested with files and no network.

## Where the audit starts: `--adopted`

`audit --adopted` takes the place of `--from`. It starts the audit at **the commit that adopted the kit**: the oldest commit on the first-parent history of the head whose tree holds the settings file ([settings](settings.md)) as a regular file (mode `100644` or `100755`). That commit is not judged and its tree is the base of the next, as for `--from`. History before it was not under the rules.

- It is derived and not configured: anyone can recompute it from the history, and it is not stored where a writer could move it. The cost is that the audit cannot tell that the early history was rewritten; the pointer to the last audited commit, which the program keeps, catches that ([the audit](audit.md#history-that-has-been-rewritten)).
- `--adopted` and `--from` together are a usage error (exit status 2). A history in which no commit holds the settings file is not an adopted repository: `audit --adopted` prints `record-keeper: no commit of the history holds .github/record-keeper/settings.yml` and exits with 2.
- The result of the audit gains the field `from`: the full id that was used, or `null` when there was none.

## The result as data: `--json`

`audit --json` prints the result of the audit as one JSON document on one line and exits with 0 whatever it holds (2 for anything unreadable). The document is the object `{ "head", "from", "folder", "judged", "violations", "excused", "undone", "acts", "cases" }` that [the audit](audit.md#what-it-returns) returns, in this order: `from` is the full id the audit started at or `null`, and each violation of the three lists is `{ "commit", "kind", "file", "rule", "detail" }`, with `line` for a violation of the settings, then `paths` (the paths it concerns, [what is undone](audit.md#what-is-undone)) and, for an excused one, `note`. `undone` is a list also when it is empty. The program reads the commits that carry acts from it. An act `erratum` of a commit has one more key, `sameChange`, when the settings of the first parent say `approval-covers: change` and there are commits of the pull request that have the same change as the commit (a merge commit has its pull request in the history): the list of their ids, in byte order. It is the list that `needs` gives the pull request check ([the 48 hours](errata-and-deviations.md#the-48-hours)); a commit that is not a merge commit, or whose pull request is not in the history, has none.

## Evidence: `--evidence <file>`

Without evidence the audit lists the acts of every commit and does not judge whether they were approved ([the audit](audit.md#what-it-judges)). With `--evidence <file>` it does. The file is one JSON document: an object whose keys are full commit ids (40 or 64 hexadecimal digits, in lower case) and whose values have exactly these keys:

| Key | Value |
| --- | ----- |
| `pull` | `null` when no merged pull request contains the commit; otherwise the pull request as GitHub's REST API returns it, of which these fields are read: `number` (positive integer), `user.id` (positive integer, or `null` for an account that was deleted), `head.sha` (full commit id), `merged_at` (a time like `2026-11-07T12:00:00Z`) |
| `started` | the time the check `Records integrity` first ran on `head.sha`, written like `merged_at`, or `null` when it never ran |
| `reviews` | the reviews of the pull request as GitHub returns them, a list or a list of pages, exactly as for `--reviews` of `check-pr` ([approvals](approvals.md#what-the-caller-gives)); `[]` when `pull` is `null` |

A file that does not fit is **unreadable**: the audit prints `record-keeper: <file>: <reason>` and exits with 2, as it does for `--reviews`. The reasons, the first that applies, with the entry named by its key:

| Reason | When |
| ------ | ---- |
| `is not one JSON document` | the bytes are not UTF-8 or not one JSON document |
| `is not an object` | the document is not an object |
| `<key>: is not a full commit id` | a key is not 40 or 64 lower-case hexadecimal digits |
| `<key>: is not an object with the keys pull, reviews and started` | a value is not an object, or its keys are not exactly those three |
| `<key>: pull: is not null or an object` | `pull` is neither |
| `<key>: pull: number is not a positive integer` | `number` is not one |
| `<key>: pull: user is neither null nor an object with a positive integer id` | `user` is |
| `<key>: pull: head.sha is not a full commit id` | `head.sha` is missing or not one |
| `<key>: pull: merged_at is not a time like 2026-11-07T12:00:00Z` | `merged_at` is missing or not one |
| `<key>: started: is neither null nor a time like 2026-11-07T12:00:00Z` | `started` is |
| `<key>: reviews: <reason>` | `reviews` does not fit; the reason is that of `--reviews` |

The entries are read in the order of their keys as bytes. A number is a positive integer when it is a JSON number that is a whole number from 1 to 2^53 - 1.

- **Every commit that carries an act needs an entry.** With evidence given, a commit with an act and no entry is not a violation but an error: the audit prints `record-keeper: no evidence for the commit <id>` and exits with 2. A run that could not collect its evidence fails and says so. It does not accuse. Entries for commits without an act are ignored.
- **Which pull request.** The program passes the merged pull request that GitHub names for the commit. The audit does not check that the pull request's merge commit is the commit: a rebase merge puts several commits of one pull request on the branch.
- **Reviews after the merge do not count.** A review whose `submitted_at` is later than `merged_at` is left out before the count. An approval that arrives after the merge approves nothing that was checked.

## A-03: an act that was not approved

For a commit that carries acts, with evidence given, the audit judges the same change again with what only the pull request knew: it runs the code of `check-pr` ([checking a change](checking-a-change.md)) with the author, the reviews, the clock and the head commit of the evidence. Settings are those of the base, as always. Then:

- **The head commit** the reviews must name is `head.sha` of the pull request, not the commit on the branch: a squash or a rebase gives the branch a commit that no review names.
- **Carried approvals.** With `approval-covers: change` in the settings of the first parent ([settings](settings.md)), the count of approvals also has the approvals of earlier commits that carry ([approvals](approvals.md#when-an-approval-is-carried)): the commit must be in the repository, an ancestor of `head.sha` and not that commit, and hold the same files as the commit that is judged for every file of the change, which for a merge commit is its net change against its first parent. A pull request that was merged with a merge commit has its commits in the history, so there it can carry. A squash or a rebase puts commits on the branch that no review names, and the commits that the reviews name are not in the history of the default branch that the audit checks out: a commit that the repository does not hold does not carry and is not an error, so the audit counts as it did before. (When the branch of the pull request is still in the clone, its commits are there, and the same rule carries them: the audit does not ask how the pull request was merged.) The amendment bar and the act `owners` count the approvals of `head.sha` only, as they do for the pull request check; the act `erratum` is counted with the carried approvals, as the other acts are.
- **The clock** starts at `started`, which for an erratum with `sameChange` is the earliest first run of the check on the head of the pull request and on those commits ([the audit run](audit-run.md)), as the pull request check takes the earlier of `--since` and `--since-change`; the audit judges what the evidence says and does not ask where it came from. Where `check-pr` uses "now", the audit uses `merged_at`. So an erratum that changes the seal is also judged for its 48 hours (**P-13**, reported with its own rule and detail, as the pull request check does), and an amendment for its seven days. Without `started`, `P-13` says `no clock`, and the bar for an amendment says `no clock`.
- **The issues and pull requests that a note cites** are still taken to exist, as in the audit without evidence.

Each act of the commit that is not met is a violation of the rule **A-03**, found at that commit, with the detail `<kind> <path>: <reason>`:

| Reason | When |
| ------ | ---- |
| `no pull request` | `pull` is `null`: the act reached the branch some other way (a direct push, a bypass) |
| `<n> of <m> approvals` | an act of any kind but `owners` and `amendment`: `n` owners count, `m` are needed (with carried approvals in `n`, but for the act `erratum`, whose `n` is the approvals of `head.sha` only) |
| `<n> of <m> owners` | an `owners` or `amendment` act: the owners' count is below every owner |
| `<h>h of 168h` | the owners all approve, and the last approval came less than seven days after `started` |
| `no owners`, `no clock` | the bar cannot be met: the settings name no owner, or `started` is `null` |

The wording of the last three is that of `check-pr`, which prints them for the same cause. A violation of **A-03** has the file of the act when the act is one of a record (`accept`, `erratum`, `deviation`, `amendment` of a record file), so a `Known deviations` note of that record that names the commit excuses it, as it excuses any violation of that record ([the audit](audit.md#what-a-note-excuses)). For an act of the settings, the pin, the workflow files or the code the file is `null`, and nothing resolves it: a note belongs to a record, a revert does not take a violation away, and an approval that comes after the merge does not count ([what resolves a violation](#what-resolves-a-violation)).

## The plan: `audit-plan`

```
record-keeper audit-plan --head <revision> [--adopted | --from <id>] [--since <id>] [--repo <path>]
                         [--evidence <file>] --issues <file> --now <time>
```

The audit options are those of `audit` (`--adopted` and `--from` together are a usage error here too). `--issues` is a file with the **issues of the repository** as GitHub returns them, a list or a list of pages. An entry with a `pull_request` key is a pull request and is ignored. Of an issue these fields are read: `number` (a positive integer), `state` (`open` or `closed`), `title` (text), `body` (text or `null`) and `user` (`null`, or an object with the text `login` and the text `type`). `--now` is the time of the run, like `2026-11-10T03:00:00Z`; anything else is a usage error. A file that does not fit is unreadable, as above, with the reasons `is not one JSON document`, `is not a list`, `mixes issues and pages`, and `entry <n>: <why>` with `is not an object`, `number is not a positive integer`, `state is neither open nor closed`, `title is not text`, `body is neither null nor text` or `user is neither null nor an object with the text login and type`, counted from 1 over the flattened entries.

It prints one JSON document and exits with 0. **Its exit status is not the verdict**: the program has to carry out the plan also when a violation stands. The verdict is the field `failed`. The status is 2 for anything unreadable, as for `audit`.

```
{ "run":    { "at", "head", "from", "judged", "violations", "excused", "undone"? },
  "failed": true | false,
  "issues": [ { "action", "key", "number"?, "title", "body" } ],
  "log":    [ { "at", "event", "key", "violations": [ ... ], "undone"?: [ ... ] } ] }
```

with the keys in this order and no white space but the one inside texts. `failed` is true when `violations` is not 0: when any violation stands that no note excuses and that is not undone.

### Which issue is whose: keys, markers, trust

- **The incident key** of a violation is `<subject>:<rule>`, where the subject is the four digits of the number of the record when the file of the violation is a record file, `other` when it is another file, and `-` when it has none. So there is **one issue for each record and each rule**; all the files that are not records share one for each rule.
- **The marker** of a key is the line `<!-- record-keeper:incident <key> -->`, the first line of the body of the issue. An issue belongs to a key when the first line of its body is exactly that marker (below).
- **Only an issue that the bot wrote counts.** The author of an issue is trusted when its `user.type` is `Bot` and its `user.login` is `github-actions[bot]`. An issue with a marker and another author is not an issue of the audit: the plan does not read it, does not change it and does not count it. Anyone can open an issue that carries a marker; if they could make the audit update theirs, they could also make it close the real one.

### What the plan says about each key

For every key that has a violation that stands, or has an open issue of the audit. A violation that is excused or undone is not one that stands ([the audit](audit.md#what-is-undone)): a key that has only such violations has no violation here, and its open issue is closed. The body of an issue lists the violations that stand and nothing else.

| The key has | The plan has |
| ----------- | ------------ |
| a violation, no issue of the audit | `open` |
| a violation, and an open issue (the one with the lowest number if there are several) whose title or body differs from the one the audit would write | `update` that issue, with `number` |
| a violation, and an open issue that has the same title and body | nothing |
| a violation, and only closed issues | `reopen` the one with the lowest number, with the title and body |
| no violation that stands (none, or all of them excused or undone), and an open issue | `close` every open issue of the key, with `body` the text of a resolved issue |
| a violation, and more than one open issue | the one with the lowest number as above, and `close` for each other, with `body` the marker and `Duplicate of #<number>.` |
| no violation that stands, and no open issue | nothing |

An `open` has no `number`; a `close` has no `title`; every other action has both. The actions come in the order of the keys, as bytes, and for one key in the order `open`, `reopen`, `update`, `close`, with equal actions in the order of their numbers.

**The title** is `Records: <label>: [<rule>] <what>`, where the label is the number of the record, `other files` or `the repository`, and `<what>` is the text of the rule as the audit prints it ([the audit](audit.md#what-it-returns)). Every violation of a key has the rule of the key, so the title is the same for all of them.

**The body** is the marker, a line that says what the issue is, an empty line, and one line for each violation of the key in the order of the audit, each ending in a line feed:

```
<!-- record-keeper:incident 0012:P-02 -->
The audit of the default branch found this. It is updated on every run and closed when the violation no longer stands. A violation found at a commit is undone when the paths it concerns are, at the tip, as they were before that commit: a pull request that reverts the commit does that where the check accepts the revert. A note that names the commit, in the Known deviations of the record, excuses it while the record is in the tip. A seal or an erratum that comes later does not resolve it, and a revert that removes a record is a violation of its own (P-01: a record is never removed).

- 9f2c1d0b...: `docs/decisions/0012-the-name.md`: [P-02] is sealed and its text has changed
```

A violation line is `- <place>: <where>: [<rule>] <what>`, and ` (<detail>)` when there is one, as `audit` prints it, except that `<place>` is the whole commit id, `the tip <id of the head>` for a violation of the state, and `the history` for a rewritten one, and that `<where>` and `<detail>` are code spans, as the next paragraph says. A violation of the settings has the settings path (and `:<line>` when it has one) as `<where>`, a violation with no file the records folder, and any other the path of the file in it. The full id is there so that GitHub links it.

**The text of a repository in a violation line.** `<where>` and `<detail>` hold text that a person committed: a name in the records folder, the `folder` of the settings, the path of a workflow, an item of `applies-to`, a line of the settings, a value of `.gitattributes`. Whoever's commit reaches the default branch can write them, so **each of them is written as one code span, always, with no condition**: the text between two backticks, written as the revert writer writes a path: `printable` first (it writes 102 code points as `\u{hex}`; [the list](revert.md#the-characters-that-printable-writes)), then a backtick written `\u{60}` and an `@` written `\u{40}` ([the revert plan](revert.md#the-revert-plan)); the function that does it, `span`, is the writer's too. The commit id and the words of `<place>` (hexadecimal digits and fixed words), the rule code and the words of `<what>` (the kit's own text) are plain text, not code. A rule of the format has no `<detail>` (the log section below says why), so its line has no parentheses. The same line for a stray file named ``@octocat #12 `x`.txt`` in the records folder, as the earlier text wrote it (first) and as it is written now (second):

```
- 9f2c1d0b...: docs/decisions/@octocat #12 `x`.txt: [V-05] is not README.md, template.md or a record file named NNNN-short-title.md in lower case with hyphens
- 9f2c1d0b...: `docs/decisions/\u{40}octocat #12 \u{60}x\u{60}.txt`: [V-05] is not README.md, template.md or a record file named NNNN-short-title.md in lower case with hyphens
```

The first line has, as GitHub reads Markdown, a mention of an account, a reference to issue 12 and a code span of its own; in the second the whole name is one code span, and GitHub reads nothing in it. The same holds for a detail: a line of the settings that is not YAML was written ``[S-03] has a line that is not in the subset of YAML that the kit reads (not yaml #12 see [x](http://example.com))``, with a reference and a link in it, and is written ``[S-03] has a line that is not in the subset of YAML that the kit reads (`not yaml #12 see [x](http://example.com)`)`` now.

What was seen on GitHub: the same escapes in a code span of the body of a pull request that the revert writer opened were rendered as plain code, with no mention and no cross-reference ([what only a sandbox can show](revert.md#what-only-a-sandbox-can-show-slice-5), row 7). **The violation line itself was not looked at on GitHub after the change.** The escapes are for reading and cannot be undone: a backslash is not escaped, so a name that already holds the characters `\u{40}`, typed by a person, is written as it is and looks like the escape of an `@`. The log keeps the real text.

The line that says what the issue is says what resolves the violations of the key, and what does not, and that depends on where the audit found each of them ([what resolves a violation](#what-resolves-a-violation)).

**The lines of a revert.** After the violation lines the body has an empty line and, for each commit of the key that [the revert plan](revert.md#the-revert-plan) has an entry for with the status `offered` or `not-possible`, one line `- <the whole id of the commit>: <the words>`, oldest commit first and each ending in a line feed, **for the 25 newest of them at most**, and when there are more, one more line ``- <N> older commits of this key have no line here. The command `revert-plan` lists every commit.`` (``- 1 older commit of this key has no line here. ...`` for one), so that the body stays under the 65,536 characters that GitHub allows; the words are those of [the lines in the incident issue](revert.md#the-lines-in-the-incident-issue). The status `undone` and the status `excused` have no line: such a violation is not one of the body. A key with no such commit has no empty line and no line, and its body is what this page says above, byte for byte (the incident of the tip, of the history, or of a commit that is not in the plan). A line holds no time and no number, so a run that finds nothing new changes no issue, and the same line stands in every issue that lists the commit. A path, an act and the detail of a problem are written in code spans, as the violation lines are, **the detail always** and not only when it holds a closing keyword, so the line mentions nobody, makes no reference, links nothing and closes no issue, whatever the names of the files and the text of the problem are. `audit-plan` asks the plan of the same audit that it reports, with the same evidence, and the plan does not run the audit again. The plan builds the commits of the reverts as loose objects in the repository it reads and removes its temporary index file: it writes no reference, no work tree and no index, and nothing of it is kept in the log or in the record of the run. The first run after an update of the kit therefore changes the body of each open incident issue that has such a line, once.

**An issue of the earlier text is rewritten once.** Before the violation lines were written in code spans, `<where>` and `<detail>` were plain text, and the detail of a refusal in the lines of a revert was a code span only when it held a closing keyword. The first run after the update that writes them as the page says changes the body of each open incident issue that has a violation line, once, as it did when the lines of a revert were added: the issue is updated with the number, the title and the labels it had ([what the plan says about each key](#what-the-plan-says-about-each-key)), and the next run finds nothing to do. A closed issue is not compared: it is reopened with the new text when its violation stands again, and an issue whose violations are gone is closed with the text of a resolved issue, which has no violation line. **Not measured:** whether GitHub keeps the earlier text of an edited issue in its history, and whether an account that the earlier text mentioned keeps the notification; a notification that was sent cannot be taken back by the kit.

**A name with one of twenty code points is written differently once.** Until 2026-12-25 the `printable` of the library showed U+00AD, U+180E, U+200B to U+200D, U+2060 to U+2065, U+206A to U+206F and U+FFF9 to U+FFFB as they are, and the one of the updater wrote them as `\u{hex}`; the kit has one function now, and it writes them ([the list of the 102 code points](revert.md#the-characters-that-printable-writes)). **A name or a detail that holds one of the 20 reads differently now**: in a violation line, in a line of a revert and in the lines that `audit` and `check-pr` print it is `\u{ad}`, `\u{200b}`, `\u{2060}` and so on, and no longer the character itself. So the first run after the update that brings the one function **rewrites the body of each open incident issue that holds such a name or a detail, once**, in the way of the paragraph above (the number, the title and the labels stay, and the next run finds nothing to do; a closed issue is reopened with the new text when its violation stands again). An issue with no such name is not touched, and the log keeps the real text. **Not looked at on GitHub:** how GitHub shows these 20 code points, in an issue or in the body of a pull request, and so whether the earlier text of an open issue read as another name there; the change was tried on the code, with names that hold each group of the 20 (the cases `c28` and `e46` to `e49` of [the fixtures](#the-fixtures)) and not on GitHub.

A **resolved** issue has the marker, a line feed, and `No violation of this kind stands. Closed by the audit.` and a line feed. A **duplicate** has the marker, a line feed, and `Duplicate of #<number>.` and a line feed.

An issue whose first line is the marker, read up to the first line feed with one carriage return before it taken off, belongs to the key; GitHub keeps the line endings that were written.

### What resolves a violation

The audit judges every commit against its first parent, on every run ([the audit](audit.md#what-it-judges)). A violation found **at a commit** is a property of that commit's change. It stays while the paths it concerns differ at the tip from what they were before the commit, and it is **undone** when they are as they were ([the revert](revert.md#what-undone-is)): then it is listed apart, it does not count, and an issue whose key has no violation that stands is closed. A violation found **at the tip** is a property of the tree as it is, so it goes when the tree no longer has it. A note excuses a violation of a record at a commit, and only that ([the audit](audit.md#what-a-note-excuses)). This is what each way does:

| Where the audit found it | Closes the issue | Leaves it open | Adds a violation |
| ------------------------ | ---------------- | -------------- | ---------------- |
| **At a commit, in a record:** the kind is `commit` or `register` and the file is a record (every rule of a record, and A-03 for an act of a record) | a note in the `Known deviations` of the record, at the tip, that names the commit; the paths of the violation put back as they were before the commit (a revert that the check accepts) | a seal, an erratum or another repair of the tip, an approval that comes after the merge (A-03) | a revert that removes a record is P-01, and a note can excuse that only once the record is in the tip again |
| **At the tip only:** the kind is `state` (P-04 to P-07, P-10, P-19) | the tip no longer has it; for a record with no seal, its first seal from `seal --adopt` | a note | a revert that removes a record is P-01, with a gap in the numbers and an index row for a record that does not exist |
| **At a commit, not in a record:** the file is `null` or is not a record (A-03 for the settings, the owners, the pin, a workflow, the code, the files that agents read or the README of the folder; every rule S; the rules of the folder, V and T; P-08, P-09 and P-15) | the paths of the violation put back as they were before the commit | a note, a repair of the settings or of the folder that does not put the paths back, an approval that comes after the merge (A-03) | a revert is judged like any commit: its act needs an approval of its own (A-03), and a change in the shared folder is P-08 again |
| **The history:** the kind is `history` (A-01) | a start that is in the history | | |

The run of the workflow starts at `--adopted` and gives no `--since`, so it does not find A-01. A violation at a commit that has no record has one way out: the paths put back. No note excuses it and the kit has no other waiver, so until they are back the issue stays open and the audit reports it on every run. A violation that has no path (a violation of a rule that names a file that the commit did not change, when the commit changed nothing in the records folder) is never undone ([the revert](revert.md#the-paths-of-a-violation)).

The line that follows the marker is the sentence `The audit of the default branch found this. It is updated on every run and closed when the violation no longer stands.`, which is true for every key, and then, after a space each, the sentence of every row of the table that the key has a violation in, in the order of the table. A key has the sentence of a row when one of its violations is in that row; the history has none.

```
A violation found at a commit is undone when the paths it concerns are, at the tip, as they were before that commit: a pull request that reverts the commit does that where the check accepts the revert. A note that names the commit, in the Known deviations of the record, excuses it while the record is in the tip. A seal or an erratum that comes later does not resolve it, and a revert that removes a record is a violation of its own (P-01: a record is never removed).
```

```
A violation found at the tip is not at a commit, so no note excuses it: it closes when the tip no longer has it.
```

```
A violation that is not of a record cannot be excused by a note, and the kit has no other waiver for it: it is undone when the paths it concerns are, at the tip, as they were before that commit, so the only way out is to put the change back. An approved pull request that makes the same change again brings the violation back, and a violation that has no path cannot be undone.
```

When the rule of the key is **A-03** and the key has a violation of the first or the third row, the line ends with one sentence more, because the audit leaves out the reviews that came after the merge ([evidence](#evidence---evidence-file)):

```
An approval that comes after the merge does not count.
```

**The sentence for a record with no seal.** When **every** violation of a key is `P-06` with the detail `no seal` found at the tip (a record that says `accepted` or `superseded by NNNN` and has no `seal:` line, and that no commit of the history reported: it was in the tree when the kit was adopted), the sentence of the second row says where the answer is, in place of the one above:

```
A violation found at the tip is not at a commit, so no note excuses it. A record that has never been sealed gets its first seal from `seal --adopt` in a pull request ([adopting with records that already exist](https://github.com/gearsnlevers/record-keeper/blob/main/docs/install.md#adopting-with-records-that-already-exist)); the audit closes this issue when the seals are merged.
```

The same detail at a commit, a record that was accepted with no seal or that lost its seal line in a change, is in the first row: sealing it later does not take the violation at that commit away, and a note that names the commit does. A key that holds another detail of `P-06` among its violations (`seal does not match`, `unknown generation gN`) has no sentence for a record with no seal, and so has every key of another rule.

An open issue whose body differs from the text that the audit would write now is updated by the next run, once (the table of [what the plan says about each key](#what-the-plan-says-about-each-key)). The update writes the body; the title, the number and the labels of the issue stay.

### The log and the run record

For each action in the plan the `log` has one entry, in the same order: `{"at": <now>, "event": <event>, "key": <key>, "violations": [...]}` with `event` `opened`, `reopened`, `changed` (for `update`) or `closed`. `violations` are the violations of the key, each as `{"commit", "kind", "file", "rule", "detail"}` in the order of the audit, and `[]` for `closed`. The `detail` of a violation of a rule of the format (a rule that begins with `V-`) is `""` in the log and absent from the line of the body: the pages do not say what the format rules put there, and the text of an issue should not change with the version of the kit. A duplicate that is closed has the extra key `"duplicate"` with the number it duplicates, before `violations`. An entry has the key `"undone"`, after `violations`, exactly when the key has violations that are undone (also the entry of a `closed` whose `violations` is `[]`, and that of a duplicate): they are written as the violations of the entry are, so the log keeps what happened to an incident that was closed because its violations were undone. M2.9b appends each entry to `incidents.jsonl` on the branch `record-keeper/log`, one line each.

`run` is what M2.9b writes as `last-run.json`: `at` is `--now`; `head` the full id of the head; `from` the full id the audit started at, or `null`; `judged`, `violations` and `excused` the counts of the audit, and `undone` the count of the violations that are undone, after `excused`, only when it is above 0. It is what the setup check (M3) reads to see that the audit runs, and what shows the age of the last run.

## What this does not do

- **It does not read GitHub.** Which pull request contains a commit, its reviews and the start of the check are the program's to ask; this page says what it must hand over.
- **It does not write an issue, a branch or a status.** The plan is data. The one thing it writes is the loose git objects of the reverts that the plan of reverts builds, in the repository it reads ([the revert](revert.md#the-revert-plan)).
- **It does not announce.** An act that was approved is not mentioned by `audit-plan`; [the announcements](announcements.md) have their own plan, `announce-plan`.
- **It does not read a pull request that is not merged.** Evidence is only for what reached the branch.
- **It does not know whether the bot is the author of an issue.** It believes the fields of the issues file. That the file is GitHub's answer is the program's to see to.
- **It does not remember anything.** Every run plans from the whole history and the issues as they are; the log and the last-run record are written, never read.
- **It does not look for a revert that was made.** It is told by the audit which violations are undone, from the state of the paths and nothing else, and it treats them as it treats the ones that are gone ([what resolves a violation](#what-resolves-a-violation)). It says, for a commit that has a violation that stands, whether a revert could be made ([the lines of a revert](#what-the-plan-says-about-each-key)), and makes none.

## Choices in this draft for you to decide

1. **Evidence is a file the program makes, not a call the audit makes.** The audit stays free of the network and of a token, as the rest of `record-keeper.mjs`. The cost is a second step in the program and a file format to keep in step.
2. **An act with no pull request is a violation, whoever pushed it.** In the single-owner mode too: the author counts as an approval of a pull request, not of a push. The audit exists to see what went round the check.
3. **A missing entry is an error, not a violation.** A run that could not collect its evidence fails with 2, and the failure is visible, but nobody is accused of what the program failed to read.
4. **Reviews after the merge do not count, and the clock stops at the merge.** The alternative, the live reviews as of the audit, would let an approval after the fact make an old violation disappear.
5. **One issue for each record and rule, not each commit.** A record changed in three commits has one issue with three lines. The alternative, one issue for each commit, is more to read and more to close.
6. **A violation that returns reopens the old issue** and does not open a new one, so the history of one problem stays on one page. Duplicates are closed.
7. **The files that are not records share an issue for each rule,** whatever their names, so that a marker never holds a name that could break out of the comment.
8. **The verdict is a field, not the exit status,** so that the program can always carry out the plan.
9. **Only `github-actions[bot]` is trusted** as the author. A deployment that uses an app of its own would need a setting; none exists yet.
10. **The line says what resolves the violations of the key by where the audit found them, not the three ways of the protocol.** A violation at a commit is a property of that commit, so a later commit does not take it away: a revert and an erratum were offered as ways out and are not, and a revert that removes a record adds P-01. The text says what the audit does: a note excuses a violation of a record at a commit, the tip closes when it is fixed, and a violation with no record has no way out. The alternative, to keep the three ways in the text, tells a person to do what makes it worse.
11. **The text of a repository in an incident issue is a code span, always.** Decided by the owner on 2026-12-24, after the earlier text was seen on GitHub in a public test repository on 2026-12-24 (UTC): a name written raw mentioned an account and a number made a reference. A link in plain text is live by the rules of Markdown, which was not tried. A code span with the escapes of the revert writer shuts all of that at once, for the violation lines and for the detail of a refusal in the lines of a revert, and needs no rule about which text is dangerous. The alternatives were to write only the `@` and the `#` in another way, which leaves links, images and HTML, and to write the announcements the same way, which an outsider cannot reach: the path of an act is a path of the kit or a record file name, and only the setting `folder` could carry another character.

## The fixtures

[test/fixtures/audit-effects](../test/fixtures/audit-effects/README.md) holds histories, evidence files, issues files and the plans that the audit must print for them, with the lines of a revert that the bodies of the issues have. The plan of reverts has fixtures of its own ([test/fixtures/revert](../test/fixtures/revert/README.md)).
