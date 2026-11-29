// An owner's approval that follows the change (the setting `approval-covers`: docs/settings.md; docs/approvals.md, "When an approval is carried"; docs/audit-effects.md, A-03).
// The histories are small real repositories made with git, because what carries is a question for git: an ancestor, and the files of two trees.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, describe } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SETTINGS_PATH, actApproved, audit, checkChange, readEvidence, run } from '../record-keeper.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'record-keeper-covers-'));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))),
  GIT_CONFIG_GLOBAL: os.devnull,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.com',
  GIT_AUTHOR_DATE: '2026-11-01T00:00:00Z',
  GIT_COMMITTER_DATE: '2026-11-01T00:00:00Z',
};
const git = (cwd, args, { allowFailure = false } = {}) => {
  const result = spawnSync('git', args, { cwd, env: ENV });
  if (!allowFailure) assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.toString('utf8').trim();
};

const PIN = '.github/record-keeper.yml';
const OWNERS = 'owners: [alice/1001, bob/1002]\napprovals: 2\n';
const BASE_FILES = { [PIN]: 'version: 1\n', 'a.txt': 'a\n', 'b.txt': 'b\n', 'other.txt': 'o\n', 'docs/decisions/README.md': '# Decision records\n' };

let made = 0;
/** A repository with a root commit on `main`, and the helpers to add commits, branches and merges to it. `settings` is the text of the settings file. */
function repository(settings = `${OWNERS}approval-covers: change\n`, files = BASE_FILES) {
  const dir = path.join(scratch, `r${(made += 1)}`);
  fs.mkdirSync(dir);
  git(dir, ['init', '-q', '-b', 'main']);
  const put = (files) => {
    for (const [file, content] of Object.entries(files)) {
      const target = path.join(dir, file);
      if (content === null) fs.rmSync(target, { force: true });
      else {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, content);
      }
    }
  };
  const rev = (name) => git(dir, ['rev-parse', name]);
  const commit = (message, files = {}, { executable = [], plain = [] } = {}) => {
    put(files);
    git(dir, ['add', '-A']);
    for (const file of executable) {
      fs.chmodSync(path.join(dir, file), 0o755);
      git(dir, ['update-index', '--chmod=+x', file]);
    }
    for (const file of plain) {
      fs.chmodSync(path.join(dir, file), 0o644);
      git(dir, ['update-index', '--chmod=-x', file]);
    }
    git(dir, ['commit', '-q', '--allow-empty', '-m', message]);
    return rev('HEAD');
  };
  /** Merges `ref` into the branch that is checked out, with `resolution` for the files that the merge did not settle by itself. */
  const merge = (ref, resolution = {}, message = `merge ${ref}`) => {
    git(dir, ['merge', '--no-ff', '--no-commit', ref], { allowFailure: true });
    put(resolution);
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-q', '-m', message]);
    return rev('HEAD');
  };
  const checkout = (name, { create = false, from } = {}) => git(dir, ['checkout', '-q', ...(create ? ['-b', name, from ?? 'HEAD'] : [name])]);
  const first = commit('root', { ...files, [SETTINGS_PATH]: settings });
  return { dir, first, put, rev, commit, merge, checkout };
}

/**
 * The history of a branch that the owners approved and that then merged the base branch again: `main` goes root -> m1 (a file that no
 * change touches); `feature` goes root -> p1 (the change, as `change` says) -> p2 (the merge of main). The judged change is m1 -> p2.
 */
function story({ settings, change = { [PIN]: 'version: 2\n' }, options, mainFiles = { 'other.txt': 'changed on main\n' }, resolution } = {}) {
  const r = repository(settings);
  r.checkout('feature', { create: true });
  const p1 = r.commit('the change', change, options);
  r.checkout('main');
  const m1 = r.commit('main moves', mainFiles);
  r.checkout('feature');
  const p2 = r.merge('main', resolution);
  return { ...r, p1, m1, p2 };
}

const T1 = '2026-11-02T09:00:00Z';
const T2 = '2026-11-03T09:00:00Z';
let reviewId = 0;
/** A review in the form that the check takes (what readReviews returns). */
const rv = (user, commit, state = 'APPROVED', at = T1) => ({ id: (reviewId += 1), user, state, commit, at });
const hows = (result) => result.approval.owners.map(({ how }) => how);
const judge = (s, { head = s.p2, base = s.m1, reviews, author = 1001, ...more } = {}) => checkChange(s.dir, base, head, { author, reviews, ...more });
const BOB_APPROVED_P1 = (s) => [rv(1002, s.p1)];

