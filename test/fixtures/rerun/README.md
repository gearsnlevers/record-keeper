# Fixtures of the re-run

[docs/rerun.md](../../../docs/rerun.md) says when the kit asks for the check of a pull request to be run again after an owner has reviewed it, and which run it asks for. `cases.json` has the cases of the two decisions that need no request, no clock and no file. They are built by [reference/build_rerun_cases.py](../../../reference/build_rerun_cases.py), which runs a second implementation of the page ([reference/rerun_ref.py](../../../reference/rerun_ref.py)) on every case and stops when it does not give the answer that the case was written to show. An implementation is correct when it gives, for every case, exactly the answer listed.

## `decides`: whether an owner has reviewed

| Field | Meaning |
| ----- | ------- |
| `id`, `note` | A unique name, and what the case shows. |
| `owners` | The owners of the settings, in their order, as `{ "login", "id" }`. |
| `reviews` | The reviews of the pull request, as the reader of the reviews gives them: `{ "id", "user", "state", "commit", "at" }`, `user` being the number of the account or `null`. |
| `expect` | `{ "rerun", "owners" }`: whether the check is run again, and the owners that have a review that counts, in the order of the settings, each with `login`, `id` and its `states`, sorted and listed once. |

## `chooses`: which run is run again

| Field | Meaning |
| ----- | ------- |
| `id`, `note` | A unique name, and what the case shows. |
| `runs` | The runs of the check that GitHub lists for the commit, as `{ "id", "event", "head", "created", "pulls" }`; `pulls` lists the numbers of the pull requests of the run and is empty for a pull request from a fork. |
| `head`, `number` | The commit that the pull request has now, and its number. |
| `expect` | The `id` of the run, or `null` when there is none. |
