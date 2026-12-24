# The default Actions policy for `pull_request_target`

Status: written on 2026-12-03, for a change that is in the release v1.4.0 (the finding `pull-request-target-blocked` of [the setup check](setup-check.md) is part of it); its table of the workflows of the kit has the seven of the release v1.6.0. What GitHub does was measured on 2026-12-02 and 2026-12-03 in public repositories that install the kit, and was checked against GitHub's documentation and against the description of its REST API (read on 2026-12-03). Each statement says which of the three it rests on, and [what is verified](#what-is-verified-and-what-is-not) lists what was not confirmed. This page is not part of the protocol. It is read with [the pull request check](workflow.md), whose workflow is the one that this is about, and with [the setup check](setup-check.md), which can tell a repository.

**In short.** Since 2026-12-02 GitHub blocks the event `pull_request_target` in a **public** repository that has no active Actions policy. The check `Records integrity` runs on that event: it must, because GitHub then takes the workflow from the default branch, and a pull request cannot change the check it is judged by ([the workflow](workflow.md#what-the-workflow-is)). So in a public repository without such a policy the check does not start, and a ruleset that requires it holds every pull request for ever. **A repository administrator mends it once, with an Actions policy that allows the event** ([the fix](#the-fix)).

## What GitHub does

- **The default policy.** GitHub's page says: "For public repositories that do not already have an applicable Actions event policy, GitHub adds a default policy that blocks workflows triggered by `pull_request_target`." It "does not apply to private or internal repositories" and does not replace an applicable event policy that the repository has. (Documentation: [Securely using pull_request_target](https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target#default-policy-for-pull_request_target).)
- **Since when.** The same page says that GitHub will enforce the default policy on 2026-12-02. Public repositories that install the kit were seen to be blocked on 2026-12-02 and 2026-12-03 (measured). On 2026-12-03 the page still said that the default policy "currently runs in evaluate mode", and limited the date to repositories "that were using the default `pull_request_target` policy before general availability": what it means for a repository that is not one of them is not stated.
- **What a blocked run looks like.** The run is not started. It ends with the conclusion `startup_failure`, with no job, no log and no check run (measured). The only message is an annotation on the page of the run: "GitHub restricts `pull_request_target` on public repositories by default. To allow the event trigger, configure an Actions policy. Learn more: https://gh.io/securely-using-pull_request_target#default-policy-for-pull_request_target". The REST API and `gh run view` say only "This run likely failed because of a workflow file issue" (measured). **A run that ended in `startup_failure` cannot be re-run**; a new event (editing the title of the pull request starts one, `edited` is among the events of the workflow) starts a new run (measured). GitHub's pages name neither the conclusion nor the annotation.
- **What "applicable" means is not said, and one repository suggests that a policy needs no name for a workflow.** GitHub's page says the default policy is added to repositories that do not already have an "applicable" Actions event policy, and does not define the word. In one public repository that installs the kit, a policy that named only two workflows was made on 2026-12-03 at 13:54Z; from 14:01Z to 14:34Z several runs of three **other** workflows that start on `pull_request_target`, which the policy does not name, started and ended in `success` or `skipped`, and every such run before the policy had ended in `startup_failure` (measured). **Inferred from that one repository, and not confirmed:** while a repository has an active event policy, the default block does not apply to its other workflows either, and `workflow_path` does not keep the block for the workflows that it does not name. The other repositories that install the kit had no run on the event after their policies, so they say nothing. Whether a policy in `evaluate` mode, or one with no event rule, counts as applicable is not known.
- **What is not blocked.** Workflows on other events (`schedule`, `pull_request`, `issues`, `workflow_dispatch`) keep running (measured), and so do private and internal repositories (GitHub's page).

## How to recognise it

- On a pull request, the required check `Records integrity` stays **Expected** ("Waiting for status to be reported"), the pull request is **blocked**, and every other check is green.
- In the Actions tab, the run of `Records integrity` for that pull request has no jobs, ended in `startup_failure`, and has the annotation above on its page. The message of the API, "This run likely failed because of a workflow file issue", is misleading: the workflow file is the same as on the runs that passed.
- It was seen in every public repository that installs the kit and had no policy, from 2026-12-02, and it does not depend on the pull request.
- [The setup check](setup-check.md) says `pull-request-target-blocked` when it can read the policies and the repository has no active one. It is a warning, and with the token of a workflow it may say only in its summary that it could not look ([what it looks at](#what-the-setup-check-says)).

## Who can mend it

A **repository administrator**. The policies in repositories that install the kit were made by people who administer them, in the settings of the repository or through the API with a token of such a person (measured). GitHub's pages name no role and no permission for the endpoints: they say only that organization owners and repository administrators can add restrictions (not confirmed beyond that). An organization or an enterprise can have policies of its own that apply to the repository too ([reading them](#reading-and-deleting-a-policy)).

## The fix

**In the settings:** Settings, then Actions, then Policies (GitHub's page for [governing the execution of workflows](https://docs.github.com/en/actions/how-tos/administer/control-workflow-execution) says: "In a repository or organization: 1. Click the Settings tab. 2. In the left sidebar, under Actions, click Policies."). Make a policy that is **active**, names the workflows that start on `pull_request_target`, and allows the events of the list below.

**Through the API**, as a repository administrator (the version of the API is part of the request, and a token of the workflow `GITHUB_TOKEN` is not the token of an administrator):

```sh
gh api --method POST /repos/OWNER/REPO/actions/policies \
  -H 'X-GitHub-Api-Version: 2026-03-10' -H 'Accept: application/vnd.github+json' --input policy.json
```

with `policy.json`:

```json
{
  "name": "Allow pull_request_target for the Records workflow",
  "enforcement": "active",
  "conditions": { "workflow_path": { "include": [".github/workflows/records-integrity.yml"], "exclude": [] } },
  "rules": [{ "type": "restrict_action_events", "parameters": { "allowed_events": [
    "branch_protection_rule", "check_run", "check_suite", "create", "delete", "deployment", "deployment_status", "discussion", "discussion_comment",
    "fork", "gollum", "image_version", "issue_comment", "issues", "label", "merge_group", "milestone", "page_build", "project", "project_card",
    "project_column", "public", "pull_request", "pull_request_review", "pull_request_review_comment", "pull_request_target", "push",
    "registry_package", "release", "repository_dispatch", "schedule", "status", "watch", "workflow_call", "workflow_dispatch", "workflow_run"
  ] } }]
}
```

- **`workflow_path.include` lists the workflows of the repository that start on `pull_request_target`.** For the kit that is `.github/workflows/records-integrity.yml`. **Add every workflow of your own that starts on the event.** That is correct under either reading of [what "applicable" means](#what-github-does): if a policy that names some workflows leaves the others as they were, the list costs nothing, and if it keeps the default block for the workflows it does not name, the list is what lets them start. Both `include` and `exclude` are given, and at least one pattern in one of them is required (GitHub checks that when the policy is made). `["~ALL"]` alone in `include` names every workflow, which also allows the event for workflows that nobody looked at: do not use it for this.
- **The list of events is complete on purpose** (the 36 events that GitHub accepts in a policy, [checked](#what-is-verified-and-what-is-not)): see [the pitfall](#the-pitfall). With every event allowed, the policy adds the permission that was missing and takes nothing away.
- After it is made, **a new event starts a new run**: edit the title of a blocked pull request, or push to it. The run that ended in `startup_failure` stays as it is. Measured: after such a policy was made in three public repositories, an `edited` event on a pull request gave `success`.
- Check it: `gh api /repos/OWNER/REPO/actions/policies/POLICY_ID -H 'X-GitHub-Api-Version: 2026-03-10'` shows `conditions` and `rules`.

### Reading and deleting a policy

```sh
gh api '/repos/OWNER/REPO/actions/policies?has_parents=true' -H 'X-GitHub-Api-Version: 2026-03-10'      # the policies that apply, also those of the organization
gh api /repos/OWNER/REPO/actions/policies/POLICY_ID -H 'X-GitHub-Api-Version: 2026-03-10'                # one policy, with its conditions and its rules
gh api --method DELETE /repos/OWNER/REPO/actions/policies/POLICY_ID -H 'X-GitHub-Api-Version: 2026-03-10'  # delete it (204); the same page of the settings does it too
```

`has_parents` is a boolean that defaults to true and "includes policies configured at higher levels that apply to this repository" (the description of the API). **The list gives the number, the name and the enforcement of each policy, and no conditions and no rules** (measured on one policy; the example in GitHub's description shows none either), so a policy is read by itself to know which workflows and events it covers. The number is also in the address of the policy in the settings (`.../settings/actions/rules/POLICY_ID`). Deleting a policy takes the permission away again; that the default policy then applies as before was not tried.

## The pitfall

**A policy that lists events blocks every event that it does not list, for the workflows that it names** (measured by the people who made policies; GitHub's pages call an event rule a list of the events that are permitted and say no more). A policy that lists only `pull_request_target` for the integrity workflow is harmless for that workflow, which starts on nothing else. A policy made for a workflow that also starts on `schedule` or `workflow_dispatch`, and does not list them, stops those runs, and the only message is the annotation above. So the list must be complete for **every event that the workflows it names use**. The workflows of the kit use these:

| Workflow | Events |
| -------- | ------ |
| `records-integrity.yml` | `pull_request_target` |
| `records-audit.yml` | `schedule`, `push`, `workflow_dispatch` |
| `records-setup-check.yml` | `schedule`, `workflow_dispatch`, `pull_request` |
| `records-updater.yml` | `schedule`, `workflow_dispatch` |
| `records-review-signal.yml` | `pull_request_review` |
| `records-rerun.yml` | `workflow_run` |
| `records-revert.yml` | `schedule`, `workflow_dispatch` |

The template above lists all 36 so that nobody has to keep this table in step with the workflows.

## Why a required check that cannot start blocks every merge

The ruleset that the kit asks for requires the check `Records integrity` ([what a repository must set](workflow.md#what-a-repository-must-set)). A check is reported by the job of a workflow, and a run that ends in `startup_failure` has no job and no check run, so nothing reports it. A required check that is never reported stays Expected, and GitHub does not merge a pull request while a required check is Expected: **every pull request is blocked, whatever the others say**, and a person cannot tell from the pull request why. That is the safe way for the check to fail, and it is the reason for the finding: nothing is merged unseen, but nothing is merged at all until an administrator makes the policy. A merge that an administrator forces by bypassing the ruleset skips the check, and the audit finds it afterwards ([the audit](audit.md)). The repair is the policy, not the bypass.

## What the setup check says

The finding `pull-request-target-blocked` ([the setup check](setup-check.md#the-findings)) is made when all of this holds: the repository is **public**; a workflow of the kit in the working tree **starts on `pull_request_target`** (the check reads the `on:` of the seven workflows of the kit exactly, not their text: [how](setup-check.md#the-triggers-of-a-workflow)); and the list of the Actions policies of the repository was read and holds **no active policy** (and none in `evaluate` mode, which may count). It is a **warning**, one for the repository, with the paths of the workflows.

**What it does not say.** A repository that has an active policy is never told, even if no policy names the workflow or none lists the event: the check does not read the policies one by one, because GitHub does not define which policy is applicable and one repository ran workflows that its policy did not name ([above](#what-github-does)). "Policies exist and none names the workflow" is not a warning. `actions-policy` in "checked, and fine" says only that the list holds an active policy, not that the policy lists the event for the workflow ([the pitfall](#the-pitfall)).

**What it cannot look at is not a finding.** If GitHub refuses to show the policies to the token (a 401, 403, 404 or 422), if the only policies are in `evaluate` mode, or if the triggers of a workflow cannot be read exactly, the check says so in the job summary and in `--json` as `not looked at`, makes no annotation, and does not count it as fine. A scheduled run is therefore silent. **Whether the token of a workflow may read the Actions policies of its repository was not tried**; GitHub's pages name no permission for them, and the workflow of the kit has `contents: read` only. Run by hand with the token of a person who administers the repository, it reads them:

```sh
GITHUB_TOKEN=<a token of a repository administrator> node .github/record-keeper/setup-check.mjs --repo OWNER/REPO
```

**A second signal, which the check does not use.** The runs of the workflow that ended with the conclusion `startup_failure` (`GET /repos/OWNER/REPO/actions/workflows/records-integrity.yml/runs`) say what happened, whatever the cause, and not what the policies are. Reading them needs the permission `actions: read` for the token of a workflow, which the workflow of the kit does not have, and a change of the permissions of a managed workflow is a decision of its own. An unauthenticated request for the runs of a public repository was answered 200 on 2026-12-03 (a check by hand; the token of a workflow was not tried).

## What is verified and what is not

| What | Where it comes from | Status |
| ---- | ------------------- | ------ |
| The default policy blocks `pull_request_target` in a public repository that has no applicable event policy | GitHub's page about the event | confirmed by the page |
| It does not apply to private and internal repositories, and does not replace an applicable policy | the same page | confirmed by the page; not tried |
| It is enforced from 2026-12-02 | the page says it will be, and says "currently evaluate" on 2026-12-03; public repositories were blocked on 2026-12-02 and 2026-12-03 (measured) | the date is confirmed by the page; the words "currently evaluate" do not match what was measured; the limit "that were using the default policy before general availability" is not explained |
| A blocked run ends in `startup_failure` with no job and no log, shows the annotation, says "workflow file issue" in the API, cannot be re-run | measured | not on GitHub's pages |
| A policy is made with `POST /repos/{owner}/{repo}/actions/policies`, with the header `X-GitHub-Api-Version: 2026-03-10` | the REST page and the description of the API for that version | confirmed |
| The body: `name`, `enforcement` (`active`, `disabled`, `evaluate`; `evaluate` only with GitHub Enterprise), `conditions`, `rules` | the description of the API | confirmed |
| `conditions.workflow_path` has `include` and `exclude`, and a new or changed condition needs at least one included or excluded pattern | the description: "validated server-side rather than by this schema" | confirmed |
| `~ALL` alone in `include` includes all workflows; it is not allowed in `exclude` | the description | confirmed |
| A repository policy may contain only `workflow_path` in its conditions | the description: "may be empty ... or contain only `workflow_path`" | confirmed |
| The organization endpoints also take `repository_name`, `repository_id` and `repository_property`, and need the scope `admin:org` | the description names the three conditions | the scope is **not confirmed**: neither GitHub's page nor the description names a scope or a permission for any of the endpoints |
| The 36 events | the list of `restrict_action_events` in the description of the API for 2026-03-10, the REST page, and the one policy that was read on GitHub | confirmed: the same 36 names |
| `GET .../actions/policies?has_parents=true` lists the policies that apply, also from above | the description (`has_parents`, default true) | confirmed; read with the token of an administrator, never with the token of a workflow |
| The list has no conditions and no rules; one policy by itself has both | one policy of a public repository, read on 2026-12-03 | measured once |
| An event that a policy does not list is blocked for the workflows it names | people who made policies | **not confirmed**: GitHub's pages do not say it |
| A policy that names some workflows ends the default block for the others too | runs of three other workflows in one public repository, 2026-12-03 | an **inference from one repository**; GitHub's page says "applicable" and does not define it; not confirmed |
| Settings, Actions, Policies | GitHub's page | confirmed |
| `DELETE .../actions/policies/{id}` answers 204 | the description | not tried |
| What the token of a workflow may read of the policies; how several policies combine; whether a policy in `evaluate` mode or with no event rule counts as applicable; whether an organization policy appears in the list of a repository | | **not known**, and the setup check does not guess: it says nothing ([what it looks at](#what-the-setup-check-says)) |
