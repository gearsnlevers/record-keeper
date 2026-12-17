"""Builds test/fixtures/rerun/cases.json. Every case states the answer it was written to show; the generator runs the Python reference
(rerun_ref.py) on it and stops if the two differ. Usage: build_rerun_cases.py <out.json>"""
import itertools, json, os, sys
sys.path.insert(0, os.path.dirname(__file__))
import rerun_ref as ref

ALICE, BOB, CAROL = {'login': 'alice', 'id': 1001}, {'login': 'bob', 'id': 1002}, {'login': 'carol', 'id': 1003}
HEAD, OTHER = 'a1b2c3d4e5' * 4, '0f' * 20
T = ['2026-12-03T21:00:%02dZ' % s for s in range(10)]
STATES = ['COMMENTED', 'PENDING', 'APPROVED', 'CHANGES_REQUESTED', 'DISMISSED']

decides, chooses = [], []
_next = [0]


def rv(user, state):
    _next[0] += 1
    return {'id': _next[0], 'user': user, 'state': state, 'commit': None, 'at': T[0]}


def D(id, note, owners, reviews, rerun, who=()):
    """who: (login, id, states) of the owners that must be found, in order."""
    expect = {'rerun': rerun, 'owners': [{'login': l, 'id': i, 'states': list(s)} for l, i, s in who]}
    decides.append({'id': id, 'note': note, 'owners': owners, 'reviews': reviews, 'expect': expect})


