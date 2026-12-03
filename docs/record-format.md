# The format of a record and its folder

Status: describes the released kit (v1.3.0 is the current release; written in M1). This page says what `record-keeper validate` checks: the names and numbers of the files, the front matter, the sections, the length, and the index. It is not part of the protocol. Changing a rule here changes what the kit accepts from then on and never what a seal means, which is fixed by [generation g1](generation-g1.md); a repository takes a changed rule by taking the kit release that carries it.

`validate` looks at the format and at nothing that changed. Whether a record may be accepted, whether its seal verifies, whether a status change is allowed and what a pull request edited are other checks (see "Not checked here"). The [fixtures](../test/fixtures/validate/README.md) fix the answer for every rule below.

## Why one list of rules

When this page was written (M1, 2026-11-03) the format was checked by five copies that had drifted apart: the validators of four repositories (one script, copied and changed) and a separate test in a fifth. They agreed on most of it and differed on a dozen points, listed in "What changes for the repositories". This page keeps the shared core and decides each difference once. The design extracts the kit's validator from the Concierge's script, so that script was the starting point of the list; no rule below is specific to it or to any other repository.

## Definitions

- **Records folder.** The directory that is checked (by default `docs/decisions`). A name that starts with a dot is not looked at.
- **Record file.** A file named `NNNN-short-title.md`: four digits, a hyphen, then one or more groups of lower case letters and digits separated by single hyphens, then `.md`. Its **number** is the four digits as an integer.
- **Shared folder.** A subfolder for records that bind several repositories, named by the setting `shared-folder` (default `shared`). This version does not look inside it. A change in it is P-08 for [the pull request check](checking-a-change.md), unless the settings say `shared-changes: allow` ([settings](settings.md)); `validate` is the same either way.
- **Extra keys.** Front matter keys beyond the standard ones, named by the setting `extra-keys` (default none).
- **Line.** As in g1, after its step 1: CRLF becomes LF and no line ends in a space or a tab. A record is read as lines only once it has passed the rules of g1 (V-09), so its front matter and its fences are the ones g1 defines.
- **Entry of a key.** A key line and the continuation lines it owns (g1). Its **value** is the text after the colon without the spaces that follow it. An **item** is a continuation line of one or more spaces, a hyphen, one or more spaces, and then a character that is not a space; the text of the item is what follows. By its shape an entry is: **empty** (no value and no continuation line), a **single value** (a value and no continuation line), a **list** (no value, and every continuation line is an item) or **mixed** (anything else).
- **Body.** The lines after the closing `---` of the front matter. A **section heading** is a body line, not in a fence (g1), that starts with `## ` (two hash marks and a space) in column 1; the **name** is the rest of the line. A section **runs** to the next section heading or the end of the body, and **has content** when at least one of its lines is not empty (a fence, or a heading of level 3, counts).
- **Title.** The first line of the body that is not empty.
- **Index.** `README.md` is read as lines like a record. Its **Index section** runs from the first line, not in a fence, that is exactly `## Index`, up to the next line, not in a fence, that starts with `# ` or `## `, or to the end. A **row** is a line of that section that starts with `|`. The **cells** of a row are the trimmed texts between its pipes (the text after the last pipe counts only if it is not empty). A row **links** a file when it contains `](` followed by the name of a record file and `)`; if it has several such links the first counts. A row **shows** a text when one of its cells equals the text; it shows a title also when the text of one of its links (`[text](`) equals it.

## The rules

A problem has a file (or none, for the folder), a rule and a message. The problems of a folder are a list in which the same rule may occur several times, as the column "Once per" says. The column "Today" says which of the five copies enforced something like the rule when this page was written (M1, 2026-11-03): C the Concierge, L frodo-lib, K frodo-cli, T the tap, U the umbrella; "new" means none did.