describe('with approval-covers: change, an approval of an earlier commit follows a merge of the base branch', () => {
  test('the owner approved the change, the base branch was merged into the branch: carried, and the act is met', () => {
    const s = story();
    const got = judge(s, { reviews: BOB_APPROVED_P1(s) });
    assert.deepEqual(got.approval, { have: 2, needed: 2, met: true, owners: [{ login: 'alice', id: 1001, how: 'author' }, { login: 'bob', id: 1002, how: 'carried' }] });
    assert.deepEqual(got.acts, [{ kind: 'pin', path: PIN }]);
    assert.equal(actApproved(got.acts[0], got.approval, got.bars, got.approvalAtHead), true);
  });

  test('the count of the approvals of the head commit alone is kept next to it', () => {
    const s = story();
    const got = judge(s, { reviews: BOB_APPROVED_P1(s) });
    assert.deepEqual(got.approvalAtHead.owners.map(({ how }) => how), ['author', 'earlier']);
    assert.equal(got.approvalAtHead.have, 1);
  });

  test('the command prints the owner as carried and exits 0', () => {
    const s = story();
    const file = path.join(scratch, 'carried-reviews.json');
    fs.writeFileSync(file, JSON.stringify([{ id: 1, user: { id: 1002 }, state: 'APPROVED', commit_id: s.p1, submitted_at: T1 }]));
    assert.deepEqual(run(['check-pr', '--repo', s.dir, '--base', s.m1, '--head', s.p2, '--reviews', file, '--author', '1001']), {
      code: 0,
      stdout: 'approvals: 2 of 2 (alice/1001: author, bob/1002: carried)\ndocs/decisions: 0 problems, 1 act approved\n',
      stderr: '',
    });
  });

  test('the commit may be named in upper case, and the approval of the head commit itself is approved, not carried', () => {
    const s = story();
    assert.deepEqual(hows(judge(s, { reviews: [rv(1002, s.p1.toUpperCase())] })), ['author', 'carried']);
    assert.deepEqual(hows(judge(s, { reviews: [rv(1002, s.p2)] })), ['author', 'approved']);
  });

  test('both owners approved the earlier commit and somebody else wrote it: two carried approvals', () => {
    const s = story();
    assert.deepEqual(hows(judge(s, { author: 4242, reviews: [rv(1001, s.p1), rv(1002, s.p1)] })), ['carried', 'carried']);
  });

  test('a later request for changes still wins, and so does a dismissal', () => {
    const s = story();
    assert.deepEqual(hows(judge(s, { reviews: [rv(1002, s.p1), rv(1002, s.p1, 'CHANGES_REQUESTED', T2)] })), ['author', 'changes']);
    assert.deepEqual(hows(judge(s, { reviews: [rv(1002, s.p1), rv(1002, s.p1, 'DISMISSED', T2)] })), ['author', 'dismissed']);
    assert.deepEqual(hows(judge(s, { reviews: [rv(1002, s.p1), rv(1002, s.p1, 'COMMENTED', T2)] })), ['author', 'carried']);
  });

  test('the author counts as the author and is never carried, whatever the author reviewed', () => {
    const s = story();
    assert.deepEqual(hows(judge(s, { author: 1002, reviews: [rv(1001, s.p1), rv(1002, s.p1)] })), ['carried', 'author']);
    assert.deepEqual(hows(judge(s, { author: 1001, reviews: [rv(1001, s.p1)] })), ['author', 'none']);
  });

  test('an owner whose latest review is of a commit that does not carry is earlier, also when an older one did', () => {
    const s = story();
    assert.deepEqual(hows(judge(s, { reviews: [rv(1002, s.p1, 'APPROVED', T1), rv(1002, 'a'.repeat(40), 'APPROVED', T2)] })), ['author', 'earlier']);
  });

  test('a person who is not an owner is not carried', () => {
    const s = story();
    assert.deepEqual(hows(judge(s, { reviews: [rv(2000, s.p1)] })), ['author', 'none']);
  });
});

