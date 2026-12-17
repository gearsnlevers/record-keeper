"""A second implementation of the core of docs/rerun.md, written from the page and sharing no code with rerun.mjs: whether an owner has reviewed (`decide`)
and which run of the check is run again (`choose_run`). Usage as a library; build_rerun_cases.py runs it on every case."""

COUNTING = ('APPROVED', 'CHANGES_REQUESTED', 'DISMISSED')
EVENT = 'pull_request_target'


def decide(owners, reviews):
    """owners: [{login, id}] in the order of the settings; reviews: [{id, user, state, ...}] with user the number of the account or None.
    Returns {'rerun': bool, 'owners': [{login, id, states}]}: the owners that have a review that counts, states sorted and without repeats."""
    found = []
    for owner in owners:
        states = set()
        for review in reviews:
            account = review['user']
            if isinstance(account, int) and not isinstance(account, bool) and account == owner['id'] and review['state'] in COUNTING:
                states.add(review['state'])
        if states:
            found.append({'login': owner['login'], 'id': owner['id'], 'states': sorted(states)})
    return {'rerun': len(found) > 0, 'owners': found}


def choose_run(runs, head, number):
    """runs: [{id, event, head, created, pulls}]. The newest run of the event for the head that belongs to the pull request or to none; None when there is none.
    Of two runs the later `created` is newer, and of two that began in the same second the larger id."""
    best = None
    for run in runs:
        if run['event'] != EVENT or run['head'] != head:
            continue
        if run['pulls'] and number not in run['pulls']:
            continue
        key = (run['created'], run['id'])
        if best is None or key > best[0]:
            best = (key, run)
    return None if best is None else best[1]
