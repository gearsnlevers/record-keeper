---
status: accepted
date: 2026-12-20
decision-makers:
  - maintainers
applies-to:
  - docs/revert.md
  - record-keeper.mjs
seal: sha256-g1:681e4cfcc34d872edc692c84a54a3b05ed5c763eac6c62bd7b75b4eb4e211262
---

# The reaction is a revert pull request that a person merges

## Context and problem statement

The nightly audit judges every commit since the adoption of the kit against its first parent, so a violation found at a commit is found again every night, also after a later commit has put the change back. A violation that belongs to no record cannot be excused by a note, so nothing closes its incident. The design promised a pull request that reverts the offending change and said little more. [The specification](../revert.md) says the rest; this record keeps the decisions that the code and the pages that follow must meet.

## Decision

- **The reaction is a revert pull request that a person merges.** No bot writes to the default branch, merges or approves. A revert is one exit among three with an erratum and a note, never the default, and nothing is pushed without a person.
- **It is built report mode first.** The audit learns `undone`, then `revert-plan` and a line in the incident issue; both ship together as one minor release. The part that opens the pull request comes in a later release.
- **A violation is undone by content, never by a message.** A violation of a commit is `undone` when every path it concerns has at the tip the mode and object id that it had at the first parent of the commit, absent equal to absent. It is listed apart, not counted, and no longer keeps its incident open. A violation of the tip or of the history is no commit and is never undone.
- **A revert pull request undoes only the violating paths,** put back to their state at the first parent of the violating commit. The other files of the commit are listed as left alone.
- **One revert pull request for each violating commit, newest first,** offered only when nothing has changed its paths since: the state at the tip is the state that the commit left. The number open at once is capped, and only scheduled and manual runs make one. A conflict means that no revert is possible, and a half-built pull request is never opened.
- **The check judges the revert before it is offered.** A revert that has a problem, or needs the bar of an amendment, is not offered. When none can be made the incident says `No revert pull request can be made:` and the check's own reason, and keeps the other exits.
- **The exits are equal.** If the change was meant, the incident says to add a note that names the commit, and the next run drops the plan once the violation is excused.
- **Names:** the state `undone`, the command `revert-plan`, the feature `revert` and the term "revert pull request". The names of the part that writes are decided when it starts.

## Consequences

- The audit result gains the field `paths` and the list `undone`, and an incident issue gets one line for each commit that has a revert to plan. Nothing else changes in a repository until the part that writes is released.
- A change that was meant and belongs to no record cannot be kept and be green, because no note excuses it. This record does not solve that; the page says so.
- The audit and the pages change in a later pull request, after the owners accept this record, and the incident words are fixed before the audit learns `undone`.
- Where the part that writes runs, its token, a setting, the author of the pull request and blocking merges are open and are not decided here.

## Alternatives considered

- A trailer or a branch name that says what a commit reverts: anyone who can commit could hide a violation with a sentence.
- Leaving the audit as it is: a violation of no record could never be closed.
- A revert of the whole commit: it takes the good files of a mixed pull request with it.
- A draft pull request when no revert can be made: it can never merge, and its check is red by construction.
