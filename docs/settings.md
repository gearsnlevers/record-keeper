# The settings of a repository

Status: describes the released kit (as of v1.6.0; written in M2.2, with `owners` and `approvals` added in M2.4, `witnesses` in M2.9c, the setting `approval-covers` in the release v1.4.0 and the setting `revert` in the release v1.6.0, which the kit reads and prints and which [the revert writer](revert.md#the-part-that-opens-the-pull-request-slice-4) acts on: the setting, its program and its workflow are in the same release); [record 0002](decisions/0002-an-approval-can-follow-the-change-when-a-repository-chooses-it.md), which states the rule of `approval-covers`, is accepted. This page says how the kit reads the settings file of a repository from a commit, which settings exist, and what is wrong with a file that cannot be read. It is not part of the protocol. Like [the format of a record](record-format.md), a rule here changes what the kit accepts from then on and never what a seal means; a repository takes a changed rule by taking the kit release that carries it.

The settings decide what the kit looks at: which folder holds the records, which front matter keys are allowed besides the standard ones, who the owners are and how many of them must approve an act. A pull request that could edit them could loosen the check that judges it. So the kit reads them from **a commit that the caller names**, and the pull request check (M2.3) names the base branch, never the pull request. This page does not decide which commit that is; it decides how a commit is read.

## The file

The settings are one file, `.github/record-keeper/settings.yml`, edited by the maintainers. It is optional: a commit without it has every setting at its default. A file may set some settings and leave the rest.

The file is read with the kit's own reader, not with a YAML library, because a setting needs nothing more than a few lines and because a library reads far more than the kit should trust (anchors, tags, merge keys, several documents, several versions of what `yes` means). The reader reads a **subset** of YAML, and everything outside the subset is a problem and not an interpretation. A file in the subset means the same to the kit and to any YAML reader.

## The subset

- **Text.** The file is UTF-8. Lines end with a line feed or with a carriage return and a line feed; the last line needs no ending. A space is U+0020. A tab is not white space: it may stand only inside a comment.
- **Blank line.** Spaces only, or nothing.
- **Comment.** Spaces, then `#`, then anything. A comment may also follow a value, after at least one space.
- **Entry.** A **key** in column 1, then `:`, then end of line or one or more spaces and the **value**, then optional spaces and an optional comment. A key is a letter, then letters, digits, hyphens and underscores.
- **Value.** Nothing, or a scalar, or a list.
- **Scalar.** One of four forms. The first three mean a string and the fourth a number.
  - A **plain** scalar: a letter or an underscore, or a dot followed by a letter, then letters, digits, `.`, `_`, `/` and `-`. It must not be one of the words YAML reads as something other than a string: `null`, `true`, `false`, `yes`, `no`, `on`, `off`, `y`, `n`, `.inf` and `.nan`, in any mix of upper and lower case. Anything else is written in quotes.
  - A **single-quoted** scalar: `'`, text, `'`. A quote inside is written twice.
  - A **double-quoted** scalar: `"`, text, `"`. A quote inside is written `\"` and a backslash `\\`; no other backslash is read.
  - The text of a quoted scalar is on the line and has no tab.
  - An **integer**: `0`, or a digit from 1 to 9 followed by at most eight digits, and then the end of the value, a space, a comma or `]`. It means a number, to the kit and to any YAML reader, so only a setting that asks for a number takes it (S-07 for any other): `folder: 2024` is refused and `folder: "2024"` is the string. `007`, `1_000`, `0x1F`, `+1`, `1.5` and `1e3` are not integers of the subset, and a value that starts with a digit and is none of the forms is not in the subset.
- **List.** `[`, then zero or more scalars separated by commas, with spaces allowed around them, then `]`, all on one line. `[]` is the empty list.
- **Nothing else.** A line that starts with a space and is not blank or a comment, a line that starts with `-`, a block list on the lines after `key:`, a mapping inside a value, a nested list, an anchor (`&`), an alias (`*`), a tag (`!`), a block scalar (`|` or `>`), a document marker (`---`), a number that is not an integer of the subset, a plain scalar with characters outside the list above, and any entry that does not end after its value: none of it is in the subset.

The **kind** of a value is *none* (nothing after the colon), *single* (a scalar) or *list*.

## The settings

| Key | Kind | Default | A value is acceptable when |
| --- | ---- | ------- | -------------------------- |
| `folder` | single | `docs/decisions` | it is a **path of the tree**: parts separated by `/`, at least one, each part not empty, not `.`, not `..`, not `.git` in any case, and without a backslash. No leading or trailing `/`. |
| `shared-folder` | single | `shared` | it is one part of that kind (no `/`). |
| `extra-keys` | list | `[]` | every item has the form of a front matter key: a letter, then letters, digits, hyphens and underscores. A key may be listed twice and may be a standard key; neither changes anything. |
| `owners` | list | `[]` | every item is `login/id` ([approvals](approvals.md)): a GitHub **login** (1 to 39 letters, digits and single hyphens, not starting or ending with a hyphen), a slash, and the **numeric ID** of the account (a digit from 1 to 9 followed by at most 14 digits). No two items have the same ID. A login that starts with a digit is written in quotes. |
| `approvals` | single | `2` | it is an integer from 1 to 99. |
| `witnesses` | list | `[]` | every item is `login/id`, with the form and the rule of an owner: no two items have the same ID. An account that is an owner may be listed too. |
| `shared-changes` | single | `refuse` | it is `refuse` or `allow`, exactly (`Allow` and `"allow "` are other values). Any other value is S-07, a list or no value is S-06 and a second line for the key is S-04, as for the other single settings. |
| `approval-covers` | single | `head` | it is `head` or `change`, exactly (`Change` and `"change "` are other values). Any other value is S-07, a list or no value is S-06 and a second line for the key is S-04, as for the other single settings. |
| `revert` | single | `report` | it is `report` or `pull-request`, exactly (`Report` and `"report "` are other values). Any other value is S-07, a list or no value is S-06 and a second line for the key is S-04, as for the other single settings. |

`folder` is where the records live; `shared-folder` and `extra-keys` are the options of the same names that [`validate`](record-format.md) takes. `owners` and `approvals` say who may approve an act and how many of them must: [the page on approvals](approvals.md) says what the check does with them. An owner is matched by the ID, never by the login, which a person can change and another can then claim; the login is there for people to read and for mentions. The default of `owners` is nobody, so a repository that has not named its owners cannot approve any act. `witnesses` are accounts that are **told** of every announced act, by a mention in the issue that the audit opens, and cannot approve anything ([announcements](announcements.md)): a person who should see what the owners do, which is worth having in the single-owner mode. They are matched by the ID like the owners. A key that is not in this table is not a setting. Each further setting is added in the change that gives it an effect, and with it a row here; until then it is a problem (S-05), so that a file written for a later kit shows its unknown lines under an earlier one instead of being believed.

`shared-changes` says what a change in the shared folder is to [the pull request check](checking-a-change.md#the-rules) and to [the audit](audit.md#what-it-judges). With `refuse`, the default, it is P-08: the kit does not read the shared folder, so it does not let a change in it pass. With `allow` the kit raises no P-08 for a path in the shared folder, and says nothing else about it: the changes in that folder are left to the repository's own check, which is what a repository whose shared records are checked by its own check wants. Nothing else changes with `allow`: the shared folder, which `shared-folder` names, is still not read, not sealed and not audited as records; `validate` treats it as before and still reports every other subfolder (V-06); and the items of `applies-to` do not look into it. The key is read from **the base of a change**, like every setting, so a pull request that adds `shared-changes: allow` and changes a file in the shared folder in the same pull request is still refused (P-08): the change of the settings is an act that the owners approve, as any change of the settings is, and `allow` cannot be slipped in by the change that it permits.

`approval-covers` says which commit an owner's approval is for ([the owners' approval](approvals.md)). With `head`, the default, an approval counts only when it was given to the head commit that is judged, so every push to the branch takes the approvals back, as it always did. With `change` an approval of an earlier commit of the same branch, the **reviewed commit**, also counts, and is `carried`, when the **change** (the files in which the head differs from the base) is the same in the reviewed commit as in the head: the page on approvals says exactly when, and which acts it is left out of (the amendment bar and the act `owners` still want an approval of the head commit). The 48 hours of an erratum follow the same change: they count from the earlier of the first run of the check on the head and on a commit of the pull request that has the change ([the 48 hours](errata-and-deviations.md#the-48-hours)); the seven days of the amendment bar do not. The point is a branch that merges the base branch again after the owners approved it: the owners' approval follows the change and does not have to be given again for a commit that has not changed what they read. The key is read from **the base of a change**, like every setting, so a pull request that adds `approval-covers: change` is judged with `head`, and the change of the line is an act of the settings that the owners approve as any other: it cannot be slipped in by the pull request that wants to use it. The audit reads it from the first parent of each commit it judges ([what the audit does with what it finds](audit-effects.md#a-03-an-act-that-was-not-approved)). The setting was decided on 2026-11-28 and is in the release v1.4.0; [record 0002](decisions/0002-an-approval-can-follow-the-change-when-a-repository-chooses-it.md), which is accepted, states the rule.

`revert` is the switch of the part that opens the revert pull requests ([specified](revert.md#the-part-that-opens-the-pull-request-slice-4) on 2026-12-20; its program and its workflow are in the release v1.6.0, the same release as the setting). With `report`, the default, nothing is opened and the revert plan is only written into the incident issue, as it is today. With `pull-request` the part opens a pull request for each commit that [the revert plan](revert.md#the-revert-plan) offers, at most three at a time, and never merges, approves or writes to the default branch. Like every setting the key is read from the commit that the reader is given, never from a pull request: the part reads the tip of the default branch. A kit that does not know the key reads it as S-05 (the line is ignored, and the check says so), so a repository sets `revert: pull-request` only after the update to the release that has the key is merged; an update never changes a template ([the updater](updater.md#what-is-managed-and-what-is-a-template)), and the change of the line is the act `settings`, which the owners approve like any other. The setting is in the release v1.6.0: the kit reads it and `config` prints it, and the revert writer (the program `revert.mjs` and the workflow `Records revert`, in the same release) acts on it. **To switch it on, in this order:** merge the update to v1.6.0 (or a later release); then open a pull request of its own that sets `revert: pull-request`; then set the secret `RECORD_KEEPER_TOKEN` if the repository has none, and read the two findings of the setup check ([what the trial taught about setting it up](revert.md#what-the-trial-taught-about-setting-it-up), [the setup check](revert.md#the-setup-check)).

A **template**, with every key commented out at its default, is what a repository copies:

```yaml
# folder: docs/decisions        # where the records live
# shared-folder: shared         # the subfolder of the records folder for records that bind several repositories
# extra-keys: []                # front matter keys beyond the standard ones, for example [repos]
# owners: []                    # the accounts that approve acts, as login/id, for example [alice/1001, bob/1002]
# approvals: 2                  # how many owners must approve an act; 1 is the single-owner mode
# witnesses: []                 # accounts that are told of every announced act but cannot approve, as login/id
# shared-changes: refuse        # refuse (P-08) or allow: with allow the kit leaves changes in the shared folder to the repository's own check
# approval-covers: head        # head or change: with change an owner's approval of an earlier commit still counts when the files of the change are the same there
# revert: report                # report or pull-request: with pull-request the revert writer opens a pull request for each violation that the revert plan says can be reverted; with report it does nothing
```

## The rules

A problem has a rule, a line of the file (none for S-01 and for the S-02 that is not UTF-8) and a detail. A detail longer than 40 characters (code points) is cut there. The column "Once per" says how often a rule may be reported for one commit.

| Rule | A problem is reported when | Once per | Detail |
| ---- | -------------------------- | -------- | ------ |
| S-01 | the settings path is not a regular file of the commit, or something other than a folder stands on its way | commit | the path that blocks |
| S-02 | the text is not text that the kit reads | file | the reason |
| S-03 | a line is not in the subset | line | the line |
| S-04 | a key is set by more than one line | line | the key |
| S-05 | a key is not a setting | line | the key |
| S-06 | a key has a value of the wrong kind | line | the key |
| S-07 | a value is not acceptable for its key | line | the value |

- **S-01.** The path is `.github/record-keeper/settings.yml`. Nothing at that path is not a problem: every setting has its default. But a symbolic link, a submodule or a directory at the path, or a symbolic link, a submodule or a file at `.github` or at `.github/record-keeper`, is: the kit follows nothing, and a link in front of the file must not look like no file. The detail is the first path, from the top, that blocks. The executable mode is allowed on the file; it changes nothing.
- **S-02.** The first of these that applies is reported, and nothing else is read: every setting has its default.
  1. *not UTF-8*: the bytes are not valid UTF-8. No line.
  2. *byte order mark*: U+FEFF stands anywhere.
  3. *control character*: a character from U+0000 to U+001F other than tab, line feed and carriage return, one from U+007F to U+009F, or U+FFFE or U+FFFF (YAML readers refuse them).
  4. *separator or direction control*: U+2028 or U+2029, or one of U+061C, U+200E, U+200F, U+202A to U+202E and U+2066 to U+2069. The characters U+0085, U+2028 and U+2029 are line ends to some YAML readers; the others change what a person sees.
  5. *bare carriage return*: a carriage return that no line feed follows.
  The line is the number of the line, counting line feeds from 1, on which the first such character stands.
- **S-03.** A line that is not blank, not a comment and not an entry of the subset. The detail is the line without its trailing spaces, cut after 40 characters (code points). A line that begins with a key and a colon but is not an entry (an unfinished quote, a list that does not close, text after a value) still counts as a line of that key, for S-04 and for the default below.
- **S-04.** A known key that more than one line sets, counting a line that is S-03 and has that key. Every other line of the key is reported with S-04, and the key takes its default: neither value is believed. A line that is S-03 keeps its S-03.
- **S-05.** A key that is not in the table, compared exactly (`Folder` and `shared_folder` are not settings). The line is ignored.
- **S-06.** The kind of the value is not the kind of the key: a list for `folder`, for `shared-changes`, for `approval-covers` or for `revert`, a single value or nothing for `extra-keys`, nothing for any key.
- **S-07.** A single value, or an item of a list, that the table does not accept: for `shared-changes` any value but `refuse` and `allow`, for `approval-covers` any value but `head` and `change`, and for `revert` any value but `report` and `pull-request`, also a number and an empty string. For a list the detail is the first item that is not. (`yes`, `no`, `true` and `on` are not in the subset at all, so for them the problem is S-03.)

A line has at most one problem. When a key has a problem its setting has its default, and the other settings are read as usual: a problem in one line does not silence the rest of the file.

## How a problem is reported

`record-keeper config --commit <revision> [--repo <path>]` reads the settings of the commit and prints them, so that a maintainer sees what the kit will use. **`--commit` is required:** a bare `config` prints the usage and exits 2, and the command reads a commit and not the working tree, so the settings file has to be committed first (`config --commit HEAD` reads the commit you stand on). It prints the nine settings on the standard output, one `key: value` line each, in the order of the table (`folder: docs/decisions`, `shared-folder: shared`, `extra-keys: [repos]`, `owners: [alice/1001, bob/1002]`, `approvals: 2`, `witnesses: [carol/1003]`, `shared-changes: refuse`, `approval-covers: head`, `revert: report`; `extra-keys: []`, `owners: []` and `witnesses: []` for none). Then it prints one line on the error output for each problem, `<path>:<line>: [S-05] <what is wrong> (<detail>)` (without `:<line>` when the problem has no line), and a line `<path>: N problems`; when there is no problem that last line goes to the standard output. The path is that of the settings file. It exits 0 when there is no problem, 1 when there is at least one, and 2 for wrong usage: also when the revision names no commit, the repository cannot be read or `git` cannot be run.

`record-keeper validate --commit <revision> --settings-from <revision>` checks the records folder of the first commit with the settings of the second, normally the base of a change. It takes the folder, the shared folder and the extra keys from the settings, reports the problems of the settings first and then those of the records, and counts them together. It is wrong usage to give it a folder, `--extra-key` or `--shared-folder` as well: there must be one source of the settings. `--settings-from` needs `--commit`.

## What changes for the repositories

A repository without a settings file reads as the defaults, which are what `validate` assumed before the file existed: its results are those of the earlier version. When this page was written (M2.2, 2026-11-06) none of the maintainers' repositories had a settings file, so each one read as the defaults. A repository that installs the kit has one, because the owners are written in it first ([first adoption](install.md#first-adoption)); by 2026-11-27 eight of the maintainers' repositories had installed the kit.

## What this does not do

- **It does not choose the commit.** The pull request check (M2.3) reads the settings of the base of a pull request; `config` and `--settings-from` read the commit they are given.
- **It does not read the pin.** The plan for M2 said the settings file and the pin. The pin, `.github/record-keeper.yml`, tells the updater which release a repository wants; the check runs from the kit installed on the base branch, so the running code already is the pinned version, and nothing in M2 reads the content of the pin. Its fields are the updater's to define (M3). Protecting it against a change needs only its path (M2.7).
- **It adds no setting without an effect.** `branches` and `compactor` come with the compactor (M8). `owners` and `approvals` came with the owners' approvals (M2.4), `witnesses` with the announcements (M2.9c). `revert` was read one change before the program that acts on it, and the setting, the program and the workflow came in one release, v1.6.0.
- **It does not say what the check does with a problem in the settings.** A problem is reported and the default stays, as the design says. What `Records integrity` does when the settings of the base have a problem, and how the pull request that fixes them can still pass, is for M2.3 and M2.7 to settle.
- **It does not check that an owner exists.** An ID that belongs to no account, or to a different person than the login says, is not found here; [the setup check](setup-check.md) compares the two with GitHub (`GET /user/{id}`, the logins without regard to case) on every run and says `owner-mismatch`.
- **It does not read the shared folder, with `shared-changes` or without it.** `allow` makes the kit silent about the changes in that folder; it adds no check of what they hold, no seal and no audit of it. A repository that sets it relies on its own check for those files, and the kit cannot tell whether there is one.
- **It does not say what an approval is worth.** `approval-covers` only names the choice; [the page on approvals](approvals.md) says what the check does with it, and what it leaves alone.
- **It does not change the list of conventional folders of T-03** ([reading a commit](reading-a-commit.md)), which stays fixed.

## Choices in this draft for you to decide

1. **A subset of YAML, read by the kit's own code.** The kit has no dependency, and a YAML library is the largest piece of code a settings file could reach; it also differs between versions of YAML. The cost is that a file in a style the subset does not read is red, with the line named. In particular a **block list** (`extra-keys:` followed by `- repos` lines) is refused: write `extra-keys: [repos]`. The alternative is to read block lists as well, which is a few more lines of code and a few more ways to misread.
2. **Plain scalars are limited to letters, digits and `. _ / -`, and may not be words YAML reads as other types.** Anything else is quoted. The point is that every YAML reader reads an accepted file the same way: a folder called `no` or `2024` would be a boolean or a number to some of them. The cost is that `folder: "2024-records"` needs its quotes.
3. **A problem is reported and the key takes its default.** This is what the design says ("an unreadable or unknown setting is reported and the default stays"). A key that is set twice takes its default as well, with both lines reported, because neither value is more believable than the other. A repository whose `folder` line is broken is checked at `docs/decisions` and is red; M2.3 decides what red means for the pull request check.
4. **Nine settings now, and an unknown key is a problem.** Each further setting arrives with the change that gives it an effect (`revert` arrives one change before it, and the two are in one release). So a settings file that names `branches` is red until the kit that has a compactor is installed, which is intended: a list that nothing reads must not look like protection. (`owners` and `approvals` were in this position until M2.4, `witnesses` until M2.9c, `shared-changes` until the kit that reads it, `approval-covers` until the kit that has it, the release v1.4.0, and `revert` until the kit that has it, the release v1.6.0.)
5. **The pin is not read in M2.** See "What this does not do". The alternative is to parse it now, with three fields I would have to guess the updater's final form for.
6. **A link in front of the file is a problem, not "no file".** A repository whose `.github` is a symbolic link would otherwise run on the defaults without a word.
7. **An owner is one word, `login/id`, and the subset gains the integer.** The design wrote `owners: [{login: alice, id: 1001}]`. A mapping inside a list is a second kind of nesting for the reader, and its `id: 1001` is a number anyway. A word keeps the reader as it is, reads the same to every YAML reader, and holds what a person needs: the login to read and to mention, the ID to match. The cost is a form that is the kit's own. The alternative is to read flow mappings too, which is more code and more ways to misread a line.
8. **`approvals: 2` needs a number, so the subset gains the integer** in the narrow form above (no leading zero, no sign, at most nine digits). A string `"2"` is refused for it, so that the value means the same to every reader. The cost is that `folder: 2024` changes from S-03 to S-07. The alternative is to write the number in quotes and have the kit read it, which would be the one place where the kit reads a string as a number.
9. **A bad owner list has no owners.** A problem in `owners` leaves the default, nobody, as every other setting does, and nobody can approve an act while the base is in that state. It fails closed, and so the repair of a broken `owners` line needs an administrator ([approvals](approvals.md) says so). The alternative is to keep the items that are fine, which is more helpful and breaks the rule that a key with a problem has its default.

## The fixtures

[test/fixtures/config](../test/fixtures/config/README.md) holds `cases.json`: each case is the text of a settings file, or a small tree, with the settings and the problems that the kit must report for it.
