# The revert

Status: a SPECIFICATION, written on 2026-12-18 as slice 1 of milestone M5, **built and released: slices 2 and 3 in the release v1.5.0, and slice 4 in the release v1.6.0 (published on 2026-12-24).** **Slice 2 is built** (the audit learns `undone`: the field `paths`, the list `undone`, the count line, the incident that closes, the key of the log, the filter of `announce-plan`) **and so is slice 3** (the command `revert-plan` and the lines in the body of an incident issue); **both are in the release v1.5.0. Slice 4 was specified (stage A) and built (stage B), and it is in the release v1.6.0:** the setting `revert`, the field `built.commit` of the plan, the export of the reader of the evidence from `run-audit.mjs`, the program `revert.mjs`, the workflow `Records revert`, the install set, the guards of the two files and the two findings of the setup check, **the setting and the program in the same release.** The second implementation of the writer (its reference `reference/revert_write_ref.py`, its builder, its fixtures and its fuzz harness: [the reference implementations](../reference/README.md)) is in that release too, and the code of the commit that v1.6.0 was cut from was **tried against GitHub** in a test repository on 2026-12-23 and 2026-12-24 (slice 5): [what only a sandbox can show](#what-only-a-sandbox-can-show-slice-5) says, row by row, what was measured and what was not. The kit knows `undone` from v1.5.0 on (v1.4.0 does not); [the audit](audit.md) and [its effects](audit-effects.md) say what the code does. This page says how the audit learns that a violation is **undone** (slice 2), how it plans a revert and says so in the incident issue (slice 3), and what the part that opens a pull request does (slice 4). Slices 2 and 3 shipped together as one minor release, v1.5.0, and slice 4 in the next minor release, v1.6.0. Patch, minor and major are as in [releases](releases.md#versioning): a patch is a fix that needs nothing from a repository, a minor release is a new optional feature, a major release is something that a person has to do. Every example below is an output of a throwaway prototype of this page's algorithm, run on the code of v1.4.0 against a scratch repository with two owners and `approvals: 2`; the prototype is not part of the kit, and what could not be tried is marked "(inference)". The examples of slice 4 are outputs of a second prototype ([the part that opens the pull request](#the-part-that-opens-the-pull-request-slice-4)); what only GitHub answers is marked "not tried" (as of those prototypes: the trial of slice 5 came after them, and its results are in [what only a sandbox can show](#what-only-a-sandbox-can-show-slice-5)).

The audit judges every commit since the adoption of the kit against its first parent, every night ([the audit](audit.md#what-it-judges)). So a violation that it found at a commit is found again the next night, **also after a later commit has put the change back**. In v1.4.0 nothing but a note excuses such a violation, and a violation that belongs to no record (a change to a workflow, a program, the pin or the settings) cannot be excused by a note: for it there is no way out at all, although the text of the incident says to revert the commit (tried: an unapproved edit of a workflow, its revert merged with the owners' approval, and `audit: 1 violation` the next run). This page closes that gap in the audit first, and builds the reaction on it.

## What it is, and what it is not

- **The reaction to a violation is a pull request that a person merges** ([the design](design.md#decisions): the decision of 2026-10-28). No bot writes to the default branch, merges or approves. A revert is one exit among three: the protocol names a revert, an erratum and a note, and none of them is the default.
- **It is built report mode first.** The audit learns `undone` (slice 2). The plan of a revert is computed, and written into the incident issue as a line for each commit, with no write of any other kind (slice 3). Only then does a program open the pull request (slice 4), which [the part that opens the pull request](#the-part-that-opens-the-pull-request-slice-4) specifies.
- **It undoes a violation and nothing else.** The paths that the violation concerns are put back to their state at the first parent of the violating commit. The other files of the same commit are left alone and listed.
- **It does not repair in place, and it does not make an erratum or a note.** It offers the pull request, and says why when it cannot.
- **It does not judge what a record says,** it does not block a merge while a violation is open, and it makes no revert for a violation that is no commit: the tip as it is (`state`) and a rewritten history (`history`).
- **The check decides, not this page.** A revert that the check would refuse is not offered. The plan runs the check on the revert first.

## The words

| Word | Here it means |
| ---- | ------------- |
| violation | What [the audit](audit.md#what-it-returns) returns: the commit, the file (a record, or none), the rule, the detail and where it was found (`commit`, `state`, `register`, `history`). |
| act | A change that needs the owners' approval ([checking a change](checking-a-change.md#acts)): `accept`, `erratum`, `deviation`, `settings`, `owners`, `amendment`, `pin`, `workflow`, `code`, `instructions`. |
| first parent | The first parent of a commit. The audit judges a commit, a merge commit included, by its net change against it; a commit with no parent is judged against an empty tree. |
| tip | The head of the default branch that the audit is run on. |
| the paths of a violation | The paths of its commit that it concerns: [defined below](#the-paths-of-a-violation). |
| **undone** | A violation of a commit whose paths are, at the tip, as they were at the first parent of that commit. A state of a violation, next to `excused`. [Defined below](#what-undone-is). |
| restore set | The paths that a revert of one commit puts back: the paths of all the violations of that commit that still stand. |
| built commit | One commit on top of the tip that has the restore set as it was at the first parent, and every other path as at the tip. It is made without a work tree, and judged by the check before anything is offered. |
| revert plan | What `revert-plan` prints: for each commit that has a violation, whether a revert can be made, why not, or that its violations are undone or excused. |
| revert pull request | A pull request from the built commit to the default branch, which a person merges. Slice 4 opens it (the release v1.6.0, with `revert: pull-request`); a person can also make it by hand ([by hand](#making-a-revert-pull-request-by-hand)). |
| revert writer | The workflow `Records revert` and the program `revert.mjs` (slice 4): they open the revert pull requests that the plan offers. |
| marker | The first line of the body of a revert pull request, `<!-- record-keeper:revert <full id of the commit> -->`: how the writer knows its own pull requests. |
| the cap | At most 3 revert pull requests open at once. |
| excused | As in [the audit](audit.md#what-a-note-excuses): a note names the commit. |

## What `undone` is

**The inputs.** A violation, the commit it was found at, and the tip. Nothing else is read: not the message of any commit, not who made a change, not whether a pull request called itself a revert. Anyone who can write a sentence can write that one.

**The state of a path** in a commit is the **mode and the object id** that git holds for it (`100644`, `100755`, a link, a submodule), or **absent**. Absent equals absent. A path that is a folder in one commit and a file in the other differs (inference).

**The test.** A violation of the kind `commit` or `register` is **undone** when it has at least one path and, for every one of its paths, the state at the tip equals the state at the first parent of its commit. That is all. A violation of the kind `state` or `history` is never undone: it is not about a commit, and it ends as it does today.

**A violation is in one list.** The audit first sets aside what a note excuses, as now. Of the rest, a violation that is undone goes to the list `undone`, and the others stay in `violations`. So an excused violation is never also undone.

### The paths of a violation

Slice 2 gives every violation a field `paths`: a list of paths from the root of the repository, sorted by bytes, written by the audit from what it knows and never read back out of `detail`. They are these, in this order:

| The violation | Its paths |
| ------------- | --------- |
| kind `state` or `history` | none |
| kind `register` (A-02) | the record file that was added under the second name |
| rule A-03 | the path of the act (`acts[].path` of the audit result) |
| a rule of the settings (`S-`) | the settings file |
| P-15 | the workflow file that the detail names |
| T-03 | the paths of the commit under the other folder that the detail names |
| any other rule, with a file that the commit changed | that file, with the records folder in front of it |
| T-02 (a git attribute), when the commit did not change the record file that the rule names | the attribute files that the commit changed: every changed path whose last name is `.gitattributes`, at any depth |
| any other rule | every path that the commit changed inside the records folder |

The last row catches the rules that have no file or whose file the commit did not change: a folder rule such as V-08, a rule of the index (V-32 for a row that points at a record the commit deleted). A rule of a git attribute (T-02) has its own row before it: the attribute file is the path, not the record the rule names, because a commit that sets an attribute with a file above the records folder changes nothing inside it; the last row is for a commit that changed no attribute file. When no path is found, the violation has none: it is never undone and no revert is made for it (inference: no trial reached it).

### What was tried

Each row is a trial: a change made to a scratch repository, the audit of v1.4.0, and the prototype of this page.

| Case | What the test says |
| ---- | ------------------ |
| A record edited without a new seal (P-02, P-06), the file put back by the revert pull request | undone |
| The same, in a merge commit whose pull request also added a good file: only the record put back | undone; the merge commit is judged by its net change, and `good.txt` stays |
| A record deleted (P-01, V-08, V-32), restored byte for byte | all three undone: the paths of V-08 and V-32 are the record that was deleted |
| A stray file added to the records folder (V-05), then removed | undone |
| A record renamed (A-02, A-03, P-01), renamed back by a direct push | undone for the rename; the direct push has a violation of its own (P-01) |
| The executable mode of a workflow file changed (act `workflow`); the content restored, the mode not | **not undone**: the mode is part of the state |
| The same, the mode restored too | undone |
| Two commits that changed the same workflow file (two violations), the newer one reverted | the newer is undone; the older is offered next. The test is on the state, not on who touched the path last |
| A stray file added (V-05), edited (V-05), removed by a pull request | the first is undone; **the second never is**: the state it left cannot come back ([what cannot be closed](#what-cannot-be-closed)) |
| A record deleted, then restored with other bytes and a note that names the deleting commit | P-01 is excused by the note; V-08 and V-32 stay, and are **not undone**: no note excuses a violation of the index or the folder |
| An attribute file at the root of the repository (T-02 for every file of the records folder that its pattern names), removed again | undone: the path of T-02 is the attribute file (taken from the last row alone, the commit changed nothing inside the records folder, so the violation would have no path and would never be undone) |
| The same, the attribute file in the folder above the records folder, and in the records folder next to a stray file (V-05) | undone for T-02, with the attribute file as its only path; the stray file is the path of V-05, which stands when only the attribute file is removed |
| An attribute file added and an edit of the record that carries the attribute, in one commit; the record put back and the attribute left | the record is the path of T-02 (the file that the commit changed comes first): the violation of the first commit is undone, and the commit that puts the record back has the same violation of its own, which stands |
| A rewritten history (`--since` with an id that is not in the history) | A-01 is listed, with no path, at the tip; never undone, no entry in the plan |
| A record that says `accepted` and has no seal, in the adoption commit itself | kind `state`: the audit closes the incident when the records are sealed, as it does today; the plan has no entry |

## What the audit does with an undone violation

- **It is listed as undone, and not counted.** The result of `audit --json` has a list `undone` after `excused`, and every violation of the three lists has `paths`. The status of the run, the exit status and the field `failed` of `audit-plan` count the standing violations only: `audit: 0 violations` is exit status 0 even when undone violations are listed.
- **The count line** says `audit: N violations, M excused, U undone, K commits judged` (with the singular forms as now) when `U` is above 0, and is the line of v1.4.0 byte for byte when it is 0. The run record `last-run.json` has the key `undone` only when it is above 0, for the same reason.
- **An incident closes** when no violation of its key stands: every one is undone, excused or gone. The plan closes it as it does today, with the text of a resolved issue ([the plan](audit-effects.md#what-the-plan-says-about-each-key)); tried with the audit of v1.4.0 and the violations left out of the list, the plan says `close` for both keys of an edited record (`0003:P-02` and `0003:P-06`) and `failed` is false. The body of an open issue lists the violations that stand, as now.
- **The log** keeps what happened. An entry that the plan writes for a key (`opened`, `reopened`, `changed`, `closed`) has the key `undone`, after `violations`, exactly when the key has undone violations; each undone violation is written as the violations of the entry are.
- **A tip problem is not hidden by an undone violation.** The audit does not repeat a problem of the tip that a commit already reported ([the audit](audit.md#what-it-judges)). The commit violations that count for that are the ones that are not undone: a problem that stands at the tip stands (inference: not tried).
- **`announce-plan` must treat an undone act as unapproved.** The announcements skip an act of a commit that has a violation of A-03, standing or excused, so that an act that was not approved is not announced as approved. Slice 2 moves such a violation out of `violations`, and `planAnnouncements` reads `violations` and `excused` only. Tried with the code of v1.4.0 and an A-03 taken out of the list: `announce-plan` stops with `TypeError: Cannot read properties of null (reading 'number')` for an act that came with no pull request. For an act that came with a pull request and too few approvals it would announce an approval that was never given (inference). Slice 2 reads `undone` there too, and has a case for it.
- **The commit that undoes is judged like every commit.** A revert is judged against its own first parent, as a commit of its own, by the rules of [checking a change](checking-a-change.md). Merged as a pull request with the approval of the owners, it has no violation for the classes that the plan offers (tried for nine cases, in the table of the next section). A revert that is a direct push gets A-03 for the acts it carries, and the violations it undoes stay undone: **undoing is not hiding**, because the one who undoes must be approved like anyone (tried).

## What a revert can undo

A revert is a change like any other, and the check judges it as one. So a violation can be undone **by a pull request that the check accepts** only when putting the paths back is itself something that the check lets through. The plan does not guess: it builds the commit and asks the check ([when a revert is offered](#when-a-revert-is-offered)). This table is what the trials found, so that a reader knows what to expect. The last column is not the plan's but the audit's rule: a note excuses a violation that has a record file at the tip, and only that violation ([the audit](audit.md#what-a-note-excuses)); whether the check accepts the note is a question of its own.

| The violation | The revert is judged | Offered | A note can excuse it |
| ------------- | -------------------- | ------- | -------------------- |
| Edit of the sealed text of a record, seal not changed (P-02, P-06) | act `accept`, which the owners approve | yes | yes |
| The same edit with a seal that was written again (P-02) | P-02 again: sealed text changes | **no** | yes |
| A record deleted (P-01, V-08, V-32) | act `accept` | yes | once the record is back, and then P-01 only |
| A record renamed (A-02, A-03, P-01) | P-01: the record at the new name would be deleted | **no** | A-02 and A-03, yes; P-01 of the old name, no (inference: no record is left at that name) |
| A record accepted without approval (A-03 `accept`) | P-01 and V-32: a record is never deleted | **no** | yes |
| A new record with a format fault (V-25, V-26) | P-01 and V-32 | **no** | yes |
| A record added under a second name (A-02, P-01) | V-30, P-01 and V-32 | **no** | yes |
| An erratum merged without approval, or too soon (A-03, P-11) | P-11: the entries of the section Errata are append-only | **no** | yes (inference) |
| A status changed as the check does not allow (P-03, P-04) | P-03 and V-33 | **no** | yes |
| A row of the index changed (V-33) | no act | yes | yes |
| Executable mode, or a git attribute, on a record (T-01, T-02) | no act | yes | yes |
| A second folder of records (T-03) | no act | yes | no |
| A file in the records folder that is not a record (V-05) | no act | yes | no |
| A change in the shared folder (P-08) | P-08 again | **no** | no |
| A workflow or a program of the kit, direct push (A-03 `workflow`, `code`) | act `workflow` or `code` | yes | no |
| The pin, or the settings (A-03 `pin`, `settings`, or an `S-` rule) | act `pin` or `settings` | yes | no |
| The owners or the amount of approvals changed (A-03 `owners`) | acts `settings` and `owners`, which need the bar of an amendment | **no** | no |
| The skill or the block of `AGENTS.md` (A-03 `instructions`) | act `instructions` | yes (inference) | no |
| The tip as it is (`state`), a rewritten history (`history`) | not a commit | no entry | as today |

- **Offered means that the plan's verdict was tried:** the built commit has 0 problems. The revert was also made, merged with the owners' approval and audited for nine cases (a record edited, a record deleted, an index row, a merge commit of a mixed pull request, a mode, the pin with a program, the settings, a workflow file, and the newest of two commits on one workflow file): in each of them the revert commit has no violation and the violations of the commit it undid are undone.
- **A revert that the check refuses is not a harmless failure.** If a person makes it all the same, the audit finds violations in the revert itself, the ones that the check would have named (tried for eight classes: P-02; P-01 with V-32; P-01 with V-30 and V-32; P-03 with V-33; P-11; P-08). The plan says so beforehand, in one line, and does not offer it.
- **After such a revert the plan can offer a revert of the revert.** Tried for the record that was deleted to undo an unapproved acceptance: the plan offers to put it back, which would make the first violation stand again. A loop is not a closed incident; for the classes that the check refuses, the exits are the owners' to write: a note or an erratum.
- **A revert with an `owners` or `amendment` act is not offered,** although the check does not refuse it: it needs every owner and seven days ([the bar](amendments.md#what-the-bar-is)), and the owners that the settings of the tip list are the ones that the violating commit wrote. That is [a limit that the kit already states](approvals.md#what-this-does-not-do): an administrator repairs it.

## When a revert is offered

For each commit that has a violation of the kind `commit` or `register`, newest first (the order of the first-parent history):

1. **There is something to restore.** The restore set is the union of the paths of the violations of the commit that still stand. When it is empty, there is nothing to put back: `no-path`.
2. **Nothing changed it since.** For every path of the restore set, the state at the tip is the state at the commit that was judged (the state the commit left). Otherwise a later commit changed it: `later-change`, and the paths are named. This is the rule "no later commit touched the same paths", read as a test on the state and not on the history, and it is the only reading that works for a series: the revert of the newest commit of a path touches the path, and the next older commit could never be offered if touching were enough (tried: the series of two edits of a workflow, where the older violation was offered as soon as the newer was undone).
3. **The check accepts it.** The built commit is judged against the tip by the code of `check-pr`, with no reviews: the check says which problems it has and which acts it carries. When it has a problem, nothing is offered: `refused`, and the first problem as the check words it. A problem of the settings counts. When git cannot build the commit in this repository (the tip holds a name that the index of git refuses, such as `git~1` in the records folder, which is an alias of `.git` on Windows, or the disk is full, or the git directory cannot be written), nothing is offered: `cannot-be-built`, with a fixed text and not the message of git, which can hold a name of the tree. Only the build and the judging of the built commit are meant: a history, a commit or a first parent that cannot be read is an error of the whole command, as it is for the audit.
4. **No act of the bar.** A built commit that carries the act `owners` or `amendment` is not offered: `needs-the-bar`.
5. **Only then:** `offered`.

Slice 4 adds three conditions of its own, which the plan does not know: the number of revert pull requests open, a pull request of the commit that is open already, and that the run was started by the schedule or by hand ([the program](#the-run-step-by-step)). A conflict is a case of 2 or 3: **a half-built pull request does not exist.**

**How it is built.** With a temporary index file, `git read-tree <tip>`, one `git update-index -z --index-info` that is given a line for each path (the mode and the object that the first parent has, or the mode `0` and the null object for a path that it has not, which takes it out; the names are read from a stream with a NUL at the end of each, so that no name is ever an argument or is read by a shell), `git write-tree` and `git commit-tree -p <tip>`, with the date of the tip, the identity `github-actions[bot]` and the subject `revert: <12 hex digits of the commit>`: the same input gives the same commit, and its id is `built.commit` of the entry ([the plan](#the-revert-plan)). There is no work tree, no checkout, no hook and no filter, so nothing a pull request holds is run. The command writes loose objects and removes its temporary index file in the repository it is run in, and writes nothing else, neither to the repository on GitHub nor to a branch.

**What it asks of the check.** `check-pr` with the tip as base and the built commit as head, and with no reviews: it returns the problems and the acts. The acts are what the owners must approve when the pull request exists. A change that has `0 problems, 1 act` is offered with that act; a change that has a problem is refused with it.

**A moved tip.** The built commit is on the tip of this run. Another merge makes it a pull request that is not on top of the base (P-09: tried, `[P-09] is not on top of the base`). So the plan is made again on every run, and nothing in it is kept: a stale pull request is left alone by slice 4 and named in its run, not rebuilt and not repaired ([the program](#the-run-step-by-step)).

## The revert plan

```
record-keeper revert-plan --head <revision> [--adopted | --from <id>] [--since <id>] [--repo <path>] [--evidence <file>]
```

The options are those of `audit` ([the options](audit-effects.md#the-plan-audit-plan)), and the plan runs the same audit with the same evidence, so what it calls standing, undone and excused is what `audit` says. It prints one JSON document and exits with 0: **the status is not a verdict**, as for `audit-plan`; it is 2 for anything unreadable. The document is compact, with the keys in the order below and no white space but the one inside texts. The examples are laid out for reading.

```
{ "head": <the tip>, "from": <the commit the audit starts at, or null>, "reverts": [ <an entry for each commit>, ... ] }
```

An **entry** is made for every commit that has a violation of the kind `commit` or `register`, in any of the three lists, **newest first**. Its fields, in this order:

| Field | What it holds |
| ----- | ------------- |
| `commit`, `parent` | the full ids of the commit and of its first parent |
| `status` | `offered`, `not-possible`, `undone` or `excused` |
| `violations` | each violation of the commit, as the audit has it (`rule`, `kind`, `file` as a name inside the records folder, `detail`), and `paths`, `state` (`standing`, `undone` or `excused`), and `note` when excused |
| `restore` | the restore set, sorted by bytes; absent when no violation stands |
| `leftAlone` | the paths that the commit changed and the restore set does not hold; absent when no violation stands |
| `built` | `tree` (the tree of the built commit), `problems` (how many the check found), `acts` (`kind` and `path`) and `commit` (the id of the built commit itself, the one that the check judged); present when the commit was built |
| `reason` | present for `not-possible` |

`built.commit` is the id of the commit that the plan built and then judged: its one parent is the tip, its tree is `built.tree`, its subject is `revert: <12 hex digits of the commit>`, its author and its committer are `github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com>`, and its date is the time of the committer of the tip, as the object of the tip writes it (the seconds and the time zone). It is the last field of `built`, added after v1.5.0 and in the release v1.6.0: a reader that does not know it ignores it, and an entry that has no `built` has no `commit` either. The plan writes that commit into the repository it reads, as it always did (loose objects, no ref), so the id names an object that is there. The examples below were made before the field and do not show it.

`status` is `undone` when no violation of the commit stands and one is undone, `excused` when none stands and none is undone, `offered` when it is eligible by the rules above, and `not-possible` otherwise. A `reason` has `code` and `text`, and the details of its code. The words of `text` are the words of the line that the incident issue gets, so they are fixed:

| `code` | `text` | Other fields |
| ------ | ------ | ------------ |
| `refused` | `the check refuses it: <the first problem as the check words it>`, and ` (and N more)` when it has N more; the first is the first problem of the settings, or else the first that `check-pr` prints. The problem is `[<rule>] <the words of the rule>` and, when it has a detail, ` (<the detail in a code span>)` | `problems`: `file`, `rule`, `detail` of each |
| `later-change` | `later commits changed <the paths>` | `paths` |
| `needs-the-bar` | `it would change the owners or the protocol, which needs every owner and seven days (the amendment bar)` | `acts` |
| `no-path` | `the violation names no path of the commit` | |
| `cannot-be-built` | `git cannot build it in this repository` | |

Paths in a `text` are written in code spans, with a backtick written `\u{60}`, an `@` written `\u{40}` and the characters that `printable` writes (the kit's own rule for text that GitHub shows; [the list](#the-characters-that-printable-writes)), at most ten and then `and N more`. **The detail of the problem of a `refused` is one code span written the same way, always, with no condition** (it was a code span only when it held a closing keyword): ``the check refuses it: [S-03] has a line that is not in the subset of YAML that the kit reads (`not yaml #12 see [x](http://example.com)`)``. The rule code and the words of the rule are the kit's own text and are not code. A rule of the format has no detail, so there are no parentheses. The paths and the details in the fields are the real ones. The limit of open pull requests is not a reason of the plan: the writer says it in a line of its own ([what it prints](#what-it-prints)).

**Offered** (a merge commit whose pull request added a good file and edited a sealed record; the plan restores the record and leaves the file alone):

```
{
  "commit": "f3fcec0c235274d4b55b28a8d84b08e8ceffbc39",
  "parent": "f9776b130cb84dc10442ec84e7e8a9cbbaf2da67",
  "status": "offered",
  "violations": [
    {"rule":"P-02","kind":"commit","file":"0003-use-the-records-folder.md","detail":"line 17","paths":["docs/decisions/0003-use-the-records-folder.md"],"state":"standing"},
    {"rule":"P-06","kind":"commit","file":"0003-use-the-records-folder.md","detail":"seal does not match","paths":["docs/decisions/0003-use-the-records-folder.md"],"state":"standing"}
  ],
  "restore": ["docs/decisions/0003-use-the-records-folder.md"],
  "leftAlone": ["good.txt"],
  "built": {"tree":"7e03d0996ff983ead48a57334485dc8bb03001a9","problems":0,"acts":[{"kind":"accept","path":"docs/decisions/0003-use-the-records-folder.md"}]}
}
```

**Not possible, the check refuses it** (an edit of a sealed record with a new seal: the revert changes sealed text again):

```
{
  "commit": "37cd48a47b49ef05a3d1edc7f1690c00454715d9",
  "parent": "f9776b130cb84dc10442ec84e7e8a9cbbaf2da67",
  "status": "not-possible",
  "violations": [
    {"rule":"P-02","kind":"commit","file":"0003-use-the-records-folder.md","detail":"line 6","paths":["docs/decisions/0003-use-the-records-folder.md"],"state":"standing"}
  ],
  "restore": ["docs/decisions/0003-use-the-records-folder.md"],
  "leftAlone": [],
  "built": {"tree":"2386682fc262c50909f5663cdca89f2a730fea97","problems":1,"acts":[]},
  "reason": {"code":"refused","text":"the check refuses it: [P-02] is sealed and its text has changed (`line 6`)","problems":[{"file":"0003-use-the-records-folder.md","rule":"P-02","detail":"line 6"}]}
}
```

**Not possible, no longer eligible** (the older of two commits that edited a workflow file; the newer one is offered first):

```
{
  "commit": "a8c9325286062fe6b6c14c37921bf7b81be154a6",
  "parent": "f9776b130cb84dc10442ec84e7e8a9cbbaf2da67",
  "status": "not-possible",
  "violations": [
    {"rule":"A-03","kind":"commit","file":null,"detail":"workflow .github/workflows/records-audit.yml: no pull request","paths":[".github/workflows/records-audit.yml"],"state":"standing"}
  ],
  "restore": [".github/workflows/records-audit.yml"],
  "leftAlone": [],
  "reason": {"code":"later-change","text":"later commits changed `.github/workflows/records-audit.yml`","paths":[".github/workflows/records-audit.yml"]}
}
```

**Not possible, the bar** (a direct push that changed the owners and the settings; the built commit has 0 problems, and carries the act `owners`):

```
{
  "commit": "64614f143e19ca966f0aae22631943b49b31503c",
  "parent": "f9776b130cb84dc10442ec84e7e8a9cbbaf2da67",
  "status": "not-possible",
  "violations": [
    {"rule":"A-03","kind":"commit","file":null,"detail":"owners .github/record-keeper/settings.yml: no pull request","paths":[".github/record-keeper/settings.yml"],"state":"standing"},
    {"rule":"A-03","kind":"commit","file":null,"detail":"settings .github/record-keeper/settings.yml: no pull request","paths":[".github/record-keeper/settings.yml"],"state":"standing"}
  ],
  "restore": [".github/record-keeper/settings.yml"],
  "leftAlone": [],
  "built": {"tree":"2386682fc262c50909f5663cdca89f2a730fea97","problems":0,"acts":[{"kind":"settings","path":".github/record-keeper/settings.yml"},{"kind":"owners","path":".github/record-keeper/settings.yml"}]},
  "reason": {"code":"needs-the-bar","text":"it would change the owners or the protocol, which needs every owner and seven days (the amendment bar)","acts":[{"kind":"owners","path":".github/record-keeper/settings.yml"}]}
}
```

**Undone** (the revert of the first example, merged with the owners' approval; the plan keeps the entry so that the plan shows that the violation ended and why):

```
{
  "commit": "f3fcec0c235274d4b55b28a8d84b08e8ceffbc39",
  "parent": "f9776b130cb84dc10442ec84e7e8a9cbbaf2da67",
  "status": "undone",
  "violations": [
    {"rule":"P-02","kind":"commit","file":"0003-use-the-records-folder.md","detail":"line 17","paths":["docs/decisions/0003-use-the-records-folder.md"],"state":"undone"},
    {"rule":"P-06","kind":"commit","file":"0003-use-the-records-folder.md","detail":"seal does not match","paths":["docs/decisions/0003-use-the-records-folder.md"],"state":"undone"}
  ]
}
```

**Excused** (a note in the record names the commit; merged with the owners' approval):

```
{
  "commit": "b2078ae852646401766eb585bbc8d27bd582e692",
  "parent": "f9776b130cb84dc10442ec84e7e8a9cbbaf2da67",
  "status": "excused",
  "violations": [
    {"rule":"P-02","kind":"commit","file":"0003-use-the-records-folder.md","detail":"line 17","paths":["docs/decisions/0003-use-the-records-folder.md"],"state":"excused","note":{"file":"0003-use-the-records-folder.md","number":1,"case":"commit b2078ae852646401766eb585bbc8d27bd582e692"}},
    {"rule":"P-06","kind":"commit","file":"0003-use-the-records-folder.md","detail":"seal does not match","paths":["docs/decisions/0003-use-the-records-folder.md"],"state":"excused","note":{"file":"0003-use-the-records-folder.md","number":1,"case":"commit b2078ae852646401766eb585bbc8d27bd582e692"}}
  ]
}
```

### The characters that `printable` writes

Every text of a repository (and every text that comes from GitHub or from a machine) that the kit prints or writes into an issue or a pull request goes through `printable`: the violation lines and the lines of a revert of an incident issue, the plan, the body and the lines of the revert writer, the log of the audit and of the check, the announcements, the re-run, the setup check and the updater. It writes each code point of the table as `\u{hex}` (lower case, no leading zeros: `\u{ad}`, `\u{200b}`, `\u{a}`) and every other code point as it is, a lone surrogate too. A text is `String(text)` first, and it is read by code points, a pair of surrogates as one.

| Code points | What they are |
| ----------- | ------------- |
| U+0000 to U+001F | the controls; the tab, the line feed and the carriage return are among them |
| U+007F to U+009F | the delete character and the controls U+0080 to U+009F (U+0085 is a line end to some readers) |
| U+00AD | the soft hyphen |
| U+061C | the Arabic letter mark |
| U+180E | the Mongolian vowel separator |
| U+200B to U+200F | the zero-width space, the zero-width non-joiner and joiner, and the left-to-right and right-to-left marks |
| U+2028 to U+202E | the line and paragraph separators (U+2028 and U+2029) and the controls of direction (U+202A to U+202E) |
| U+2060 to U+206F | the word joiner, the invisible operators (U+2061 to U+2064), U+2065 (which is not assigned), the isolates (U+2066 to U+2069) and the deprecated format characters (U+206A to U+206F) |
| U+FEFF | the byte order mark |
| U+FFF9 to U+FFFB | the interlinear annotation marks |
| U+FFFE and U+FFFF | the last two code points of the plane |

That is 102 code points. **There is one function and one list.** `updater.mjs` holds them, with `span` (`printable`, then a backtick written `\u{60}` and an `@` written `\u{40}`, between two backticks), `record-keeper.mjs` exports `printable` again and uses `span`, and `revert.mjs` takes both from `updater.mjs`: no program has a copy, and no program imports a file that it did not import before. The second implementation of the kit (`reference/audit_effects_ref.py`, which the other references take `printable` from) holds the table again, written from this page and sharing no code with the first. [test/printable.test.mjs](../test/printable.test.mjs) states for every code point from U+0000 to U+10FFFF whether the library writes it, and [reference/check_printable.py](../reference/check_printable.py) states it for the second implementation, with the same table; the test runs that file, so a code point that is added to one list or dropped from it is found.

**Changed on 2026-12-25 (decided that day: the stricter set everywhere).** Until then there were two functions of that name. The one of the library (`record-keeper.mjs`, which the audit and its plan, the plan of reverts, the announcements, the audit run, the check of a pull request and the re-run use) wrote 82 of these code points; the one of the updater (`updater.mjs`, which the updater, the setup check and the revert writer use) wrote all 102. They differed in 20, which the library showed as they are: U+00AD, U+180E, U+200B to U+200D, U+2060 to U+2065, U+206A to U+206F and U+FFF9 to U+FFFB (the soft hyphen, the Mongolian vowel separator, the zero-width space and joiners, the word joiner and the invisible operators, the other characters of that block, and the three annotation marks). The reason given for the change: a name that holds one of them can look like another name in an incident issue or in the body of a pull request. **A name or a detail with one of the 20 reads differently now**: the violation line and the line of a revert of an incident issue write it `\u{ad}`, `\u{200b}` and so on, as the body of a revert pull request already did ([an issue of the earlier text is rewritten once](audit-effects.md#what-the-plan-says-about-each-key)). **Not looked at on GitHub:** how GitHub shows these 20 code points, in a code span or outside one, in an issue or in the body of a pull request; so this page does not say that GitHub hides them, and it does not say that two names that differ only in them look the same there. The change was tried on the code, not on GitHub.

## The lines in the incident issue

In report mode `audit-plan` writes the plan into the body of the incident issue. **Nothing before it changes:** the first line is `<!-- record-keeper:incident KEY -->` byte for byte, the line that says what the issue is, the empty line and the violation lines are what [the plan](audit-effects.md#the-plan-audit-plan) writes now (the words of the line that says what resolves the issue are changed by another patch, which this page does not depend on). After the violation lines come an empty line and **one line for each commit of the key that has an entry with the status `offered` or `not-possible`, oldest commit first**, each ending in a line feed:

```
- <the whole id of the commit>: <the words>
```

A key that has no such commit has no empty line and no block: **the body of an incident of the tip, of the history, or of any key without an entry is the body that it has today, byte for byte** (tried: the prototype added nothing to the body of an adoption incident). The lines have no time and no number of the run, so a run that finds nothing new changes no issue. The same line stands in every issue that lists the commit: an edit of a record that breaks P-02 and P-06 has the same line in the issue of each.

**Offered.** The words are one sentence of facts, the equal exit when there is one, and a link:

```
A revert pull request can be made: it puts <paths> back as <it was|they were> at <12 hex digits of the first parent>, the first parent of the commit. It leaves <paths> alone. The check accepts it, and <it carries no act|it carries the act[s] <kind> <path>[, <kind> <path>], which the owners must approve>. If the change was meant, do not make the revert: add a note that names the commit to the Known deviations of the record. By hand: https://github.com/gearsnlevers/record-keeper/blob/main/docs/revert.md#making-a-revert-pull-request-by-hand
```

The sentence that starts `It leaves` is there when the commit changed other paths, and the sentence that starts `If the change was meant` is there when **every** violation of the commit that stands has a record file, because a note excuses only that: for a violation with no record file there is no such exit, and the line does not say there is ([if the change was meant](#if-the-change-was-meant)). What the prototype printed for the first example above, in the issue of the key `0003:P-02`:

```
<!-- record-keeper:incident 0003:P-02 -->
The audit of the default branch found this. It is updated on every run and closed when the violation no longer stands. A violation found at a commit is undone when the paths it concerns are, at the tip, as they were before that commit: a pull request that reverts the commit does that where the check accepts the revert. A note that names the commit, in the Known deviations of the record, excuses it while the record is in the tip. A seal or an erratum that comes later does not resolve it, and a revert that removes a record is a violation of its own (P-01: a record is never removed).

- f3fcec0c235274d4b55b28a8d84b08e8ceffbc39: `docs/decisions/0003-use-the-records-folder.md`: [P-02] is sealed and its text has changed (`line 17`)

- f3fcec0c235274d4b55b28a8d84b08e8ceffbc39: A revert pull request can be made: it puts `docs/decisions/0003-use-the-records-folder.md` back as it was at f9776b130cb8, the first parent of the commit. It leaves `good.txt` alone. The check accepts it, and it carries the act accept `docs/decisions/0003-use-the-records-folder.md`, which the owners must approve. If the change was meant, do not make the revert: add a note that names the commit to the Known deviations of the record. By hand: https://github.com/gearsnlevers/record-keeper/blob/main/docs/revert.md#making-a-revert-pull-request-by-hand
```

**Not possible.** One line, the words of `reason.text` after a fixed beginning, and nothing added: the issue already names the other exits, and they stay.

```
No revert pull request can be made: <reason.text>
```

```
- 37cd48a47b49ef05a3d1edc7f1690c00454715d9: No revert pull request can be made: the check refuses it: [P-02] is sealed and its text has changed (`line 6`)
- a8c9325286062fe6b6c14c37921bf7b81be154a6: No revert pull request can be made: later commits changed `.github/workflows/records-audit.yml`
- 64614f143e19ca966f0aae22631943b49b31503c: No revert pull request can be made: it would change the owners or the protocol, which needs every owner and seven days (the amendment bar)
- 0e092c9be209de34bf74648a27a165cecdae7ac9: No revert pull request can be made: git cannot build it in this repository
```

The words of a commit that cannot be built are `No revert pull request can be made: git cannot build it in this repository`.

**Undone and excused** commits get no line: their violations are not in the body.

**At most 25 commits of a key have a line.** The body of an issue is at most 65,536 characters (GitHub refuses more), and a line is some 300 characters, a few hundred more for a list of paths: a key with 150 stray files would pass the limit. The lines are those of the **25 newest commits** of the key that have an entry `offered` or `not-possible`, written oldest of them first as above; when the key has more commits than that, one more line follows them, with a number and no commit and no time, so that it changes only when a commit comes into the key or leaves it:

```
- <N> older commits of this key have no line here. The command `revert-plan` lists every commit.
- 1 older commit of this key has no line here. The command `revert-plan` lists every commit.
```

With 25 commits or fewer there is no such line and the body is what is described above, byte for byte (25 commits: no line; 26: `1 older commit`; 27: `2 older commits`). The commits that have no line are the oldest, which are the ones that a person is least likely to revert one by one; the command lists them all. `audit-plan` builds only the commits that get a line (the others are counted: every commit that has a violation that stands is `offered` or `not-possible`, so the number needs no build), which bounds its time; `revert-plan` builds them all.

**Untrusted text.** A path and the detail of a problem can be anything a person committed. They are written as above, in code spans with the escapes of the revert writer (`printable` first, then a backtick written `\u{60}` and an `@` written `\u{40}`), so that an `@` in a file name mentions nobody. **The detail of a refusal is always a code span,** with no condition: a detail with a closing keyword was the only one that was, and any other detail was plain text, where GitHub makes a reference of a `#12` (seen for a path in a violation line) and a link of a link (not tried). The violation line of the same issue writes its place and its detail the same way ([the text of a repository in a violation line](audit-effects.md#what-the-plan-says-about-each-key)), so a detail that both lines hold is the same text in both. A line of the settings that is not YAML, and has a reference and a link in it, in the line of a revert, as the earlier text wrote it (first) and as it is written now (second):

```
- 984bd011cc7a...: No revert pull request can be made: the check refuses it: [S-03] has a line that is not in the subset of YAML that the kit reads (not yaml #12 see [x](http://example.com))
- 984bd011cc7a...: No revert pull request can be made: the check refuses it: [S-03] has a line that is not in the subset of YAML that the kit reads (`not yaml #12 see [x](http://example.com)`)
```

What was seen: the same escapes in a code span in the body of a pull request that the writer opened were rendered as plain code, with no mention and no cross-reference ([what only a sandbox can show](#what-only-a-sandbox-can-show-slice-5), row 7). **Not looked at on GitHub after the change:** the incident issue itself, its violation line and its line of a revert. The escapes cannot be undone: a backslash is not escaped, so a text that already holds the characters `\u{40}`, typed by a person, is written as it is. A commit message is not read. A closing keyword is never written outside a code span: an issue that a merge could close would close an incident that the audit still reports.

**Slice 4 adds no line to the incident issue.** A line for a commit that has a revert pull request open (`A revert pull request is open: #<number>. ...`, the words that the first draft proposed) needs the numbers of the open pull requests as an input of `audit-plan`, which has none; the run of the writer prints the numbers instead ([question (h)](#choices-in-this-draft)).

## Making a revert pull request by hand

A person makes the pull request by hand where the writer is not switched on (`revert: report`, the default, and every release before v1.6.0); where it is, a person who does not want to wait, or whose pull request the writer leaves alone, does. The paths come from `restore` of the plan, and the first parent from `parent`. This was tried in a scratch clone with git 2.50.

```
git switch -c revert-<12 hex digits> origin/<the default branch>
git --literal-pathspecs restore --source=<parent> --staged --worktree -- <the paths of restore>
git commit -m "revert: <12 hex digits>"
node .github/record-keeper/record-keeper.mjs check-pr --repo . --base origin/<the default branch> --head HEAD
```

- **`--literal-pathspecs` is needed.** Without it a path with a glob character is a pattern: restoring `x/a[1].txt` also restored a different file, `x/a1.txt` (tried). A file name is untrusted text.
- **`restore --source` also removes a path that the first parent does not have,** as it puts back one that it has, with the mode of the first parent (tried for a file added, a file deleted, a changed mode and a path with `[`). A path that neither the tip nor the first parent has is an error, and the plan never lists one.
- **Only the paths of `restore`.** `git revert` takes the whole commit, which for a merge commit needs `-m 1`, and it takes the good files of a mixed pull request with it (tried: the merge commit above loses `good.txt`).
- **The check before the push.** It must say `0 problems`, and say which acts the owners approve. If it says a problem, the plan would not have offered the revert; do not push it.
- **The pull request needs the owners' approval for its acts** like any other. The person who opens it counts as the author, once.

## If the change was meant

The protocol's three exits are equal ([record 0002](decisions/0002-an-approval-can-follow-the-change-when-a-repository-chooses-it.md): a revert, an erratum or a note). A revert is never the default, and nothing is pushed or merged without a person. For a violation of a record, the way to say *this was meant* is **a note in the Known deviations of the record that names the commit**: the audit then lists the violation as excused, the next run closes the incident, and the plan has no line for the commit ([the audit](audit.md#what-a-note-excuses)). Tried: a note merged with approval, `audit: 0 violations, 2 excused`, the entry `excused`.

**For a violation that belongs to no record there is no such exit** (an act on a workflow, a program, the pin or the settings, T-03, V-05): a note is a section of a record, and the audit lets a note excuse only the violations of that record. What is left is to undo the change. That has a consequence that this page does not solve (question 1 of the choices below): **a change that was meant and was merged without the owners' approval cannot be kept and be green.** After a revert, and an approved pull request that makes the same change again, the tip is in the state of the violating commit, so the violation of that commit stands again, and the plan offers the revert once more (tried). The audit of v1.4.0 has the same limit, with no exit at all.

## What cannot be closed

These cases are in the audit of v1.4.0 too. `undone` does not make them worse, and it closes the others.

- **A change that was meant and belongs to no record** (above).
- **A violation whose state can never come back.** A stray file that is added (V-05), edited (V-05) and then removed: the first violation is undone and the second is not, because the state that the second commit left (the edited file) is not at the tip, and no note excuses it (tried). This is the narrower reading of `undone`, which is the one specified; a reading that undoes the whole run of commits that touched a path is possible (question 7 of the choices below).
- **A record that was deleted and came back with other bytes.** A note excuses P-01, and V-08 and V-32 stand for ever (tried). Restoring the record byte for byte undoes all three (tried), and the bytes are in the history.
- **A hijack of the owners.** The bar, and an administrator.
- **A violation of the tip or of the history** is no commit, and nothing is offered for it. The first ends when the tip is fixed.

## The threat table

The first thirteen rows come from the study that came before this page, with their answers; rows 2, 4, 5, 8, 10, 11 and 12 are changed for slice 4 ([the part that opens the pull request](#the-part-that-opens-the-pull-request-slice-4)), and rows 21 to 34 are its own. "Tried" means tried in the trials of this page (the audit and the check of v1.4.0, a prototype of the plan, a scratch repository); "inference" means read from a rule and not run. **"Not tried" in the last column is as of those trials,** before the trial of slice 5; where that trial measured the point, [what only a sandbox can show](#what-only-a-sandbox-can-show-slice-5) says what it measured, and the row is not changed.

| # | Attack or failure | Answer | |
| - | ----------------- | ------ | - |
| 1 | A violation is crafted so that the revert carries something | The revert only puts back bytes that were in the first parent, content that already passed into the default branch. The chain is the exception: X1 adds the bad file, X2 edits it, a revert of X2 alone restores the bad X1. So the older commit is offered only when the state at the tip is the one it left (step 2 of [when a revert is offered](#when-a-revert-is-offered)), a person reads the diff, and the owners approve the acts. Subjects, file names and details are untrusted text and are not put in a title or a branch name. | tried (the series); inference (the rest) |
| 2 | A branch name that collides | The name is made only of 12 hex digits of a commit id. The program looks at the exact name before it pushes, and its push is guarded: `--force-with-lease=refs/heads/<name>:` with an **empty** expectation creates the branch when it is absent and is refused when anything is there, so the program never replaces or moves a ref ([question (j)](#choices-in-this-draft)); a branch at another id is left as it is and named; a pull request is the program's own only with the pattern, the marker of the full id, this repository as its head and the default branch as its base ([the program](#the-program-revertmjs); rows 27 and 28). | tried (git, a bare repository); GitHub not tried |
| 3 | A revert that undoes a legitimate fix | Offered only when nothing changed the paths since (step 2); a later approved change over the same paths is a person's decision. A record that was superseded after the edit has changed its status line, so its path has changed: the plan says `later-change` and offers nothing. | tried (an edit, then a supersession of the record) |
| 4 | A flood of revert pull requests | One for each commit; at most 3 open, counted from GitHub on every run by branch and marker, whoever opened them; scheduled and manual runs only; one run at a time (row 25). | tried (the cap, the prototype); inference (the events) |
| 5 | The record is excused or superseded after the violation | The plan is made again on every run: an excused violation has the entry `excused` and no line; a supersession is a later change of the paths (row 3). Slice 4 closes nothing: a pull request whose violation is now excused, or whose paths a later commit changed, is left alone and named in the run, and a person closes it (row 32). | tried (the note, the supersession, the naming); inference (the rest) |
| 6 | The revert is refused by the check, or is only half useful | The check is run on the built commit before it is offered; with a problem the line is `No revert pull request can be made`. | tried (eight refused classes) |
| 7 | The audit and a merge race | The built commit is on the tip of the run; another merge makes it stale (P-09). The plan is made again, and with `approval-covers: head` an approval goes with the old head. | tried (P-09) |
| 8 | A person merges the revert after a note excused the change | The line says first what to do if the change was meant. A merge before the next run reverts what the owners meant to keep; slice 4 does not close the pull request when the violation is excused: the next run names it (`is open for <id>, ...: left alone`) and a person closes it. | tried (the line, for a pull request whose paths changed); inference (the excused case) |
| 9 | Cover-up: someone with a bypass commits the violation and then a commit that undoes it | `undone` reads content and never a message. The commit that undoes is judged like any other: as a direct push it carries its own A-03 and stays a violation, while the violation it undid is undone. | tried |
| 10 | The token of the updater is stolen | Slice 4 adds one more workflow that holds the secret, in one step that runs only when the first step says so, and no new scope; the two files are guarded as `workflow` and `code`, and the announcements tell the owners of every change to them ([the token](#the-token)). | inference; the guard of the first update: tried (it is the old check's, and counts no act for the new files) |
| 11 | Text injection into a pull request body or a title | The title and the branch are made of 12 hex digits; every text of the repository in the body is in a code span with the backtick and the `@` written as escapes; the body names no issue, no pull request and no closing keyword outside a span ([the body](#the-branch-the-title-and-the-body)). | tried (the words, for a hostile name); GitHub's rendering not tried |
| 12 | GitHub answers 5xx when the pull request is made | The creation of the pull request does what the updater does: after a 5xx or a lost connection it waits five seconds, looks for the pull request by branch and marker in every state, and asks once more only if there is none. A 4xx is not repeated. | not tried (GitHub's answers) |
| 13 | A violation changed the owners or the settings | The revert is judged by the owners that the base lists, and a change of the owners needs the bar: `needs-the-bar`, no line to a pull request, an administrator repairs it ([approvals](approvals.md#what-this-does-not-do)). | tried |
| 14 | A file name that is a pattern (`a[1].txt`) | The plan and the build work on object ids and exact paths; the hand recipe sets `--literal-pathspecs`. Without it a second file was restored. | tried |
| 15 | A file name with `@` or a backtick | Written in a code span with both escaped. The violation line of the incident issue for the same file is written the same way now; the earlier text showed the name as it is. | tried (the text); seen on GitHub for the body of a pull request ([row 7](#what-only-a-sandbox-can-show-slice-5)); the incident issue not looked at after the change |
| 16 | A partial undo: the content comes back and the mode does not | Not undone, and `later-change`: the state is mode and object. | tried |
| 17 | A revert that the check would refuse is made by hand | The revert has a violation of its own (P-02; P-01 with V-32; P-01 with V-30 and V-32; P-03 with V-33; P-11; P-08). The plan said so beforehand, and for a deleted record it then offers a revert of the revert. | tried |
| 18 | The audit moves an A-03 to `undone` and `announce-plan` still reads `violations` and `excused` | `announce-plan` stops with a `TypeError` for an act that came with no pull request, and announces an approval that was never given for one that came with too few. Slice 2 reads `undone` there too. | tried (the `TypeError`); inference (the rest) |
| 19 | A revert pull request is merged, and the same change is made again by an approved pull request | The violating commit stands again (the tip is in its state), and the plan offers the revert again. | tried |
| 20 | The built commit writes objects into the repository the plan is run in | Loose objects that no ref names, and a temporary index file that is removed: git removes the first on its next collection. Nothing is written on GitHub. | inference (the objects); tried (the index file) |
| 21 | A file name in a path reaches a branch name, a title or a body | The branch and the title are made of 12 hex digits only. In the body and in the log every path is in a code span, through `printable`, with the backtick and the `@` escaped, and no line of the log begins with it. | tried (16 histories: valid ref names, no file name in any ref; the body for a name with a backtick, a mention and a number); GitHub's rendering not tried |
| 22 | A hostile commit message | It is not read: the plan reads none, the writer reads none, and the message of the built commit is the fixed `revert: <12 hex digits>`. | tried (the plan, slice 2); inference (the writer) |
| 23 | The token reaches a step that runs repository code | The secret is in step 4 only; the plan builds with git's plumbing and no hook, filter or checkout; no process but the push has the token; the checkout keeps no credentials; the code is the default branch's, guarded as `code` ([the token](#the-token)). | tried (the token in one process, not in the arguments, the configuration or any file; a hostile local configuration changes no id); not tried (GitHub accepting the header) |
| 24 | A revert touches the kit's own files or a workflow | The plan offers it with the acts `workflow` or `code`, which the owners approve; `needs-the-bar` for the owners and the protocol is not offered. A revert of a workflow file needs the Workflows permission of the token. | tried (the plan offers a pushed workflow file and a pushed program with their acts; `needs-the-bar`); GitHub's refusal not tried |
| 25 | Two runs at once, or the cap filled by hand | One run at a time, and a run that has started is never cancelled (a run that waits is replaced by a newer one that waits, [the sandbox](#what-only-a-sandbox-can-show-slice-5), row 10), 15 minutes at most, 50 candidates looked at. **A person with write access can open three pull requests of the shape and fill the cap:** the writer stops until they are closed; the audit and its incidents do not. | tried (the cap); not tried (the group) |
| 26 | Replay: the same commit twice | An open, a merged or a closed pull request of the marker means no other for that commit; a branch with no pull request gets the pull request only. | tried (the prototype) |
| 27 | A branch of the pattern that a person made, or another commit with the same 12 digits (a search of about 2^48 hashes) | The exact name is looked at first; another id is skipped and named. The marker holds the full id and is matched on it. The push is guarded by an empty lease, so a branch that a person makes between the look and the push is refused and not replaced. Tried: a plain push is refused for a branch that is not an ancestor of the built commit and **accepted for a branch at the tip**, which replaces it, and that is why the push is not plain; the guarded push is refused in both cases (`stale info`) and the remote is unchanged; the prototype made a branch at the tip between the look and the push, and it stayed as it was. | tried (git; the prototype); the search and GitHub not tried |
| 28 | A pull request from a fork with the same branch name and marker | Its head is not this repository: it is not counted and not looked at as the program's own. | not tried (GitHub's answers) |
| 29 | An administrator, or whoever holds the token | They can push the branches and open the pull requests as the program does; the merge needs the ruleset and the owners; the audit finds a bypass. | inference; the limit of [approvals](approvals.md#what-this-does-not-do) |
| 30 | A token with too few or too many permissions | Contents, Pull requests and Workflows write and no other; it has no Checks permission, so the reads of the evidence use the read token of the workflow and only the writes use the secret. | design; GitHub not tried |
| 31 | A line of the log starts a workflow command | No line begins with text of the repository, and the program writes no annotation or summary. | tried (the words); GitHub's parser not tried |
| 32 | Another merge makes the open revert pull requests stale; with a ruleset that wants the branch up to date they cannot merge as they are | They are left alone, named and counted against the cap; a person updates the branch, makes the revert by hand or closes the pull request (then no other is opened). Three of them stop the writer. | tried (the prototype); GitHub not tried |
| 33 | A person with write access dispatches the workflow from a branch with a changed copy that prints the secret | Nothing in the kit stops it, as for the updater: the token is for one repository, has three permissions and an expiry. | inference |
| 34 | The tip moves between the plan and a write | The tip is read again before every push; after a move nothing more is written, and the next run plans again. | tried (the prototype) |

## The slices and the releases

Every release is an update pull request in each repository that uses the kit ([the updater](updater.md#what-an-update-looks-like-to-the-check-and-to-the-owners)): its acts are the `pin`, and a `code` act for each program it changes, a `workflow` act for each workflow, and the `settings` act when a repository changes a setting. The owners' ordinary approval meets them. The update pull request is authored by the account of the token, which counts once as an approval ([the single-owner mode](design.md#single-owner-mode)). In a repository with `approvals: 2` **a second owner must approve every update**, and that is the whole of what a person has to do for a release that is a patch or a minor one; in a repository with `approvals: 1` the owner merges. Shipping slices 2 and 3 as one release means one update pull request, and one second approval, in each such repository instead of two.

| Slice | What it adds | Release | What a repository does |
| ----- | ------------ | ------- | ---------------------- |
| 1 | This page and [record 0003](decisions/0003-the-reaction-is-a-revert-pull-request-a-person-merges.md), which is accepted. Docs only. | None of its own: the docs are in the release v1.5.0. The record was accepted on 2026-12-20 and sealed, in a pull request of its own. | Nothing. |
| 2 | The audit learns `undone`: the field `paths`, the list `undone`, the count line, the log key, the plan that closes the incident, the filter of `announce-plan`, and the pages listed under this table. **Starts after** the patch that fixes the words of the incident issue. | In the release v1.5.0, one **minor** release with slice 3 (the audit result gains a field, and no repository has to do anything). | An update pull request: `pin` and `code` (the program `record-keeper.mjs`); a second owner approves where `approvals` is 2. |
| 3 | The command `revert-plan`, and the lines in the body of an incident issue. No new file in the install set, no setting, no secret, no write other than what the audit writes today. | In the release v1.5.0, the same minor release. | The same update pull request. The first run after the merge updates each open incident issue once (the lines), and closes those whose violations are undone. |
| 4 | The part that opens the pull request: the setting `revert`, the workflow `Records revert`, the program `revert.mjs`, the guards of the two files, two findings of the setup check, and the field `built.commit` of the plan. Specified in [the part that opens the pull request](#the-part-that-opens-the-pull-request-slice-4) (stage A); built in stage B, with the second implementation of the writer, in the release v1.6.0. | The release v1.6.0 (2026-12-24): a **minor** one, because the setting defaults to `report`; a default that opens pull requests would make it a major release, because a person has to choose it ([releases](releases.md#versioning)). It shipped with the hardening patch of the check, the re-run and the audit program. | An update pull request. The check of the repository is the old release, which does not yet list the two new files, so its acts are the `pin` and a `code` act for each existing program that the release changes (`record-keeper.mjs` and `run-audit.mjs` at least), and the owners read the two new files in the diff (tried, [the files](#the-files-and-their-guards)); two approvals where `approvals` is 2. Switching a repository to `pull-request` is a change of the settings: the act `settings`, two approvals again, in a pull request of its own after the update has been merged ([what the trial taught about setting it up](#what-the-trial-taught-about-setting-it-up)). |
| 5 | A trial in a sandbox repository of the points that [only a sandbox can show](#what-only-a-sandbox-can-show-slice-5). | None of its own. It was made on 2026-12-23 and 2026-12-24, with the code of the commit that v1.6.0 was cut from; its results are in that section. | Nothing. |

**What slices 2 and 3 have to change besides the kit's code,** so that nobody has to ask:

- **The second implementations and their builders** ([reference](../reference/README.md)): `audit_ref.py` with `audit_lib.py`, and `build_audit_cases.py` (fixtures `test/fixtures/audit`); `audit_effects_ref.py` and `build_audit_effects_cases.py` (`test/fixtures/audit-effects`); `announce_ref.py` and `build_announce_cases.py` (`test/fixtures/announce`), because of the filter; the fuzz harnesses of the three (`fuzz/audit_*`, `fuzz/effects_*`, `fuzz/announce_*`). Slice 3 adds a reference, a builder and fixtures of its own for `revert-plan`; their names are for the builder to choose.
- **The pages:** [the audit](audit.md), [what the audit does with what it finds](audit-effects.md), [the announcements](announcements.md) and [errata and deviations](errata-and-deviations.md) say that a revert resolves a violation; they will say what is true after slice 2.
- **A fixture for each row of the table of cases** above, and the cases of the announcement filter, the closing of the incident, the count line and the `undone` key of the log.

## The part that opens the pull request (slice 4)

Specified on 2026-12-20 and in the release v1.6.0 ([the setting](#the-setting-revert), the field `built.commit`, the export of the reader of the evidence, [the program](#the-program-revertmjs), [the workflow](#the-workflow-records-revert), the install set, the guards of the two files and [the findings of the setup check](#the-setup-check), and the second implementation of the writer, `reference/revert_write_ref.py`). A repository that sets `revert: pull-request` gets a daily workflow that opens the revert pull requests that [the plan](#the-revert-plan) offers, at most three at a time, and never merges, approves or writes to the default branch. With the default, `revert: report`, the workflow runs, says that it does nothing, and does nothing. The nine decisions of the owner (2026-12-20) are the first list of [the choices](#choices-in-this-draft); what this page decided where they were silent is the second list, for the owner to confirm.

**What was tried, and what was not.** The examples below are outputs of a second throwaway prototype of this page's algorithm. It is not part of the kit. It reads the plan with the code of the default branch of the kit (v1.5.0 and the docs since; one line differs in a scratch copy, the id of the built commit that the plan holds, see [what the program reads](#what-the-program-reads)), pushes with git to a bare repository that plays the repository on GitHub, and keeps the pull requests in a list. So **tried** here means: tried with git and with the kit's code. **What GitHub answers was not tried by the prototype**, and every such statement says so; they are collected in [what only a sandbox can show](#what-only-a-sandbox-can-show-slice-5), which also says what the trial against GitHub measured. The prototype ran with git 2.50.1 and Node.js 26 and is not kept.

### The setting `revert`

| | |
| - | - |
| Key | `revert`, a single value |
| Values | `report` or `pull-request`, exactly (`Report` and `"report "` are other values). Any other value is S-07, a list or no value is S-06, a second line for the key is S-04, as for the other single settings. |
| Default | `report`. A repository that does not name the key, and a repository that has no settings file, reads `report`. |
| Read from | the settings file of the default branch, in the tree of the tip of the run. Never from a pull request, a branch or the event: the workflow has no trigger that carries one. |
| `report` | The workflow runs and says `revert: report: nothing to do`. It writes nothing, asks GitHub nothing that writes, and gives the secret to no step. |
| `pull-request` | The program opens the pull requests that the plan offers, as [below](#the-program-revertmjs). |
| A settings file with a problem | Read as the kit reads it everywhere: a line with a problem keeps its default (`report` for `revert`), and the other lines keep their value. What a problem of the settings does to a revert is the plan's: [step 3 of the conditions](#when-a-revert-is-offered) counts it. |

- **The key ships with the code that reads it.** A kit that does not know `revert` reads the key as S-05, a problem of the settings (`has a key that is not a setting`): the check of a pull request that changes the settings and the audit of the commit that changed them say it. So a repository sets `revert: pull-request` only after the update to the release of this slice is merged, in a pull request of its own ([what the trial taught about setting it up](#what-the-trial-taught-about-setting-it-up)). The update does not set it: the settings file is a template, and an update never changes a template ([the updater](updater.md#what-is-managed-and-what-is-a-template)). The template of the settings has the line, commented out, at its default.
- **Which act changes it.** The act `settings`, met by the ordinary approval of the owners: two approvals where `approvals` is 2, and the owner's own pull request where it is 1. It is not the act `owners` and not the bar of an amendment: the owners do not change. Switching back to `report` is the same act with the same approvals. (An administrator can also disable the workflow in the Actions tab at once; that is no change of a file and the check does not see it: inference.)
- **What `config` prints.** A ninth line, `revert: report` (the line for each key, in the order of the table of [the settings](settings.md#the-settings), after `approval-covers`).
- **What the setup check says** is [below](#the-setup-check): nothing for `report`, two findings for `pull-request`.

### The workflow `Records revert`

`.github/workflows/records-revert.yml`, installed from `templates/workflows/records-revert.yml`. Its name and its one job are `Records revert`. `Records revert` and `Records re-run` ([the re-run](rerun.md)) begin alike and stand next to each other in a list of workflows: the owners decided to keep both names.

| | |
| - | - |
| Triggers | `schedule` (every day, `23 4 * * *`: away from the audit at 03:17, the updater at 05:41 and the setup check at 07:37) and `workflow_dispatch` with the input `dry-run` (a boolean, off by default). **No other trigger:** never a push, never a pull request. A scheduled run comes hours after its minute ([what was seen](audit-run.md#what-was-verified-on-github)), and `workflow_dispatch` starts the same run at once. |
| Permissions | `contents: read` for the workflow; the one job adds `pull-requests: read` and `checks: read`, which are what the evidence of the audit needs ([the audit run](audit-run.md)). The writes are made with the secret, never with the token of the workflow. |
| Concurrency | the group `records-revert`, `cancel-in-progress: false`: one run at a time, and a run that has started is never cancelled, because it may be half way through its writes. |
| Job | `Records revert`, no `if:` (nothing can skip it unseen), `timeout-minutes: 15`. |
| Actions | pinned to a commit with the version in a comment, as in the other workflows. |

**The steps, in order.**

| # | Step | Holds | What it does |
| - | ---- | ----- | ------------ |
| 1 | checkout | nothing | The default branch (`ref: ${{ github.event.repository.default_branch }}`), **the whole history** (`fetch-depth: 0`: the audit refuses a shallow clone, tried: `record-keeper: the repository is a shallow clone: the audit needs the whole history`, exit 2), and `persist-credentials: false`: no token stays in the configuration of the checkout. |
| 2 | setup-node | nothing | Node.js 24. |
| 3 | `plan` (`id: plan`) | `GITHUB_TOKEN` (the read token of the workflow); `DRY_RUN` from the input, through the environment | `node .github/record-keeper/revert.mjs plan --repo "$GITHUB_REPOSITORY"`, with `--dry-run` when `DRY_RUN` is `true`. It reads the setting and, for `pull-request`, the plan and what GitHub holds, prints what it would do, and writes **one fixed word** to `$GITHUB_OUTPUT`: `write=yes` when at least one pull request is to be opened and the run is not a dry run, `write=no` otherwise. It passes on nothing else: no path, no id, no name. |
| 4 | `open` | `GITHUB_TOKEN` and **`RECORD_KEEPER_TOKEN`** | Only `if: steps.plan.outputs.write == 'yes'`, a condition of the step: the job has none. `node .github/record-keeper/revert.mjs open --repo "$GITHUB_REPOSITORY"`. It reads again, decides again, and writes. |

- **Only step 4 holds the secret.** With `revert: report`, with nothing to open, and with the input `dry-run`, the secret reaches no process: step 4 is skipped. The updater has no first step and passes nothing from one step to the next; this workflow has, so that a run that opens nothing never has the secret in a process that reads the whole history. Step 4 does read the plan again (it cannot trust step 3's output for more than one word, and the objects of step 3 are not kept), so the evidence is read twice on a run that writes.
- **The inputs reach the shell through the environment only,** as in the other workflows: `DRY_RUN` is the one value from outside.
- **The kit has no copy of this workflow that it runs itself,** as for the updater: the kit does not open revert pull requests on its own history. A test says there is none.
- **The text of the file must not name the check.** A pull request that brings the file to a repository is judged by the code that does not list it yet, as a workflow other than the kit's, and P-15 refuses a workflow that names `Records integrity` ([the files of the check](protected-files.md#the-files); tried: a comment that names it gives `[P-15] has a workflow other than the kit's that names the check`). The same holds for the file name and for the program's own text where the workflow shows it.

### The program `revert.mjs`

`revert.mjs` stands at the root of the kit and is installed as `.github/record-keeper/revert.mjs`. It has two commands and no option but these:

```
node revert.mjs plan --repo <owner/name> [--dry-run]     reads; writes nothing but `write=yes|no` to $GITHUB_OUTPUT when that variable is set
node revert.mjs open --repo <owner/name> [--dry-run]     reads, and writes; with --dry-run it is `plan`
```

The command line is the command, then `--repo` and the word after it once (whatever that word is: `--repo --dry-run` names a repository called `--dry-run`, which step 1 then refuses), and `--dry-run` once, in either order. Anything else is the usage: `--repo=owner/name`, a second `--repo` or a second `--dry-run`, a word that is none of these, a `--repo` with no word after it, a command line with no `--repo`, a command that is not `plan` or `open` (`Plan`, `merge`), and no command at all. The usage is printed on the error output, nothing is printed on the output, and the exit is 2:

```
Usage:
  revert.mjs plan --repo <owner/name> [--dry-run]
  revert.mjs open --repo <owner/name> [--dry-run]
```

It reads `GITHUB_TOKEN` (every read), `RECORD_KEEPER_TOKEN` (`open` only, and only for the writes), `GITHUB_EVENT_NAME`, `GITHUB_OUTPUT` and `GITHUB_API_URL` (`https://api.github.com` by default, plain `http` accepted for `localhost` and `127.0.0.1` only, as in [the updater](updater.md#the-token)). **The exits:** 0 for a run that did what it was asked, including a run that opened nothing, a report and a moved tip; 1 when a write failed or a commit was refused; 2 when it cannot run (the usage above and the preconditions of step 1, below).

#### What the program reads

- **The default branch, at the moment of the run.** The working tree is the tip of the default branch: the program asks GitHub for the branch and the id of its tip, and stops (exit 2) unless `HEAD` is that id and the tree has no change that is not committed. The branch name is checked before it is used: printable ASCII, a name that git accepts after `refs/heads/`.
- **The settings of that tip** ([the setting](#the-setting-revert)).
- **The audit result and the plan, with the code that `audit-plan` calls.** The evidence is the evidence of the nightly audit: for each commit that has an act, its pull request, the reviews and the runs of the check. Stage B exports that reader from `run-audit.mjs` (in the release v1.6.0: `collectAuditEvidence`, [the audit run](audit-run.md#what-the-program-does)) and has `runAudit` call it, so there is one reader and no copy. Then `audit` and `planReverts`, which are what `revert-plan` runs, **for all commits** (`audit-plan` asks `planReverts` for the newest 25 commits of each key; the writer asks for every commit, so no entry is `not-built`). **There is no second plan:** the program never decides from its own idea of what can be reverted, and it reads no incident issue. What it needs from an entry beyond today's document is the id of the commit the plan built and judged: the entry gains `built.commit`, after `acts` (in the release v1.6.0; an additive field; tried in a scratch copy of the kit: the id that the plan gets from the build is the id of the commit that the plan then judges with the check). Another way, with no change of the document, is to export `buildRevert` and rebuild: [question (e)](#choices-in-this-draft).
- **What GitHub holds,** with the read token: `GET /repos/{repo}` for the default branch; for `open`, the account of the token (`GET /user` with the secret: its id and login); the open pull requests of the repository (all pages, at most 50 pages of 100); and for each of the first 50 candidates the exact branch (`GET /repos/{repo}/git/ref/heads/<name>`: found, or 404) and the pull requests of that branch in every state (`GET /repos/{repo}/pulls?state=all&head=<owner>:<name>`). The prototype tried none of these against GitHub; row 6 of [what only a sandbox can show](#what-only-a-sandbox-can-show-slice-5) says what the trial of slice 5 measured.
- **A revert pull request, as the program knows one,** is a pull request that **all of these** hold: its head is a branch of this repository (`head.repo.full_name` is the repository, compared without regard to capital letters: a fork is not ours), the branch is `record-keeper/revert-` and 12 lower-case hex digits, its base is the default branch, and **the first line of its body is exactly `<!-- record-keeper:revert <the full id> -->` for a commit whose id starts with those 12 digits.** The first line ends at the first line feed and at nothing else: a body whose marker is followed by a carriage return is a body whose first line is not the marker. A title is never read: anyone can write `revert: ...` in one.

#### The run, step by step

1. **It checks where it is.** A run that cannot go on says one line on the error output, `revert: cannot run: <the reason>`, and exits with 2; the reason is on one line, through `printable`, and cut to 300 characters, and the lines that the run printed before stay on the output. A read that GitHub does not answer with 200 is such a reason too, with the words `GET <the path> answered <the status>: <the first 200 characters of the answer>` (so the line of a repository with the longest name, 100 and 100 characters, is cut). The refusals, the first that holds, in this order, with the words of the reason:

   | # | The run is refused when | The words |
   | - | ----------------------- | --------- |
   | 1 | `--repo` is not `owner/name`: two names of 1 to 100 letters, digits, dots, hyphens and underscores, and neither is `.` or `..` | `--repo must be owner/name` |
   | 2 | `GITHUB_TOKEN` is not set, is empty, or has white space in it (white space is what `\s` is in JavaScript) | `GITHUB_TOKEN is not set, or has white space in it` |
   | 3 | the command is `open`, whether or not it is a dry run, and `GITHUB_EVENT_NAME` is not `schedule` or `workflow_dispatch` | `open runs for the events schedule and workflow_dispatch only` |
   | 4 | the command is `open` without `--dry-run`, and `RECORD_KEEPER_TOKEN` is not set, is empty, or has white space in it | `RECORD_KEEPER_TOKEN is not set, or has white space in it` |
   | 5 | the working directory is not a repository that git can read | `the working directory is not a repository that git can read` |
   | 6 | `HEAD` is not the tip that GitHub gave for the default branch | `the checkout is not the tip of the default branch: HEAD is <12 hex digits of HEAD, or not a commit> and the tip is <12 hex digits of the tip>` |
   | 7 | the checkout has a change that is not committed (a file that git does not track is one) | `the checkout has changes that are not committed` |
   | 8 | the command is `open` without `--dry-run`, and `git remote get-url --push origin` fails | `the checkout has no remote named origin` |
   | 9 | the command is `open` without `--dry-run`, and what `git remote get-url --push origin` printed (without the line feed at its end) is empty or has a line feed or a NUL in it | `the remote origin has no address that the push can use` |

   The checks 1 to 4 are made before GitHub is asked anything; then the default branch and its tip are read (a read that GitHub refuses has the words above; the words for an answer that is not what the revert needs are not listed on this page), and the checks 5 to 9 follow. The address of the push is what `git remote get-url --push origin` printed, without its last line feed and without the slashes at its end. A token is taken out of every line that the run prints, the lines of a refusal too: the text of the token (and the base64 of the header that holds the secret) is written `***` wherever it occurs in the line, and so is the start of a token, of eight characters or more, that a cut left at the end of the line; a token that is one space is no token that can be used, and its refusal is read with every space written `***`. Nothing is written before these pass.
2. **It reads the setting.** `report`: it prints [the two lines](#what-it-prints) and stops, with `write=no`. It computes no plan and asks GitHub nothing but the default branch.
3. **It reads the plan** (above). The candidates are the entries with the status `offered`, **in plan order, newest first.** No other status gets a pull request. Why newest first, and not oldest first as the first draft of the cap said: a newer commit may have changed the paths of an older one, and the plan offers the older one only once the state at the tip is the state it left ([when a revert is offered](#when-a-revert-is-offered), step 2); the order of the plan is the order in which they can be merged.
4. **It reads GitHub once** (above), and counts **the revert pull requests that are open,** whoever opened them and whatever their branches hold: the cap is `3` minus that number, and no less than 0. The places that are left are given, one each, to the commits that would write (rows 4 and 7), in plan order.
5. **It decides each candidate, the first row that applies:**

   | # | What GitHub holds for the commit | What the run does |
   | - | -------------------------------- | ----------------- |
   | 1 | a revert pull request of this commit is **open** | nothing: it is left alone, whoever opened it (when the account is not an owner, the line says so). When **the head of the pull request** (the id that GitHub gives for it) is not the commit that the plan builds now (the tip has moved since, or a person changed the branch), the line says so, and the pull request is not repaired (question (c)). The branch is not looked at for this: the line says what the pull request holds. |
   | 2 | one was **merged** | nothing: the violation stands again (an approved change made it again, [row 19](#the-threat-table)), and a second pull request for the same commit is never opened. |
   | 3 | one was **closed without a merge** | nothing, for good: a person decided, and the program never reopens it and never opens another for that commit (question (b)). |
   | 4 | none, and the **branch exists at exactly the planned commit** | the pull request only (a run stopped between the push and the request, question (f)). It counts against the cap: when no place is left it is not made, and the line is that of row 6. |
   | 5 | none, and the **branch exists at any other id** | nothing, and it is named: the program never replaces or moves a branch (questions (d) and (j)). |
   | 6 | none, and no place is left (a branch at exactly the planned commit is no exception: row 4 says so) | nothing: `not opened: 3 revert pull requests are open (the limit)`. The number is the cap, 3, also when more than 3 revert pull requests are open. |
   | 7 | none | the branch and the pull request. |

   **The rows are read in this order:** 1, 2, 3, 5, 6, and then 4 or 7, each of which takes one place. So a commit whose branch is at exactly the planned commit gets row 6 when no place is left, and row 4 when one is.

   **When a commit has several pull requests in one state** (a person closed one, and another was made), the one with the lowest number is the one that its line names, in each of rows 1 to 3.

   An open revert pull request of a commit that no line of the run shows (the plan now says `later-change`, or the violation is undone or excused, or the commit is the 51st candidate or a later one, which the run does not look at) is left alone and named, in a line of its own, lowest number first, after the lines of the commits: `pull request #<number> is open for <12 hex digits of the commit>, for which the plan says: <what the plan says>: left alone`, and ` (by account <id>, who is not an owner)` after it when the account is not an owner, as for row 1. **What the plan says** is: `there is no entry for the commit` when the plan has none; for an entry that is not possible, the words of its reason, on one line, through `printable`, cut to 400 characters; `the violations are undone`; `the violations are excused`; and `a revert pull request can be made` for a commit that the plan offers and the run did not look at. The program closes nothing, comments on nothing and deletes no branch.
6. **It writes** (`open` without `--dry-run`), the commits of rows 4 and 7 in plan order, and before each:
   1. it asks GitHub for the tip once more and stops, with exit 0, when it is not the id that the run started from (`the default branch moved while the run was going: nothing more was written`), because the commits that the plan built are on the old tip and the next run plans again (tried: a built commit on a tip that has moved is not on top of the base, P-09, [a moved tip](#when-a-revert-is-offered));
   2. for row 7 it looks at the exact branch again, and goes on to the next commit when it is there now (the look is what tells the program what to say; it does not make the push safe, the guard of 4 does that);
   3. **it reads the commit back** and compares it, field by field, with what the plan said: its one parent is the tip; its tree is `built.tree`, the tree that the check judged; the author and the committer are `github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com>` at the date of the tip; the message is `revert: <12 hex digits>` and the line feed that ends it, and nothing after it; no line of its header is another than its `tree`, its `parent` lines, its one `author` and its one `committer` (a second `tree`, a signature, an encoding or any other header line is a field that the commit of the plan has not); and every path that differs from the tip is a path of the restore set, a path under one, or a file that stood in its way. Any difference: `<12 hex digits>: refused to push: <the reasons>`, each in its words, in this order, joined with `; `: `the commit has not exactly the tip as its parent`, `the tree is not the tree that the check judged`, `the identity or the date is not the one of the plan`, `the message is not the subject of the plan`, `the commit has a field that the commit of the plan has not`, and `the commit changes <N> path(s) that are not in the restore set` (a commit that cannot be read at all has the one reason `the commit cannot be read`); and **the run stops, with exit 1.** The same line and the same stop are made when the built commit carries an act and the check gives no `approvals:` line for it (`<12 hex digits>: refused to push: the check gives no approvals line for the commit`), and when no body of the words below fits in 60,000 characters (`<12 hex digits>: refused to push: the body of the pull request would be longer than 60000 characters`: [the size](#the-branch-the-title-and-the-body)). The program does not build a second time and compare two ids: the id is the plan's own, the fields above are all that an id is made of, and git builds the same commit from the same fields, from any clone, under any local configuration (tried: one id from four builds, [the build](#what-was-tried-for-slice-4));
   4. for row 7: **`git push --force-with-lease=refs/heads/<branch>: <remote> <id>:refs/heads/<branch>`**, with git's configuration pinned as in [the build](#when-a-revert-is-offered) and the token in the environment of this one process (below). **The push is not plain** ([question (j)](#choices-in-this-draft)). The expectation after the colon is **empty**: the push creates the branch when it is absent and is refused when anything is there, at the tip or at any other id, and the remote stays as it was (`! [rejected] ... (stale info)`). So it can only create: it never replaces or moves a ref, although the option is named `force-with-lease`. The arguments are these, in this order, and no others, and a test checks them: `-c core.hooksPath=/dev/null`, `-c credential.helper=`, `-c core.fsmonitor=false` (so that no hook, no credential helper and no file system monitor of the repository runs in the one process that has the token), `push`, `--force-with-lease=refs/heads/<branch>:`, `origin` and `<id>:refs/heads/<branch>`. `<remote>` is the word `origin`; the address that the header of the token is for (`http.<address>/.extraheader`) is the one that `git remote get-url --push origin` printed in step 1. Tried against a bare repository: the push creates exactly that branch at exactly that id, the same push again is `Everything up-to-date`, and it is refused where a plain push replaces the branch (at the tip). **When the push is refused,** the program looks at the exact branch once more. **If it is there now** (a person made it between the look and the push), the line is `<12 digits>: branch <name> appeared: left as it is`, the run goes on with the next commit, and the next run reads rows 4 and 5 for it. **If it is not there,** GitHub refused the write (a token that may not push this commit), and the run stops, as below;
   5. **`POST /repos/{repo}/pulls`** with `title`, `body`, `head` the branch, `base` the default branch and `maintainer_can_modify: false`; no draft, no label, no assignee, no reviewer. When GitHub answers 5xx, or the connection fails after the request may have gone, the run does what the updater does ([the updater](updater.md#the-pull-request)): waits five seconds, looks for the pull request of the branch with the marker **in every state**, uses it if there is one, and asks once more only if there is none. Any other answer, a 4xx included, is not repeated. This is the one write of the run that is ever repeated.

   **The words of the answers.** A 201 with a `number` is the pull request; a 201 that has no usable number is `the answer is not a pull request`. A 4xx says that the pull request was not made, and the line has the words of the body of the answer. Any other answer that is not a 201, a 4xx or a 5xx (a 200, a 3xx) has the words of a 5xx, and is not repeated: it is an answer. For a 5xx the words are the request and the status, with the body after a colon when there is one: `POST /repos/<repo>/pulls answered <status>: <the body>`; for a connection that failed they are `POST /repos/<repo>/pulls failed: <why the connection failed>`; the body and the reason are on one line, through `printable`, and cut to 200 characters. After a 5xx or a failed connection the run waits five seconds and looks. **If the look fails too,** the line says both: `<the words of the first failure>, and the look for the pull request that GitHub may have made all the same failed too: <the words of the failure of the look>`, in the words of the request of the look, for example `GET /repos/<repo>/pulls?state=all&head=<owner>%3A<the branch, with / as %2F>&per_page=100 answered 404: Not Found`. **If the look finds pull requests of the branch with the marker,** the one with the lowest number is the one that the run reports, and none is made. **If it finds none,** the request is made once more, and its answer is read as the first was, and is the last: a 201, a 4xx, or the words of the request as above.
   
   A write that GitHub refuses stops the run with exit 1 (question (i), decided on 2026-12-20): the line of the commit is `the push was refused: <the first 200 characters of git's answer>` (for the creation of the pull request `the pull request was refused: <the first 200 characters of the answer>`), and the commits not yet written are the next run's. **The first 200 characters** are those of the text taken as one line: each run of white space (a line feed too) is one space, the white space at both ends is dropped, `printable` writes the characters that it hides as `\u{...}` (`\u{202e}` is such a character), and then the text is cut to 200 characters, counted as JavaScript counts them (a character outside the Basic Multilingual Plane counts as two); the cut comes after `printable`, so it can fall inside such an escape. The words of git hold the address of the remote, which is of the machine that ran it. The other reading, to skip the commit with a line, go on with the older ones and exit 1 at the end, was considered and not taken.
7. **It prints and exits** ([below](#what-it-prints)). For `plan`, the word for `$GITHUB_OUTPUT` is written last, and a file that cannot be written is the refusal `GITHUB_OUTPUT cannot be written` (exit 2, with the lines of the run on the output).

**The restart is safe.** A run that is cut at any point leaves the repository in a state that rows 1 to 7 read: before the push there is nothing; after the push and before the request there is a branch at the planned commit, and the next run makes the pull request (row 4; tried: a branch at the planned commit with no pull request got its pull request, and nothing else was pushed); after the request there is a pull request, and the next run leaves it alone. A run that fails to push leaves nothing.

#### What it prints

Every line begins with a fixed word or the 12 digits of a commit, **never with text from the repository**, and the text of the repository that a line holds (a path, a detail) is written through `printable` in a code span with a backtick written `\u{60}` and an `@` written `\u{40}`, at most ten, as in [the plan](#the-revert-plan). So no line begins with `::`, and a path cannot start a workflow command (tried: the words; whether GitHub reads a command in the middle of a line is not tried). The program writes no job summary and no annotation. Each line about a commit is `<12 hex digits>: ` and the words of its row; the words below are the contract of this page. A revert pull request that an account **outside `owners`** opened (the check of the author: the id is the one that GitHub gives for the pull request, the owners are those of the settings, so the first step can say it without the secret) is counted, left alone as every open one is, and said in the line, which is the one of its row and the suffix ` (by account <id>, who is not an owner)`. A branch that appeared between the look and the push is `<12 hex digits>: branch <name> appeared: left as it is`. After the lines of the commits come, in this order: when the plan offers more than 50 commits, the one line `and <N> more offered commits are not looked at in this run`; then the lines of the open revert pull requests that no line of a commit shows ([step 5](#the-run-step-by-step)); and the last line, which is `done: <N> opened` for a run that writes, the line of a stop (below) for a run that stops, and `dry run: nothing was written` for a run that writes nothing (`plan`, or `--dry-run`). A run that writes nothing says, for a commit of row 7, `<12 hex digits>: would push <branch> (<12 hex digits of the planned commit>) and open a pull request`, and for a commit of row 4, `<12 hex digits>: branch <branch> is at the planned commit and has no pull request: would open a pull request`. An output is a whole number of lines, each ended by a line feed, and nothing follows the last.

`report` (the setting that is also what a repository gets that does not name the key):

```
revert: report (the settings of the default branch at ead0bc620bed)
revert: report: nothing to do
```

The same run as a **dry run** (`--dry-run`, or the input of the workflow; and `plan`, which writes nothing either, with or without `--dry-run`, and ends with this last line as well: it writes `write=yes` to `$GITHUB_OUTPUT` when it is not a dry run and has at least one commit of row 4 or row 7, and `write=no` otherwise): the three that would be opened, and the two over the limit. Nothing is written (tried: the remote has no new branch):

```
revert: pull-request (the settings of the default branch at ead0bc620bed)
plan: 5 offered, 0 not possible, 0 undone, 0 excused
open revert pull requests: 0 (the limit is 3)
ead0bc620bed: would push record-keeper/revert-ead0bc620bed (436ee0ea5e1e) and open a pull request
38026755a0a2: would push record-keeper/revert-38026755a0a2 (8289ec12ea65) and open a pull request
5e50ffc03014: would push record-keeper/revert-5e50ffc03014 (028f63b93375) and open a pull request
11aba48117c0: not opened: 3 revert pull requests are open (the limit)
d3ce3c3be73e: not opened: 3 revert pull requests are open (the limit)
dry run: nothing was written
```

For real: the newest three, and the older two wait for a place:

```
revert: pull-request (the settings of the default branch at ead0bc620bed)
plan: 5 offered, 0 not possible, 0 undone, 0 excused
open revert pull requests: 0 (the limit is 3)
ead0bc620bed: pushed record-keeper/revert-ead0bc620bed (436ee0ea5e1e) and opened pull request #41
38026755a0a2: pushed record-keeper/revert-38026755a0a2 (8289ec12ea65) and opened pull request #42
5e50ffc03014: pushed record-keeper/revert-5e50ffc03014 (028f63b93375) and opened pull request #43
11aba48117c0: not opened: 3 revert pull requests are open (the limit)
d3ce3c3be73e: not opened: 3 revert pull requests are open (the limit)
done: 3 opened
```

The next day, nothing changed (the run is idempotent: it writes nothing). The same run when #43 was opened by an account outside `owners`:

```
ead0bc620bed: pull request #41 is open already
38026755a0a2: pull request #42 is open already
5e50ffc03014: pull request #43 is open already (by account 4242, who is not an owner)
11aba48117c0: not opened: 3 revert pull requests are open (the limit)
d3ce3c3be73e: not opened: 3 revert pull requests are open (the limit)
done: 0 opened
```

A person closed #42 without a merge. The next run never opens it again, and **the place it freed goes to the next older commit** (so closing pull requests walks the writer down the list, three at a time):

```
open revert pull requests: 2 (the limit is 3)
ead0bc620bed: pull request #41 is open already
38026755a0a2: pull request #42 was closed without a merge: not opened again
5e50ffc03014: pull request #43 is open already
11aba48117c0: pushed record-keeper/revert-11aba48117c0 (8ec32d60f3b9) and opened pull request #44
d3ce3c3be73e: not opened: 3 revert pull requests are open (the limit)
done: 1 opened
```

Then #43 is merged, and its violation stands again (an approved change made it again, [row 19](#the-threat-table)): it is not opened a second time, and the place that the merge freed goes to the next older commit:

```
open revert pull requests: 2 (the limit is 3)
ead0bc620bed: pull request #41 is open already
38026755a0a2: pull request #42 was closed without a merge: not opened again
5e50ffc03014: pull request #43 was merged and the violation stands again: not opened again
11aba48117c0: pull request #44 is open already
d3ce3c3be73e: pushed record-keeper/revert-d3ce3c3be73e (af95672ff5d5) and opened pull request #45
done: 1 opened
```

A branch of the pattern that a person made, with other content and no pull request; the run does not touch it (tried: nothing was pushed, the branch was left at its id):

```
d3ce3c3be73e: branch record-keeper/revert-d3ce3c3be73e exists at 8717a27f505a and has no pull request of this commit; the planned commit is af95672ff5d5: left as it is
```

A person makes the branch of the pattern, at the tip, **between the look and the push** (the prototype makes it just before the push): the guarded push is refused, the program looks once more, names the branch and goes on with the next commit. The branch is not replaced; the remote holds, after the run, the person's branch at the tip (`e512b9b4f7aa`, the tip of that run) and the two branches that the program made (tried):

```
5e50ffc03014: branch record-keeper/revert-5e50ffc03014 appeared: left as it is
11aba48117c0: pushed record-keeper/revert-11aba48117c0 (21216bc1e6c2) and opened pull request #51
d3ce3c3be73e: pushed record-keeper/revert-d3ce3c3be73e (f5cd9d12448c) and opened pull request #52
done: 2 opened
```

```
record-keeper/revert-11aba48117c0 21216bc1e6c2 revert: 11aba48117c0
record-keeper/revert-5e50ffc03014 e512b9b4f7aa edit record 6 again
record-keeper/revert-d3ce3c3be73e f5cd9d12448c revert: d3ce3c3be73e
```

A push that the remote refuses, and the branch is not there afterwards (the prototype's remote has a hook that declines every push; GitHub's words differ): the run stops at that commit, with exit 1, and writes nothing more. The text after `the push was refused:` is the first 200 characters of git's answer, on one line, through `printable` as every text of the repository or of an answer:

```
5e50ffc03014: the push was refused: remote: the lab remote declines this push ! [remote rejected] fe58c4cfd614860ff9011de501171677cfd7905e -> record-keeper/revert-5e50ffc03014 (pre-receive hook declined) error: failed to push some refs
11aba48117c0: not written: the run stopped
d3ce3c3be73e: not written: the run stopped
the run stopped at the first write that was refused: nothing more was written (0 opened)
```

A run that stopped after the push (the branch is at the planned commit and there is no pull request): the next run makes the pull request only:

```
d3ce3c3be73e: branch record-keeper/revert-d3ce3c3be73e is at the planned commit and has no pull request: opened pull request #46
```

The same, when the run writes nothing (`plan` or a dry run), and when the three places are used (a branch at the planned commit is then row 6, and no pull request is made for it):

```
d3ce3c3be73e: branch record-keeper/revert-d3ce3c3be73e is at the planned commit and has no pull request: would open a pull request
```

```
d3ce3c3be73e: not opened: 3 revert pull requests are open (the limit)
```

The commit about to be pushed is not the commit that the plan judged (the prototype changes the id after the plan to make it so): nothing is pushed for it, and the run stops:

```
ead0bc620bed: refused to push: the commit has not exactly the tip as its parent; the tree is not the tree that the check judged; the identity or the date is not the one of the plan; the message is not the subject of the plan; the commit changes 4 path(s) that are not in the restore set
38026755a0a2: not written: the run stopped
5e50ffc03014: not written: the run stopped
11aba48117c0: not opened: 3 revert pull requests are open (the limit)
d3ce3c3be73e: not opened: 3 revert pull requests are open (the limit)
the run stopped at the first commit that was refused: nothing more was written (0 opened)
```

The default branch moves while the run goes (another merge): what was written stays, the rest waits:

```
ead0bc620bed: pushed record-keeper/revert-ead0bc620bed (436ee0ea5e1e) and opened pull request #47
38026755a0a2: not written: the default branch moved
5e50ffc03014: not written: the default branch moved
...
the default branch moved while the run was going: nothing more was written (1 opened); the next run plans again
```

**Another merge makes every other open revert pull request stale.** Three are open; then a commit that edits a path of one of them is merged. The next run leaves all three alone, and the three count against the cap, so **no older commit gets a pull request until a person has dealt with them** (tried with the prototype; with a ruleset that requires the branch to be up to date, GitHub's own answer for such a pull request was measured in the trial, see [the sandbox](#what-only-a-sandbox-can-show-slice-5), row 4):

```
open revert pull requests: 3 (the limit is 3)
5e50ffc03014: pull request #49 is open already; its branch is at d752a49bea68, not at the planned commit fe58c4cfd614: left alone
11aba48117c0: pull request #50 is open already; its branch is at d23ddd4783cf, not at the planned commit 21216bc1e6c2: left alone
d3ce3c3be73e: not opened: 3 revert pull requests are open (the limit)
pull request #48 is open for 38026755a0a2, for which the plan says: later commits changed `docs/decisions/0006-sixth.md`: left alone
done: 0 opened
```

A person has three ways out for such a pull request: bring its branch up to date (the button on the pull request; the branch then holds another commit, and the check judges the pull request as any other), make the revert by hand from the plan ([by hand](#making-a-revert-pull-request-by-hand)), or close it, which means that the program never opens another for that commit (row 3). That the program does not renew a stale pull request is decided ([question (c)](#choices-in-this-draft)): the rule was decided on 2026-12-20 and confirmed on 2026-12-25, after the sandbox trial. The question is closed: a renew is not built, and nothing is left for later.

#### What it writes, and what it never writes

| It writes | Where |
| --------- | ----- |
| one branch for each commit, `record-keeper/revert-<12 hex digits>`, with the one built commit on it | the repository on GitHub, by `git push` with an empty lease (step 6.4): it can only create |
| one pull request for each commit, from that branch to the default branch | the repository on GitHub, by the API |
| loose git objects (the built commits) and a temporary index file that is removed | the checkout of the runner, as the plan does ([how it is built](#when-a-revert-is-offered)) |
| `write=yes` or `write=no` | `$GITHUB_OUTPUT`, by `plan` |

**It never writes:** to the default branch; a merge; an approval, a review or a comment; a label, an assignee, a reviewer or a draft; a branch whose name is not of the pattern; a second branch or a second pull request for a commit; the replacement or the move of any ref (the push of step 6.4 uses the option `--force-with-lease` **only with an empty expectation**, which can only create a branch that is not there, and never `--force`), or the deletion of a branch; the close or the reopening of a pull request; an issue; the settings, a ruleset or a secret. It makes no request to any host but the API address. It never prints a token: every line has both tokens taken out before it is written (by their text, wherever it occurs in the line: step 1), and of an answer that is an error only the first 200 characters.

#### The branch, the title and the body

- **The branch** is `record-keeper/revert-` and the first 12 hex digits of the id of the commit that is reverted. A name made from the id is a valid ref for every history that was tried (16 histories, among them a file named with spaces and quotes, a glob, a line feed, a colon, a byte order mark, 200 characters; with git 2.50: `git check-ref-format --branch` accepts every one, and **no file name appears in any ref name**); a name made from a path would be refused for a dozen of them and accepted for `.hidden` and `-leading`, so it is never made from a path. A repository that keeps its ids in 64 digits (`--object-format=sha256`) has the same name, made of the first 12 (tried: git makes such a repository).
- **The title** is `revert: <12 hex digits>`, as is the subject of the commit.
- **The body**, in this order, with every value from the plan and every text from the repository in a code span as above, at most ten violations and then the line `- and N more`:

  1. the marker, `<!-- record-keeper:revert <the full id of the commit> -->`, and an empty line;
  2. what the pull request puts back and leaves alone, in the words of the line of the incident issue ([the lines](#the-lines-in-the-incident-issue)): `This pull request puts <paths> back as <it was|they were> at <12 hex digits of the first parent>, the first parent of commit <the full id>.`, and ` It leaves <paths> alone.` when there are such paths; for a commit with no first parent, the words `in the empty tree, which a commit with no first parent is judged against` stand in place of `at <12 hex digits of the first parent>, the first parent of commit <the full id>` (not tried: no case of the prototype has one);
  3. the violations that stand, one line each: `- [<rule>] <the words of the rule> (<the detail, in a code span>): <the paths of the violation>`; a violation with no detail has no parentheses (and no space before them); one with no path ends with the colon and a space; the paths are at most ten, and then ` and <N> more`; and when more than ten violations stand, the eleventh and the ones after it are one line, `- and <N> more`, with the bullet;
  4. the verdict of the check, with its acts (`the act` and one act, `the acts` and several, each as its kind and its path in a code span, joined with `, `, at most ten, and then ` and <N> more`), and **the approvals line**: the line `approvals: N of M (...)` that `check-pr` prints for the built commit, with no reviews and with the author set to the id of the account of the token (tried, [below](#what-was-tried-for-slice-4)). When the built commit carries no act the check prints no such line, and the body says that the pull request needs no approval;
  5. the exits: when at least one violation stands and every violation that stands has a record file, `If the change was meant, do not merge this pull request: add a note that names the commit to the Known deviations of the record, and close it.`, else `If you do not want this revert, close this pull request.`; then `No other pull request is opened for this commit.`;
  6. `Made by the Record Keeper revert workflow. It never merges, approves or pushes to the default branch.` It is the last line: the body has no line feed at its end.
- **No closing keyword, no `Refs`, no number.** The body names no issue and no pull request: the program does not read the incident issues (the audit closes an incident when the violation is undone), so it has no number to name, and a keyword that closes an issue would close an incident that the audit may still report. Every detail is in a code span, as in the incident line.
- **The size.** A body is at most 60,000 characters, and is never cut inside a code span. When it is longer, violation lines are dropped from the end, one at a time, and `- and N more` says how many are not shown, until it fits (with none shown, the line says all of them). When it does not fit with none shown, each list of the paths and the acts that the body names is cut to nine names and ` and <N> more`, then to eight, and so on down to one, until it fits. When not even one name for each fits, there is no body: the commit is refused (`the body of the pull request would be longer than 60000 characters`, step 6.3). (GitHub's limit for a pull request body is not tried; the audit's own page says 65,536 for an issue.)

What the prototype wrote for **a stray file whose name has a backtick, a mention and a number** (no act, so no approvals line):

```
title: revert: ead0bc620bed
head: record-keeper/revert-ead0bc620bed  base: main  author: alice
--- body
<!-- record-keeper:revert ead0bc620bedd42227f31862f01260db7e2bad40 -->

This pull request puts `docs/decisions/\u{40}mention \u{60}x\u{60} #1 [1].txt` back as it was at 38026755a0a2, the first parent of commit ead0bc620bedd42227f31862f01260db7e2bad40.

What the audit of the default branch found at that commit:

- [V-05] is not README.md, template.md or a record file named NNNN-short-title.md in lower case with hyphens: `docs/decisions/\u{40}mention \u{60}x\u{60} #1 [1].txt`

The check accepts this pull request, and it carries no act, so it needs no approval.

If you do not want this revert, close this pull request. No other pull request is opened for this commit.

Made by the Record Keeper revert workflow. It never merges, approves or pushes to the default branch.
```

For **an unapproved change to a workflow file** (the act `workflow`, two owners, the account of the token is one of them):

```
<!-- record-keeper:revert 5e50ffc0301477ed075e10bbb65424602e826086 -->

This pull request puts `.github/workflows/records-audit.yml` back as it was at 11aba48117c0, the first parent of commit 5e50ffc0301477ed075e10bbb65424602e826086.

What the audit of the default branch found at that commit:

- [A-03] is an act that was not approved as the protocol asks (`workflow .github/workflows/records-audit.yml: no pull request`): `.github/workflows/records-audit.yml`

The check accepts this pull request, and it carries the act workflow `.github/workflows/records-audit.yml`, which the owners must approve. As the check counts them for this pull request, with alice as its author: `approvals: 1 of 2 (alice/1001: author, bob/1002: none)`

If you do not want this revert, close this pull request. No other pull request is opened for this commit.

Made by the Record Keeper revert workflow. It never merges, approves or pushes to the default branch.
```

For **an edit of a sealed record** the exits line is the one that names the note: `If the change was meant, do not merge this pull request: add a note that names the commit to the Known deviations of the record, and close it.` The three violation lines are `[P-04]`, `[P-02]` and `[P-06]` with their details in code spans, and the check's verdict is the act `accept` with the same approvals line.

**Who the author is.** The pull request is authored by the account of the token, and it counts as **one owner's approval** when that account is an owner ([the single-owner mode](design.md#single-owner-mode); [the updater](updater.md#what-an-update-looks-like-to-the-check-and-to-the-owners) has the same open point). Tried with the check of the kit: with the author an owner, `approvals: 1 of 1 (alice/1001: author, bob/1002: none)` and `0 problems, 1 act approved`; with the author not an owner, `needs the owners' approval`, `approvals: 0 of 1`, exit 1. So with `approvals: 2` a second owner approves each revert pull request, and with `approvals: 1` the owner's merge is the only act.

#### What it does not do

- **It does not block a merge while a violation is open.** That is not part of this (decision 6 of 2026-12-20, [the choices](#choices-in-this-draft)): a required check that fails while the audit does would block the revert too.
- **It does not look for a revert that a person made by hand,** or for one made by another tool: it knows its own by the branch and the marker, as the audit reads `undone` from content and never from a message. A hand-made pull request and the program's can both be open for one commit; a person closes one.
- **It does not close, comment, relabel, reopen or delete,** also not a pull request that has nothing left to do (the updater does close one, with a comment; this program does not: the old table of this page said it would, and it is changed here, [question (c)](#choices-in-this-draft)).
- **It does not renew a stale pull request** (a new commit on its branch, in place of the old one). A renew was considered, as a guarded replacement of the program's own commit, and dropped, because it would be the one push of the program that replaces a ref ([question (c)](#choices-in-this-draft)). The rule was decided on 2026-12-20 and confirmed on 2026-12-25, after the sandbox trial ([slice 5](#what-only-a-sandbox-can-show-slice-5)): the question is closed, not built, and nothing is left for later. A person brings the branch up to date (the button on the pull request), makes the revert by hand, or closes the pull request.
- **It does not add a line to the incident issue** (`A revert pull request is open: #N`, the line that [the lines](#the-lines-in-the-incident-issue) kept for this slice). That line needs the number of the pull request in the input of `audit-plan`, which has no such input; the run prints the numbers instead. [Question (h)](#choices-in-this-draft).
- **It does not make a revert that the plan does not offer,** and it does not keep a plan between runs.

### The files and their guards

| File | In the kit | In a repository | Kind in `install.json` | A change to it is |
| ---- | ---------- | --------------- | ---------------------- | ----------------- |
| the program | `revert.mjs` | `.github/record-keeper/revert.mjs` | `managed`, after `rerun.mjs` | the act `code` |
| the workflow | `templates/workflows/records-revert.yml` | `.github/workflows/records-revert.yml` | `managed`, after `records-rerun.yml` | the act `workflow` |

- **The guard lists get the two names.** `WORKFLOW_FILES` gets `.github/workflows/records-revert.yml` (seven workflow files), and the list of programs gets `revert.mjs`, in both places (seven at the root and seven in `.github/record-keeper/`). The pages that count them say seven: [the files of the check](protected-files.md#the-files) (the two tables of files, the rule that says P-15 leaves the six workflow files alone, which becomes the seven), [the install set](install.md#what-the-check-guards) (the guard lists both places), and [the setup check](setup-check.md#the-findings) (`codeowners-uncovered` names one of the six workflow files; the coverage asked of `CODEOWNERS` is eight files and becomes nine). The second implementations (`reference/check_ref.py`, `reference/setup_ref.py`) hold copies of the lists.
- **No new secret, no new scope:** `requires.secrets` already lists `RECORD_KEEPER_TOKEN`, so nothing in `requires` changes and the release is a minor one ([releases](releases.md#versioning)).
- **What the check says about a pull request that changes them,** once the release is installed: one act `workflow` for the workflow and one act `code` for the program, met by the ordinary approval of the owners, not by the bar of an amendment, as for the other six. The order of the acts and the rest are as in [the files of the check](protected-files.md#the-acts).
- **What the check says about the update that brings them,** the first one, is different, and it was tried: the check of the default branch is the old release, which does not list the two names. A pull request that adds the two files alone has `0 problems` and **no act**; the update (the two files, `record-keeper.mjs` and the pin) has `0 problems, 2 acts approved`: the `code` act of `record-keeper.mjs` and the `pin`, and no act for the new files. So the owners approve the update on the acts of the existing programs and by reading the new files in the diff, which the body of the update pull request lists as added files; from the merge on, the new files are guarded. And **the new workflow must not name the check**, because the old code judges it as a workflow other than the kit's: P-15 refused a comment that named it (tried).
- **The updater needs no change.** The paths fit its rules for a program and a workflow (`.github/record-keeper/<name>.mjs` and `.github/workflows/records-<name>.yml`), and a managed file that is new in a release is added by the update.
- **The program imports** `./record-keeper.mjs` (the plan, the check, the reader of the settings), `./run-audit.mjs` (the reader of the evidence) and `./updater.mjs` (its `request`, `redact`, `printable` and `span`, which are exported), which stand in the same folder.

### The setup check

Two findings, in the style of [the findings](setup-check.md#the-findings), both for a repository whose settings say `pull-request`; **for `report` the setup check says nothing about the revert** (a healthy installation is quiet):

| Code | Severity | When |
| ---- | -------- | ---- |
| `revert-secret-not-set` | warning | The settings of the working tree say `revert: pull-request` and the workflow says that `RECORD_KEEPER_TOKEN` is not set (`HAS_RECORD_KEEPER_TOKEN` is `false`), so the program can read and cannot open a pull request. When the workflow does not say (the variable is absent), the check does not guess: it is the notice `not-checked` with the topic `secret`, as for `secret-not-set`. A run for a pull request does not look at the secret (it has none). |
| `revert-not-installed` | warning | The settings say `revert: pull-request` and `.github/workflows/records-revert.yml` or `.github/record-keeper/revert.mjs` is not a file of the working tree. A file that is there and **differs** from the manifest of the pinned release is `managed-differs`, as for every managed file; so a changed workflow or program warns without a new code. |

The existing `secret-not-set` already says that the updater cannot open pull requests when the secret is missing; it says nothing about the revert, and says it for every repository, so the revert's finding is its own and only for the repositories that switched it on. **What the setup check cannot say:** whether the token has the three permissions, and whether it has expired; the first run says (what a refusal by GitHub does to the run is [question (i)](#choices-in-this-draft)).

### The token

The secret is `RECORD_KEEPER_TOKEN`, the one that [the updater](updater.md#the-token) uses: a fine-grained personal access token for the one repository, with **Contents, Pull requests and Workflows write and no other permission.** Nothing is added: no new secret, no new scope. A revert of a workflow file needs the third permission, as the update does (a push that changes a file under `.github/workflows/` is refused without it: not tried). The token has no Checks permission, so it cannot read the runs that the evidence needs; **the reads are made with the read token of the workflow, and only the writes with the secret:** `GET /user`, `POST /pulls` and the push.

- **The token is given to one git process.** The push runs with `GIT_CONFIG_COUNT=1`, `GIT_CONFIG_KEY_0=http.<the address of the repository>/.extraheader` and `GIT_CONFIG_VALUE_0=Authorization: basic <base64 of x-access-token:<the token>>`, `GIT_TERMINAL_PROMPT=0` and no credential helper. Tried against a local server: the header reached the first request of the push; the token was **not in the command line** of git, **not in the configuration** of the repository after the push, **not in any file** of the `.git` folder; with the key scoped to an address, it was not sent to another port of the machine or to another host; with no header in the environment the server saw none and git did not ask for a password. That GitHub accepts `x-access-token` with a token of this kind for a push is what the checkout action does with the token of a workflow; it was inference here, and in the trial of slice 5 GitHub accepted the header for five pushes ([the sandbox](#what-only-a-sandbox-can-show-slice-5), row 3).
- **No other process has it.** Not the plan, not the commands of git that build the commit, not the checkout (`persist-credentials: false`): the program takes the variable out of the environment of every process it starts but the push. The token is sent only to the API address; the program follows no redirect with it ([the updater](updater.md#the-token) says the same).
- **Whoever can run a workflow on a branch can read the secret.** A person with write access can dispatch a copy of the workflow from a branch whose file prints it. No rule of the kit stops that, here or for the updater (inference from how GitHub treats the secrets of a repository: not tried); it is why the token is for one repository with three permissions and an expiry, and an environment with required reviewers would be the lever that closes it (not used).

### What was tried for slice 4

Each row is a trial: git 2.50.1, Node.js 26, the code of the default branch of the kit, a scratch repository (the fixtures of [the trials above](#what-was-tried) for the histories), and a bare repository as the remote. Nothing was run against GitHub in these trials; [what only a sandbox can show](#what-only-a-sandbox-can-show-slice-5) has the trial that was.

| Case | What the trial says |
| ---- | ------------------- |
| The built commit, from two clones, two runs, a clone with a hostile local configuration (signing on, case-folding on, another encoding, a hooks folder that does not exist, another identity, line-ending conversion) and an XDG user configuration with signing | **one id**, `290fadda8e0b872b664519555bbb3ae44de8ef6e`, and one tree; the same id by hand with `git commit-tree` from the tip, the tree, the subject, the identity of the bot and the date of the tip |
| The commit's content | one parent (the tip), author and committer `github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com> 0 +0000`, message `revert: d03bd00fbf8c`, and `git diff-tree` lists exactly the one path of the restore set |
| `git push <remote> <id>:refs/heads/record-keeper/revert-<12>` to a bare repository | exit 0, ` * [new branch]`; the branch is at exactly `<id>`; the branch has one commit that the default branch has not; the same push again is `Everything up-to-date` |
| The same push, the branch exists at a commit that is not an ancestor of the built commit | exit 1, `! [rejected] ... (non-fast-forward)`; the remote is unchanged |
| The same push, the branch exists **at the tip** (the parent of the built commit) | **exit 0, the branch is replaced** (`d03bd00..290fadd`): a plain push is a fast-forward there. So the push of the program is not this one (the next row), and the program looks at the exact name first (`git ls-remote <remote> refs/heads/<name>` prints the id, or nothing and exit 0) to say what it found |
| **The push of the program:** `git push --force-with-lease=refs/heads/<name>: <remote> <id>:refs/heads/<name>` (the expectation is empty) | creates the branch when it is absent; no-op (`Everything up-to-date`) when the same id is there; **refused** (exit 1, `! [rejected] ... (stale info)`), the remote unchanged, when the branch is at the tip (where the plain push replaces it) and when it is at a commit that is not an ancestor. The prototype's third run pushed with exactly these arguments, for example `git push --force-with-lease=refs/heads/record-keeper/revert-ead0bc620bed: origin 436ee0ea5e1e061000108c575ca1f4b824ff7f34:refs/heads/record-keeper/revert-ead0bc620bed`, and the two blocks of [what it prints](#what-it-prints) that follow the one for a branch of another content show the refusals; against GitHub it was tried in slice 5, row 12 ([the sandbox](#what-only-a-sandbox-can-show-slice-5)): it creates a branch that is absent, the same id again is `Everything up-to-date`, and another id is `! [rejected] (stale info)` |
| Ref names | valid for the name made of the id in every history of 16; refused for a name made of a path when it holds `..`, a space, `~`, `^`, `:`, `?`, `*`, `[`, `\`, `@{`, `.lock`, a trailing dot, `//` or a control character |
| A shallow clone | the plan stops: exit 2, `record-keeper: the repository is a shallow clone: the audit needs the whole history` |
| The token in the environment of one push | as above |
| `check-pr` on the built commit with no reviews, the author an owner and not | as above |
| The check of today on the update that brings the two new files | as above |
| The algorithm of this page with a bare repository and a list of pull requests, thirteen runs | the lines of [what it prints](#what-it-prints): `report`; dry run; three opened and two over the limit; idempotent next run; closed and merged pull requests not opened again; the freed place going to the next older commit; a branch with other content left alone; a branch at the planned commit given its pull request; a commit that does not match refused and the run stopped; a tip that moved; three stale pull requests filling the limit; a branch made at the tip between the look and the push (the guarded push refused, the branch as it was, the others opened); a remote that refuses the push (the run stopped, nothing more written) |

### What the tests of stage B hold

The brief of stage B writes the code; this is what its tests and its second implementation are, as a list and not as code. The list was written for that brief, before the tests; the tests and the second implementation are in the release v1.6.0 ([the reference implementations](../reference/README.md)).

- **A fake GitHub and a bare repository as the remote,** as [the updater's run test](../test/updater-run.test.mjs) has: a local server for the answers (the repository, the default branch, `git/ref`, the pulls in every state and for a head, `user`, the creation of a pull request, and the routes of the evidence of the audit) and a bare repository that the push goes to. A row for every row of the table of step 5 and for each line of [what it prints](#what-it-prints): `report`; a settings file with a problem; nothing offered; dry run (nothing written, `write=no`); the first run (three at most); the second run (nothing written); closed; merged; the branch at another id; the branch at the planned commit; a pull request from a fork with the same branch and marker (not counted, not looked at as ours); a pull request with the marker and another branch, with the branch and another marker, with a forged title only (none counted); the cap counting pull requests of other authors; a moved tip before the first write and between two; a commit that does not match each field of the read-back; a 5xx answer to the creation with the pull request there (used, no second request), with none (asked once more), and a 4xx (not repeated); the push refused by the remote (the run stops, exit 1, the commits not yet written stay unwritten); **a branch made at the tip between the look and the push** (the guarded push is refused, the line says `appeared`, the branch is as it was, the run goes on); **the arguments of the push are exactly `push --force-with-lease=refs/heads/<name>: <remote> <id>:refs/heads/<name>`**, recorded by a wrapper of `git` that the test puts first on the path, for every push of every row; the event `push` and `pull_request` (exit 2, nothing written); `GITHUB_OUTPUT` getting `write=yes` or `write=no` and nothing else; **no output of any run holds either token**, searched in every line and every request body; the token sent only to the fake's address; a redirect not followed.
- **The hostile histories** of [the fixtures of the plan](../test/fixtures/revert/cases.json) (spaces and quotes, glob characters, a line feed and a tab, a backtick and a mention and a number, non-ASCII and a byte order mark, a name with a soft hyphen, a zero-width space, a word joiner or an annotation mark (written `\u{hex}` since 2026-12-25 everywhere, [the list](#the-characters-that-printable-writes)), a name of 200 characters, more than ten paths, a mode, a link, a submodule): the branch is the name of 12 digits and the title the subject, the body has every path in a code span with the two characters escaped, the lines of the run begin with no text of the repository.
- **The workflow file:** a test in the style of [the re-run's](../test/rerun-workflow.test.mjs): exactly the two triggers; the name and the job; no `if:` on the job; the permissions; the concurrency; the secret in step 4 only and nowhere else in the file; `persist-credentials: false` and `fetch-depth: 0`; no `${{ ... }}` in a `run:` but through the environment; actions pinned to a commit; **no match of `records[ _-]?integrity`** in the file (P-15); the installed copy is the template (the kit has none of its own).
- **The install set and the guards:** `test/install.test.mjs` (the list of programs, the list of workflows, the order of `files`, the guard cases), `test/change.test.mjs`, `test/approval.test.mjs`, the tests of the setup check and of the settings, and the tests that list the six programs or the six workflows: `rerun.mjs` and `records-rerun.yml` find them (they are in [what stage B changes](#what-stage-b-changes)).
- **The second implementation:** a Python reference in `reference/` that reads the decisions of a run from the same inputs and prints the same lines. Its name was for stage B to choose; it is `reference/revert_write_ref.py` (the name that this page suggested), with `build_revert_write_cases.py` and fixtures in `test/fixtures/revert-write` (a case for each row above, with the answers of the fake as a file and the lines that must be printed), and a fuzz harness under `reference/fuzz/` that makes plans, GitHub states and hostile names at random and compares the two programs, as the other references have.
- **Mutations** that the tests must catch, each a one-line change to the program: the cap counted by title, or not counted; the cap counting only the pull requests of the token's account; a closed pull request reopened; a merged one opened again; `--force` added to the push; **a plain push in place of the guarded one** (the test of the branch at the tip, which a plain push replaces, and the test of the arguments catch it); the lease with another expectation than the empty one, or with none (`--force-with-lease` alone); the look before the push dropped; a refused push that does not look again (a branch that appeared stops the run, or a refused write goes on); the read-back dropped, or one of its fields (the parent, the tree, the date, the identity, the paths); the second look at the tip dropped; the branch made from a path; a path outside a code span; the `@` or the backtick not escaped; a closing keyword in the body; a line that begins with the detail; the token in the environment of the plan, or in `.git/config`, or in an output; the token sent to another address; the event not checked; `open` without the setting; `report` writing; step 4 without its condition (a workflow test); the secret in step 3; the first 5xx treated as final, and a 4xx repeated; the plan order reversed (oldest first); the second request made without the look.

### What stage B changes

A list for the brief of stage B, as it stood, to be corrected there. **Built, and in the release v1.6.0:** everything in it, that is, the setting, `built.commit` with its reference and fixtures, the export of the reader of the evidence, the program `revert.mjs`, the workflow, the install set, the guard lists, the findings of the setup check, the pages and the lists that the second implementations of the kit hold, and the second implementation of the writer (the reference, its builder, its fixtures and its fuzz harness, described in [what the tests of stage B hold](#what-the-tests-of-stage-b-hold)):

- `record-keeper.mjs`: the setting (`SETTINGS`, `FORMS` with a form for `report` or `pull-request`, `defaultSettings`, the reader, the output of `config`); `WORKFLOW_FILES` and the list of programs; `planReverts` returns `built.commit`; the exports that the program needs.
- `revert.mjs` (new, built, in the release v1.6.0); `run-audit.mjs` (exports the reader of the evidence and calls it, built); `updater.mjs` only if `request` needs an option (it did not: the program uses `request`, `redact`, `printable` and the other exports as they are).
- `setup-check.mjs`: the two codes in `SEVERITY`, their texts, the topics, the list of workflows that it looks at and that `CODEOWNERS` must cover.
- `install.json` (two entries); `templates/workflows/records-revert.yml` (new); `templates/settings.yml` (the commented line); `tools/` if the manifest builder lists files by name.
- The pages: this one, [the settings](settings.md), [the files of the check](protected-files.md), [the install set](install.md), [the setup check](setup-check.md), [the workflow](workflow.md), [the actions policy](actions-policy.md), [approvals](approvals.md) and the README of the repository, wherever they count the workflows or the programs; the `Status:` line of each page that the release changes.
- The second implementations and their builders: `reference/check_ref.py`, `reference/setup_ref.py`, `reference/config_ref.py` with `build_config_cases.py`, `reference/build_setup_cases.py`, `reference/build_change_cases.py`, `reference/revert_ref.py` with `build_revert_cases.py` (the field `built.commit`), the fuzz harnesses that list the files (`reference/fuzz/`), `reference/README.md`, and the fixtures that pin them (`test/fixtures/config`, `setup`, `change`, `revert`).
- The hardening patch (the check of a pull request, the re-run and the audit program ask again after a 5xx answer or a connection reset, and wait for the `retry-after` of a 403 or a 429, as the updater does) shipped in the same release, v1.6.0, by the decision of the owner; `revert.mjs` takes its reads and its waits from the same code, so it was built after that patch was merged.

### What only a sandbox can show (slice 5)

These are the points that only GitHub answers, and each is a statement of this page that depends on its answer. **They were tried on 2026-12-23 and 2026-12-24 in a test repository:** a public repository with one owner (`approvals: 1`) and a ruleset that requires `Records integrity` and requires the branch to be up to date. The code was that of the commit that the release v1.6.0 was cut from, installed by hand as the 15 managed files; then `revert: pull-request` was set, in a pull request of its own ([what the trial taught about setting it up](#what-the-trial-taught-about-setting-it-up)). The violations were made with the bypass of an administrator: commits were merged past a red `Records integrity` (one that adds a record with a format fault, and others that add stray files to the records folder, one of them with a name that holds a mention, a number and a backtick), and the workflow `Records revert` was started by hand, as a dry run and for real. The table says what had to be answered; the list under it says, row by row, what was measured, what was seen, and what was not measured.

| # | What only GitHub answers | Why it matters |
| - | ----------------- | -------------- |
| 1 | **Which pull requests start `Records integrity`.** A pull request that the token of a person opens starts it, and one that a workflow opens with its own token does not ([the updater](updater.md#the-token) says so and did not measure it). The writer relies on the first. | If the check did not start, the pull request could not be merged under the ruleset. |
| 2 | **A push of a commit that changes a workflow file** (a revert of `records-audit.yml`) with the three permissions, and without Workflows. | A token without the third permission would make the run stop at that commit (question (i)). |
| 3 | **`basic x-access-token:<token>` in `http.<address>/.extraheader`** accepted for a push to GitHub, with a fine-grained token, in the guarded form of step 6.4. | The token handoff of [the token](#the-token). |
| 4 | **What a ruleset that requires the branch to be up to date says** to a revert pull request that is behind the default branch, and whether the button that updates it leaves the pull request the check can judge. | The stale pull requests above, and the cap that they fill. |
| 5 | **What `check-pr` says about the revert pull request itself,** made by the writer, with the real author, reviews and head: `0 problems`, the acts and the approvals line that the body quotes. | The body quotes a line that the check will print again. |
| 6 | **`GET /user` with a fine-grained token,** `GET /repos/{repo}/git/ref/heads/<name>` for a branch that is not there (404, the body), `GET /pulls?state=all&head=<owner>:<name>` (every state, a fork with the same branch name, a pull request whose fork was deleted), and the answer to a second `POST /pulls` for a branch that has a pull request. | Rows 1 to 7 of the step 5, the 5xx recovery, and the filter on `head.repo`. |
| 7 | **The limit of the body of a pull request** and **how GitHub shows the body:** the marker in the first line, the code spans, `@` and `#` inside them. | The size rule and the rendering of untrusted text. |
| 8 | **Whether a line of a log that holds `::` in the middle starts a workflow command,** and what `GITHUB_OUTPUT` accepts. | The rule that no line begins with text of the repository is enough or it is not. |
| 9 | **When the schedule runs and what a manual run from another branch does:** the checkout of `default_branch`, the copy of the workflow of the branch, the secret. | The threat table's row on the dispatch from a branch. |
| 10 | **A second run at the same time,** with the concurrency group. | The idempotence of the rows. |
| 11 | **A dismissed approval** on a revert pull request: a ruleset that dismisses stale reviews on a push, and the button that brings the branch up to date. | What an owner's approval is worth after a person updates the branch of a stale revert pull request (`approval-covers` is the kit's side of it, [approvals](approvals.md)). |
| 12 | **The guarded push against GitHub:** `--force-with-lease=refs/heads/<name>:` creates a branch that is absent and is refused for a branch that is there (at the tip, at another id); what its refusal says; and whether a branch that a person creates in the very second of the push is refused and not replaced. | The push is the one write that must never replace a ref, and the evidence is a bare repository only (git's own check of the lease and the server's check of the old value at the update are not told apart there). |

**What the trial gave, row by row.** The words *measured* and *seen* are for what GitHub answered or showed, and *not measured* is for what the trial could not produce or did not try.

1. **Measured.** A pull request that the program opened with the token of a person (its author is the account of the secret) started `Records integrity`, and the check passed on all five revert pull requests of the trial. **Not measured:** a pull request that a workflow opens with its own token.
2. **Not measured.** A single owner cannot produce a violation whose paths include a workflow file.
3. **Measured.** `basic x-access-token:<token>` in `http.<address>/.extraheader` was accepted for five pushes, and the token is in no line of any log.
4. **Measured.** After one revert pull request was merged, two others were `BEHIND` and `MERGEABLE`: the button was not blocked. The call that updates the branch (the button) made a merge commit by the person, `Records integrity` ran again and passed, and the pull request was `CLEAN`. The next run says that the branch is at another id than the planned commit, and that the pull request is left alone; it says so also after the update, because the plan builds on the new tip, and the pull request keeps its place under the cap.
5. **Measured.** The check on the revert pull request itself passed: `The check accepts this pull request, and it carries no act, so it needs no approval.` **Not measured:** the case of an act, with an approvals line.
6. **Measured.** `GET /user`, `GET /repos/{repo}/git/ref/heads/<name>` for a branch that is not there (404) and `GET /pulls?state=all&head=<owner>:<name>` all answered as the program reads them. **Not measured:** a fork with the same branch name, a deleted fork, and the second `POST /pulls` for a branch that has a pull request.
7. **Seen.** The marker is hidden; the commit ids became links to the commits; a path with `@` and a backtick is written `\u{40}` and `\u{60}` inside a code span and is rendered as plain code; `#12` in a code span made no cross-reference from the revert pull request. **Not measured:** the size limit of GitHub.
8. **Measured.** `write=yes` and `write=no` in `GITHUB_OUTPUT` were accepted, and the condition of step 4 worked (skipped on `no`, run on `yes`). **Not measured:** `::` in the middle of a line.
9. **Measured.** A manual run from another branch uses the copy of the workflow file of that branch, and the checkout is `main` (the `ref:` of the template). **Not yet seen:** the schedule (`23 4 * * *`) had not fired when the trial ended.
10. **Measured.** Three runs were started at once: one ran, the second, which was waiting, was cancelled by the third, and the third ran after the first. Never two ran at once.
11. **Not measured.** It needs the second owner.
12. **Measured,** in exactly the form of the program: the push creates a branch that is absent; the same id again is `Everything up-to-date`; another id is `! [rejected] (stale info)` and the branch on the remote stays as it was. **Not measured:** the race, a branch that a person creates in the very second of the push, which cannot be produced.

**The rows of [the table of step 5](#the-run-step-by-step) that the runs showed on GitHub:** row 7 (the branch and the pull request), row 1 (open: left alone, with the words for a pull request whose branch is not at the planned commit), row 3 (`was closed without a merge: not opened again`, for a pull request that was closed by hand) and row 6 (`not opened: 3 revert pull requests are open (the limit)`). Rows 2, 4 and 5 were not seen: rows 4 and 5 need a race or a branch at another id.

#### What the trial taught about setting it up

1. **A public repository needs an Actions policy that applies to it, or `Records integrity` does not start at all.** The test repository was public and had none, and the check ended in `startup_failure` until a policy was made. [The page about the policy](actions-policy.md) says what it is and how to make it.
2. **The line `revert: pull-request` comes in a pull request of its own, after the update has been merged.** The check judges a pull request with the code of the default branch, so the line cannot come in the same pull request as the update that brings the code: the old code refuses it as a key that is not a setting (S-05), which the trial saw with v1.3.0 on the default branch.
3. **A change of the owners meets the amendment bar** (all owners, seven days: [the bar](amendments.md#what-the-bar-is)), so a repository cannot become a two-owner repository quickly. The test repository stayed a repository with one owner, and rows 2 and 11, which a single owner cannot produce, were not measured.
4. **What can be reverted.** A commit that adds a stray file to `docs/decisions` is offered (no act). A commit that adds a record that breaks the rules is `not-possible`, with the check's own reason: `the check refuses it: [P-01] was deleted, renamed or moved; a record is never removed`. [The table of what a revert can undo](#what-a-revert-can-undo) has both.
5. **What a person sees.** The pull request is opened with the token of a person, `Records integrity` starts and passes on it, and it can be merged under the ruleset. After another merge it is `BEHIND` but mergeable; the button that updates the branch makes a merge commit by the person, and the check passes again; the next run names it as left alone (its commit differs from the planned one) and keeps counting it against the cap.

## What is not specified here

- The text of the file `records-revert.yml` and of the program: the steps, the permissions, the lines and the checks are specified; the program and the file are written (`revert.mjs` and `templates/workflows/records-revert.yml`, in the release v1.6.0).
- The names of the second implementation, its builder, its fixtures and its fuzz harness were for stage B to choose, and [the reference implementations](../reference/README.md) has them. The words of the program's error messages beyond the lines listed are not specified.
- How the incident text and the pages are reworded: another patch does it first, and this page does not depend on it.
- The reference implementations and the fixtures of slices 2 and 3; their shape is named above.
- What GitHub answers: the points listed in [what only a sandbox can show](#what-only-a-sandbox-can-show-slice-5), which slice 5 measured with the code of the commit that v1.6.0 was cut from, as [the re-run](rerun.md) did; what it did not measure is listed there.
- Whether the plan is written into the job log: slice 3 may.
- A line in an incident issue for an open revert pull request ([question (h)](#choices-in-this-draft)).

## Choices in this draft

Decided by the owner on 2026-12-18, and stated here as the design:

1. **The audit learns `undone`,** after the words of the incident issue are fixed, and an undone violation no longer keeps the incident open. It is content-based: the state at the tip equals the state at the first parent, absent equals absent.
2. **A revert pull request undoes only the violating paths,** restored to their state at the first parent of the violating commit; the other files of the commit are listed as left alone.
3. **One revert pull request for each violating commit, newest first,** offered only when no later commit touched the same paths.
4. **A cap on how many are open at once, and scheduled and manual runs only,** no push trigger.
5. **A conflict means "no revert possible",** never a half-built pull request.
6. **Report mode first.** Slice 2 computes `undone`, slice 3 writes the plan into the incident issue; they ship together as one minor release, and the part that writes came in a later one (v1.6.0).
7. **When no revert is possible, the line is `No revert pull request can be made: <the check's own reason>`,** and the exits that work stay (an erratum, a note). Nothing is opened: no draft pull request that can never merge.
8. **The exits are equal.** If the change was meant, the plan says not to make the revert and to add a note that names the commit, and the next run drops the plan once the violation is excused. A revert is never the default.
9. **Names:** the state `undone`, the command `revert-plan`, the feature `revert`, the term "revert pull request". Rejected for the state: reverted, cleared, resolved (the name of the resolver command).

Made while writing this page. The owner answered 1, 2, 3 and the count line and the run record of 6 on 2026-12-18, and accepted them as written; the others stand as written until a slice needs them changed:

1. **(Decided 2026-12-18: leave it, say it, and decide a waiver when a real case appears; slices 2 and 3 are built as written.) For a violation with no record file there is no equal exit,** only the undoing, and a change that was meant cannot be kept and green (above). The options: leave it as it is and say it, a waiver of its own for the acts that belong to no record (a new part of the protocol), or let an approved pull request that makes the same change again count (the audit would have to recognise a re-approval). The page says it and builds none of them.
2. **(Decided 2026-12-18: accepted.) "No later commit touched the same paths" is a test on the state at the tip, not on the history.** The literal reading cannot unwind a series, and cannot tell a later change from the revert itself.
3. **(Decided 2026-12-18: accepted.) "The paths the violating commit changed" is read as "the paths the violation concerns".** The first decision says the first, and the second says that only the violating paths are put back; a violation could then never be undone after a revert of the mixed commit's violating paths if `undone` asked about every path of the commit.
4. **A built commit that carries the act `owners` or `amendment` is not offered.**
5. **A violation of the tip or of the history has no entry and no line.** The adoption incidents (an unsealed record at the tip) stay as they are.
6. **The line is written for each commit, after the violations, with the whole id,** and the count line and the run record change only when something is undone (decided 2026-12-18: the count line and the run record, as written).
7. **The narrower reading of `undone`** for a series of commits on one path, in which the middle one of three can stay stuck, against a reading that asks about the oldest commit of the run.
8. **`applies-to` of record 0003** names this page and the program: both exist, and both are what the record constrains.
9. **The reasons are a fixed list of five** (`refused`, `later-change`, `needs-the-bar`, `no-path`, `cannot-be-built`). The reasons that the study proposed, `not caused by one commit` and `conflicts with later changes`, are `no-path` and `later-change` here; `too many are open` is a line of the run of the writer, not a reason of the plan.

Decided by the owner on 2026-12-20, and stated here as the design of slice 4 (the page [the part that opens the pull request](#the-part-that-opens-the-pull-request-slice-4)):

1. **A second workflow,** `.github/workflows/records-revert.yml`, whose name and one job are `Records revert`. The secret `RECORD_KEEPER_TOKEN` is in the steps that write and nowhere else. Triggers: `schedule` and `workflow_dispatch`; never a push, never a pull request.
2. **A write path of its own,** the program `revert.mjs` (installed as `.github/record-keeper/revert.mjs`): narrow, one branch pattern, one pull request for each commit, and a check of the author. It does not generalise the updater.
3. **A setting `revert`** with the values `report` and `pull-request`. The key ships with the code that reads it, because a key that an older kit does not know is S-05.
4. **The default is `report`.** Switching to `pull-request` is the act `settings`: two approvals where `approvals` is 2.
5. **The author is the account of the token.** The pull request counts as one owner's approval, and the body carries the approvals line of the check.
6. **Blocking merges while a violation is open is not part of this.**
7. **A cap:** at most 3 revert pull requests open at once.
8. **The names:** the branch `record-keeper/revert-<12 hex digits of the commit>`, the title `revert: <12 hex digits>`, and the first line of the body `<!-- record-keeper:revert <full id of the commit> -->`. `Records revert` and `Records re-run` begin alike and stand next to each other in a list of workflows: both names are kept.
9. **The release is a later minor one.** The setting defaults to `report`; a default that opens pull requests would be a major release.

Made while writing the specification of slice 4. Each has the default that this page built with, the narrowest that keeps the decisions above. **(c), (i) and (j) were decided by the owner on 2026-12-20,** and are written as decided; **all the others are for the owner to confirm:**

- **(a) The order of the cap.** Plan order, **newest first**; the first draft of the cap said oldest first. An older commit's paths may be changed by a newer one, which the plan offers only after it is undone, so the plan's order is the order in which they can be merged. The alternative, oldest first, would fill the places with commits that cannot be merged yet.
- **(b) A pull request that a person closed without a merge** is never reopened, and no other is opened for that commit. The person decided. The way back is the revert by hand, from the plan.
- **(c) Decided by the owner on 2026-12-20: an open revert pull request whose plan or branch has moved on** (a later commit touched its paths, or its branch is behind the tip, or a person changed the branch) is **left alone, named in the run, and counted against the cap.** The program never closes, comments on, rebuilds or force-pushes it: the first draft said that it would close a pull request with a comment when the violation is excused, and rebuild a stale one; both are dropped here, because closing is a write that decides for a person and rebuilding needs a push that replaces. The consequence is in [what it prints](#what-it-prints): after another merge every other open revert pull request is stale, and three stale ones stop the writer until a person acts. A **renew** (a new commit on the branch of a stale pull request, as a guarded replacement of the program's own commit, allowed only when the branch holds exactly the commit that the program made) was considered and dropped, because it would be the one push of the program that replaces a ref. **The owner confirmed on 2026-12-25, after the sandbox trial ([slice 5](#what-only-a-sandbox-can-show-slice-5)), that the rule stays as it is: the program does not renew a stale pull request. A person brings the branch up to date (the button on the pull request), makes the revert by hand, or closes it. The question is closed, not built, and nothing is left for later.**
- **(d) A branch of the pattern** with no open pull request and either no pull request ever or another content than the planned commit is **skipped and named**, never replaced or moved. A plain push would not protect it: it replaces a branch that stands at the tip (tried), so the look at the exact name comes first, to say what was found, and the push is guarded by an empty lease, which is **(j)**.
- **(e) The pushed commit is the one that was judged.** Its id is the plan's own (`built.commit`, a new field of `revert-plan`, appended after `acts`: a minor change of a released document, with its reference and fixtures), and the program reads the commit back before the push. The alternative is to export `buildRevert`, build a second time and compare ids: it leaves the document as it is and compares two values that the same function made.
- **(f) A half-way failure** (the branch is pushed and the pull request is not) is found by the next run, which makes the pull request only: row 4 of the table. The creation of a pull request does what the updater's does: after a 5xx or a lost connection it looks, in every state, before it asks once more. Looking in every state and by the marker is what makes the same path safe: a second request for a branch that has a pull request is never made.
- **(g) A dry run** is the input `dry-run` of `workflow_dispatch`: step 3 prints what would be done and writes `write=no`, so step 4 is skipped and the secret reaches no process. The program has `--dry-run` for both commands.
- **(h) No line in the incident issue** for an open revert pull request (`A revert pull request is open: #N`, which [the lines](#the-lines-in-the-incident-issue) kept for slice 4). `audit-plan` has no input for the numbers of the pull requests, and the issue is rewritten by the audit and not by the writer. The run prints the numbers.
- **(i) Decided by the owner on 2026-12-20: a write that GitHub refuses stops the run** (exit 1, the first 200 characters of the answer), as in the updater. A commit that the token can never push (a workflow file, with no Workflows permission) then stops every run at that commit, and no older commit is opened until a person gives the token the permission or makes that revert by hand. The other reading, to skip the commit with a line, go on, and exit 1 at the end, was considered and not taken.
- **(j) Decided by the owner on 2026-12-20: the push is not plain, it is guarded.** It is `git push --force-with-lease=refs/heads/<name>: <remote> <commit>:refs/heads/<name>`. The expectation after the colon is empty, so the push creates the branch when it is absent and is refused when anything is there (tried: `stale info`, the remote unchanged). The program never replaces or moves an existing ref: the option that is named `force-with-lease` is used only with the empty expectation, so it can only create, and a test checks the exact arguments. The look at the exact name stays and comes first, because it tells the program what to say (a branch at the planned commit gets its pull request; other content is skipped and named); the guard only closes the window between the look and the push, in which a person who makes a branch of the pattern at the tip could otherwise have it replaced by a plain push (tried). Against GitHub it was tried in slice 5, row 12 ([the sandbox](#what-only-a-sandbox-can-show-slice-5)): the push creates an absent branch, the same id again is `Everything up-to-date`, and another id is `! [rejected] (stale info)`; the race was not produced.
- **(k) The kit has no copy of the workflow,** as for the updater, and the guard gets a seventh workflow file: the setup check asks that `CODEOWNERS` covers it, so a repository whose `CODEOWNERS` names the workflow files one by one gets a new warning, `codeowners-uncovered`, after the update. A repository that covers `.github/` or `.github/workflows/` does not.
- **(l) The setup check's two findings** are `revert-secret-not-set` and `revert-not-installed`; `revert-not-installed` overlaps `managed-differs` for a missing managed file and is kept for its own words (the revert is off in effect, and nothing else is said), and it says nothing for `report`.
- **(m) The schedule** is `23 4 * * *`.
- **(n) The first update** is judged by the old check, which does not guard the two new files (tried), so its acts are the `pin` and the `code` acts of the existing programs. Slice 4's row in the table above says so; the first draft said `workflow` and two `code` acts.
- **(o) The evidence is read twice** on a run that writes (steps 3 and 4), because the secret is kept out of any process that does not need it. The cost is one more set of reads of the pulls, reviews and runs of the commits that have acts.
- **(p) The numbers:** the cap 3; the first 50 candidates are looked at; at most 50 pages of open pull requests; a body of at most 60,000 characters; five seconds of wait before the look.