| Rule | A problem is reported when | Once per | Today |
| ---- | -------------------------- | -------- | ----- |
| V-01 | the folder does not exist or is not a directory | folder | C L T U |
| V-02 | `README.md` is missing | folder | C L K T U |
| V-03 | `template.md` is missing | folder | C L K T U |
| V-04 | an entry is a symbolic link, or is neither a regular file nor a directory | entry | new |
| V-05 | a file is not `README.md`, `template.md` or a record file | file | C L T U (only `.md`), K |
| V-06 | a subfolder is not the shared folder | subfolder | new |
| V-07 | the number of a record file is the number of an earlier file (files in name order) | file | C L K T U |
| V-08 | the numbers of the record files, in ascending order and without repeats, are not 0001, 0002, 0003 and so on | folder, at the first gap | C L K T U |
| V-09 | the record breaks a rule of generation g1; the message names the G1 rule. V-10 to V-28, V-35, V-36 and V-37 are not applied to this record | record | new |
| V-10 | the record has more than 60 lines, not counting the lines of its excluded sections (`## Known deviations` and `## Errata`, as [g1](generation-g1.md#definitions) defines them: the heading line and every line up to the next section heading or the end) and not counting the empty line after a final line feed of what is left | record | C L K T U (K counts one line more; none leaves the two sections out) |
| V-11 | the text matches the credential pattern below | record | C L T U |
| V-12 | the text matches the e-mail pattern below | record | C (K with its own pattern) |
| V-13 | a key is not `status`, `date`, `decision-makers`, `applies-to`, `issues`, `supersedes`, `seal` or `emergency`, and is not an extra key | key | C L K T U |
| V-14 | the entry of `decision-makers`, `applies-to`, `issues` or `supersedes` is a single value, or the entry of `status`, `date`, `seal` or `emergency` is a list | key | C L T U (K wants a value for `decision-makers`) |
| V-15 | the entry of a key is empty | key | C L K T U |
| V-16 | the entry of a key is mixed | key | C L K T U |
| V-17 | `status`, `date` or `decision-makers` is missing | missing key | C L K T U |
| V-18 | `status` is a single value that is not `proposed`, `accepted`, `rejected` or `superseded by NNNN` (four digits), and is not `deprecated` | record | C L K T U |
| V-19 | `status` is `deprecated`: a record ends only by a successor | record | new (all five allow it) |
| V-20 | `status` is `superseded by NNNN` and no record file has the number NNNN, or NNNN is not higher than the number of this record | record | C L T U (not "higher"), K |
| V-21 | `date` is a single value that is not a real calendar date written `YYYY-MM-DD` | record | C L K T U |
| V-22 | `seal` is a single value that is not `sha256-g`, one or more digits, `:`, and 64 lower case hexadecimal digits | record | new |
| V-23 | an item of `issues` is not written `owner/repo#N` | item | K |
| V-24 | the title is missing or does not start with `# ` followed by a character that is not a space | record | C L T U (K accepts a title anywhere) |
| V-25 | the name of a section heading is not one of the six below | heading | C L K T U |
| V-26 | one of the three required sections is missing | missing section | C L K T U |
| V-27 | the sections whose names are among the six are not in the order below, or one occurs twice | record | C L K T U |
| V-28 | a section has no content | section | C L T U |
| V-29 | `README.md` has no Index section. V-30 to V-34 are applied only when it has | file | K (C L T U read any table line) |
| V-30 | a record file has no row that links it | record | C L K T U |
| V-31 | a record file has more than one row that links it | record | K |
| V-32 | a row links a record file that does not exist | row | C L K T U |
| V-33 | the first row that links a record does not show its `status` | record | C L T U (as a substring), K |
| V-34 | the first row that links a record does not show its title | record | K |
| V-35 | an item of `supersedes` is not four digits (`0` to `9`) | item | new |
| V-36 | an item of `supersedes` is a number that no record file has, or that is not lower than the number of this record | item | new |
| V-37 | `emergency` is a single value of more than 500 characters (characters, not bytes) | record | new |

V-35 to V-37 come after the index rules because they were added after them; a rule keeps its number.

The standard keys are lists for `decision-makers`, `applies-to`, `issues` and `supersedes`, and single values for `status`, `date`, `seal` and `emergency`; an extra key may be either. `decision-makers`, `status` and `date` are required; `applies-to`, `issues`, `supersedes`, `seal` and `emergency` are optional. `emergency` holds the reason for waiving the seven days of an amendment ([the bar for an amendment](amendments.md)); it is part of the sealed text. A record that has no `applies-to` binds the whole repository.

**What V-10 counts.** The record as it was accepted, which is the record without its two excluded sections: the sections that may grow after acceptance, outside the seal ([an erratum, a deviation note](errata-and-deviations.md)). The sections are cut as step 3 of the canonical form of g1 cuts them, and what is left is counted as lines as g1 counts them (a text of *n* line feeds has *n* + 1 lines), except that the empty line after a final line feed is not counted. A record that ends with an excluded section ends, once it is cut, with the empty line that G1-20 asks before the heading, and that is the empty line after a final line feed (an empty line before that one is a line of the record, as in a record that ends with two). So a section added at the end of a record, or an entry added to one, never changes the count, and a record that is exactly 60 lines when it is accepted can take a note or an erratum. A section in the middle (`Known deviations` before `Alternatives considered`) leaves the empty line before it, which separates the sections around it, so cutting it never makes a record shorter than the record that never had it. A line that only looks like the heading of an excluded section (in a fence, another level, another spelling) cuts nothing; g1 rejects such a record (G1-18), and V-10 is not applied to it. The line `seal:` is a line of the front matter and is counted: a record that is 60 lines without it is 61 with it, so `seal --adopt` does not add it to such a record ([install](install.md#adopting-with-records-that-already-exist)), and a record that is accepted with its seal is 60 lines at most with the seal in them.

`supersedes` lists the records that this record replaces, one number in four digits for each item. Every number is lower than that of the record itself, so a chain of supersession cannot come back to where it started.

The six sections, in the order they must have: `Context and problem statement`, `Decision`, `Consequences`, `Known deviations`, `Alternatives considered`, `Errata`. The first three are required. The names are compared as written. A heading of level 3 or deeper is not a section.

For `status`, `date` and `seal`, g1 has already rejected a list, a missing value and a continued value (G1-12) before these rules are reached, so the second half of V-14 and V-15 and V-16 can only happen to the other keys.

V-33 is not applied to a record whose status is missing or is reported by V-14, V-15, V-16, V-18 or V-19, and V-34 is not applied to a record whose title is reported by V-24; the same fault is not reported twice. Neither is applied to a record that V-09 reported. V-36 is not applied to an item that V-35 reported.

The credential pattern (V-11), matched anywhere in the text:

```text
ghp_[A-Za-z0-9]{20,}  github_pat_[A-Za-z0-9_]{20,}  -----BEGIN [A-Z ]*PRIVATE KEY-----  AKIA[0-9A-Z]{16}  xox[baprs]-[A-Za-z0-9-]{10,}
```

The e-mail pattern (V-12), matched anywhere in the text:

```text
[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}
```

## How a problem is reported

`record-keeper validate [folder]` checks the folder given, `docs/decisions` by default. The settings are options: `--extra-key <name>`, which may be repeated, and `--shared-folder <name>`. A repository states the settings in its [settings file](settings.md), which `validate --commit <revision> --settings-from <revision>` reads from a commit. It prints one line for each problem on the error output, `<path>: [V-14] <what is wrong> (<detail>)`, where the path is the folder joined with the name of the file (the folder itself when a problem has no file), then a line `<folder>: N problems`. When there is no problem it prints only that last line, on the standard output. It exits 0 when there is no problem, 1 when there is at least one, and 2 for wrong usage. A folder that does not exist is a problem (V-01), not wrong usage. The order of the lines is not part of the rules; the list of problems is. A name or a detail that comes from the repository is printed with every control character (tab and line feed included), line and paragraph separator, direction control and byte order mark written as `\u{hex}`, so that a file name cannot start a line of a log or a command of a workflow.

## What changes for the repositories

Run on the records that the maintainers' repositories had on the day the rules were written (M1, 2026-11-03), before any of them had adopted the kit:

| Repository | Records | Problems | What they are |
| ---------- | ------- | -------- | ------------- |
| Issue Concierge | 41 | none | The records are not edited to adopt the kit. |
| frodo-lib | 13 | 3 | V-19: three records are `deprecated` (listed under choice 2). |
| frodo-cli | 35 | 40 | V-14: `decision-makers` is a single value in all 35 records; the other repositories write a list. V-19: five records are `deprecated` (listed under choice 2). |
| the tap | none | none | Its records are all shared records. |
| Record Keeper itself | 1 | 1 | V-03: its records folder has no `template.md` yet. |

Where the five copies differed that day and this page chooses: frodo-cli counted the length one line stricter, so two frodo-lib records (at exactly 60 lines) would fail its count; frodo-cli forbade the names of coding tools in a record, which five Concierge records contain by necessity, so that rule is not kept; only frodo-cli judged the index by its title, its status as a whole cell and its Index heading, which this page extends to all because all five READMEs already complied; the tap, frodo-lib and the umbrella had no e-mail check and the Concierge had, which is kept because records are public and no existing record matched it.

## Not checked here

- **That the paths in `applies-to` exist.** The Concierge and frodo-cli both check it, in different ways. It needs the tree of the repository, and moving code is a way round a record, so the pull request check does it, in one dialect of patterns: a record that becomes sealed has to match a file with every item (P-17), and a change may not leave an item of an accepted record without a file (P-18), see [where a record applies](applies-to.md).
- **The seal, the status and their history.** The first seal of a record that existed before the kit is written by `seal --adopt` ([install](install.md#adopting-with-records-that-already-exist)), which adds one line to a record and counts for V-10 (below); it judges nothing of the format. That an `accepted` record carries a seal that verifies, that `superseded by NNNN` is vouched for by a sealed successor that lists the record in its `supersedes`, that a record listed in `supersedes` becomes `superseded by` its successor when the successor is accepted, that a status moved only in an allowed direction, and that a sealed record did not change are the work of the pull request check ([checking a change](checking-a-change.md)) and the audit (M2).
- **Shared records** (the `core/` folders of three of the maintainers' repositories: the key `repos`, numbers with gaps, a table "Core decisions", links between records of the folder). The first repository to adopt the kit has none. The repositories that hold them have adopted the kit (M6), with the shared folder named in the settings and left to their own check (`shared-changes: allow`, [settings](settings.md)); the kit does not look inside it, and reading shared records is for later (M9).
- **What a git tree can hide**: modes, symbolic links committed as blobs, a `.gitattributes` that touches the records folder, another folder of records. They need the tree and not the disk, so `validate` of a folder does not see them; [reading a commit](reading-a-commit.md) says how the kit reads a commit and which rules (T-01 to T-03) apply to it. V-04 of a folder refuses a symbolic link in a working copy.
- **What a record says.** Whether it states a rule and not a value, or is public-safe beyond the two patterns, is for the reviewers.

## Choices in this draft for you to decide

1. **`decision-makers` is a list** (V-14), as in the Concierge, frodo-lib, the template and every shared record. On the day the rules were written (M1, 2026-11-03) one repository wrote a single value in 35 records; the pull request that seals the records of a repository that has such lines changes them to lists, as it did in that one on 2026-11-30.
2. **No bare `deprecated`** (V-19), as the design says. Eight records carry it today, each a note of where the code departed from the documented conventions, which ended when the departure was fixed. In frodo-cli: [the config-manager operations form a layer of their own](https://github.com/rockcarver/frodo-cli/blob/main/docs/decisions/0023-config-manager-has-its-own-layer-outside-ops.md), [the config-manager logic lives in the CLI](https://github.com/rockcarver/frodo-cli/blob/main/docs/decisions/0024-config-manager-logic-lives-in-the-cli.md), [promote compares and applies configuration in the CLI](https://github.com/rockcarver/frodo-cli/blob/main/docs/decisions/0025-promote-compares-and-applies-configuration-in-the-cli.md), [the admin operations are implemented in the CLI](https://github.com/rockcarver/frodo-cli/blob/main/docs/decisions/0026-admin-operations-are-implemented-in-the-cli.md) and [smaller places where the repository departs from its conventions](https://github.com/rockcarver/frodo-cli/blob/main/docs/decisions/0029-smaller-inconsistencies-with-the-documented-conventions.md). In frodo-lib: [terminal and colour code lives in the library](https://github.com/rockcarver/frodo-lib/blob/main/decisions/0011-terminal-and-colour-code-in-the-library.md), [the foundation and the api layer import from ops](https://github.com/rockcarver/frodo-lib/blob/main/decisions/0012-lower-layers-import-upward.md) and [smaller places where the code departs from the conventions](https://github.com/rockcarver/frodo-lib/blob/main/decisions/0013-smaller-inconsistencies-with-the-documented-conventions.md). They fail until the repository that holds each of them supersedes it, one by one, with a short sealed record: the repositories that have adopted the kit (M6) left them as they were at adoption, and the kit has no exception in its settings for legacy records.
3. **Six sections, `Errata` last, `Known deviations` before `Alternatives considered`** (V-25 to V-27). `Errata` is new to the format and is the one section the Concierge's script would reject today.
4. **A record is checked on top of g1** (V-09): a record that g1 rejects is reported with its G1 rule and nothing more, so a record that passes `validate` can be sealed. The one exception is the length: the line `seal:` is a line of the record that V-10 counts, so a record of exactly 60 lines has no room for it, and `seal --adopt` lists it under V-10 and leaves it as it is.
5. **The folder is checked strictly** (V-04 to V-06): a file or folder that is not expected is a problem, not ignored. The Concierge today ignores files that are not `.md`.
6. **The index is strict** (V-29 to V-34), as frodo-cli's already is: an `## Index` section, one row per record, its status as a cell of its own, its title shown.
7. **The first version covers what every records folder needs.** Two features wait: shared records (a folder of records that bind several repositories) and the check that the paths in `applies-to` exist. The first needs the design of shared records (M9) and the second needed the tree of the repository, which the pull request check has (M2.7c, [where a record applies](applies-to.md)); neither waits because of any one repository. The existing validators, the Concierge's among them, appear on this page only as evidence of what is done today and of what adopting costs; no rule depends on any of them.
8. **`supersedes` is a list of numbers, and `validate` asks only that each names an earlier record** (V-35, V-36). It does not ask that the records listed are `superseded by` this one, or that this one is accepted. A successor is `proposed` while the records it replaces are still `accepted`, so asking for the pair would fail every proposal that supersedes something. The pair, with the successor accepted and sealed, is the status vouching of the pull request check (M2).
9. **V-10 counts the record as it was accepted, not as it is:** the sections `Known deviations` and `Errata` are left out. Both are outside the seal, and they are the only text that may grow after acceptance. Counted in full, a record that was exactly 60 lines when it was accepted could never take a note or an erratum: `validate docs/decisions`, which a repository runs as a step of its own, would turn red for it, although the check of a pull request ([checking a change](checking-a-change.md)) already lets the addition through. The cap keeps its meaning for every record, one that is being accepted too: it caps what a record decides, which is the text the seal covers. The cost is that a record may be accepted with a long `Known deviations` or `Errata` section. The alternatives were to judge V-10 only for a record that is not sealed (no cap at acceptance, which is where the cap matters), and to keep counting every line and to leave the folder check red for a record with a note (the folder check cannot tell which lines a note added). Nothing else about V-10 changes: the empty line after a final line feed is still not counted, and a record that g1 rejects is not counted at all (V-09).

## The fixtures

[test/fixtures/validate](../test/fixtures/validate/README.md) holds one small records folder for each case and `cases.json`, which lists for each case the problems it must produce. An implementation is correct when it reports exactly those problems, by file and rule, for every case.
