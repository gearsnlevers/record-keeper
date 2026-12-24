# The audit

Status: describes the released kit (as of v1.6.0; written in M2.8). This page says what `record-keeper audit` finds when it reads the whole history of a repository. It is the core of the nightly audit that [the design](design.md#the-nightly-audit-and-the-log) describes: plain code that reads git and answers. What runs it every night, the issues it opens, the log it keeps and the announcements are [the effects](audit-effects.md), [the run](audit-run.md) and [the announcements](announcements.md); this page is only what the code finds. It is not part of the protocol. It is read with [checking a change](checking-a-change.md), whose rules it replays.

The pull request check judges a change before it is merged. It does not see a push that went round it (an administrator's bypass, a ruleset that was off for an hour), a rewritten history, or a change that was merged after a check that could not run. The audit looks again, from the commits themselves, at what the default branch really holds.

## What it reads

`record-keeper audit --head <revision> [--from <commit>] [--since <commit>] [--repo <path>]`:

- **`--head`**: the commit to audit, normally the tip of the default branch.
- **`--from`**: the commit where the protocol began in this repository (the commit that adopted the kit). History up to it is not judged, because the rules did not exist; its tree is the base of the next commit. Without it the history is judged from the first commit, against an empty tree.
- **`--since`**: the last commit that was audited. Commits up to it are not judged again. It is a speed-up and no more: a nightly run leaves it out, so that the whole history from `--from` is judged every night and a pointer moved past a bad commit hides nothing.
- Both are the **full id** of a commit (40 or 64 hexadecimal digits), which the audit wrote down earlier. A repository that is a shallow clone cannot be audited: the history it lacks would look like commits that add everything (exit status 2).

## What it judges

1. **Every commit** on the first-parent history of the head after `--from` and `--since`, oldest first, against its **first parent** (against an empty tree for a first commit). A merge commit is the net change of its pull request; a direct push is a commit of its own. The rules are those of `check-pr`, run by the same code ([checking a change](checking-a-change.md)), with what only a pull request knows taken out:
   - There are **no reviews**, so no act is judged approved or not. The acts of the commit are **listed** (below) and left to M2.9, which asks GitHub for the reviews.
   - The **48 hours** of an erratum (P-13) are not judged: the time a commit was first seen cannot be read from git.
   - The **settings are those of the first parent** of each commit, as they are those of the base for `check-pr`. So a commit that changes the shared folder is P-08 unless the settings at its first parent say `shared-changes: allow` ([settings](settings.md)); the settings of the commit itself, and those of the tip, take no part. A commit that adds `allow` and changes the shared folder in the same commit is P-08, and the commits after it are not. The same holds for `approval-covers`, which decides whether an approval of an earlier commit counts when the audit judges an act against the reviews of its pull request ([the effects of the audit](audit-effects.md#a-03-an-act-that-was-not-approved)): the value at the first parent decides, and a commit that turns it on is judged with `head`.
   - A cited **issue or pull request** is taken to exist (P-14 does not report `case does not resolve` for them): M2.9 asks GitHub. A cited **commit** is judged, against the first parent of the commit.
2. **The register of record numbers.** The audit lists every addition of a record file in the records folder over the whole history (also before `--from` and up to `--since`), and keeps the first name that each number had. A record file added under a number with another name is **A-02**, at the commit that adds it. The same name coming back (a revert of a deletion) is not.
3. **The tip.** The integrity rules for the tree of the head, as a state: P-04 to P-07 and P-10 (the seal of an accepted record, the vouching of supersession, the chain of Errata) and, for each accepted record, an item of `applies-to` that matches no regular file (the rule of P-18 as a state, reported as **P-19**). A format rule (V, T) is not a state rule here: the format binds when a record is accepted, and a stricter format later does not turn old records red. A problem of the tip that **one of the commits judged already reported** (the same record, rule and detail) is not repeated: it is the same violation, and it carries that commit's excuse. A violation of a commit that is [undone](#what-is-undone) does not count as having reported it. A problem that no commit judged explains (it predates `--from`, or there is no `--from` and the history is outside what the rules covered) is reported at the tip.
   - **A repository that adopted the kit with records that already existed** has such a tip until its records are sealed. Each record that says `accepted` or `superseded by NNNN` and has no seal is the violation P-06, `no seal`, at the tip. For three records the run exits 1 and prints `audit: 3 violations, 0 excused, 0 commits judged`, and the audit run opens one incident issue for each record. That is expected, and it ends with the pull request that seals the records ([adopting with records that already exist](install.md#adopting-with-records-that-already-exist)): the next run finds no violation (`audit: 0 violations, 0 excused, 1 commit judged`) and closes the issues by itself. A note does not excuse such a violation and a revert is not the answer, and the text of the issue says so and names `seal --adopt` ([the text](audit-effects.md#what-resolves-a-violation)).

### History that has been rewritten

If `--from` or `--since` is not a commit of the history of the head (it was never there, or it is no longer reachable, or the repository does not have it), that is **A-01**: the history was rewritten, or the repository is not the one that was audited. The audit then judges from the other bound, or from the first commit, so that the violations are found anyway.

## What a note excuses

A violation of a record at a commit is **excused** when the section `Known deviations` of that record, **at the tip**, holds a well-formed note ([errata and deviation notes](errata-and-deviations.md)) whose `case` names the commit:

| Case | Names the commits whose |
| ---- | ----------------------- |
| `commit HEX` | id is exactly `HEX` |
| `pull N` | subject starts with `Merge pull request #N ` or ends with `(#N)` (GitHub's messages for a merge and a squash) |
| `issue N` | message mentions `#N`, as a word: not followed by a digit and not part of another word |

A note can be added after the fact to a record that the violation left without a seal that verifies: the pull request that adds it is judged as a note, and does not repeat the problems the record already had ([errata and deviation notes](errata-and-deviations.md#which-change-is-which)). A record with a seal from another generation, or whose seal is not a seal, takes no note.

Only violations **of that record** are excused: a violation with no record (a problem of the folder, of the settings, of a workflow file, A-01) cannot be excused by a note, nor can another record's. An excused violation is not counted; it is listed, with the note, so that the log can show what was excused. An excused violation is never also undone: the audit sets aside what a note excuses first. A note does not excuse a later violation of the same record: that is another commit. Nor does a note excuse a violation of the tip: that is a property of the tree, it is not at a commit, and it goes when the tree no longer has it. It needs the record in the tip, since the note is in the record: a record that was removed has no note.

## What is undone

A violation of a commit or of the register is **undone** when the paths it concerns are, at the tip, as they were at the first parent of its commit. The cases that this was tried on, and the choices behind it, are in [the revert](revert.md#what-undone-is).

- **The paths.** Every violation has the field `paths`: the paths that it concerns, from the root of the repository, sorted by bytes. The audit writes them from what it knows and never reads them back out of the detail: the path of an act for A-03, the settings file for a rule of the settings, the workflow file that P-15 names, the paths of the commit under the other folder for T-03, the record file for A-02, and for any other rule its file when the commit changed it and otherwise every path that the commit changed in the records folder ([the paths of a violation](revert.md#the-paths-of-a-violation)). A violation of the tip (`state`) and of the history has none.
- **The state of a path** in a commit is the mode and the object that git holds for it, or *absent*. Absent is equal to absent. A folder has its tree, so a path that is a folder in one commit and a file in the other differs.
- **Every path must be as it was.** A path that a later commit edited, or gave another mode, keeps the violation standing. A violation with no path is never undone, and neither is one of the tip or of the history.
- **Nothing else is read:** not a message, not who made the commit, not whether a pull request called itself a revert. The commit that puts the paths back is judged like every commit, against its own first parent, and a violation of its own stays: undoing is not hiding.
- **Two lists.** What a note excuses is set aside first. Of the rest, an undone violation is in the list `undone` and every other in `violations`; a violation is in one list only.
- **It is not counted.** An undone violation has no line, it does not make the exit status 1, and the effects do not count it as one that stands: [an incident closes](audit-effects.md#what-resolves-a-violation) when none of its violations stands.

## What it returns

For each violation: the commit, the file (a record, or none), the rule, the detail, the paths and where it was found (`commit`, `state` for the tip, `register`, `history`). For each commit judged: the **acts** it carries (kind and path, and the number of the pull request if the subject names one: `Merge pull request #N` or `(#N)`) and the **cases** (issues and pull requests) that its new notes cite, which M2.9 checks on GitHub. Violations come oldest commit first, then by file, rule and detail as bytes; those of the tip last. The undone violations are in a list of their own, in the same order, after the excused.

The command prints one line for each violation, `<12 hex digits of the commit>: <file>: [<rule>] <what is wrong> (<detail>)`, then `audit: N violations, M excused, K commits judged`, or `audit: N violations, M excused, U undone, K commits judged` when `U` is above 0 (an undone violation has no line). It exits 0 when no violation stands, 1 when one does, and 2 for wrong usage, a repository it cannot read, a shallow clone, or a revision that names no commit.

| Rule | A violation is reported when | Detail |
| ---- | ---------------------------- | ------ |
| A-01 | `--from` or `--since` is not in the history of the head | `from` or `since`, and the id |
| A-02 | a record file is added under a number that another file name already had | `NNNN: old name -> new name` |
| A-03 | an act of a commit was not approved: with the evidence of [the effects of the audit](audit-effects.md), it came in with no pull request or with too few approvals or too soon | `<kind> <path>: <reason>` |
| P-19 | an accepted record has an `applies-to` item that no file of the tip matches, and no commit judged reported its loss | the item |

## What this does not do

- **It does not know whether an act was approved**, unless it is given the evidence for it ([the effects of the audit](audit-effects.md#evidence---evidence-file)). Without it the acts are listed.
- **It cannot carry an approval across a squash or a rebase merge** when the commits of the pull request are not in the clone: with `approval-covers: change` the approvals of earlier commits count only for a commit that the repository holds, which a merge commit brings into the history ([A-03](audit-effects.md#a-03-an-act-that-was-not-approved)). For a squash or a rebase merge the audit then counts the approvals of the head of the pull request only, as it did before, and a repository that merges that way can see an act that the pull request check let through reported as A-03.
- **It does not check the 48 hours** of an erratum, or that a cited issue or pull request exists. Both need GitHub.
- **It does not hash the workflow files, the skill or the block of `AGENTS.md` against a manifest.** The design lists that; it needs the pin and the installed files, and [the setup check](setup-check.md) does it, by their hashes, every day. What the audit does is find a change to them as an act ([the files that agents read](agent-files.md#the-check-and-the-audit)) and ask whether the owners approved it, as for the other files of the check.
- **It does not judge a history that is not on the first-parent line.** What a pull request did inside its branch is not on the default branch; its net change is.
- **It is not fast on a long history.** Every commit is read and judged. A repository with thousands of commits takes minutes; a push can use `--since`, the nightly run does not.
- **It does not look for a revert.** It reads the state of the paths of a violation and nothing else ([what is undone](#what-is-undone)); a pull request that calls itself a revert is a commit like any other, judged against its first parent. A revert that removes a record is **P-01**, a record is never removed, so it adds a violation of its own, though the violation of the commit it reverts is then undone. An erratum, a seal that comes later and an approval after the merge do not put the paths back, so they take nothing away (the reviews that came after the merge are left out, [A-03](audit-effects.md#a-03-an-act-that-was-not-approved)). What takes a violation away, and what does not, is in [the effects of the audit](audit-effects.md#what-resolves-a-violation). The reaction of [the design](design.md#the-nightly-audit-and-the-log), a pull request that reverts the offending change, is not made by this command: [the revert writer](revert.md#the-part-that-opens-the-pull-request-slice-4) opens it, in the release v1.6.0, where the settings say `revert: pull-request`.
- **It does not repair anything.** It writes nothing, anywhere.

## Choices in this draft (decided)

1. **First-parent commits, judged by the rules of the pull request check,** minus what a pull request alone knows. One rule set, so the audit and the check cannot disagree.
2. **The tip is judged by the integrity rules only,** and a tip problem that a commit already reported is not repeated.
3. **A note excuses by the commit it names,** with `pull` and `issue` mapped to commits by their messages.
4. **The acts of the history are listed and verified by M2.9,** not judged here.
5. **`--from` is a bound the audit is given.** The core has no memory of its own; the adoption commit and the last audited commit come from the log branch in M2.9.

## The fixtures

[test/fixtures/audit](../test/fixtures/audit/README.md) holds small histories (a list of commits, each with its parents and its changes to a tree) and the violations, the excused violations, the undone violations, the acts and the cases that the audit must return for them.
