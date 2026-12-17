// The core of the re-run (docs/rerun.md): which pull requests get a re-run, and which run is run again. No request, no clock, no file.
import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { COUNTING_STATES, WORKFLOW_EVENT, WORKFLOW_FILE, chooseRun, decide } from '../rerun.mjs';

const ALICE = { login: 'alice', id: 1001 };
const BOB = { login: 'bob', id: 1002 };
const review = (user, state, id = 1) => ({ id, user, state, commit: null, at: '2026-12-03T21:01:01Z' });

describe('decide: whether an owner has reviewed', () => {
  test('an approval, a request for changes and a dismissed review of an owner each call for a re-run', () => {
    for (const state of ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED']) {
      assert.deepEqual(decide({ owners: [ALICE, BOB], reviews: [review(1001, state)] }), { rerun: true, owners: [{ login: 'alice', id: 1001, states: [state] }] }, state);
    }
  });

  test('a comment and a pending review of an owner do not, and neither does any other text', () => {
    for (const state of ['COMMENTED', 'PENDING', 'approved', 'Approved', 'DISMISSED ', 'MERGED', '']) {
      assert.deepEqual(decide({ owners: [ALICE, BOB], reviews: [review(1001, state)] }), { rerun: false, owners: [] }, JSON.stringify(state));
    }
    assert.deepEqual(COUNTING_STATES, ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED']);
  });

  test('a review of someone who is not an owner never does, whatever its state', () => {
    for (const state of COUNTING_STATES) assert.deepEqual(decide({ owners: [ALICE, BOB], reviews: [review(2002, state)] }), { rerun: false, owners: [] }, state);
  });

  test('the owner is matched by the number of the account: the login is not looked at, and a review of no account is nobody', () => {
    assert.equal(decide({ owners: [ALICE], reviews: [{ ...review(1001, 'APPROVED'), login: 'somebody-else' }] }).rerun, true);
    assert.equal(decide({ owners: [{ login: 'alice-before-the-rename', id: 1001 }], reviews: [review(1001, 'APPROVED')] }).rerun, true);
    assert.equal(decide({ owners: [ALICE], reviews: [{ ...review(2002, 'APPROVED'), login: 'alice' }] }).rerun, false);
    assert.equal(decide({ owners: [ALICE], reviews: [review(null, 'APPROVED')] }).rerun, false);
    assert.equal(decide({ owners: [ALICE], reviews: [review('1001', 'APPROVED')] }).rerun, false, 'the id is a number, a text that looks like it is not the account');
  });

  test('no owners, or no reviews, is nothing to re-run', () => {
    assert.deepEqual(decide({ owners: [], reviews: [review(1001, 'APPROVED')] }), { rerun: false, owners: [] });
    assert.deepEqual(decide({ owners: [ALICE, BOB], reviews: [] }), { rerun: false, owners: [] });
    assert.deepEqual(decide({ owners: [], reviews: [] }), { rerun: false, owners: [] });
  });

  test('one review of an owner among many of others is enough, and the owners come in the order of the settings with their states in alphabetical order', () => {
    const reviews = [review(2002, 'APPROVED', 1), review(1002, 'DISMISSED', 2), review(1001, 'COMMENTED', 3), review(1001, 'CHANGES_REQUESTED', 4), review(1001, 'APPROVED', 5), review(1001, 'APPROVED', 6)];
    assert.deepEqual(decide({ owners: [ALICE, BOB], reviews }), { rerun: true, owners: [{ login: 'alice', id: 1001, states: ['APPROVED', 'CHANGES_REQUESTED'] }, { login: 'bob', id: 1002, states: ['DISMISSED'] }] });
    assert.deepEqual(decide({ owners: [BOB, ALICE], reviews }).owners.map(({ id }) => id), [1002, 1001]);
  });

  test('an earlier review of an owner that was later followed by a comment still counts: the decision reads the reviews, not the event', () => {
    const reviews = [review(1001, 'APPROVED', 1), review(1001, 'COMMENTED', 2), review(2002, 'COMMENTED', 3)];
    assert.equal(decide({ owners: [ALICE], reviews }).rerun, true);
  });

  test('it changes none of what it is given', () => {
    const owners = [ALICE, BOB];
    const reviews = [review(1001, 'APPROVED')];
    const before = JSON.stringify({ owners, reviews });
    decide({ owners, reviews });
    assert.equal(JSON.stringify({ owners, reviews }), before);
  });
});

const HEAD = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const run = (id, over = {}) => ({ id, event: 'pull_request_target', head: HEAD, created: '2026-12-03T21:00:30Z', pulls: [7], ...over });
const ask = { head: HEAD, number: 7 };

describe('chooseRun: which run is run again', () => {
  test('the check and its event are named once, here', () => {
    assert.equal(WORKFLOW_FILE, 'records-integrity.yml');
    assert.equal(WORKFLOW_EVENT, 'pull_request_target');
  });

  test('the only run of the head is the one', () => {
    assert.equal(chooseRun([run(1)], ask).id, 1);
  });

  test('no run is no run', () => {
    assert.equal(chooseRun([], ask), null);
  });

  test('the newest run wins, in any order of the list', () => {
    const runs = [run(1, { created: '2026-12-03T21:00:30Z' }), run(3, { created: '2026-12-03T21:02:00Z' }), run(2, { created: '2026-12-03T21:01:00Z' })];
    assert.equal(chooseRun(runs, ask).id, 3);
    assert.equal(chooseRun([...runs].reverse(), ask).id, 3);
  });

  test('two runs that began in the same second: the one with the larger identifier is the newer', () => {
    assert.equal(chooseRun([run(10), run(12), run(11)], ask).id, 12);
    assert.equal(chooseRun([run(12), run(10)], ask).id, 12);
  });

  test('a run of another event is not the check of a pull request', () => {
    assert.equal(chooseRun([run(1, { event: 'push' }), run(2, { event: 'pull_request' }), run(3, { event: 'workflow_dispatch' })], ask), null);
    assert.equal(chooseRun([run(1), run(2, { event: 'push', created: '2026-12-03T22:00:00Z' })], ask).id, 1);
  });

  test('a run of another commit is not a run of the head, newer or not', () => {
    assert.equal(chooseRun([run(1, { head: OTHER, created: '2026-12-04T00:00:00Z' })], ask), null);
    assert.equal(chooseRun([run(1), run(2, { head: OTHER, created: '2026-12-04T00:00:00Z' })], ask).id, 1);
    assert.equal(chooseRun([run(1, { head: HEAD.toUpperCase() })], ask), null, 'the commit is compared as GitHub writes it');
  });

  test('a run that lists other pull requests but not this one belongs to another pull request, even for the same commit', () => {
    assert.equal(chooseRun([run(1, { pulls: [8] })], ask), null);
    assert.equal(chooseRun([run(1, { pulls: [8, 9] })], ask), null);
    assert.equal(chooseRun([run(1, { pulls: [7] }), run(2, { pulls: [8], created: '2026-12-03T22:00:00Z' })], ask).id, 1);
    assert.equal(chooseRun([run(1, { pulls: [7] }), run(2, { pulls: [8], created: '2026-12-03T22:00:00Z' })], { head: HEAD, number: 8 }).id, 2);
  });

  test('a run that lists this pull request among others is one of this pull request', () => {
    assert.equal(chooseRun([run(1, { pulls: [6, 7, 8] })], ask).id, 1);
  });

  test('a run that lists no pull request (a pull request from a fork has none) is taken for the head, and the newer run of the list wins', () => {
    assert.equal(chooseRun([run(1, { pulls: [] })], ask).id, 1);
    assert.equal(chooseRun([run(1, { pulls: [7] }), run(2, { pulls: [], created: '2026-12-03T22:00:00Z' })], ask).id, 2);
  });

  test('the newest run wins whatever the order of the runs: every order of four runs, with two that began in the same second', () => {
    const runs = [run(1, { created: '2026-12-03T21:00:30Z' }), run(2, { created: '2026-12-03T21:02:00Z' }), run(3, { created: '2026-12-03T21:01:00Z' }), run(4, { created: '2026-12-03T21:02:00Z' })];
    const orders = (list) => (list.length <= 1 ? [list] : list.flatMap((item, i) => orders([...list.slice(0, i), ...list.slice(i + 1)]).map((rest) => [item, ...rest])));
    assert.equal(orders(runs).length, 24);
    for (const order of orders(runs)) assert.equal(chooseRun(order, ask).id, 4, order.map((item) => item.id).join(','));
  });

  test('it changes none of what it is given', () => {
    const runs = [run(2, { created: '2026-12-03T22:00:00Z' }), run(1)];
    const before = JSON.stringify(runs);
    chooseRun(runs, ask);
    assert.equal(JSON.stringify(runs), before);
  });
});