describe('what does not carry', () => {
  test('the default is head: the same history and the same reviews give earlier, and the act is not met', () => {
    for (const settings of [OWNERS, `${OWNERS}approval-covers: head\n`]) {
      const s = story({ settings });
      const got = judge(s, { reviews: BOB_APPROVED_P1(s) });
      assert.deepEqual(hows(got), ['author', 'earlier']);
      assert.equal(got.approval.have, 1);
      assert.equal('approvalAtHead' in got, false, 'with head the result has the keys it always had');
      assert.equal(actApproved(got.acts[0], got.approval, got.bars, got.approvalAtHead), false);
    }
  });

  test('a changed file that was edited after the approval', () => {
    const s = story();
    s.checkout('feature');
    const p3 = s.commit('an edit after the approval', { [PIN]: 'version: 3\n' });
    const got = judge(s, { head: p3, reviews: BOB_APPROVED_P1(s) });
    assert.deepEqual(hows(got), ['author', 'earlier']);
    assert.equal(actApproved(got.acts[0], got.approval, got.bars, got.approvalAtHead), false);
  });

  test('a changed file that is not in the records folder, and one that is, edited after the approval', () => {
    for (const edited of [{ [PIN]: 'version: 4\n' }, { [SETTINGS_PATH]: `${OWNERS}approval-covers: change\n# edited\n` }, { 'a.txt': 'edited\n' }, { 'docs/decisions/0001-new.md': 'edited\n' }]) {
      const s = story({ change: { [PIN]: 'version: 2\n', 'a.txt': 'a2\n', [SETTINGS_PATH]: `${OWNERS}approval-covers: change\n# approved\n`, 'docs/decisions/0001-new.md': 'new\n' } });
      s.checkout('feature');
      const p3 = s.commit('an edit after the approval', edited);
      assert.deepEqual(hows(judge(s, { head: p3, reviews: BOB_APPROVED_P1(s) })), ['author', 'earlier'], Object.keys(edited)[0]);
    }
  });

  test('a conflict that was resolved by changing a changed file', () => {
    const s = story({ mainFiles: { [PIN]: 'version: 9\n' }, resolution: { [PIN]: 'version: 3\n' } });
    assert.deepEqual(hows(judge(s, { reviews: BOB_APPROVED_P1(s) })), ['author', 'earlier']);
  });

  test('a conflict that was resolved to the approved content carries: the files of the change are the same', () => {
    const s = story({ mainFiles: { [PIN]: 'version: 9\n' }, resolution: { [PIN]: 'version: 2\n' }, settings: `${OWNERS}approval-covers: change\n` });
    assert.deepEqual(hows(judge(s, { base: s.m1, reviews: BOB_APPROVED_P1(s) })), ['author', 'carried']);
  });

  test('a commit that is not an ancestor of the head, though it has the same tree', () => {
    const s = story();
    const sibling = git(s.dir, ['commit-tree', `${s.p1}^{tree}`, '-p', s.first, '-m', 'the same tree, another commit']);
    assert.equal(git(s.dir, ['rev-parse', `${sibling}^{tree}`]), git(s.dir, ['rev-parse', `${s.p1}^{tree}`]));
    assert.notEqual(sibling, s.p1);
    assert.deepEqual(hows(judge(s, { reviews: [rv(1002, sibling)] })), ['author', 'earlier']);
  });

  test('a commit of the branch that is a descendant of the head, and one of another branch that holds the change', () => {
    const s = story();
    s.checkout('feature');
    const p3 = s.commit('after');
    assert.deepEqual(hows(judge(s, { reviews: [rv(1002, p3)] })), ['author', 'earlier']);
    s.checkout('main');
    const m2 = s.commit('main holds the change too', { [PIN]: 'version: 2\n' });
    assert.deepEqual(hows(judge(s, { reviews: [rv(1002, m2)] })), ['author', 'earlier']);
  });

  test('a commit that is not in the repository: not carried, and no error', () => {
    const s = story();
    for (const missing of ['a'.repeat(40), 'F'.repeat(40), 'a'.repeat(64), 'abc', '--version', '-x', '', 'HEAD']) {
      assert.deepEqual(hows(judge(s, { reviews: [rv(1002, missing)] })), ['author', 'earlier'], missing);
    }
    assert.deepEqual(hows(judge(s, { reviews: [rv(1002, null)] })), ['author', 'earlier']);
  });

  test('an object that is not a commit is no commit', () => {
    const s = story();
    const tree = git(s.dir, ['rev-parse', `${s.p1}^{tree}`]);
    const blob = git(s.dir, ['rev-parse', `${s.p1}:a.txt`]);
    assert.deepEqual(hows(judge(s, { reviews: [rv(1002, tree)] })), ['author', 'earlier']);
    assert.deepEqual(hows(judge(s, { reviews: [rv(1002, blob)] })), ['author', 'earlier']);
  });

  test('a commit that is the head of the base is the base, and carries nothing that is not there', () => {
    const s = story();
    assert.deepEqual(hows(judge(s, { reviews: [rv(1002, s.m1)] })), ['author', 'earlier']);
    assert.deepEqual(hows(judge(s, { reviews: [rv(1002, s.first)] })), ['author', 'earlier']);
  });
});

