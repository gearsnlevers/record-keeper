# The revert

Status: a SPECIFICATION, written on 2026-12-18 as slice 1 of milestone M5. **Slice 2 is built** (the audit learns `undone`: the field `paths`, the list `undone`, the count line, the incident that closes, the key of the log, the filter of `announce-plan`) **and so is slice 3** (the command `revert-plan` and the lines in the body of an incident issue); **both are in the release v1.5.0. Slice 4 is not built and is in no release:** no program, fixture or test of the kit reads that part. The kit knows `undone` from v1.5.0 on (v1.4.0 does not); [the audit](audit.md) and [its effects](audit-effects.md) say what the code of the default branch does. This page says how the audit learns that a violation is **undone** (slice 2), how it plans a revert and says so in the incident issue (slice 3), and what stays open for the part that opens a pull request (slice 4). Slices 2 and 3 shipped together as one minor release, v1.5.0, and slice 4 comes in a later release. Patch, minor and major are as in [releases](releases.md#versioning): a patch is a fix that needs nothing from a repository, a minor release is a new optional feature, a major release is something that a person has to do. Every example below is an output of a throwaway prototype of this page's algorithm, run on the code of v1.4.0 against a scratch repository with two owners and `approvals: 2`; the prototype is not part of the kit, and what could not be tried is marked "(inference)".

The audit judges every commit since the adoption of the kit against its first parent, every night ([the audit](audit.md#what-it-judges)). So a violation that it found at a commit is found again the next night, **also after a later commit has put the change back**. In v1.4.0 nothing but a note excuses such a violation, and a violation that belongs to no record (a change to a workflow, a program, the pin or the settings) cannot be excused by a note: for it there is no way out at all, although the text of the incident says to revert the commit (tried: an unapproved edit of a workflow, its revert merged with the owners' approval, and `audit: 1 violation` the next run). This page closes that gap in the audit first, and builds the reaction on it.

## What it is, and what it is not

- **The reaction to a violation is a pull request that a person merges** ([the design](design.md#decisions): the decision of 2026-10-28). No bot writes to the default branch, merges or approves. A revert is one exit among three: the protocol names a revert, an erratum and a note, and none of them is the default.
- **It is built report mode first.** The audit learns `undone` (slice 2). The plan of a revert is computed, and written into the incident issue as a line for each commit, with no write of any other kind (slice 3). Only then does a program open the pull request (slice 4), and what it needs is open ([open for slice 4](#open-for-slice-4)).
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
| revert pull request | A pull request from the built commit to the default branch, which a person merges. Until slice 4 a person makes it by hand ([by hand](#making-a-revert-pull-request-by-hand)). |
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

Slice 4 adds three conditions of its own, which the plan does not know: the number of revert pull requests open, a pull request of the commit that is open already, and that the run was started by the schedule or by hand. A conflict is a case of 2 or 3: **a half-built pull request does not exist.**

**How it is built.** With a temporary index file, `git read-tree <tip>`, one `git update-index -z --index-info` that is given a line for each path (the mode and the object that the first parent has, or the mode `0` and the null object for a path that it has not, which takes it out; the names are read from a stream with a NUL at the end of each, so that no name is ever an argument or is read by a shell), `git write-tree` and `git commit-tree -p <tip>`, with the date of the tip, the identity `github-actions[bot]` and the subject `revert: <12 hex digits of the commit>`: the same input gives the same commit. There is no work tree, no checkout, no hook and no filter, so nothing a pull request holds is run. The command writes loose objects and removes its temporary index file in the repository it is run in, and writes nothing else, neither to the repository on GitHub nor to a branch.

**What it asks of the check.** `check-pr` with the tip as base and the built commit as head, and with no reviews: it returns the problems and the acts. The acts are what the owners must approve when the pull request exists. A change that has `0 problems, 1 act` is offered with that act; a change that has a problem is refused with it.

**A moved tip.** The built commit is on the tip of this run. Another merge makes it a pull request that is not on top of the base (P-09: tried, `[P-09] is not on top of the base`). So the plan is made again on every run, and nothing in it is kept: a stale pull request is rebuilt by slice 4, not repaired.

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
| `built` | `tree` (the tree of the built commit), `problems` (how many the check found) and `acts` (`kind` and `path`); present when the commit was built |
| `reason` | present for `not-possible` |

`status` is `undone` when no violation of the commit stands and one is undone, `excused` when none stands and none is undone, `offered` when it is eligible by the rules above, and `not-possible` otherwise. A `reason` has `code` and `text`, and the details of its code. The words of `text` are the words of the line that the incident issue gets, so they are fixed:

| `code` | `text` | Other fields |
| ------ | ------ | ------------ |
| `refused` | `the check refuses it: <the first problem as the check words it>`, and ` (and N more)` when it has N more; the first is the first problem of the settings, or else the first that `check-pr` prints | `problems`: `file`, `rule`, `detail` of each |
| `later-change` | `later commits changed <the paths>` | `paths` |
| `needs-the-bar` | `it would change the owners or the protocol, which needs every owner and seven days (the amendment bar)` | `acts` |
| `no-path` | `the violation names no path of the commit` | |
| `cannot-be-built` | `git cannot build it in this repository` | |

Paths in a `text` are written in code spans, with a backtick written `\u{60}`, an `@` written `\u{40}` and the characters that `printable` writes (the kit's own rule for text that GitHub shows), at most ten and then `and N more`. The paths in the fields are the real ones. Slice 4 adds the code `too-many-open`, which `revert-plan` does not know.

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
  "reason": {"code":"refused","text":"the check refuses it: [P-02] is sealed and its text has changed (line 6)","problems":[{"file":"0003-use-the-records-folder.md","rule":"P-02","detail":"line 6"}]}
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

- f3fcec0c235274d4b55b28a8d84b08e8ceffbc39: docs/decisions/0003-use-the-records-folder.md: [P-02] is sealed and its text has changed (line 17)

- f3fcec0c235274d4b55b28a8d84b08e8ceffbc39: A revert pull request can be made: it puts `docs/decisions/0003-use-the-records-folder.md` back as it was at f9776b130cb8, the first parent of the commit. It leaves `good.txt` alone. The check accepts it, and it carries the act accept `docs/decisions/0003-use-the-records-folder.md`, which the owners must approve. If the change was meant, do not make the revert: add a note that names the commit to the Known deviations of the record. By hand: https://github.com/gearsnlevers/record-keeper/blob/main/docs/revert.md#making-a-revert-pull-request-by-hand
```

**Not possible.** One line, the words of `reason.text` after a fixed beginning, and nothing added: the issue already names the other exits, and they stay.

```
No revert pull request can be made: <reason.text>
```

```
- 37cd48a47b49ef05a3d1edc7f1690c00454715d9: No revert pull request can be made: the check refuses it: [P-02] is sealed and its text has changed (line 6)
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

**Untrusted text.** A path and the detail of a problem can be anything a person committed. They are written as above, so that an `@` in a file name mentions nobody (tried: the existing violation line of an issue for a file named `@someone-please-look.txt` shows the name as it is; the lines of the revert plan do not; how GitHub renders either is not tried here). A commit message is not read. A closing keyword is never written: an issue that a merge could close would close an incident that the audit still reports. A detail that has a closing keyword in it (close, fix or resolve, in any form and any case) is written in a code span, as a path is, where it closes nothing.

**Slice 4** adds a line for a commit that has a revert pull request open (words proposed, decided with slice 4): `A revert pull request is open: #<number>. Merging it undoes this. If the change was meant, close that pull request and add a note to Known deviations instead.`

## Making a revert pull request by hand

Until slice 4 a person makes the pull request; after it, a person who does not want to wait does. The paths come from `restore` of the plan, and the first parent from `parent`. This was tried in a scratch clone with git 2.50.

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

The first thirteen rows come from the study that came before this page, with their answers. "Tried" means tried in the trials of this page (the audit and the check of v1.4.0, a prototype of the plan, a scratch repository); "inference" means read from a rule and not run.

| # | Attack or failure | Answer | |
| - | ----------------- | ------ | - |
| 1 | A violation is crafted so that the revert carries something | The revert only puts back bytes that were in the first parent, content that already passed into the default branch. The chain is the exception: X1 adds the bad file, X2 edits it, a revert of X2 alone restores the bad X1. So the older commit is offered only when the state at the tip is the one it left (step 2 of [when a revert is offered](#when-a-revert-is-offered)), a person reads the diff, and the owners approve the acts. Subjects, file names and details are untrusted text and are not put in a title or a branch name. | tried (the series); inference (the rest) |
| 2 | A branch name that collides | Slice 4: the name is made only of 12 hex digits of a commit id, the branch is built again from the tip on every run, and an open pull request of that branch that an account outside `owners` opened is reported and left alone. | inference |
| 3 | A revert that undoes a legitimate fix | Offered only when nothing changed the paths since (step 2); a later approved change over the same paths is a person's decision. A record that was superseded after the edit has changed its status line, so its path has changed: the plan says `later-change` and offers nothing. | tried (an edit, then a supersession of the record) |
| 4 | A flood of revert pull requests | Slice 4: one for each commit, a cap on the open ones, schedule and manual runs only. | inference |
| 5 | The record is excused or superseded after the violation | The plan is made again on every run: an excused violation has the entry `excused` and no line; a supersession is a later change of the paths (row 3). Slice 4 closes its pull request with a comment, as the updater does for one that has nothing left to do. | tried (the note, the supersession); inference (the closing) |
| 6 | The revert is refused by the check, or is only half useful | The check is run on the built commit before it is offered; with a problem the line is `No revert pull request can be made`. | tried (eight refused classes) |
| 7 | The audit and a merge race | The built commit is on the tip of the run; another merge makes it stale (P-09). The plan is made again, and with `approval-covers: head` an approval goes with the old head. | tried (P-09) |
| 8 | A person merges the revert after a note excused the change | The line says first what to do if the change was meant. A merge before the next run reverts what the owners meant to keep; slice 4 closes the pull request on the next run when the violation is excused. | inference |
| 9 | Cover-up: someone with a bypass commits the violation and then a commit that undoes it | `undone` reads content and never a message. The commit that undoes is judged like any other: as a direct push it carries its own A-03 and stays a violation, while the violation it undid is undone. | tried |
| 10 | The token of the updater is stolen | Slice 4 adds one more workflow that holds the secret and no new scope, guarded as `workflow` and `code`; the announcements tell the owners of every change to them. | inference |
| 11 | Text injection into a pull request body or a title | Slice 4 fences everything that is not computed, as the updater fences release notes, and uses `Refs`, never `Closes`. | inference |
| 12 | GitHub answers 5xx when the pull request is made | Slice 4 copies the recovery of the updater: look first, ask once more. | inference |
| 13 | A violation changed the owners or the settings | The revert is judged by the owners that the base lists, and a change of the owners needs the bar: `needs-the-bar`, no line to a pull request, an administrator repairs it ([approvals](approvals.md#what-this-does-not-do)). | tried |
| 14 | A file name that is a pattern (`a[1].txt`) | The plan and the build work on object ids and exact paths; the hand recipe sets `--literal-pathspecs`. Without it a second file was restored. | tried |
| 15 | A file name with `@` or a backtick | Written in a code span with both escaped. The violation line of v1.4.0 for the same file shows the name as it is. | tried (the text); inference (GitHub's rendering) |
| 16 | A partial undo: the content comes back and the mode does not | Not undone, and `later-change`: the state is mode and object. | tried |
| 17 | A revert that the check would refuse is made by hand | The revert has a violation of its own (P-02; P-01 with V-32; P-01 with V-30 and V-32; P-03 with V-33; P-11; P-08). The plan said so beforehand, and for a deleted record it then offers a revert of the revert. | tried |
| 18 | The audit moves an A-03 to `undone` and `announce-plan` still reads `violations` and `excused` | `announce-plan` stops with a `TypeError` for an act that came with no pull request, and announces an approval that was never given for one that came with too few. Slice 2 reads `undone` there too. | tried (the `TypeError`); inference (the rest) |
| 19 | A revert pull request is merged, and the same change is made again by an approved pull request | The violating commit stands again (the tip is in its state), and the plan offers the revert again. | tried |
| 20 | The built commit writes objects into the repository the plan is run in | Loose objects that no ref names, and a temporary index file that is removed: git removes the first on its next collection. Nothing is written on GitHub. | inference (the objects); tried (the index file) |

## The slices and the releases

Every release is an update pull request in each repository that uses the kit ([the updater](updater.md#what-an-update-looks-like-to-the-check-and-to-the-owners)): its acts are the `pin`, and a `code` act for each program it changes, a `workflow` act for each workflow, and the `settings` act when a repository changes a setting. The owners' ordinary approval meets them. The update pull request is authored by the account of the token, which counts once as an approval ([the single-owner mode](design.md#single-owner-mode)). In a repository with `approvals: 2` **a second owner must approve every update**, and that is the whole of what a person has to do for a release that is a patch or a minor one; in a repository with `approvals: 1` the owner merges. Shipping slices 2 and 3 as one release means one update pull request, and one second approval, in each such repository instead of two.

| Slice | What it adds | Release | What a repository does |
| ----- | ------------ | ------- | ---------------------- |
| 1 | This page and the proposed [record 0003](decisions/0003-the-reaction-is-a-revert-pull-request-a-person-merges.md). Docs only. | None of its own: the docs are in the release v1.5.0. The record stays `proposed` until the owners accept it, in a pull request of its own that seals it. | Nothing. |
| 2 | The audit learns `undone`: the field `paths`, the list `undone`, the count line, the log key, the plan that closes the incident, the filter of `announce-plan`, and the pages listed under this table. **Starts after** the patch that fixes the words of the incident issue. | In the release v1.5.0, one **minor** release with slice 3 (the audit result gains a field, and no repository has to do anything). | An update pull request: `pin` and `code` (the program `record-keeper.mjs`); a second owner approves where `approvals` is 2. |
| 3 | The command `revert-plan`, and the lines in the body of an incident issue. No new file in the install set, no setting, no secret, no write other than what the audit writes today. | In the release v1.5.0, the same minor release. | The same update pull request. The first run after the merge updates each open incident issue once (the lines), and closes those whose violations are undone. |
| 4 | The part that opens the pull request: a workflow, a program, a setting, the guards for the new files, a notice of the setup check. Names and everything in [open for slice 4](#open-for-slice-4). | A later release: **minor** while the setting defaults to the report; a default that opens pull requests would make it a major release, because a person has to choose it (inference from [releases](releases.md#versioning)). | An update pull request with the acts `pin`, `workflow` (the new file) and `code` (two programs), two approvals where `approvals` is 2. Switching a repository to open pull requests is a change of the settings: the act `settings`, two approvals again. |

**What slices 2 and 3 have to change besides the kit's code,** so that nobody has to ask:

- **The second implementations and their builders** ([reference](../reference/README.md)): `audit_ref.py` with `audit_lib.py`, and `build_audit_cases.py` (fixtures `test/fixtures/audit`); `audit_effects_ref.py` and `build_audit_effects_cases.py` (`test/fixtures/audit-effects`); `announce_ref.py` and `build_announce_cases.py` (`test/fixtures/announce`), because of the filter; the fuzz harnesses of the three (`fuzz/audit_*`, `fuzz/effects_*`, `fuzz/announce_*`). Slice 3 adds a reference, a builder and fixtures of its own for `revert-plan`; their names are for the builder to choose.
- **The pages:** [the audit](audit.md), [what the audit does with what it finds](audit-effects.md), [the announcements](announcements.md) and [errata and deviations](errata-and-deviations.md) say that a revert resolves a violation; they will say what is true after slice 2.
- **A fixture for each row of the table of cases** above, and the cases of the announcement filter, the closing of the incident, the count line and the `undone` key of the log.

## Open for slice 4

None of this is decided. Each point has its options and the recommendation of that study; names are proposed and are decided when slice 4 starts.

**Proposed names.** The workflow `.github/workflows/records-revert.yml`, name and job `Records revert`; the program `revert.mjs` (installed as `.github/record-keeper/revert.mjs`); the setting `revert` with the values `report` and `pull-request`; the branch `record-keeper/revert-<12 hex digits of the commit>`; the title `revert: <12 hex digits>`; the first line of the body `<!-- record-keeper:revert <full id of the commit> -->`. `Records revert` and `Records re-run` ([the re-run](rerun.md)) begin alike and stand next to each other in a list of workflows; whether that is far enough apart is the owners' call.

| Point | Options | Recommendation |
| ----- | ------- | -------------- |
| **Where it runs, and which token** | (a) in the audit job: it holds the token of the workflow, which cannot push a change to a workflow file, and a pull request it opens does not start `Records integrity` (both are in [the updater](updater.md#the-token), not measured here); a secret would sit in the job that reads all of GitHub's answers. (b) a second workflow that holds `RECORD_KEEPER_TOKEN` in two steps, as the updater does, and runs on `schedule` and `workflow_dispatch` only. (c) a branch only, and a person opens the pull request from a link. (d) a GitHub App. | (b). (c) can be a degraded mode later; (d) is the updater's open point too. |
| **Does it reuse the write path of the updater** | Generalise `updater.mjs`, or write `revert.mjs` with a path of its own. | Its own, narrow: one branch pattern, one pull request for each commit, and a check of the author. The updater pushes `record-keeper/update` and no other branch, and generalising it loosens that guard. Extract a shared module when both are stable. |
| **A setting, or installed means on** | (a) installed means on, with the secret as the switch. (b) a setting `revert` with `report` and `pull-request`. (c) default off. | (b). The secret is visible to every repository of an organisation, so it cannot say which one wants pull requests; and the report is harmless and needs no secret. A key that an older kit does not know is a problem of the settings (`S-05`), so the key ships with the code that reads it. |
| **The default of the setting in the first release** | `report`, or `pull-request`. | `report`: a change in how the maintainers of a repository work is theirs to switch on. |
| **Who the author is** | (a) the account of the token: the pull request counts as one owner's approval; where `approvals` is 1 the owner's merge is the only act. (b) a GitHub App: an owner must approve; more to run and rotate. | (a) for the first release, with the approvals line of the check in the body; the updater has the same open point ([the updater](updater.md#what-an-update-looks-like-to-the-check-and-to-the-owners)). |
| **Blocking merges while a violation is open** | With M5, as its own later milestone, or never. | Its own later milestone, if wanted: a required check that fails while the audit does would block the revert too, and there has been no violation that a revert could undo. |
| **The cap** | The number of revert pull requests open at once. | A small number, 3, oldest first; the value is for slice 4. |
| **The second implementation** | How `reference/` and the fixtures change for `undone` and `revert-plan`. | Named above; nothing is built by this slice. |

## What is not specified here

- The title, body, labels and commit message of the revert pull request, and the text of the line about an open one.
- The workflow, the program, the setting, the guards of the new files and the notice of the setup check (slice 4).
- How the incident text and the pages are reworded: another patch does it first, and this page does not depend on it.
- The reference implementations and the fixtures; their shape is named above.
- What GitHub does with a pull request that the token opens, a push of a workflow file by the token of a workflow, and a dismissed approval on a revert pull request: slice 4 measures them before it relies on them, as [the re-run](rerun.md) did.
- Whether the plan is written into the job log: slice 3 may.
- The words of an incident line when a repository has the setting of slice 4.

## Choices in this draft

Decided by the owner on 2026-12-18, and stated here as the design:

1. **The audit learns `undone`,** after the words of the incident issue are fixed, and an undone violation no longer keeps the incident open. It is content-based: the state at the tip equals the state at the first parent, absent equals absent.
2. **A revert pull request undoes only the violating paths,** restored to their state at the first parent of the violating commit; the other files of the commit are listed as left alone.
3. **One revert pull request for each violating commit, newest first,** offered only when no later commit touched the same paths.
4. **A cap on how many are open at once, and scheduled and manual runs only,** no push trigger.
5. **A conflict means "no revert possible",** never a half-built pull request.
6. **Report mode first.** Slice 2 computes `undone`, slice 3 writes the plan into the incident issue; they ship together as one minor release, and the part that writes comes in a later one.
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
9. **The reasons are a fixed list of five** (`refused`, `later-change`, `needs-the-bar`, `no-path`, `cannot-be-built`). The reasons that the study proposed, `not caused by one commit` and `conflicts with later changes`, are `no-path` and `later-change` here; `too many are open` is slice 4's.
