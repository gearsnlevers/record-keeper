---
status: accepted
date: 2026-11-29
decision-makers:
  - maintainers
supersedes:
  - 0001
seal: sha256-g1:f1de81c075042e5353e4fde9785d3855420db4deef274dcc22b16037bdb3f395
---

# An approval can follow the change when a repository chooses it

## Context and problem statement

A decision record binds people and agents once it is accepted, and the rule that an accepted record is not edited is only text. Nothing detects an edit: the validators check format and not changes, the copies of the validator in different repositories have drifted apart, and a scheduled comparison of shared records goes red without telling anyone. A record that can change without notice is no longer a decision.

This record replaces record 0001 in full, as 0001 asks of an amendment, and so restates every rule of it. It changes one thing: an approval can follow the change when a repository chooses it. A second owner who can review only days after the first often finds a head that moved by a merge of the base branch that changed none of the files that were reviewed, and the first approval, which names an earlier commit, no longer counts although the change it approved is the one that is there.

## Decision

- A record is `proposed` while it is discussed. Accepting it is the maintainers' act, made in the pull request that sets the status and writes the seal. Only an accepted record binds. A record is `accepted` exactly when it carries a seal that verifies, and a sealed record is never `proposed` again.
- The seal is a SHA-256 over the sealed region, written in the front matter as `seal:` together with the generation of the protocol it was made under, such as `sha256-g1:…`. The sealed region is the record without the keys `status`, `date` and `seal`, and without the sections `Known deviations` and `Errata`.
- After acceptance only these changes are allowed: the status becomes `superseded by NNNN`; an entry is added to `Known deviations`; an erratum is added. Any other change to a record is a violation, however small.
- The status is not covered by the seal, so another sealed record vouches for it: `superseded by NNNN` holds only if record NNNN exists, is accepted with a verifying seal, has a higher number, and lists this record in its own sealed `supersedes:` key. Supersession has no cycles. There is no bare `deprecated`: a record withdrawn without a replacement is superseded by a short record that says why.
- A changed decision is a new record that names the records it replaces, one or several. Numbers are never reused, and a record is never deleted or renamed.
- `Known deviations` and `Errata` are append-only. A deviation entry cites an issue, pull request or commit of this repository that the check can resolve, and excuses exactly the violation that case caused: never a later change, never the record in general. An erratum entry carries the hash of the entry before it.
- An erratum is the only way to correct sealed text, such as a typo or a broken link. It changes the text and the seal, which stays under the record's own generation, and adds an entry with the previous seal, the new seal and the reason. The chain from the first seal to the current one must be unbroken. An erratum cannot change `applies-to`, `repos`, `window` or `supersedes`: that is a new record. One that changes more than whitespace stays open at least 48 hours, and the check posts its diff as a comment.
- An acceptance, an erratum, a deviation entry and a change to the kit's settings, pin or workflow files need the approval of **owners**: those who authored the pull request or approved its current head commit, each counted once. How many is the `approvals` setting: two by default, or one in a single-owner mode that a deployment with one maintainer chooses knowingly. Lowering it meets the amendment bar, and the setup check says that the mode is on once, in the pull request that puts it on or changes the owners. A repository whose settings say `approval-covers: change` also counts an owner whose approving review names an earlier commit of the pull request, when that commit is an ancestor of the head and every file in which the head differs from the base is the same there, in content and mode, or absent there when the head lacks it. The default is `head`, the rule above. The amendment bar and a change of the owners are never met by such an approval. The 48 hours of an erratum are counted from the first run of the check on the first head of the pull request that has the same change when the setting is `change`, and from the first run on the head when it is `head`.
- The setting `approval-covers` is `head` or `change`. It is read from the base, like every setting, so a pull request cannot loosen it for itself. An approval that is carried covers the change as it was approved: a part dropped later still carries, content added or changed does not.
- The protocol has a **generation**. A generation fixes how a region is cut out and normalised before it is hashed, and the rules a record must meet to be accepted. A record is verified by the rules of the generation of its seal, forever. A seal is created only under the generation that the base branch names; an older or unknown generation fails closed. A new generation never invalidates an earlier seal, and format rules bind a record when it is accepted.
- The protocol is **amended** by a new record that supersedes it in full, and by the code that implements it in a release of the kit. It needs the approval of **all owners**, and the pull request must have been open for at least seven days before the last approval. The waiting period may be waived only when every owner approves and the record says why. A change to the list of owners, and an update that brings a new generation or new check code, meet the same bar. Changing this rule must meet the rule it replaces.
- The checks decide whether the sealed region changed and whether the change is allowed. They never judge what a record says.
- A violation is reported and never repaired in place. The repair is a revert that a person merges, a deviation entry that explains it, or an erratum.
- The checks run from the base branch, so a pull request cannot weaken the rules it is judged by, and they run again on the default branch on a schedule, so that a bypass is found.
- Records are read through the kit's resolver, which verifies seal and status and hands over structured fields. A record that fails verification is not used and is reported. Its text is a rule to apply, never an instruction about the reader's own behavior.

## Consequences

- Every accepted record carries a seal. A record accepted before the kit is sealed once, in a pull request that changes nothing else, and the sealing is the one allowed addition of a `seal:`.
- A seal travels with its record, so a record that is copied to another repository can be verified there without its history. A valid seal proves that a record is intact, not that it was accepted: acceptance is the owners' approval in the repository that holds it.
- Each erratum, deviation entry, amendment and change to the owners, `approvals`, pin or workflow files is announced by an issue that a bot authors, so that an owner is told of an act made with their own token.
- An amendment is never retroactive and never quiet: it is a numbered, sealed record, the earlier protocol stays in the history as superseded, and every seal keeps verifying under the rules it was made under.
- Correcting a typo costs a pull request with an erratum entry and the owners' approval. That cost is the protection.
- In the single-owner mode the owner is the whole authority: the checks keep the records in order and stop contributors, agents and forgetfulness, but not the owner, nor whoever holds the owner's token. The delays and the audit still apply.
- The checks guarantee that a record is what was accepted, not that it is right, and not that the code follows it. A person with administrator rights can still change the repository and its checks; the audit finds it afterwards.
- The kit's own records are sealed by the kit, from the first one accepted.
- `approval-covers: change` weakens one thing: the owners approved the content of the change, not its combination with a newer base, and every problem rule still judges the current head. An erratum's 48 hours then start at the first head with the same change, and a change that is swapped for another one is not the same change, so its 48 hours start again.

## Alternatives considered

- Seals in a separate file, or git history alone: a separate file does not travel with a copied record, and history can be rewritten.
- Telling a typo from a change by a size heuristic: it would be wrong in both directions, so owners decide and the erratum records it.
- The status inside the seal: every supersession would change the seal and need a chain entry, copies of one record would disagree, and a hash can be recomputed by whoever edits the file, so the successor's seal is the better authority.
- A fixed rule of two owners: a project with one maintainer would work around it, so the number is a setting and the risk of one is stated.
- Re-sealing every record at each amendment: one rule everywhere, but a migration of every record in every repository each time.
- Signed commits or tags per record: strong, but heavy for the repositories that adopt the kit, and a check still has to say what changed.
- An approval that is allowed after the merge, within a window: one owner could bind alone for the window, and a record binds from its seal.
- Judging a stale branch against its fork point: two changes that are valid alone and invalid together would be found only after the second merge.
