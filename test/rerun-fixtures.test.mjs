// The cases of test/fixtures/rerun (docs/rerun.md): the core of the re-run gives, for every case, the answer that the case was written to show. The cases are
// built by reference/build_rerun_cases.py, which runs a second implementation of the page on each of them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test, { describe } from 'node:test';
import { COUNTING_STATES, chooseRun, decide } from '../rerun.mjs';

const { decides, chooses } = JSON.parse(fs.readFileSync(new URL('./fixtures/rerun/cases.json', import.meta.url), 'utf8'));

describe('decide, on the cases of the fixtures', () => {
  for (const c of decides) {
    test(`${c.id}`, () => {
      assert.deepEqual(decide({ owners: structuredClone(c.owners), reviews: structuredClone(c.reviews) }), c.expect, c.note);
    });
  }

  test('the cases show both answers, every state that counts, one that does not, and every owner that is found', () => {
    assert.ok(decides.some((c) => c.expect.rerun) && decides.some((c) => !c.expect.rerun));
    for (const state of COUNTING_STATES) assert.ok(decides.some((c) => c.expect.owners.some((o) => o.states.includes(state))), state);
    assert.ok(decides.some((c) => c.reviews.some((r) => r.state === 'COMMENTED')) && decides.some((c) => c.reviews.some((r) => r.state === 'PENDING')));
  });
});

describe('chooseRun, on the cases of the fixtures', () => {
  for (const c of chooses) {
    test(`${c.id}`, () => {
      const run = chooseRun(structuredClone(c.runs), { head: c.head, number: c.number });
      assert.equal(run === null ? null : run.id, c.expect, c.note);
    });
  }

  test('the cases show a run that is found and none, and every reason that a run is not the one', () => {
    assert.ok(chooses.some((c) => c.expect === null) && chooses.some((c) => c.expect !== null));
    assert.ok(chooses.some((c) => c.runs.some((r) => r.event !== 'pull_request_target')));
    assert.ok(chooses.some((c) => c.runs.some((r) => r.head !== c.head)));
    assert.ok(chooses.some((c) => c.runs.some((r) => r.pulls.length > 0 && !r.pulls.includes(c.number))));
    assert.ok(chooses.some((c) => c.runs.some((r) => r.pulls.length === 0)));
  });
});

test('the ids of the cases are unique', () => {
  const ids = [...decides, ...chooses].map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
});
