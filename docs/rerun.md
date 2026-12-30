# The re-run of the check

Status: written on 2026-12-16, and in the release v1.4.0, except for the reads that are asked again (the table of [when it cannot run](#when-it-cannot-run)), which are in the release v1.6.0. It is built on three measurements of GitHub, E7 of 2026-12-03 (throwaway files in a sandbox), E9 of 2026-12-17 (the installed files, in the kit itself) and E10 of 2026-12-18 (a dismissed approval, in the kit), which are on [the page of the pull request check](workflow.md#what-was-verified-on-github); what none of them measured is listed under "Not measured" below. This page says how an owner's review makes GitHub run the check `Records integrity` again by itself: the two workflows, the program `rerun.mjs` that asks for the new run, what each of them may do, and what is not known.

A review does not start the check. `Records integrity` runs on `pull_request_target`, which has no event for a review, so a check that failed because an approval was missing stays failed after the owner has approved, until somebody presses **Re-run** on it, pushes, or edits the pull request ([how an approval reaches the check](workflow.md#how-an-approval-reaches-the-check)). Three files change that: `.github/workflows/records-review-signal.yml`, `.github/workflows/records-rerun.yml` and the program `rerun.mjs`. With them installed, an owner's review starts the check again within about a minute. There is **no setting**: a repository that has installed them has it, and a repository that has not has the manual rule as before.

**Where the files stand.** This page writes the paths of the kit's own repository, which keeps its programs at its root. A repository that installs the kit keeps the program in `.github/record-keeper/`, and its workflow is the same file with the program run from there (`node .github/record-keeper/rerun.mjs`): see [the install set](install.md#the-workflows-of-a-repository). All three files are guarded as acts ([the files of the check](protected-files.md)). The tests of this page are run on both copies of each workflow.

## How it goes

1. **An owner submits or dismisses a review.** GitHub starts `Records review signal`, on the event `pull_request_review`. GitHub takes the file of this workflow from the **pull request's own branch**: that is its rule for this event. So the workflow decides nothing. It has one job with one step that prints a line, and it ends.
2. **When that run has completed, whatever its conclusion,** GitHub starts `Records re-run`, on the event `workflow_run`. GitHub takes the file of this workflow from the **default branch**. Nothing a pull request holds can change it.
3. **The re-run workflow runs the program of the default branch,** and gives it two things: the repository, and the head commit of the review (`github.event.workflow_run.head_sha`). The program does not take the commit on trust: it checks that it is 40 hexadecimal digits, and then reads everything else from the API.
4. **The program decides for each open pull request of that commit** whether an owner has a review that counts. If one has, it finds the newest run of `Records integrity` for the head commit of the pull request and asks GitHub to run it again. The new run is another attempt of the same run, so the check that a ruleset requires is replaced where it stands.

The new run is the ordinary check: it reads the reviews as they are then, with the code of the default branch. The re-run cannot make an approval: it only asks for a check that reads the live reviews to read them again.

## What the signal workflow is

`.github/workflows/records-review-signal.yml`, named `Records review signal`.

- **One trigger: `pull_request_review`, for `submitted` and `dismissed`.** An edited review changes no state that counts, and a comment on a line (`pull_request_review_comment`) is no review. The trigger has no `paths:` and no `branches:`.
- **One job, named `signal`,** with no `if:`, a timeout of two minutes and one step that prints a line. It has **no permission at all** (`permissions: {}` at the top and none in the job), no secret, no checkout, no action, and no expression: nothing of the event reaches it.
- **It decides nothing,** and says so in a comment at the top of the file. What it does is end: the end of its run is the event that starts the re-run workflow.
- **A pull request can switch it off, and no more.** Because GitHub takes this file from the pull request, a pull request that edits or deletes it changes what runs for that pull request. The only thing that can change is that no signal is given, and so no automatic re-run is made: the owners press **Re-run** as they do without the files. A signal workflow that a pull request changed to fail still starts the re-run workflow, which starts on `completed` whatever the conclusion; that was not measured. The change of a file of the kit is an act that needs the approval of the owners in any case ([the files of the check](protected-files.md)).

## What the re-run workflow is

`.github/workflows/records-rerun.yml`, named `Records re-run`.

- **One trigger: `workflow_run` of `Records review signal`, for `completed`.** No filter on the branch. The name that it waits for is the `name:` of the signal workflow, and the tests state that the two agree.
- **One job, named `rerun`,** with no `if:` and a timeout of ten minutes (the program waits at most two for a run of the check that is still going). **The permissions of the workflow are none; the job asks for `actions: write`, `contents: read` and `pull-requests: read`,** and nothing else. `actions: write` is the permission to ask for a re-run of a run of a workflow, and it is the only write permission of the file. It cannot push, comment, approve or merge; it also lets a job cancel or delete runs, which the program does not do.
- **One run for a commit at a time.** The concurrency group is `records-rerun-` and the commit, and a run in progress is never cancelled. Two reviews that follow each other give two runs of this workflow one after the other, and so two sound runs of the check: the second asks again after the first has been asked, and waits if the check is still going.
- **It never runs what the pull request holds.** The job checks out the **default branch** (`ref: ${{ github.event.repository.default_branch }}`), keeps no credentials of the checkout, sets up Node.js and runs the program of that checkout. It checks out and installs nothing of the pull request.
- **Nothing from the event goes into a shell, except the commit, and the commit only through the environment.** `HEAD_SHA` is the commit of the run that gave the signal; the repository is `GITHUB_REPOSITORY`; the token is `github.token`. The branch of the run, the title of the pull request, its labels and everything else that its author controls are not used, and the program reads what it needs from the API.
- **Every action is pinned to a commit,** the same two as the check uses, at the same commits: `actions/checkout` and `actions/setup-node`.

## What the program does

`node rerun.mjs --repo <owner/name> --head-sha <40 hexadecimal digits>`, in a checkout of the default branch, with the token in `GITHUB_TOKEN` and, when it is not GitHub.com, the address of the API in `GITHUB_API_URL`. It writes one thing, the request for the re-run, and it prints every step with the time (UTC). In this order:

1. **Check the call.** `--repo` is `owner/name` and `--head-sha` is 40 hexadecimal digits in lower case; anything else is refused before a request is made. The address of the API must be https (or http for `localhost` or `127.0.0.1`), without credentials, query or fragment.
2. **Read the owners** from `.github/record-keeper/settings.yml` of the checkout, with the reader that `record-keeper.mjs` has: the program imports it and has no copy. A checkout without the file has no owners and so nothing is re-run. A settings file with a problem is not read: the program says which problem is the first, and stops.
3. **Find the open pull requests of the commit** (`GET /repos/{repo}/commits/{sha}/pulls`, every page, at most 20). None: it prints `no open pull request for <sha>` and ends with the status 0. A pull request from a fork may be found by this call although the event lists none, and it may not be found; both are printed and neither is guessed.
4. **For each pull request, in ascending order:**
   1. read it (`GET /repos/{repo}/pulls/{number}`): if it is no longer open it says so and goes on, and it prints its head commit, which is the one the check judges, and says when it is not the commit of the review;
   2. read its reviews (`GET /repos/{repo}/pulls/{number}/reviews`, every page, at most 20);
   3. **decide:** the check is run again only when an **owner** has a review that counts, in the state `APPROVED`, `CHANGES_REQUESTED` or `DISMISSED`. The owners are matched by the **number of the account**, as the check matches them, never by the login. A comment, a review that is not submitted, and a review by anybody who is not an owner do not count. A review that was dismissed does: what it said no longer counts, so the check must read again. Otherwise it prints `no review by an owner: nothing to re-run` and goes to the next pull request;
   4. **find the run:** the newest run of `records-integrity.yml` with the event `pull_request_target` for the head commit of the pull request (`GET /repos/{repo}/actions/workflows/records-integrity.yml/runs`, every page, at most 20), that lists this pull request or none (GitHub lists none for a pull request from a fork). Of two runs the one that began later is the newer, and the larger identifier when they began in the same second. None: it says so and goes on;
   5. **wait for it to complete** if it has not: it reads the run again every 10 seconds, for at most 120 seconds. A review that arrives while the check runs may have been read by that run or not, so the run that follows is the sound one. If the run does not complete in time the program says so and the pull request counts as failed;
   6. **ask for the re-run:** `POST /repos/{repo}/actions/runs/{id}/rerun`, which re-runs the whole run, one that succeeded too, and prints `re-run of run <id> for pull request <number> requested`.

The program prints the reason for every pull request that it does not re-run, and a pull request that fails does not stop the others. The status is **0** when it asked for the re-runs it had to ask for or had nothing to do, and **2** when a read or a request failed or the call is wrong.

### What it prints

```text
2026-12-03T21:01:19Z re-run of the check for commit 3f2a… in OWNER/REPO
2026-12-03T21:01:19Z owners of the default branch: alice (1001), bob (1002)
2026-12-03T21:01:20Z open pull requests for 3f2a…: 7
2026-12-03T21:01:21Z pull request 7: head 3f2a…
2026-12-03T21:01:22Z pull request 7: 2 reviews read
2026-12-03T21:01:22Z pull request 7: review by an owner: alice (1001) APPROVED
2026-12-03T21:01:23Z pull request 7: 1 run of records-integrity.yml for 3f2a…: 4821 (completed, success)
2026-12-03T21:01:23Z pull request 7: newest run: 4821, completed, success, attempt 1
2026-12-03T21:01:24Z re-run of run 4821 for pull request 7 requested
```

Each line is written as it happens, so a wait is shown while it takes place. What came from outside (a login, an address) is printed through the kit's `printable`, so no control character and none of the other code points that hide a line or a name ([the list](revert.md#the-characters-that-printable-writes)) reaches the log. **The token is never printed,** nor sent anywhere but the API address, and the program makes no request that is not one of the six that the steps name.

## When it cannot run

The program prints `Re-run of the check could not be made:` and the reasons, separated by `;`, and ends with the status 2. The job fails. **A failed job blocks nothing:** neither workflow is a required check, and the check stays as it was, so the owners press **Re-run**.

| Reason | What it means |
| ------ | ------------- |
| `no token` | `GITHUB_TOKEN` is not set. |
| `repository: must be owner/name`, `head sha: must be 40 hexadecimal digits, in lower case`, `API address: …` | The call is wrong. |
| `.github/record-keeper/settings.yml cannot be read (…)`, `… is not a regular file`, `… has a problem (the first is S-…): …` | The owners cannot be read. The program does not guess them. |
| `GET … answered 401`, `403`, `404`, `422`, `5xx` | GitHub refused the read, or failed. The status is printed as it is, the one of the last attempt. A `GET` that GitHub answers with 5xx, or whose connection was reset or dropped (a reset, or `ETIMEDOUT` on the first write), is asked again after one second and, if that fails too, after two more seconds: three attempts in all. A `GET` that GitHub answers with 403 or 429 and asks to wait for, with a `retry-after` of a number of seconds above 0 and up to 60, is waited for as long as it asks and asked again, as one of the same three, unless `x-ratelimit-remaining` is 0: the primary limit is used up and the call ends at once. Any other status is not asked again. |
| `POST … answered 403` | The token may not ask for a re-run: see [what a repository must set](#what-a-repository-must-set). Any other answer than 201 is printed as it is. The request for the re-run is made once, whatever the answer (also 5xx, or 429 with a `retry-after`) and whatever the error (a reset or an `ETIMEDOUT` too), because it may have been received and a second one could start a second run: the next review, or a press of **Re-run**, is the retry. |
| `GET … failed: …` | The request could not be made or timed out (30 seconds). A redirect is never followed, so the token cannot be sent to another place. A connection that was reset or dropped is asked again like a 5xx, within the same three attempts: a reset, or `ETIMEDOUT`, the code of an error of a socket (printed as `write ETIMEDOUT`), whichever call of the system it comes from. The 30 seconds that one request may take are not that: that abort has no cause and so no such code, and it is not asked again, nor is a refused connection. |
| `the answer to … is not what the re-run needs` | The answer is not JSON or has not the fields that the program reads. |
| `the link to the next page is not the API`, `more than 20 pages of …` | A listing sends the program elsewhere, loops, or is longer than the bound. |
| `run … did not complete within 120 seconds (…)` | The check is still going; the program does not ask for a re-run of a run that is going. |

## What a repository must set

Nothing beyond installing the files ([the install set](install.md#the-workflows-of-a-repository)): the workflows are on, and the settings file that the check needs ([settings](settings.md)) names the owners.

- **`actions: write` for one job.** The file asks for it in the job `rerun`. A repository, or an organization for its repositories, that restricts the permissions of the token of workflows by policy must let this workflow hold it, or the request for the re-run is answered 403 and the job fails with that reason (nothing else changes; the owners press **Re-run**). Not verified: a repository that has the restricted policy of an organization.
- **In a public repository, an Actions policy that allows the events** `pull_request_review` and `workflow_run` for these two workflows, if the policy lists events for them ([the pitfall of the default policy](actions-policy.md#the-pitfall) has the table of the events of every workflow of the kit). The template of that page lists all the events.
- **Reviews that count are the reviews of owners.** The check reads owners, so an approval of someone else is not an approval, and a review by someone else does not start a re-run.

## What was verified on GitHub

One measurement, E7 of 2026-12-03, in a sandbox repository, with a temporary Actions policy and the two workflows as throwaway files on the default branch ([the numbers are on the page of the pull request check](workflow.md#what-was-verified-on-github)): a review of a throwaway pull request, by the account that opened it, was re-run 39 seconds later with the token of the workflow, and a pull request that deleted the signal workflow got no re-run. The files of this page are not those files: they were written afterwards, from that measurement, and the program `rerun.mjs` was not part of it. **E9, on 2026-12-17, ran the installed files in the kit:** a `COMMENT` review of the author was read and nothing was re-run (the signal started 7 seconds after the review, the re-run workflow 36 seconds after it); two reviews within a second gave two runs of the re-run workflow, one after the other; and an `APPROVE` review by the other owner, `volker-bornagainpatriots`, made `rerun.mjs` ask for the re-run and the run of the check became attempt 2, 50 seconds after the review and with success. The token of the job had `actions: write` although the default permission of the repository is `read`. The job of the signal workflow shows up as a check named `signal` on the pull request, once for each review, and is not required. **E10, on 2026-12-18, dismissed that approval:** the signal started 4 seconds after the dismissal, the re-run workflow 15 seconds after it, and `rerun.mjs` read the review as `DISMISSED` and asked for the re-run 31 seconds after the dismissal; the run, which had failed (`[P-09]`: the branch of the throwaway pull request was behind), became attempt 2. A check that turns from green to red was not seen, because the kit needs one approval and the author's counts. The numbers are on [the page of the pull request check](workflow.md#what-was-verified-on-github).

**Not measured:** a pull request from a fork (`workflow_run.pull_requests` is expected to be empty, and the lookup of the pull request by its head commit was not tried for forks); whether the run of the signal workflow is held for approval when the pull request comes from an outside contributor; a signal workflow that a pull request changed to fail (the re-run workflow starts on `completed` whatever the conclusion); a review by somebody who is not an owner; an organization that restricts the permissions of the workflow token (the default of the kit's own repository is `read`, which is not the same); and a dismissal that turns an approval that was needed into a red check (E10 had none that was needed).

## What it does not do

- **It does not re-run for a review by anybody but an owner,** and not for a comment. The manual rule stays for them: press **Re-run**, push, or edit the pull request.
- **It does not re-run for a pull request from a fork with any promise:** that is not measured. A `dismissed` review started the re-run in E10. If the signal does not reach the re-run workflow, the manual rule is the way.
- **It does not give a check that has never run a first run.** A pull request with no run of the check for its head has nothing to run again: the program says so.
- **It does not wait for the new run,** and it does not read its result. The check reports on its own.
- **It does not change a setting, a ruleset or a policy,** and it writes nothing but the request for the re-run.

## Choices in this draft for you to decide

1. **Reviews by owners only.** A review of someone who is not an owner starts no re-run, because it cannot change what the check says. The cost is one read of the reviews for every signal, and a signal for a review of anybody.
2. **No setting.** Installed means on. A repository that does not want it deletes the two workflow files, which is a change that the next update of the kit undoes.
3. **The signal decides nothing, and the program decides everything.** The signal workflow comes from the pull request, so any condition in it could be changed by the pull request. All conditions are in the program of the default branch.
4. **The commit comes from the event, the rest from the API.** The commit is the one thing that the event of the signal gives without being asked, and it is validated by the program. The branch of the run, the pull requests of the payload, the title and the author are not read: the payload lists no pull request for a fork, and everything in it that a pull request controls is data of the pull request.
5. **The whole run is run again.** `POST …/rerun` re-runs the run and not only the failed jobs, because the check is one job and a run that succeeded must be asked for too. The measured request was accepted for a run that had succeeded.
6. **A run that is going is waited for, 120 seconds at most.** A review that arrives while the check runs may or may not have been read. The wait is long enough for the check, which took 16 seconds in E7, and short enough that the job does not hold a runner. When the wait ends the pull request counts as failed, and the owners press **Re-run**.
7. **A failure of one pull request does not stop the others,** and the status is 2 if any failed.
8. **The program is a managed file,** guarded as code and installed with the others. A change to it is an act that needs the approval of the owners. Whether an update that brings new check code should also meet the bar of an amendment is not decided by this page ([amendments](amendments.md)).

## The tests

[test/rerun.test.mjs](../test/rerun.test.mjs) is the core (which reviews count, which run is chosen). [test/rerun-run.test.mjs](../test/rerun-run.test.mjs) runs the program against a local server that plays GitHub: every refusal and failure of the table above, the redirect, the bounds, the wait, the order of the requests and that the token is never in the output; the reads that are asked again (after a 5xx, a reset or a dropped connection (`ETIMEDOUT`), or a wait that GitHub asks for) and the request for the re-run that is made once are shown with a `fetch` that answers as the test says and a wait that is written down. [test/rerun-fixtures.test.mjs](../test/rerun-fixtures.test.mjs) runs the cases of [test/fixtures/rerun](../test/fixtures/rerun/README.md), written with a second implementation ([the reference](../reference/README.md)). [test/rerun-workflow.test.mjs](../test/rerun-workflow.test.mjs) reads both workflow files, the kit's and the one that a repository installs, and states as tests what is written above: the triggers, the permissions, that no value of the event but the commit is used, the pinned actions and the checkout of the default branch only, and it shows that each rule says something by damaging the files one rule at a time.