# ---------------------------------------------------------------- decide
D('d01-no-owners', 'nobody can review: nothing to re-run', [], [rv(1001, 'APPROVED')], False)
D('d02-no-reviews', 'owners but no review', [ALICE, BOB], [], False)
D('d03-approved', 'an owner approved', [ALICE, BOB], [rv(1001, 'APPROVED')], True, [('alice', 1001, ['APPROVED'])])
D('d04-changes', 'an owner asked for changes', [ALICE, BOB], [rv(1002, 'CHANGES_REQUESTED')], True, [('bob', 1002, ['CHANGES_REQUESTED'])])
D('d05-dismissed', 'a review of an owner was dismissed: what it says is no longer counted, so the check must read the reviews again', [ALICE], [rv(1001, 'DISMISSED')], True, [('alice', 1001, ['DISMISSED'])])
D('d06-comment-only', 'an owner only commented', [ALICE], [rv(1001, 'COMMENTED')], False)
D('d07-pending-only', 'an owner has a review that is not submitted', [ALICE], [rv(1001, 'PENDING')], False)
D('d08-not-an-owner', 'somebody who is not an owner approved', [ALICE, BOB], [rv(2002, 'APPROVED')], False)
D('d09-login-is-not-looked-at', 'a review by an account that has the login of an owner and another number is nobody', [ALICE], [{**rv(2002, 'APPROVED'), 'login': 'alice'}], False)
D('d10-renamed-owner', 'an owner whose login in the settings is not the login now still counts by the number', [{'login': 'alice-before-the-rename', 'id': 1001}], [rv(1001, 'APPROVED')], True, [('alice-before-the-rename', 1001, ['APPROVED'])])
D('d11-deleted-account', 'a review of no account is nobody', [ALICE], [rv(None, 'APPROVED')], False)
D('d12-text-for-number', 'a text that looks like the number is not the account', [ALICE], [rv('1001', 'APPROVED')], False)
D('d13-lowercase-state', 'a state in another case is not a state', [ALICE], [rv(1001, 'approved'), rv(1001, 'Dismissed')], False)
D('d14-two-owners-order', 'the owners come in the order of the settings, not of the reviews', [BOB, ALICE], [rv(1001, 'APPROVED'), rv(1002, 'APPROVED')], True, [('bob', 1002, ['APPROVED']), ('alice', 1001, ['APPROVED'])])
D('d15-states-sorted-once', 'the states of an owner are sorted and listed once', [ALICE], [rv(1001, 'DISMISSED'), rv(1001, 'APPROVED'), rv(1001, 'APPROVED'), rv(1001, 'CHANGES_REQUESTED'), rv(1001, 'COMMENTED')], True, [('alice', 1001, ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'])])
D('d16-comment-after-approval', 'a comment after an approval does not take the approval away', [ALICE], [rv(1001, 'APPROVED'), rv(1001, 'COMMENTED')], True, [('alice', 1001, ['APPROVED'])])
D('d17-one-of-three-owners', 'only one of three owners reviewed', [ALICE, BOB, CAROL], [rv(1003, 'APPROVED'), rv(9, 'APPROVED')], True, [('carol', 1003, ['APPROVED'])])
D('d18-same-id-twice-in-the-settings', 'the same account twice in the owners is found twice, as the settings give it', [ALICE, {'login': 'alice2', 'id': 1001}], [rv(1001, 'APPROVED')], True, [('alice', 1001, ['APPROVED']), ('alice2', 1001, ['APPROVED'])])
# every non-empty set of states of one owner
n = 0
for size in range(1, len(STATES) + 1):
    for combo in itertools.combinations(STATES, size):
        n += 1
        counting = sorted(s for s in combo if s in ref.COUNTING)
        D('d%02d-states-%s' % (18 + n, '-'.join(c.lower().replace('_', '') for c in combo)), 'one owner with reviews in the states ' + ', '.join(combo), [ALICE], [rv(1001, s) for s in combo],
          bool(counting), [('alice', 1001, counting)] if counting else [])


def R(id, created, event='pull_request_target', head=HEAD, pulls=(1,)):
    return {'id': id, 'event': event, 'head': head, 'created': created, 'pulls': list(pulls)}


def C(id, note, runs, expect, head=HEAD, number=1):
    chooses.append({'id': id, 'note': note, 'runs': runs, 'head': head, 'number': number, 'expect': expect})


# ---------------------------------------------------------------- choose
C('c01-no-runs', 'there is no run of the check for the commit', [], None)
C('c02-one-run', 'one run', [R(10, T[1])], 10)
C('c03-newest-by-time', 'of two runs the one that began later', [R(10, T[2]), R(11, T[1])], 10)
C('c04-newest-by-time-reversed', 'the same two runs in the other order', [R(11, T[1]), R(10, T[2])], 10)
C('c05-same-second-larger-id', 'two runs that began in the same second: the larger identifier', [R(10, T[1]), R(12, T[1]), R(11, T[1])], 12)
C('c06-time-before-id', 'the later time wins over the larger identifier', [R(99, T[1]), R(5, T[2])], 5)
C('c07-other-event', 'a run of another event is not the check of a pull request', [R(10, T[2], event='push'), R(11, T[1])], 11)
C('c08-only-other-events', 'no run of the event at all', [R(10, T[2], event='pull_request'), R(11, T[1], event='workflow_dispatch'), R(12, T[1], event='schedule')], None)
C('c09-other-commit', 'a run for another commit is not the one', [R(10, T[2], head=OTHER), R(11, T[1])], 11)
C('c10-only-other-commits', 'the head moved on: no run of this commit', [R(10, T[2], head=OTHER)], None)
C('c11-other-pull-request', 'a run that lists another pull request only is not this one', [R(10, T[2], pulls=(2,)), R(11, T[1], pulls=(1,))], 11)
C('c12-only-other-pull-request', 'every run belongs to another pull request', [R(10, T[2], pulls=(2,)), R(11, T[1], pulls=(3, 4))], None)
C('c13-no-pull-requests-listed', 'a run with no pull request listed is a run of a pull request from a fork: it is a candidate', [R(10, T[2], pulls=()), R(11, T[1])], 10)
C('c14-several-pull-requests', 'a run that lists several pull requests, this one among them', [R(10, T[1], pulls=(3, 1, 7))], 10)
C('c15-same-commit-two-pull-requests', 'two pull requests of one commit: each gets its own run', [R(10, T[1], pulls=(1,)), R(11, T[2], pulls=(2,))], 11, number=2)
C('c16-same-commit-two-pull-requests-first', 'the other of the two', [R(10, T[1], pulls=(1,)), R(11, T[2], pulls=(2,))], 10, number=1)
C('c17-already-run-again', 'a run that was run again keeps its identifier: it is still the one', [R(10, T[1]), R(9, T[0])], 10)
C('c18-order-does-not-matter', 'five runs in a scrambled order', [R(14, T[3]), R(11, T[5]), R(15, T[3]), R(13, T[4]), R(12, T[5])], 12)
# every order of four runs
runs4 = [R(20, T[1]), R(21, T[2]), R(22, T[2], event='push'), R(23, T[3], head=OTHER)]
for k, order in enumerate(itertools.permutations(runs4)):
    C('c%02d-order-%d' % (19 + k, k + 1), 'four runs, two of them not candidates, in one of 24 orders', list(order), 21)

# ---------------------------------------------------------------- the reference must give the answers that were written
for c in decides:
    got = ref.decide(c['owners'], c['reviews'])
    assert got == c['expect'], (c['id'], got, c['expect'])
for c in chooses:
    got = ref.choose_run(c['runs'], c['head'], c['number'])
    assert (got['id'] if got else None) == c['expect'], (c['id'], got, c['expect'])
ids = [c['id'] for c in decides + chooses]
assert len(ids) == len(set(ids))

with open(sys.argv[1], 'w') as out:
    json.dump({'decides': decides, 'chooses': chooses}, out, indent=1, ensure_ascii=False)
    out.write('\n')
print(len(decides), 'decides,', len(chooses), 'chooses')
