# Fixtures of the revert writer

[docs/revert.md](../../../docs/revert.md), the part [that opens the pull request](../../../docs/revert.md#the-part-that-opens-the-pull-request-slice-4), says what `revert.mjs` decides for each commit that the plan offers, what it prints, and what it writes. `cases.json` has the cases of that part, each with the answer that the page gives. They are built by [reference/build_revert_write_cases.py](../../../reference/build_revert_write_cases.py): the expected answers of its cases are written by hand from the page (the sentence is in `note`), a second implementation of the page ([reference/revert_write_ref.py](../../../reference/revert_write_ref.py), which shares no code with the program) gives its answer to each case, and the builder stops when the two differ. The test [test/revert-write-fixtures.test.mjs](../../revert-write-fixtures.test.mjs) gives each case to the program.

Commit ids in the cases are made-up hexadecimal strings (the first one of the page, `ead0bc620bedd42227f31862f01260db7e2bad40`, is the one of its worked outputs). A case never needs a repository, a clock or a network: the pure functions of the program take the case as it is, and a run is replayed against a real history that the test makes (`git fast-import`), a local server that plays GitHub and a bare repository as the remote.

`cases.json` is an object with six lists.

## `names`

| Field | Meaning |
| ----- | ------- |
| `id`, `note` | A unique name, and the sentence of the page that the case shows. |
| `commit` | The full id of a commit. |
| `expect` | `branch`, `title` and `marker`: the name of the branch, the title of the pull request and the first line of its body. |

## `args`

| Field | Meaning |
| ----- | ------- |
| `id`, `note` | As above. |
| `argv` | The arguments after the name of the program. |
| `expect` | `["ok", { "command", "repo", "dryRun" }]`, or `["usage"]` for anything that is not `plan` or `open` with `--repo <owner/name>` and the one option `--dry-run`. |

## `reverts`: what counts as a revert pull request

| Field | Meaning |
| ----- | ------- |
| `id`, `note` | As above. |
| `repo`, `default_branch` | The repository of the run and its default branch. |
| `pr` | A pull request as one flat object: `number`, `state` (`open`, `closed` or `merged`), `user` (the number of the account), `head_repo` (or `null`), `head_ref`, `base_ref`, `body` (or `null`) and `head` (the id that the branch is at). |
| `expect` | The full id of the commit that the pull request is for, or `null` when it is not a revert pull request. |

## `differences`: the read-back of the commit that is about to be pushed (step 6.3)

| Field | Meaning |
| ----- | ------- |
| `id`, `note` | As above. |
| `read` | What the commit says: `parents`, `tree`, `author`, `committer` (name, address, seconds and zone), `message` (the subject) and `changed` (the paths in which it differs from the tip). |
| `expected` | What the plan judged: `tip`, `tree`, `date` (seconds and zone), `commit` (the commit that the plan is for) and `restore` (the restore set). |
| `expect` | The reasons that the page lists, in its words and its order, or none. |

## `bodies`: the body of a pull request, word for word

| Field | Meaning |
| ----- | ------- |
| `id`, `note` | As above. The groups: `b` the bodies of the page, `h` the hostile histories of [the fixtures of the plan](../revert/README.md), `l` the limits (exactly 60,000 characters and one over, twelve violations, several lines dropped). |
| `entry` | An entry of the plan that is offered, as `revert-plan` prints it. |
| `texts` | The words of each rule that the entry names. |
| `approvals` | `null` for a revert that carries no act, or `{ "login", "line" }`: the account of the token and the line that the check prints for the built commit. |
| `limit` | The most characters of the body, or `null` for 60,000. |
| `tags` | See below. |
| `expect` | The body, with no line feed at its end. |
| `expect_bullet` | With the tag `and-more`: the body of the other reading. |

## `runs`: a whole run

| Field | Meaning |
| ----- | ------- |
| `id`, `note` | As above. The groups: `s` the worked outputs of the page, `t` each row of the table of step 5 alone and in each combination that the page names, `u` more than 50 commits, `w` the writes (a 5xx, a 4xx, a connection that fails, a refused push, each reason of the read-back, a moved tip), `k` the token. |
| `world` | What the run reads and what happens during it: `setting`, `command`, `dry_run`, `repo`, `default_branch`, `tip`, `owners`, `entries` (the plan, newest first), `open_prs` (the open pull requests that the listing holds), `looked` (for each of the first 50 candidates: `branch`, the id that the exact branch is at or `null`, and `prs`, the pull requests of that branch in every state), `cap`, `token`, `texts`, `approvals` and `script`. |
| `world.script` | One item for each write that the run makes (the commits of rows 4 and 7, in plan order), with what happens before it: `tip` (the id that GitHub gives for the tip), `second` (the id that the branch is at when the program looks at it again), `readback` (the differences that the commit has: `0` parent, `1` tree, `2` identity or date, `3` message, `["paths", n]`), `push` (`{ "refused", "after" }`) and `create` (`answers`, the first and the second answer of GitHub, each `{ "status", "number" }`, `{ "status", "answer" }` or `{ "lost": true }`, and `found`, the number of the pull request that GitHub made all the same). |
| `replay` | Whether the test also runs the program on the case, against a real history (a case whose commits are strays, with the owners of the fake). |
| `tags` | See below. |
| `alt` | Only with the tag `row-4-at-the-limit`: `lines`, `exit`, `output` and `writes` of the other reading of the page, in which the limit keeps the pull request back. The program is one of the two, whole. |
| `expect` | `lines` (what the run prints; a line whose words the page does not give is `null`), `exit`, `output` (the word for `$GITHUB_OUTPUT` of `plan`, or `null`), `rows` (the row of the table of step 5 of each commit that was looked at, `<number of the commit>:<row>`), `row_commits` (the same with the full ids), `steps` (the writes, `push n`, `post n`, `wait`, `look n`), `writes` (the arguments and the environment of each push and the request of each pull request, in order) and `decided` (the counts, the pull requests named, and how many commits were not looked at). |

## Tags: where the page has two readings

A tag marks a place where the page says two things or says nothing, and so a case that does not decide it. The test leaves that place out and says what the program does there. The report of the slice lists each with the question that settles it.

| Tag | The place |
| --- | --------- |
| `and-more` | The line `and N more` of the violation lines: a line of its own, or with a bullet. The two bodies differ where a line is dropped at the limit, and `expect_bullet` is the other. |
| `plural-acts` | The words for several acts (`the acts`). |
| `limit-number` | The number in the line of the limit when more pull requests are open than the limit. |
| `row-4-at-the-limit` | A branch at the planned commit when the three places are used: the first row that applies (row 4, which counts against the cap) or the limit (row 6). |
| `refused-5xx-words` | What follows `the pull request was refused:` when the answer is a 5xx: the answer, or the request and the status before it. |
| `token` | A token with characters that a header must carry as they are. |