describe('what the rule compares', () => {
  test('a deleted file: the approval of the deletion carries; the file back with other content later does not', () => {
    const s = story({ change: { [PIN]: null } });
    assert.deepEqual(hows(judge(s, { reviews: BOB_APPROVED_P1(s) })), ['author', 'carried']);
    s.checkout('feature');
    const p3 = s.commit('the file is back, with other content', { [PIN]: 'version: 5\n' });
    const back = judge(s, { head: p3, reviews: BOB_APPROVED_P1(s) });
    assert.deepEqual(back.acts, [{ kind: 'pin', path: PIN }]);
    assert.deepEqual(hows(back), ['author', 'earlier']);
  });

  test('an added file: carried; and a file that is added later is a change that the owner did not approve', () => {
    const s = story({ change: { 'new.txt': 'new\n' } });
    assert.deepEqual(hows(judge(s, { reviews: BOB_APPROVED_P1(s) })), ['author', 'carried']);
    s.checkout('feature');
    const p3 = s.commit('another file', { 'newer.txt': 'newer\n' });
    assert.deepEqual(hows(judge(s, { head: p3, reviews: BOB_APPROVED_P1(s) })), ['author', 'earlier']);
  });

  test('a mode change: the same mode carries', () => {
    const s = story({ change: {}, options: { executable: [PIN] } });
    assert.equal(git(s.dir, ['ls-tree', s.p1, PIN]).startsWith('100755'), true);
    assert.equal(git(s.dir, ['ls-tree', s.m1, PIN]).startsWith('100644'), true);
    const got = judge(s, { reviews: BOB_APPROVED_P1(s) });
    assert.deepEqual(got.acts, [{ kind: 'pin', path: PIN }]);
    assert.deepEqual(hows(got), ['author', 'carried']);
  });

  test('a mode that differs in a change that is still there does not carry, and neither does a mode that is added later', () => {
    const s = story({ change: { [PIN]: 'version: 2\n' }, options: { executable: [PIN] } });
    s.checkout('feature');
    const p3 = s.commit('the mode is taken away', {}, { plain: [PIN] });
    const got = judge(s, { head: p3, reviews: BOB_APPROVED_P1(s) });
    assert.deepEqual(got.acts, [{ kind: 'pin', path: PIN }]);
    assert.deepEqual(hows(got), ['author', 'earlier']);
    const t = story();
    t.checkout('feature');
    const q3 = t.commit('the mode is added', {}, { executable: [PIN] });
    assert.deepEqual(hows(judge(t, { head: q3, reviews: BOB_APPROVED_P1(t) })), ['author', 'earlier']);
  });

  test('a content that has the same bytes in another commit is the same: reverting an edit and editing again gives the approved file', () => {
    const s = story();
    s.checkout('feature');
    s.commit('an edit', { [PIN]: 'version: 3\n' });
    const p4 = s.commit('and back to the approved text', { [PIN]: 'version: 2\n' });
    assert.deepEqual(hows(judge(s, { head: p4, reviews: BOB_APPROVED_P1(s) })), ['author', 'carried']);
  });

  test('many changed files: one of three hundred that is edited after the approval takes the approval back, and the same files carry', () => {
    const files = { [PIN]: 'version: 2\n' };
    for (let i = 0; i < 300; i += 1) files[`bulk/f${String(i).padStart(3, '0')}.txt`] = `file ${i}\n`;
    const s = story({ change: files });
    assert.deepEqual(hows(judge(s, { reviews: BOB_APPROVED_P1(s) })), ['author', 'carried']);
    s.checkout('feature');
    const p3 = s.commit('one of them', { 'bulk/f299.txt': 'edited\n' });
    assert.deepEqual(hows(judge(s, { head: p3, reviews: BOB_APPROVED_P1(s) })), ['author', 'earlier']);
    const p4 = s.commit('and back', { 'bulk/f299.txt': 'file 299\n' });
    assert.deepEqual(hows(judge(s, { head: p4, reviews: BOB_APPROVED_P1(s) })), ['author', 'carried']);
  });

  test('an approval of a superset of the final change still carries: a part that is dropped later is not looked at (a choice, docs/approvals.md)', () => {
    const s = story({ change: { [PIN]: 'version: 2\n', 'a.txt': 'a, edited\n', 'b.txt': null } });
    s.checkout('feature');
    s.commit('the two other parts are taken out again', { 'a.txt': 'a\n', 'b.txt': 'b\n' });
    s.checkout('main');
    s.commit('main moves again', { 'other.txt': 'again\n' });
    s.checkout('feature');
    const head = s.merge('main');
    const got = judge(s, { head, base: git(s.dir, ['rev-parse', 'main']), reviews: BOB_APPROVED_P1(s) });
    assert.deepEqual(got.acts, [{ kind: 'pin', path: PIN }]);
    assert.deepEqual(hows(got), ['author', 'carried']);
  });
});

