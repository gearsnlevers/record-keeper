# The owners' approval

Status: describes the released kit (v1.3.0 is the current release; written in M2.4), except for the result `carried` and the setting `approval-covers` that gives it, which are in no release yet: they are in the source and on this page, and [record 0002](decisions/0002-an-approval-can-follow-the-change-when-a-repository-chooses-it.md), which states their rule, is accepted. This page says when `record-keeper check-pr` lets an act through: how many owners must have approved a pull request, which reviews count, and what the command prints. It is the second half of [checking a change](checking-a-change.md), which finds the acts; this page decides whether they are approved. It is not part of the protocol, but it is the code behind the rule of [the design](design.md#how-a-pull-request-is-checked): the owners of a repository are named accounts, matched by their numeric ID, and `approvals` of them must approve what binds.

The check never trusts the pull request about who approved it. The owners and the number needed come from the settings of the **base** ([settings](settings.md)), so a pull request cannot add an owner who then approves it. The reviews come from the caller, which reads them from GitHub with its own token; this page decides what they mean.

## The question

A change with an **act** (an acceptance, a change to the settings, a change to the pin) needs the approval of `approvals` distinct owners. For each owner of the base: does the pull request count as theirs, or did they approve the commit that is being judged, or, when the settings of the base say `approval-covers: change`, a commit before it that has the same change?

A change without an act needs no approval from the kit. An ordinary record, including a new proposed one, is reviewed the way the repository reviews any change.

## Definitions

- **Owners, needed.** The `owners` and the `approvals` of the settings of the base, with the default for a setting that has a problem (nobody, and 2). An owner is `login/id`; owners are matched by `id` and never by login.
- **Head commit.** The full identifier of the commit that `--head` names: 40 hexadecimal digits, or 64 in a repository that uses SHA-256.
- **Author.** The numeric ID of the account that opened the pull request, as the caller gives it.
- **Review.** A review of the pull request as GitHub's REST API returns it, with the fields `id`, `user.id`, `state`, `commit_id` and `submitted_at`. Other fields are not read.
- **Decisive review.** A review whose `state` is neither `COMMENTED` nor `PENDING`. A comment does not approve and does not take an approval back; a pending review has not been submitted.
- **Change.** The files in which the head commit differs from the base commit: the paths that [checking a change](checking-a-change.md) calls the changed ones, compared by kind, mode and content (a file that one commit has and the other has not is a changed one, and so is one whose mode is not the same).
- **Reviewed commit.** The `commit_id` of a review: the commit that the owner was looking at when the review was given.
- **Carried.** An approval of a reviewed commit that is not the head commit, and that still counts, because the change is the same there (below). Nothing is carried unless the settings of the base say `approval-covers: change`; with `head`, the default, the rule is the one that this page always had.
- **Latest reviews of an owner.** Of the decisive reviews whose `user.id` is the owner's ID, those that share the greatest `submitted_at`. Usually that is one review. When several share the second, all of them count, so that two reviews of one second cannot be put in an order the data does not give.

## How an owner counts

Each owner of the base gets one of these, the first that applies:

| Result | When | Counts |
| ------ | ---- | ------ |
| `author` | the owner's ID is the author's | yes |
| `none` | the owner has no decisive review | no |
| `changes` | one of the latest reviews has the state `CHANGES_REQUESTED` | no |
| `dismissed` | none of them requests changes, and one has the state `DISMISSED` | no |
| `other` | one has a state that is neither `APPROVED` nor one of the above | no |
| `earlier` | all of them are `APPROVED`, and one has a `commit_id` that is neither the head commit nor a commit that carries (with `head` none does) | no |
| `carried` | all of them are `APPROVED`, every one has the head commit or a commit that carries as its `commit_id`, and one has a commit that carries | yes |
| `approved` | all of them are `APPROVED` for the head commit | yes |

The **count** is the number of owners that count. The approval is **met** when the count is at least `approvals`. With no owner at all the count is 0, so it is never met: the settings of the base have to name the owners before any act can pass.

Three consequences follow from the table, and each is a choice (below). With `head`, an approval of an earlier commit does not count, so a push to the branch takes the approvals back; with `change` it does not count either unless it is carried. A later review that requests changes takes an approval back. A later comment does not.

**A review does not start the check by itself, unless the re-run is installed.** The check runs on `pull_request_target`, which has no event for a review. With the two workflows of [the re-run](rerun.md) installed, a review by an owner (submitted or dismissed) runs the check again within about a minute. Without them, for a review by somebody who is not an owner, for a pull request from a fork (not measured) and for a review that was dismissed (not measured), after the last approval the check still shows the result it had before. To bring the result up to date, press **Re-run** on the run of `Records integrity` of the pull request (with BRANCH the branch of the pull request, `gh run list --workflow "Records integrity" --branch BRANCH -L 1 --json databaseId -q '.[0].databaseId'` prints the ID that `gh run rerun ID` takes), or push, or edit the title or the description of the pull request, or close and reopen it, because the workflow also runs on `edited` and `reopened`. If the base branch has moved, merge it into the branch first: otherwise the check refuses with [P-09](checking-a-change.md#the-rules), because the base must be an ancestor of the head, whatever the approvals say. Nobody can forge an approval by re-running, because the run reads the live reviews with the code of the default branch ([how an approval reaches the check](workflow.md#how-an-approval-reaches-the-check)).

## When an approval is carried

With `approval-covers: change` in the settings of the base ([settings](settings.md); read from the base, so a pull request cannot turn it on for itself), a reviewed commit **carries** when all of these hold:

1. It exists in the repository that is checked.
2. It is an ancestor of the commit that the reviews must name, and it is not that commit. That commit is the head commit; for the audit it is the head of the pull request that was merged ([A-03](audit-effects.md#a-03-an-act-that-was-not-approved)).
3. For **every file of the change**, the reviewed commit holds the file that the head commit holds: the same kind, the same mode and the same content. A file that is absent in the head commit is absent in the reviewed commit, and the other way round.

Which commits carry is decided with git alone, once for each commit that an approving review of an owner names, and it does not depend on who approved or on what the other reviews say. A commit that is not in the repository does not carry and is not an error: a pull request that was merged by a squash or a rebase has reviewed commits that are not in the history of the default branch, which is what the clone of the audit holds, and the audit then counts as it did before (below). The rest of an owner's result is read as before. Only the latest reviews are read, all of them must be approvals, and all of them must name the head commit or a commit that carries; a later `CHANGES_REQUESTED`, a `DISMISSED` or a state that is not known takes the approval back; the author counts as `author`, never as `carried`.

What an owner approved is the files of the change as they stood in the reviewed commit. The rule does not ask what the reviewed commit changed: it asks that the files which the head commit changes are the same there. So an approval of a **larger** change still carries when a part of it is dropped later: nothing that the head commit changes is something the owner did not see. That is a choice (below).

## What the caller gives

`record-keeper check-pr --base <revision> --head <revision> --reviews <file> --author <id> [--repo <path>]`.

`--reviews` is the file with the reviews as GitHub returns them for `GET /repos/{owner}/{repo}/pulls/{number}/reviews`: a JSON list of reviews, or a list of pages that are lists of reviews (what `gh api --paginate --slurp` writes). `--author` is the ID of the author, written in digits. Either both are given, or neither: without them every act is unapproved, as in [checking a change](checking-a-change.md#acts).

The file is refused, and the command exits 2, when:

- it is not one JSON document (`gh api --paginate` without `--slurp` writes one document for each page);
- it is not a list, or mixes reviews and pages, or holds a list inside a page;
- an entry is not a review: `id` is not a positive integer, `user` is neither `null` (an account that was deleted) nor an object with a positive integer `id`, `state` is not text, `commit_id` is neither `null` nor text, or, for a review that is not `PENDING`, `submitted_at` is not a time written like `2026-11-06T12:00:00Z`.

An entry that is refused is counted from 1 in the order of the reviews, and the message says which and why. An entry whose `user` is `null` is read and then ignored: no owner is a deleted account.

The kit does not check that the reviews belong to the pull request whose head it is judging, and it does not page: the caller reads every page. A caller that forgets a page loses approvals, which fails closed, and could miss a later request for changes, which does not. [The workflow](workflow.md) (M2.5) reads all the pages, and has a test for it.

## Which acts the approval can meet

| Act | Met by the approval |
| --- | ------------------- |
| `accept` | yes |
| `erratum` | yes (and the 48 hours of [its own rule](errata-and-deviations.md#the-48-hours), which is not an approval) |
| `deviation` | yes |
| `workflow`, `code`, `instructions` | yes |
| `settings` | yes |
| `pin` | yes |
| `owners`, `amendment` | **no**: [the bar for an amendment](amendments.md), which counts approvals of the head commit only, also with `approval-covers: change` |

With `approval-covers: change` a **carried** approval meets every act that the table says yes to, the act `erratum` too (decided 2026-11-28). The two acts that the table says no to count approvals of the head commit only, whatever the setting: the amendment bar, with its seven days, and the act `owners`. The 48 hours of an erratum are not an approval and have a rule of their own: with `change` they follow the change as the approvals do ([errata and deviation notes](errata-and-deviations.md#the-48-hours)).
The act `owners` is new here. It is found when the change touches the settings and the settings of the head differ from those of the base in a way the amendment bar governs: the set of owner IDs is not the same, or `approvals` is lower. (A change of login only, a different order, or a higher `approvals` is not.) Each side is read as the check reads settings: a setting with a problem has its default, so an `owners` line that the head breaks counts as no owners. The design says that a change to the owners meets the bar of an amendment, the approval of **all** owners after the pull request has been open seven days, and that lowering `approvals` meets it too (M2.7). This version cannot check the bar, so the act cannot be approved, and the command fails. A change that is also a `settings` act shows both.

## What it prints

Without `--reviews`, the output is that of [checking a change](checking-a-change.md#how-a-problem-is-reported), plus the act `owners` where it is found.

With `--reviews`, when there is an act, the command prints one more line, on the same stream as the count that follows it:

`approvals: 1 of 2 (alice/1001: author, bob/1002: none)`

It is the count, the number needed, and the result of each owner in the order of the settings, with the login of the settings and the ID. Without owners it prints `approvals: 0 of 2 (no owners)`. With `approval-covers: change` an owner whose approval is carried is `carried`: `approvals: 2 of 2 (alice/1001: author, bob/1002: carried)`. The count of that line is the one that has the carried approvals in it, and it is the one that meets every act but the two of the bar: an act of the bar can say `needs the amendment bar` while the line says `carried`, because the bar counts the head commit only. The act lines name an act that is not met:

```
docs/decisions/0007-seventh.md: needs the owners' approval (accept)
.github/record-keeper/settings.yml: needs the amendment bar (owners): 1 of 2 owners
```

The count line gets ` approved` after the acts when every act is met (`docs/decisions: 0 problems, 1 act approved`), and that is the only case in which a command with acts exits 0. The command exits 1 when there is a problem or an act that is not met, and 2 for wrong usage, which also covers a reviews file that is refused and an author that is not a positive integer of at most 15 digits.

**When an approval is missing, the output ends with one more line** (in no release yet). The pull request check starts on no review by itself ([how an approval reaches the check](workflow.md#how-an-approval-reaches-the-check)), so in a repository that has not installed the re-run, a check that failed for want of an approval stays red after the owner approves, until it is run again. With reviews given, when an act is not met by the approvals (an act of the table above that the count does not meet, or an act of the bar whose reason is `n of m owners` or `Nh of 168h`), the settings of the base name at least one owner, and the base has **no file `.github/workflows/records-rerun.yml`**, the command prints this line after the count, on the error output like the rest:

```
a review does not start this check: after the approval, press Re-run on this run, or push, or edit the pull request
```

It is there with a problem too, when an act is not met. It is not there when the check is green; when the command is red for a problem and every act is met, or there is no act at all (a head that is not a descendant of the base, P-09, has none); when no reviews were given (`no reviews were given`); when the base names no owners (`approvals: 0 of 2 (no owners)`: no review can change that); when the base has the workflow of the re-run (a regular file at that path: an owner's review runs the check again, [the re-run](rerun.md)); or when the only act that is not met is a bar that has no clock (`no clock`: the caller did not give `--since`, and no review gives it). `check-pr` has no machine-readable output, so there is no other form of the line.

## What this does not do

- **It does not carry an approval to a commit that is not a descendant.** A branch that is rebased has new commits, none of which has the old ones among its ancestors, so a rebase takes the approvals back, as a push always did. A merge of the base branch into the branch does not.
- **It does not carry an approval across a squash or a rebase merge, as a rule.** The audit judges a merged pull request by the reviews of its head, and the reviewed commits of a squash or a rebase are not in the history of the default branch, so the clone does not hold them, and a commit that it does not hold does not carry (it is not an error): the audit counts as it did before. A merge commit keeps the reviewed commits in the history, so there they can carry. When the branch of the pull request is still in the clone, its commits are there and the same rule carries them: the audit does not ask how the pull request was merged. So a pull request that the pull request check let through with a carried approval can be reported by the audit (A-03) after a squash merge.
- **It does not count days.** The 48 hours of an erratum and the seven days of an amendment are counted by [their own rules](errata-and-deviations.md#the-48-hours) and by [the bar for an amendment](amendments.md).
- **It does not read the pull request.** It does not know whether the reviews are those of the pull request, whether they are complete, or when the pull request was opened. [The workflow](workflow.md) does (M2.5).
- **It cannot bootstrap.** A repository whose base has no owners cannot approve anything, the change that names the owners included. The first settings are installed by an administrator, before the check is required.
- **It cannot repair a broken `owners` or `approvals` line by approval.** While the base has a problem in either, the owners are nobody or the count is 2, and the change that repairs the line (which the [repair rule](checking-a-change.md#problems-in-the-settings) lets through as far as the settings go) is still an act that nobody can approve. An administrator repairs it. The alternative, reading the items that are fine, is choice 9 of the settings page.
- **It does not read teams.** Owners are named accounts.
- **It does not announce anything.** The bot's issue for an act is the audit's ([announcements](announcements.md)).

## Choices in this draft for you to decide

1. **The caller reads the reviews and the kit reads a file.** The kit has no network code and no token, and every case is a file. The cost is a step in the workflow, and a caller that reads the wrong thing: the design counts on the workflow being default-branch code that reads the live reviews. The alternative is that the kit calls the API with the token of the job, which is more to attack and harder to test.
2. **A comment does not take an approval back.** The design says "whose latest review is an approval"; read literally, a reply to an inline comment (GitHub records it as a review that comments) would cancel the approval of the owner who wrote it. GitHub's own merge rule does not do that. A review that requests changes, or that is dismissed, does.
3. **Reviews of one second are all read.** When an owner approves and requests changes in the same second, the order is unknown, and the owner does not count.
4. **A state the kit does not know takes an approval back** (`other`), so that a state GitHub adds later fails closed for that owner and does not stop the whole check.
5. **The author counts as an approval of their own pull request,** as the design says. With `approvals: 1` the owner's own pull request is approved; with 2, the author and one other owner are needed.
6. **The act `owners` is not met by this count,** but by [the bar for an amendment](amendments.md) (M2.7b): otherwise two owners could change the list of owners, or lower `approvals`, with no more than a settings approval, which the design says is not enough. Until M2.7b nobody could meet it and a legitimate change of owners needed an administrator.
7. **No bootstrap.** See above. The alternative, letting a pull request name the first owners when the base has none, would let any change that gets past the normal review of the repository install owners, in a repository that has no protection to lose and in which the check is not yet required. I would not add it before the setup check exists.
8. **A review that does not fit is an error and not a skipped entry.** A skipped entry could be the review that requests changes.
9. **The approval can follow the change, and it is a setting that is off** (decided 2026-11-28; record 0002 accepted). The default is `head`, so a repository that does not set the line is judged as before. The reason for the setting is a branch that the owners approved and that then merged the base branch again: nothing that they read changed, and the approval is gone. The alternatives are to carry always (every repository would change its rule with the kit), and to leave it as it is (the owners approve again after every merge of the base branch). A setting that the owners approve in the settings is the one that leaves the choice to each repository.
10. **The rule is on the files of the change, and an approval of a larger change carries.** The reviewed commit must hold, for each file that the head changes, the file that the head holds. It need not change nothing else: a part of the pull request that is taken out later (the head no longer changes that file) leaves the approval standing. The alternative is to ask that the reviewed commit has the same files changed as the head, which takes the approval back whenever a part is dropped, and with it the approval of a smaller thing that the owner has seen in full. The cost of the choice is that an owner who approved a larger change has approved, without a second look, a smaller one that is made of the same files.
11. **The act `owners` and the amendment bar stay with the head commit** (decided 2026-11-28; the erratum was kept with them in an earlier draft of this page and is not). The bar asks the approvals of all owners of the head commit, seven days after the first run on the head, and that is what record 0002 sets for an amendment of the protocol: the bar is the most guarded act of the kit, and a carried approval would make a wait that is meant to be about the commit that is merged mean less. The cost is that a change of the owners, or an amendment, still needs a fresh approval after a merge of the base branch. The erratum is met by a carried approval, because what the owners guard there is the text of the change and the 48 hours follow the same change ([errata and deviation notes](errata-and-deviations.md#the-48-hours)).
12. **The author is as before.** The author counts once, as `author`, by being the author and by no review; `carried` is for the other owners. A push by the author does not take that count away, and does not give it to anyone else.
13. **An approval is of the change and not of how it fits the newer base branch.** The owner approved the files of the change as they stood in the reviewed commit. What the base branch gained since is not in the change, and the owner did not look at how the two fit. Every rule of [checking a change](checking-a-change.md) still runs on the head commit, so a problem that the combination causes is still reported; what a carried approval does not say is that the owner would approve the combination.
14. **Which commit carries is not a question for the reviews.** It is git that says whether the reviewed commit is an ancestor, and the trees that say what is the same: a commit with the same tree on another branch does not carry, because it is not an ancestor of the head commit.
15. **The line about the review is a line of `check-pr`, the last one, and it is shown only when a review or the end of a wait could change the result.** The program of the workflow only passes the output on, and to say that an approval is missing it would have to read the lines of `check-pr` back; the kit holds the facts (which act is not met, and why), so it says so. The words are for the pull request check (`Re-run` is the button of the job), and a person who runs the command by hand with reviews reads them too. The line is left out where the base has the workflow of the re-run, because there it would send the owner to a button that the review has already pressed; the command reads the one path from the base commit through git, as it reads the settings, and a path that is a folder or a link is not the workflow, so the line stays. The alternatives are to leave it to [the page of the workflow](workflow.md#how-an-approval-reaches-the-check), which says it already while the job log, where the owner looks, did not, and a line in every red output, which would say it where nothing waits for an approval.

## The fixtures

[test/fixtures/approval](../test/fixtures/approval/README.md) holds `cases.json`: owners, a count, a head commit, an author, a list of reviews and, for the cases of `carried`, the reviewed commits that carry, with the result of each owner and the count that the check must give; and reviews files with the answer, or the reason, that reading them must give.