describe('the setting is read from the base', () => {
  test('a pull request that turns it on is judged with head, and the change of the line is an act of the settings', () => {
    const s = story({ settings: OWNERS, change: { [SETTINGS_PATH]: `${OWNERS}approval-covers: change\n`, [PIN]: 'version: 2\n' } });
    const got = judge(s, { reviews: BOB_APPROVED_P1(s) });
    assert.deepEqual(hows(got), ['author', 'earlier']);
    assert.deepEqual(got.acts.map(({ kind }) => kind), ['settings', 'pin']);
    assert.equal('approvalAtHead' in got, false);
    assert.equal(got.approval.have, 1);
  });

  test('a pull request that turns it off is judged with change', () => {
    const s = story({ change: { [SETTINGS_PATH]: OWNERS, [PIN]: 'version: 2\n' } });
    const got = judge(s, { reviews: BOB_APPROVED_P1(s) });
    assert.deepEqual(hows(got), ['author', 'carried']);
    assert.deepEqual(got.acts.map(({ kind }) => kind), ['settings', 'pin']);
  });

  test('a value that is not one of the two is S-07, and the count is that of head', () => {
    const s = story({ settings: `${OWNERS}approval-covers: both\n` });
    const got = judge(s, { reviews: BOB_APPROVED_P1(s) });
    assert.deepEqual(got.settings.map(({ rule, detail }) => [rule, detail]), [['S-07', 'both']]);
    assert.deepEqual(hows(got), ['author', 'earlier']);
  });

  test('a list or no value is S-06, and a key twice is S-04: the count is that of head', () => {
    for (const [text, rule] of [['approval-covers: [change]\n', 'S-06'], ['approval-covers:\n', 'S-06'], ['approval-covers: change\napproval-covers: change\n', 'S-04']]) {
      const s = story({ settings: `${OWNERS}${text}` });
      const got = judge(s, { reviews: BOB_APPROVED_P1(s) });
      assert.ok(got.settings.some((problem) => problem.rule === rule), text);
      assert.deepEqual(hows(got), ['author', 'earlier'], text);
    }
  });

  test('the command config prints the value that the check will use', () => {
    const s = story();
    assert.match(run(['config', '--commit', s.m1, '--repo', s.dir]).stdout, /\napproval-covers: change\n/);
  });
});

/** The history of a change that has the act `kind`, from the cases of the change fixtures, with a commit on top of the approved head that changes nothing. */
const cases = JSON.parse(fs.readFileSync(path.join(root, 'test/fixtures/change/cases.json'), 'utf8'));

function acted(id, settings) {
  const c = cases.cases.find((x) => x.id === id);
  assert.ok(c, id);
  const files = {};
  for (const f of cases.trees[c.base]) {
    assert.equal(typeof f.content, 'string', `${id}: ${f.path}`);
    files[f.path] = f.content;
  }
  const r = repository(settings, files);
  r.checkout('feature', { create: true });
  const changes = {};
  for (const change of c.changes) {
    if (change.write !== undefined && change.mode === undefined) changes[change.write] = change.content;
    else if (change.remove !== undefined) changes[change.remove] = null;
    else assert.fail(`${id}: a change of another kind`);
  }
  const approved = r.commit('the change', changes);
  const head = r.commit('nothing changes');
  return { ...r, base: r.first, approved, head };
}

describe('the acts that a carried approval does not meet', () => {
  const settings = (approvals) => `owners: [alice/1001, bob/1002]\napprovals: ${approvals}\napproval-covers: change\n`;

  test('an act that a carried approval meets: the acceptance of a record', () => {
    const s = acted('w22-accept-with-owners', settings(2));
    const got = checkChange(s.dir, s.base, s.head, { author: 1001, reviews: [rv(1002, s.approved)] });
    assert.deepEqual(got.acts.map(({ kind }) => kind), ['accept']);
    assert.deepEqual(hows(got), ['author', 'carried']);
    assert.equal(actApproved(got.acts[0], got.approval, got.bars, got.approvalAtHead), true);
  });

  test('an erratum is met by the approval of the head commit only: the count is carried and the act is not met, until the owner approves the head', () => {
    const erratum = cases.cases.find((c) => c.id === 'r01-erratum');
    assert.deepEqual([erratum.expect.problems, erratum.expect.acts.map(({ kind }) => kind)], [[], ['erratum']]);
    const s = acted(erratum.id, settings(2));
    const clock = { since: Date.parse('2026-11-07T00:00:00Z'), now: Date.parse('2026-11-10T00:00:00Z') };
    const got = checkChange(s.dir, s.base, s.head, { author: 1001, reviews: [rv(1002, s.approved)], ...clock });
    const act = got.acts.find(({ kind }) => kind === 'erratum');
    assert.ok(act);
    assert.deepEqual(hows(got), ['author', 'carried']);
    assert.equal(got.approval.met, true);
    assert.equal(got.approvalAtHead.met, false);
    assert.equal(actApproved(act, got.approval, got.bars, got.approvalAtHead), false);
    const file = path.join(scratch, 'erratum-reviews.json');
    fs.writeFileSync(file, JSON.stringify([{ id: 1, user: { id: 1002 }, state: 'APPROVED', commit_id: s.approved, submitted_at: T1 }]));
    const shown = run(['check-pr', '--repo', s.dir, '--base', s.base, '--head', s.head, '--reviews', file, '--author', '1001', '--since', '2026-11-07T00:00:00Z']);
    assert.equal(shown.code, 1);
    assert.match(shown.stderr, /needs the owners' approval \(erratum\)\napprovals: 2 of 2 \(alice\/1001: author, bob\/1002: carried\)\n/);
    const headReviews = checkChange(s.dir, s.base, s.head, { author: 1001, reviews: [rv(1002, s.head)], ...clock });
    assert.equal(actApproved(headReviews.acts.find(({ kind }) => kind === 'erratum'), headReviews.approval, headReviews.bars, headReviews.approvalAtHead), true);
  });

  test('the amendment bar counts the head commit only: carried approvals do not meet it', () => {
    const s = acted('z25-amendment-with-owners', settings(1));
    const reviews = [rv(1001, s.approved), rv(1002, s.approved)];
    const got = checkChange(s.dir, s.base, s.head, { author: 4242, reviews, since: Date.parse('2026-10-01T00:00:00Z'), now: Date.parse('2026-11-20T00:00:00Z') });
    assert.deepEqual(hows(got), ['carried', 'carried']);
    assert.equal(got.approval.met, true);
    assert.deepEqual(got.bars.map(({ kind, met, reason }) => [kind, met, reason]), [['amendment', false, '0 of 2 owners']]);
    const atHead = checkChange(s.dir, s.base, s.head, { author: 4242, reviews: [rv(1001, s.head), rv(1002, s.head)], since: Date.parse('2026-10-01T00:00:00Z'), now: Date.parse('2026-11-20T00:00:00Z') });
    assert.deepEqual(atHead.bars.map(({ kind, met }) => [kind, met]), [['amendment', true]]);
  });

  test('the act owners is met by the bar only: carried approvals do not meet it', () => {
    const s = acted('w01-owner-added', settings(2));
    const got = checkChange(s.dir, s.base, s.head, { author: 4242, reviews: [rv(1001, s.approved), rv(1002, s.approved)], since: Date.parse('2026-10-01T00:00:00Z'), now: Date.parse('2026-11-20T00:00:00Z') });
    assert.ok(got.acts.some(({ kind }) => kind === 'owners'));
    assert.equal(got.approval.met, true);
    assert.deepEqual(got.bars.map(({ kind, met, reason }) => [kind, met, reason]), [['owners', false, '0 of 2 owners']]);
    assert.equal(actApproved(got.acts.find(({ kind }) => kind === 'owners'), got.approval, got.bars, got.approvalAtHead), false);
  });
});

describe('the audit judges the same rule at the first parent of each commit (A-03)', () => {
  const stamp = '2026-11-09T12:00:00Z';
  const evidenceOf = (merge, { number = 7, author = 1001, head, reviews }) => readEvidence(Buffer.from(JSON.stringify({
    [merge]: { pull: { number, user: { id: author }, head: { sha: head }, merged_at: stamp }, started: '2026-11-09T09:00:00Z', reviews },
  })));
  const approvedAt = (user, commit) => ({ id: user * 10, user: { id: user }, state: 'APPROVED', commit_id: commit, submitted_at: '2026-11-09T10:00:00Z' });
  const detailsOf = (found) => found.violations.map(({ rule, detail }) => [rule, detail]);

  test('a merge commit that merged the pull request: the approved commit is in the history, and the approval is carried', () => {
    const s = story();
    s.checkout('main');
    const merged = s.merge('feature', {}, 'Merge pull request #7 from a/feature');
    const found = audit(s.dir, merged, { from: s.first, evidence: evidenceOf(merged, { head: s.p2, reviews: [approvedAt(1002, s.p1)] }) });
    assert.deepEqual(detailsOf(found), []);
    assert.deepEqual(found.acts.map(({ commit, kind }) => [commit, kind]), [[merged, 'pin']]);
  });

  test('the same history with head: A-03, 1 of 2 approvals', () => {
    const s = story({ settings: OWNERS });
    s.checkout('main');
    const merged = s.merge('feature', {}, 'Merge pull request #7 from a/feature');
    const found = audit(s.dir, merged, { from: s.first, evidence: evidenceOf(merged, { head: s.p2, reviews: [approvedAt(1002, s.p1)] }) });
    assert.deepEqual(detailsOf(found), [['A-03', `pin ${PIN}: 1 of 2 approvals`]]);
  });

  test('a merge commit of a branch that was edited after the approval: A-03', () => {
    const s = story();
    s.checkout('feature');
    const p3 = s.commit('an edit after the approval', { [PIN]: 'version: 3\n' });
    s.checkout('main');
    const merged = s.merge('feature', {}, 'Merge pull request #7 from a/feature');
    const found = audit(s.dir, merged, { from: s.first, evidence: evidenceOf(merged, { head: p3, reviews: [approvedAt(1002, s.p1)] }) });
    assert.deepEqual(detailsOf(found), [['A-03', `pin ${PIN}: 1 of 2 approvals`]]);
  });

  test('a squash merge: the commits of the pull request are not in the clone, so nothing carries and nothing fails', () => {
    const r = repository();
    const m1 = r.commit('main moves', { 'other.txt': 'changed on main\n' });
    const squashed = r.commit('The change (#7)', { [PIN]: 'version: 2\n' });
    const found = audit(r.dir, squashed, { from: r.first, evidence: evidenceOf(squashed, { head: 'c'.repeat(40), reviews: [approvedAt(1002, 'b'.repeat(40))] }) });
    assert.deepEqual(detailsOf(found), [['A-03', `pin ${PIN}: 1 of 2 approvals`]]);
    assert.equal(found.judged, 2);
    assert.notEqual(m1, squashed);
  });

  test('the erratum of a merge commit is judged with the approvals of the head of the pull request only', () => {
    const s = acted('w22-accept-with-owners', `${OWNERS}approval-covers: change\n`);
    s.checkout('main');
    const merged = s.merge('feature', {}, 'Merge pull request #7 from a/feature');
    const found = audit(s.dir, merged, { from: s.base, evidence: evidenceOf(merged, { head: s.head, reviews: [approvedAt(1002, s.approved)] }) });
    assert.deepEqual(detailsOf(found), []);
  });
});
