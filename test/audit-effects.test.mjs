// The effects of the audit (docs/audit-effects.md): the cases of test/fixtures/audit-effects, rebuilt with git fast-import, and the commands
// `audit-plan` and `audit` with `--adopted`, `--evidence` and `--json`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before, describe } from 'node:test';
import { fileURLToPath } from 'node:url';
import { AUDIT_RULES, CHANGE_RULES, COMMIT_RULES, FORMAT_RULES, SETTINGS_RULES, Unreadable, audit, findAdoption, planAudit, readEvidence, readIssues, run } from '../record-keeper.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const { cases } = JSON.parse(fs.readFileSync(path.join(root, 'test/fixtures/audit-effects/cases.json'), 'utf8'));
const page = fs.readFileSync(path.join(root, 'docs/audit-effects.md'), 'utf8');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'record-keeper-audit-effects-'));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const CLEAN = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
const git = (cwd, args, input) => {
  const result = spawnSync('git', args, { cwd, input, env: { ...CLEAN, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } });
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.toString('utf8').trim();
};
const data = (text) => Buffer.concat([Buffer.from(`data ${Buffer.byteLength(text)}\n`), Buffer.from(text), Buffer.from('\n')]);

function applyChanges(tree, changes) {
  const out = new Map(tree);
  for (const change of changes) {
    if (change.write !== undefined) out.set(change.write, [change.mode ?? '100644', change.content]);
    else if (change.remove !== undefined) out.delete(change.remove);
    else if (change.symlink !== undefined) out.set(change.symlink, ['120000', change.target]);
    else throw new Error(`unknown change ${JSON.stringify(change)}`);
  }
  for (const entryPath of [...out.keys()]) {
    const parts = entryPath.split('/');
    for (let i = 1; i < parts.length; i++) out.delete(parts.slice(0, i).join('/'));
  }
  return out;
}

function stream(label, tree, message, parents) {
  const out = [Buffer.from(`commit refs/heads/${label}\ncommitter T <t@example.com> 0 +0000\n`), data(message)];
  if (parents.length > 0) out.push(Buffer.from(`from refs/heads/${parents[0]}\n${parents.slice(1).map((other) => `merge refs/heads/${other}\n`).join('')}`));
  out.push(Buffer.from('deleteall\n'));
  for (const [entryPath, [mode, content]] of [...tree].sort((a, b) => (a[0] < b[0] ? -1 : 1))) out.push(Buffer.from(`M ${mode} inline ${entryPath}\n`), data(content));
  return Buffer.concat(out);
}

/** Builds the repository of a case; returns { repo, ids } with the id of each commit by its label. */
function build(c) {
  const repo = path.join(scratch, `${c.id}.git`);
  git(scratch, ['init', '-q', '--bare', repo]);
  const trees = new Map();
  const ids = {};
  const fill = (text) => text.replace(/@([a-z0-9]+)@/g, (_, label) => ids[label]);
  for (const commit of c.commits) {
    const before = commit.parents.length > 0 ? trees.get(commit.parents[0]) : new Map();
    const changes = commit.changes.map((change) => (change.content === undefined ? change : { ...change, content: fill(change.content) }));
    trees.set(commit.id, applyChanges(before, changes));
    git(repo, ['fast-import', '--quiet'], stream(commit.id, trees.get(commit.id), fill(commit.message), commit.parents));
    ids[commit.id] = git(repo, ['rev-parse', commit.id]);
  }
  return { repo, ids };
}

const built = new Map();
before(() => {
  for (const c of cases) built.set(c.id, build(c));
});

const fillWith = (ids) => (text) => text.replace(/@([a-z0-9]+)(?::12)?@/g, (whole, label) => (whole.endsWith(':12@') ? ids[label].slice(0, 12) : ids[label]));
const resolve = (value, ids) => (value === null || value === undefined ? undefined : /^@.+@$/.test(value) ? ids[value.slice(1, -1)] : (ids[value] ?? value));

/** The arguments of audit-plan for a case, with the files it needs written into the scratch folder. */
function planArguments(c) {
  const { repo, ids } = built.get(c.id);
  const fill = fillWith(ids);
  const folder = fs.mkdtempSync(path.join(scratch, 'files-'));
  const args = ['audit-plan', '--repo', repo, '--head', ids[c.head ?? c.commits.at(-1).id]];
  if (c.adopted) args.push('--adopted');
  if (c.from) args.push('--from', resolve(c.from, ids));
  if (c.since) args.push('--since', resolve(c.since, ids));
  const files = {};
  if (c.evidence !== undefined || c.evidenceRaw !== undefined || c.evidenceHex !== undefined) {
    files.evidence = path.join(folder, 'evidence.json');
    fs.writeFileSync(files.evidence, c.evidenceHex !== undefined ? Buffer.from(c.evidenceHex, 'hex') : fill(c.evidenceRaw ?? JSON.stringify(c.evidence)));
    args.push('--evidence', files.evidence);
  }
  files.issues = path.join(folder, 'issues.json');
  fs.writeFileSync(files.issues, fill(c.issuesRaw ?? JSON.stringify(c.issues ?? [])));
  args.push('--issues', files.issues, '--now', c.now);
  return { args, ids, files };
}

/** The sentences of the line that follows the marker (docs/audit-effects.md, "What resolves a violation"), written out. */
const SENTENCES = {
  intro: 'The audit of the default branch found this. It is updated on every run and closed when the violation no longer stands.',
  atCommit: 'A violation found at a commit is undone when the paths it concerns are, at the tip, as they were before that commit: a pull request that reverts the commit does that where the check accepts the revert. A note that names the commit, in the Known deviations of the record, excuses it while the record is in the tip. A seal or an erratum that comes later does not resolve it, and a revert that removes a record is a violation of its own (P-01: a record is never removed).',
  atTip: 'A violation found at the tip is not at a commit, so no note excuses it: it closes when the tip no longer has it.',
  tipFirstSeal: 'A violation found at the tip is not at a commit, so no note excuses it. A record that has never been sealed gets its first seal from `seal --adopt` in a pull request ([adopting with records that already exist](https://github.com/gearsnlevers/record-keeper/blob/main/docs/install.md#adopting-with-records-that-already-exist)); the audit closes this issue when the seals are merged.',
  noExit: 'A violation that is not of a record cannot be excused by a note, and the kit has no other waiver for it: it is undone when the paths it concerns are, at the tip, as they were before that commit, so the only way out is to put the change back. An approved pull request that makes the same change again brings the violation back, and a violation that has no path cannot be undone.',
  lateApproval: 'An approval that comes after the merge does not count.',
};

/** Which sentences a key has, from the violations of its log entry (kind, file, rule, detail): the table of the page, written again for the test. */
function sentencesFor(rule, violations) {
  const record = (v) => (v.kind === 'commit' || v.kind === 'register') && v.file !== null && /^[0-9]{4}-/.test(v.file);
  const commitNoRecord = (v) => (v.kind === 'commit' || v.kind === 'register') && !record(v);
  const names = [];
  if (violations.some(record)) names.push('atCommit');
  if (violations.some((v) => v.kind === 'state')) names.push(violations.every((v) => v.kind === 'state' && v.rule === 'P-06' && v.detail === 'no seal') ? 'tipFirstSeal' : 'atTip');
  if (violations.some(commitNoRecord)) names.push('noExit');
  if (rule === 'A-03' && (violations.some(record) || violations.some(commitNoRecord))) names.push('lateApproval');
  return names;
}
const lineFor = (rule, violations) => [SENTENCES.intro, ...sentencesFor(rule, violations).map((name) => SENTENCES[name])].join(' ');
const variantOf = (rule, violations) => {
  const names = sentencesFor(rule, violations);
  return names.length === 0 ? 'history' : names.map((name) => ({ atCommit: 'commit', atTip: 'tip', tipFirstSeal: 'tip-first-seal', noExit: 'no-exit', lateApproval: 'late-approval' })[name]).join('+');
};

describe('the plans of the page', () => {
  for (const c of cases) {
    test(`${c.id}: ${c.expect.code === 2 ? 'unreadable' : c.expect.plan.failed ? `${c.expect.plan.run.violations} violation${c.expect.plan.run.violations === 1 ? '' : 's'}` : 'nothing found'}`, () => {
      const { args, ids, files } = planArguments(c);
      const fill = fillWith(ids);
      const got = run(args);
      assert.equal(got.code, c.expect.code, c.note);
      if (c.expect.code === 2) {
        const text = c.expect.message !== undefined ? fill(c.expect.message) : `${files[c.expect.file]}: ${fill(c.expect.reason)}`;
        assert.equal(got.stderr, `record-keeper: ${text}\n`, c.note);
        assert.equal(got.stdout, '');
        return;
      }
      assert.equal(got.stderr, '');
      const plan = JSON.parse(got.stdout);
      assert.deepEqual(plan, JSON.parse(fill(JSON.stringify(c.expect.plan))), c.note);
      assert.equal(got.stdout, `${JSON.stringify(plan)}\n`, 'one line of JSON without white space between the tokens');
    });
  }

  test('the ids of the cases are unique', () => {
    assert.equal(new Set(cases.map((c) => c.id)).size, cases.length);
  });

  test('every action, every event and every kind of place is shown, and so is a failure and a success', () => {
    const plans = cases.filter((c) => c.expect.code === 0).map((c) => c.expect.plan);
    assert.deepEqual([...new Set(plans.flatMap((p) => p.issues.map((i) => i.action)))].sort(), ['close', 'open', 'reopen', 'update']);
    assert.deepEqual([...new Set(plans.flatMap((p) => p.log.map((l) => l.event)))].sort(), ['changed', 'closed', 'opened', 'reopened']);
    assert.deepEqual([...new Set(plans.flatMap((p) => p.log.flatMap((l) => l.violations.map((v) => v.kind))))].sort(), ['commit', 'history', 'register', 'state']);
    assert.deepEqual([...new Set(plans.map((p) => p.failed))].sort(), [false, true]);
    assert.ok(plans.some((p) => p.log.some((l) => l.duplicate !== undefined)));
    assert.ok(plans.some((p) => p.run.from === null));
    assert.ok(plans.some((p) => p.run.excused > 0));
    assert.ok(plans.some((p) => p.run.undone > 0));
    assert.ok(plans.every((p) => p.run.undone === undefined || p.run.undone > 0), 'the key of the run record is there only when something is undone');
    assert.ok(plans.some((p) => p.log.some((l) => l.undone !== undefined)));
    assert.ok(plans.every((p) => p.log.every((l) => l.undone === undefined || l.undone.length > 0)), 'the key of an entry of the log is there only when the key has an undone violation');
    for (const event of ['opened', 'changed', 'reopened', 'closed']) assert.ok(plans.some((p) => p.log.some((l) => l.event === event && l.undone !== undefined)), event);
    assert.ok(AUDIT_RULES['A-03']);
    assert.ok(plans.some((p) => p.log.some((l) => l.violations.some((v) => v.rule === 'A-03'))));
  });

  test('the keys of a plan, of its run and of its actions come in the order of the page', () => {
    const plan = JSON.parse(run(planArguments(cases.find((c) => c.id === 'e03-two-violations-two-issues')).args).stdout);
    assert.deepEqual(Object.keys(plan), ['run', 'failed', 'issues', 'log']);
    assert.deepEqual(Object.keys(plan.run), ['at', 'head', 'from', 'judged', 'violations', 'excused']);
    assert.deepEqual(Object.keys(plan.issues[0]), ['action', 'key', 'title', 'body']);
    assert.deepEqual(Object.keys(plan.log[0]), ['at', 'event', 'key', 'violations']);
    assert.deepEqual(Object.keys(plan.log[0].violations[0]), ['commit', 'kind', 'file', 'rule', 'detail']);
    const reopen = JSON.parse(run(planArguments(cases.find((c) => c.id === 'e07-closed-issues-are-reopened')).args).stdout);
    assert.deepEqual(Object.keys(reopen.issues[0]), ['action', 'key', 'number', 'title', 'body']);
    const close = JSON.parse(run(planArguments(cases.find((c) => c.id === 'e09-duplicates')).args).stdout);
    assert.deepEqual(Object.keys(close.issues[0]), ['action', 'key', 'number', 'body']);
    assert.deepEqual(Object.keys(close.log[0]), ['at', 'event', 'key', 'duplicate', 'violations']);
    const undone = JSON.parse(run(planArguments(cases.find((c) => c.id === 'u04-one-key-with-standing-and-undone-violations-opens-with-both')).args).stdout);
    assert.deepEqual(Object.keys(undone.run), ['at', 'head', 'from', 'judged', 'violations', 'excused', 'undone'], 'the key is after excused');
    assert.deepEqual(Object.keys(undone.log[0]), ['at', 'event', 'key', 'violations'], 'a key with nothing undone has no key for it');
    assert.deepEqual(Object.keys(undone.log[1]), ['at', 'event', 'key', 'violations', 'undone'], 'after the violations that stand');
    assert.deepEqual(Object.keys(undone.log[1].undone[0]), ['commit', 'kind', 'file', 'rule', 'detail'], 'the shape of a violation of the log, without its paths');
    const closed = JSON.parse(run(planArguments(cases.find((c) => c.id === 'u01-an-edit-that-is-put-back-closes-its-issues')).args).stdout);
    assert.deepEqual(Object.keys(closed.log[0]), ['at', 'event', 'key', 'violations', 'undone']);
    assert.deepEqual(closed.log[0].violations, []);
    const duplicate = JSON.parse(run(planArguments(cases.find((c) => c.id === 'u07-a-duplicate-of-a-key-with-undone-violations')).args).stdout);
    assert.deepEqual(Object.keys(duplicate.log[0]), ['at', 'event', 'key', 'duplicate', 'violations', 'undone']);
  });
});

describe('the page and the code agree', () => {
  test('every reason of an unreadable file is on the page', () => {
    for (const c of cases.filter((x) => x.expect.file)) {
      if (/reviews: /.test(c.expect.reason)) continue; // the reasons of a review are those of the approvals page
      const core = c.expect.reason.replace(/^(?:[^ ]+: )?(?:(?:pull|started): )?(?:entry \d+: )?/, '');
      assert.ok(page.includes(core), `${c.id}: ${core}`);
    }
  });

  test('every sentence of the line that says what the issue is, word for word, is in the section of the page that says what resolves a violation, and the example body on the page has the line of the code', () => {
    const section = page.split('### What resolves a violation')[1].split('### The log and the run record')[0];
    assert.ok(section.includes(`\`${SENTENCES.intro}\``), 'the first two sentences, in code');
    for (const [name, sentence] of Object.entries(SENTENCES)) if (name !== 'intro') assert.ok(section.includes(`\`\`\`\n${sentence}\n\`\`\``), `${name}: a block of its own`);
    const example = page.split('<!-- record-keeper:incident 0012:P-02 -->\n')[1].split('\n')[0];
    assert.equal(example, lineFor('P-02', [{ kind: 'commit', file: '0012-the-name.md', rule: 'P-02', detail: '' }]), 'the example body shows what the code writes for a violation of a record at a commit');
    assert.match(fs.readFileSync(path.join(root, 'docs/install.md'), 'utf8'), /^## Adopting with records that already exist$/m, 'the section that the first seal links to is there');
  });

  test('no text of the audit says what is false now that a violation can be undone, or offers the three ways', () => {
    const texts = [...Object.values(SENTENCES), ...cases.filter((c) => c.expect.code === 0).flatMap((c) => c.expect.plan.issues.filter((a) => a.action !== 'close').map((a) => a.body.split('\n')[1]))];
    for (const text of texts) {
      assert.doesNotMatch(text, /To resolve it/);
      assert.doesNotMatch(text, /revert the commit/);
      assert.doesNotMatch(text, /add an erratum/);
      assert.doesNotMatch(text, /add a note to its/);
      assert.doesNotMatch(text, /three ways/);
      assert.doesNotMatch(text, /a revert does not resolve it|a later commit does not take it away|stays while that commit is in the history|no way to close it/, 'a later commit can undo a violation');
    }
    assert.doesNotMatch(page.split('### What resolves a violation')[1].split('### The log and the run record')[0], /To resolve it|revert the commit|a revert does not resolve it|a later commit does not take it away|no way to close it/);
  });

  test('the words say what is true of each place: a record is undone or excused by a note, what is not of a record only by the undoing, and a seal or an erratum resolves nothing', () => {
    const { atCommit, noExit, atTip } = SENTENCES;
    assert.match(atCommit, /^A violation found at a commit is undone when the paths it concerns are, at the tip, as they were before that commit: a pull request that reverts the commit does that where the check accepts the revert\. /);
    assert.match(atCommit, /A note that names the commit, in the Known deviations of the record, excuses it while the record is in the tip\. /);
    assert.match(atCommit, /A seal or an erratum that comes later does not resolve it, and a revert that removes a record is a violation of its own \(P-01: a record is never removed\)\.$/);
    assert.match(noExit, /cannot be excused by a note, and the kit has no other waiver for it/);
    assert.match(noExit, /so the only way out is to put the change back\. An approved pull request that makes the same change again brings the violation back, and a violation that has no path cannot be undone\.$/);
    assert.doesNotMatch(noExit, /note that names|Known deviations/, 'no note is offered for a violation that is not of a record');
    assert.doesNotMatch(atTip, /undone|revert/, 'a violation of the tip is not at a commit: nothing is undone');
  });

  test('the line that follows the marker has the sentence of every place where a violation of the key was found, and no other (the plans of every case)', () => {
    const seen = new Set();
    for (const c of cases.filter((x) => x.expect.code === 0)) {
      const { plan } = c.expect;
      plan.issues.forEach((action, at) => {
        if (action.action === 'close') return;
        const lines = action.body.split('\n');
        assert.equal(lines[0], `<!-- record-keeper:incident ${action.key} -->`, `${c.id}: the marker is the first line, byte for byte`);
        assert.equal(lines[1], lineFor(action.key.split(':')[1], plan.log[at].violations), `${c.id}: ${action.key}`);
        assert.equal(lines[2], '', `${c.id}: an empty line follows`);
        // after the violation lines: the end, or an empty line and the lines of a revert (docs/revert.md), each of a commit, and the end
        const rest = lines.slice(3 + plan.log[at].violations.length);
        if (rest.length === 1) assert.equal(rest[0], '', `${c.id}: one line for each violation, and the end`);
        else {
          assert.equal(rest[0], '', `${c.id}: an empty line comes before the lines of a revert`);
          assert.equal(rest.at(-1), '', `${c.id}: the end`);
          assert.ok(rest.length > 2, `${c.id}: the empty line is there only when there is a line`);
          for (const line of rest.slice(1, -1)) assert.match(line, /^- (@[a-z0-9]+@|[0-9a-f]{40}): (A revert pull request can be made|No revert pull request can be made): /, `${c.id}: a line of a revert`);
        }
        seen.add(variantOf(action.key.split(':')[1], plan.log[at].violations));
      });
    }
    assert.deepEqual([...seen].sort(), ['commit', 'commit+late-approval', 'history', 'no-exit', 'no-exit+late-approval', 'tip', 'tip-first-seal'], 'every variant is in a case');
  });

  test('a record with no seal found at the tip has the sentence about the first seal, and a record with no seal found at a commit has not', () => {
    const plan = (id) => JSON.parse(run(planArguments(cases.find((c) => c.id === id)).args).stdout);
    const tip = plan('e31-a-record-without-a-seal-is-told-where-its-first-seal-comes-from').issues[0];
    assert.equal(tip.key, '0003:P-06');
    assert.equal(tip.body.split('\n')[1], `${SENTENCES.intro} ${SENTENCES.tipFirstSeal}`);
    assert.ok(tip.body.includes('`seal --adopt`'));
    const lost = plan('e37-a-record-that-lost-its-seal-in-a-change').issues.find((a) => a.key === '0002:P-06');
    assert.equal(lost.body.split('\n')[1], `${SENTENCES.intro} ${SENTENCES.atCommit}`, 'found at a commit: only a note excuses it');
    assert.ok(!lost.body.includes('seal --adopt'), 'sealing the record again would not take the violation at that commit away');
  });

  test('a violation of the tip closes when the tip is fixed, and a note that names a commit does not close it', () => {
    const plan = (id) => JSON.parse(run(planArguments(cases.find((c) => c.id === id)).args).stdout);
    const open = plan('e31-a-record-without-a-seal-is-told-where-its-first-seal-comes-from');
    assert.deepEqual(open.issues.map((a) => [a.action, a.key]), [['open', '0003:P-06']]);
    const noted = plan('e42-a-note-does-not-close-a-violation-of-the-tip');
    assert.equal(noted.failed, true, 'the violation stands after the note');
    assert.deepEqual(noted.issues, [], 'the open issue is left as it is');
    assert.equal(noted.run.excused, 0, 'the note excuses nothing');
    assert.equal(noted.run.violations, 1);
    const fixed = plan('e36-the-seals-are-merged-and-the-issue-is-closed');
    assert.equal(fixed.failed, false);
    assert.deepEqual(fixed.issues.map((a) => [a.action, a.key, a.number]), [['close', '0003:P-06', 11]], 'the same key, closed when the tip no longer has the violation');
    const later = plan('e39-sealing-a-record-later-does-not-close-the-violation-at-its-commit');
    assert.equal(later.failed, true, 'a violation at a commit stays when the record is sealed later');
    assert.deepEqual(later.issues, []);
  });

  test('the places a violation can be found at, mixed in one key, give the sentences of each, in the order of the page', () => {
    const at = (kind, file, rule, detail = '') => ({ commit: 'c'.repeat(40), kind, file, rule, detail });
    const body = (violations) => planAudit({ head: 'h', from: null, folder: 'docs/decisions', judged: 1, violations, excused: [] }, [], '2026-11-10T03:00:00Z').issues[0].body.split('\n')[1];
    const record = '0003-third.md';
    const { intro, atCommit, atTip, tipFirstSeal, noExit, lateApproval } = SENTENCES;
    assert.equal(body([at('commit', record, 'P-06', 'no seal')]), `${intro} ${atCommit}`, 'no seal at a commit is a violation that stays');
    assert.equal(body([at('state', record, 'P-06', 'no seal')]), `${intro} ${tipFirstSeal}`);
    assert.equal(body([at('state', record, 'P-06', 'no seal'), at('state', record, 'P-06', 'no seal')]), `${intro} ${tipFirstSeal}`);
    assert.equal(body([at('state', record, 'P-06', 'no seal'), at('commit', record, 'P-06', 'seal does not match')]), `${intro} ${atCommit} ${atTip}`, 'one at a commit and one at the tip');
    assert.equal(body([at('state', record, 'P-06', 'no seal'), at('commit', record, 'P-06', 'no seal')]), `${intro} ${atCommit} ${atTip}`, 'the first seal is for a key whose every violation is a record with no seal at the tip: a violation at a commit stays when the seals are merged');
    assert.equal(body([at('state', record, 'P-06', 'no seal'), at('state', record, 'P-06', 'seal does not match')]), `${intro} ${atTip}`, 'another detail of P-06 at the tip: no first seal');
    assert.equal(body([at('state', record, 'P-19', 'README.md')]), `${intro} ${atTip}`);
    assert.equal(body([at('register', record, 'A-02', '0003: a -> b')]), `${intro} ${atCommit}`);
    assert.equal(body([at('commit', null, 'S-05', 'branches')]), `${intro} ${noExit}`);
    assert.equal(body([at('commit', 'README.md', 'V-32')]), `${intro} ${noExit}`);
    assert.equal(body([at('history', null, 'A-01', 'from x')]), intro, 'the history has no sentence');
    assert.equal(body([at('commit', null, 'A-03', 'pin .github/record-keeper.yml: 0 of 1 approvals')]), `${intro} ${noExit} ${lateApproval}`);
    assert.equal(body([at('commit', record, 'A-03', 'accept docs/decisions/0003-third.md: 0 of 1 approvals')]), `${intro} ${atCommit} ${lateApproval}`);
    assert.equal(body([at('commit', record, 'P-02', 'line 6')]), `${intro} ${atCommit}`, 'the sentence about the approval is for A-03 alone');
    assert.equal(body([at('commit', null, 'P-15', '.github/workflows/x.yml')]), `${intro} ${noExit}`);
  });

  test('an open issue of the earlier text is updated once, with its number and its title, and the next run finds nothing to do', () => {
    const bot = { login: 'github-actions[bot]', type: 'Bot' };
    const violation = { commit: 'c'.repeat(40), kind: 'commit', file: '0002-second.md', rule: 'P-02', detail: 'line 6' };
    const result = { head: 'h', from: null, folder: 'docs/decisions', judged: 1, violations: [violation], excused: [] };
    const fresh = planAudit(result, [], '2026-11-10T03:00:00Z').issues[0];
    const EARLIER = 'The audit of the default branch found this. It is updated on every run and closed when the violation no longer stands. To resolve it: revert the commit, add an erratum to the record, or add a note to its Known deviations that names the commit.';
    const earlier = fresh.body.split('\n').map((line, at) => (at === 1 ? EARLIER : line)).join('\n');
    assert.notEqual(earlier, fresh.body);
    const once = planAudit(result, [{ number: 11, state: 'open', title: fresh.title, body: earlier, user: bot }], '2026-11-10T03:00:00Z');
    assert.deepEqual(once.issues, [{ action: 'update', key: '0002:P-02', number: 11, title: fresh.title, body: fresh.body }], 'the number, the key and the title stay; the body is the new one; nothing else is sent');
    assert.deepEqual(once.log.map((entry) => [entry.event, entry.key]), [['changed', '0002:P-02']]);
    const again = planAudit(result, [{ number: 11, state: 'open', title: fresh.title, body: fresh.body, user: bot }], '2026-11-11T03:00:00Z');
    assert.deepEqual(again.issues, [], 'the second run does nothing');
    const closed = planAudit(result, [{ number: 11, state: 'closed', title: fresh.title, body: earlier, user: bot }], '2026-11-10T03:00:00Z');
    assert.deepEqual(closed.issues.map(({ action, number }) => [action, number]), [['reopen', 11]], 'a closed issue is left alone until the violation returns');
    const gone = planAudit({ ...result, violations: [] }, [{ number: 11, state: 'closed', title: fresh.title, body: earlier, user: bot }], '2026-11-10T03:00:00Z');
    assert.deepEqual(gone.issues, [], 'a closed issue of the earlier text with no violation is not touched');
  });

  test('every rule that the page names for acts, and the new rule, are in the table of the audit page', () => {
    const audit = fs.readFileSync(path.join(root, 'docs/audit.md'), 'utf8');
    for (const rule of Object.keys(AUDIT_RULES)) assert.ok(audit.includes(`| ${rule} |`), rule);
    assert.ok(page.includes('A-03'));
  });

  test('the commands are in the usage text', () => {
    const usage = run(['--help']).stdout;
    assert.match(usage, /record-keeper\.mjs audit --head <revision> \[--from <commit> \| --adopted\] \[--since <commit>\] \[--repo <path>\] \[--evidence <file>\] \[--json\]/);
    assert.match(usage, /record-keeper\.mjs audit-plan --head <revision>/);
  });
});

describe('the text of a repository in a violation line (docs/audit-effects.md, "The text of a repository in a violation line")', () => {
  const NOW = '2026-11-10T03:00:00Z';
  const COMMIT = '9f2c1d0b'.padEnd(40, '0');
  const TEXTS = { ...SETTINGS_RULES, ...FORMAT_RULES, ...COMMIT_RULES, ...CHANGE_RULES, ...AUDIT_RULES };

  /**
   * A text of a repository as the page says the line writes it, written again here from the page (docs/revert.md, "The characters that `printable` writes"): ONE code span; the 102
   * code points of its table (tab, line feed, carriage return and the other controls, the soft hyphen, U+061C, U+180E, the zero-width characters and the marks of direction, the line and
   * paragraph separators and the controls of direction, U+2060 to U+206F, the byte order mark, the annotation marks and the last two code points of the plane) are written \u{hex},
   * a backtick as \u{60} and an @ as \u{40}; a backslash is not written in another way.
   */
  const spanOf = (text) => {
    const unsafe = (c) => c <= 0x1f || (c >= 0x7f && c <= 0x9f) || c === 0xad || c === 0x61c || c === 0x180e || (c >= 0x200b && c <= 0x200f) || (c >= 0x2028 && c <= 0x202e) || (c >= 0x2060 && c <= 0x206f) || c === 0xfeff || (c >= 0xfff9 && c <= 0xfffb) || c === 0xfffe || c === 0xffff;
    return `\`${Array.from(text, (ch) => (unsafe(ch.codePointAt(0)) ? `\\u{${ch.codePointAt(0).toString(16)}}` : ch === '`' ? '\\u{60}' : ch === '@' ? '\\u{40}' : ch)).join('')}\``;
  };
  /** What GitHub makes live in a text that is not in a code span: a mention, a reference by number, a link or an image, a tag; and a backtick, which starts a span. */
  const LIVE = [['an @', /@/], ['a backtick', /`/], ['a reference by number (#<digits>)', /#[0-9]/], ['a link or an image (](...)', /\]\(/], ['a tag (<)', /</]];
  const liveIn = (text) => LIVE.filter(([, pattern]) => pattern.test(text)).map(([what]) => what);
  const outsideSpans = (text) => text.replace(/`[^`\n]*`/g, 'SPAN');

  const resultOf = (violations, folder = 'docs/decisions') => ({ head: 'e'.repeat(40), from: null, folder, judged: 1, violations, excused: [] });
  /** The text that follows the empty line of the body of the only issue that a violation opens: its violation lines. */
  const bulletsOf = (violations, folder) => planAudit(resultOf(violations, folder), [], NOW).issues.map(({ body }) => body.split('\n\n').slice(1).join('\n\n')).join('');

  // names and details that people can commit: a mention, a number, a link, an image, a tag, a backtick, the escapes typed by a person, control characters, a lone surrogate, a very long text
  const HOSTILE = [
    '@octocat #12 `x`.txt', 'x](http://example.com) [y](z)', '![i](http://example.com/i.png)', '<img src=x onerror=alert(1)>', 'GH-12 owner/repo#3 Fixes #4 resolves #5', '`` ` ``', '`',
    '\\u{60} \\u{40} \\u{23} \\u{a}', '\\', '@', '#12', 'a\nb\tc\r\nd', '\u202e\u2066\u200f\u061c', '\ufeff\u2028\u2029\ufffe\uffff\u0000\u001f\u007f\u009f', 'x \ud800 y \udc00 z', '\ud83d\ude00 \u00e9 \u00ad \u200b', 'x'.repeat(5000), '',
    // each of the 20 code points that the library did not write until 2026-12-25, alone and all together
    '\u00ad', '\u180e', '\u200b', '\u200c\u200d', '\u2060\u2061\u2062\u2063\u2064\u2065', '\u206a\u206b\u206c\u206d\u206e\u206f', '\ufff9\ufffa\ufffb', 'a\u00adb\u180ec\u200bd\u2060e\u206af\ufff9g',
  ];
  // the rules that can hold such text: a name in the records folder (V-05, T-02), a path (P-15), a line of the settings (S-03), the folder itself for a violation that has no file
  const SHAPES = [
    ['V-05', (text) => ({ kind: 'commit', file: text, rule: 'V-05', detail: 'the detail of a rule of the format is not shown' })],
    ['T-02', (text) => ({ kind: 'commit', file: text, rule: 'T-02', detail: text })],
    ['P-15', (text) => ({ kind: 'commit', file: null, rule: 'P-15', detail: text })],
    ['S-03', (text) => ({ kind: 'commit', file: null, rule: 'S-03', line: 3, detail: text })],
    ['P-17', (text) => ({ kind: 'state', file: '0002-second.md', rule: 'P-17', detail: text })],
  ];

  test('the place and the detail of every violation line are each one code span, the rest is the commit, the rule and its words, and nothing is live outside a span', () => {
    let lines = 0;
    for (const [rule, make] of SHAPES) {
      for (const text of HOSTILE) {
        for (const folder of ['docs/decisions', `docs/${text}`]) {
          if (folder.includes('//') || text === '') continue;
          const violation = { commit: COMMIT, ...make(text) };
          const bullet = bulletsOf([violation], folder);
          const where = rule === 'S-03' ? '.github/record-keeper/settings.yml:3' : violation.file === null ? folder : `${folder}/${violation.file}`;
          const detail = rule === 'V-05' ? '' : violation.detail;
          const place = violation.kind === 'state' ? `the tip ${'e'.repeat(40)}` : COMMIT;
          assert.equal(bullet, `- ${place}: ${spanOf(where)}: [${rule}] ${TEXTS[rule]}${detail === '' ? '' : ` (${spanOf(detail)})`}\n`, `${rule}: ${JSON.stringify(text.slice(0, 40))}`);
          assert.equal(bullet.split('\n').length, 2, 'one line, ended by a line feed');
          assert.deepEqual(liveIn(outsideSpans(bullet.replace(/^- [^:]+: /, ''))), [], `${rule}: ${JSON.stringify(text.slice(0, 40))}`);
          lines++;
        }
      }
    }
    assert.ok(lines > 100, `${lines} lines`);
  });

  test('a violation of the history has the place `the history`, and a text with the characters of the escapes typed by a person is escaped like any other', () => {
    const violation = { commit: COMMIT, kind: 'history', file: null, rule: 'A-01', detail: 'from \\u{40}octocat \\u{60}' };
    assert.equal(bulletsOf([violation]), `- the history: \`docs/decisions\`: [A-01] ${TEXTS['A-01']} (\`from \\u{40}octocat \\u{60}\`)\n`, 'the backslash is not escaped: the escape cannot be undone');
  });

  test('every violation of a key has its own line, in the order of the audit, and the marker and the line that says what the issue is are as they were', () => {
    const names = ['@a.txt', '#1.txt', 'b`c.txt'];
    const violations = names.map((file) => ({ commit: COMMIT, kind: 'commit', file, rule: 'V-05', detail: '' }));
    const [issue] = planAudit(resultOf(violations), [], NOW).issues;
    assert.equal(issue.body.split('\n')[0], '<!-- record-keeper:incident other:V-05 -->');
    assert.equal(issue.body.split('\n')[1], lineFor('V-05', violations), 'the line that says what the issue is is the one of the page');
    assert.equal(issue.body.split('\n\n')[1], names.map((file) => `- ${COMMIT}: ${spanOf(`docs/decisions/${file}`)}: [V-05] ${TEXTS['V-05']}\n`).join(''));
  });

  test('the example of the page, the earlier text and the text now, is what the code writes', () => {
    const section = page.split('**The text of a repository in a violation line.**')[1].split('The first line has')[0];
    const [before, after] = section.split('```\n')[1].split('\n').filter((line) => line !== '');
    const violation = { commit: COMMIT, kind: 'commit', file: '@octocat #12 `x`.txt', rule: 'V-05', detail: '' };
    assert.equal(after, bulletsOf([violation]).replace(COMMIT, '9f2c1d0b...').replace(/\n$/, ''));
    assert.equal(before, `- 9f2c1d0b...: docs/decisions/${violation.file}: [V-05] ${TEXTS['V-05']}`, 'the earlier text wrote the name as it is');
    assert.ok(!after.includes('@octocat') && after.includes('\\u{40}octocat') && after.includes('\\u{60}x\\u{60}'));
  });

  test('an open issue whose violation lines are of the earlier text, with the names as they were, is updated once, with its number and its title, and the next run finds nothing to do', () => {
    const bot = { login: 'github-actions[bot]', type: 'Bot' };
    const violation = { commit: COMMIT, kind: 'commit', file: '@octocat #12 `x`.txt', rule: 'V-05', detail: '' };
    const result = resultOf([violation]);
    const fresh = planAudit(result, [], NOW).issues[0];
    const earlier = fresh.body.replace(bulletsOf([violation]), `- ${COMMIT}: docs/decisions/${violation.file}: [V-05] ${TEXTS['V-05']}\n`);
    assert.notEqual(earlier, fresh.body);
    const once = planAudit(result, [{ number: 11, state: 'open', title: fresh.title, body: earlier, user: bot }], NOW);
    assert.deepEqual(once.issues, [{ action: 'update', key: 'other:V-05', number: 11, title: fresh.title, body: fresh.body }]);
    assert.deepEqual(once.log.map((entry) => [entry.event, entry.key]), [['changed', 'other:V-05']]);
    assert.deepEqual(once.log[0].violations, [{ commit: COMMIT, kind: 'commit', file: '@octocat #12 `x`.txt', rule: 'V-05', detail: '' }], 'the log keeps the real name');
    assert.deepEqual(planAudit(result, [{ number: 11, state: 'open', title: fresh.title, body: fresh.body, user: bot }], NOW).issues, [], 'the second run does nothing');
    assert.deepEqual(planAudit(result, [{ number: 11, state: 'closed', title: fresh.title, body: earlier, user: bot }], NOW).issues.map(({ action }) => action), ['reopen'], 'a closed issue is reopened with the new text only when the violation stands');
  });

  test('the log keeps the real text of a name and of a detail, as it did', () => {
    const violation = { commit: COMMIT, kind: 'commit', file: null, rule: 'S-03', line: 3, detail: 'not yaml #12 see [x](http://example.com)' };
    const plan = planAudit(resultOf([violation]), [], NOW);
    assert.deepEqual(plan.log[0].violations, [{ commit: COMMIT, kind: 'commit', file: null, rule: 'S-03', detail: 'not yaml #12 see [x](http://example.com)' }]);
  });
});

describe('the commands', () => {
  const caseOf = (id) => cases.find((c) => c.id === id);
  const arg = (args, name) => args[args.indexOf(name) + 1];

  test('audit --adopted starts at the commit that adopted the kit, and the result says where', () => {
    const { repo, ids } = built.get('a01-adopted-starts-at-the-settings');
    assert.equal(findAdoption(repo, ids.c3), ids.c2);
    const got = run(['audit', '--repo', repo, '--head', ids.c3, '--adopted']);
    assert.deepEqual(got, { code: 0, stdout: 'audit: 0 violations, 0 excused, 1 commit judged\n', stderr: '' });
    const json = JSON.parse(run(['audit', '--repo', repo, '--head', ids.c3, '--adopted', '--json']).stdout);
    assert.equal(json.from, ids.c2);
    assert.equal(json.judged, 1);
    assert.deepEqual(audit(repo, ids.c3, { from: ids.c2 }), audit(repo, ids.c3, { from: ids.c2 }));
    assert.equal(findAdoption(built.get('a03-no-commit-holds-the-settings').repo, built.get('a03-no-commit-holds-the-settings').ids.c1), null);
  });

  test('audit --json prints the result and exits 0 also when a violation stands', () => {
    const { repo, ids } = built.get('a02-from-the-first-commit-judges-the-same-history');
    const got = run(['audit', '--repo', repo, '--head', ids.c3, '--from', ids.c0, '--json']);
    assert.equal(got.code, 0);
    assert.equal(got.stderr, '');
    const result = JSON.parse(got.stdout);
    assert.deepEqual(Object.keys(result), ['head', 'from', 'folder', 'judged', 'violations', 'excused', 'undone', 'acts', 'cases']);
    assert.deepEqual(result.undone, [], 'the list is there when nothing is undone');
    assert.equal(result.violations.length, 2);
    assert.equal(got.stdout, `${JSON.stringify(result)}\n`);
  });

  test('audit with evidence prints A-03 like any other violation, and without evidence does not judge the acts', () => {
    const c = caseOf('b02-no-owner-approved');
    const { args, ids } = planArguments(c);
    const options = ['audit', '--repo', arg(args, '--repo'), '--head', arg(args, '--head'), '--from', ids.c0];
    const without = run(options);
    assert.deepEqual(without, { code: 0, stdout: 'audit: 0 violations, 0 excused, 1 commit judged\n', stderr: '' });
    const withEvidence = run([...options, '--evidence', arg(args, '--evidence')]);
    assert.equal(withEvidence.code, 1);
    assert.equal(withEvidence.stderr, `${ids.c1.slice(0, 12)}: docs/decisions: [A-03] ${AUDIT_RULES['A-03']} (pin .github/record-keeper.yml: 0 of 1 approvals)\naudit: 1 violation, 0 excused, 1 commit judged\n`);
  });

  test('wrong usage exits 2 with the usage text', () => {
    const { args, ids } = planArguments(caseOf('b02-no-owner-approved'));
    const base = args.slice(1);
    const without = (name) => { const i = base.indexOf(name); return [...base.slice(0, i), ...base.slice(i + 2)]; };
    const wrong = [
      ['audit-plan'], ['audit-plan', ...without('--now')], ['audit-plan', ...without('--issues')], ['audit-plan', ...without('--head')],
      ['audit-plan', ...base, '--now', 'yesterday'], ['audit-plan', ...base.slice(0, -1), '2026-11-10T03:00:00+00:00'], ['audit-plan', ...base, '--adopted'],
      ['audit-plan', ...base, 'extra'], ['audit-plan', ...base, '--wat', 'x'], ['audit-plan', ...base.slice(0, -2), '--now', '2026-02-30T00:00:00Z'],
      ['audit', ...base.filter((x, i) => base[i - 1] !== '--issues' && x !== '--issues' && base[i - 1] !== '--now' && x !== '--now'), '--adopted'],
      ['audit', '--repo', arg(args, '--repo'), '--head', ids.c1, '--from', 'abc', '--adopted'],
      ['audit', '--repo', arg(args, '--repo'), '--head', ids.c1, '--json', 'x'],
    ];
    for (const options of wrong) {
      const got = run(options);
      assert.equal(got.code, 2, options.join(' '));
      assert.match(got.stderr, /^Usage:/, options.join(' '));
    }
  });

  test('a file that cannot be read exits 2 and names the file', () => {
    const { args } = planArguments(caseOf('b02-no-owner-approved'));
    const missing = path.join(scratch, 'no-such-file.json');
    for (const [name, command] of [['--evidence', 'audit-plan'], ['--issues', 'audit-plan'], ['--evidence', 'audit']]) {
      const options = command === 'audit' ? ['audit', '--repo', arg(args, '--repo'), '--head', arg(args, '--head'), '--evidence', missing] : args.map((x, i) => (args[i - 1] === name ? missing : x));
      const got = run(options);
      assert.equal(got.code, 2, `${command} ${name}`);
      assert.match(got.stderr, new RegExp(`^record-keeper: cannot read ${missing.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: `), `${command} ${name}`);
    }
  });

  test('a shallow clone cannot be planned or searched for the adoption', () => {
    const { repo } = built.get('a04-the-settings-are-in-the-first-commit');
    const clone = path.join(scratch, 'shallow');
    git(scratch, ['clone', '-q', '--depth', '1', '--branch', 'c1', `file://${repo}`, clone]);
    const message = 'record-keeper: the repository is a shallow clone: the audit needs the whole history\n';
    assert.equal(run(['audit', '--repo', clone, '--head', 'HEAD', '--adopted']).stderr, message);
    assert.throws(() => findAdoption(clone, 'HEAD'), Unreadable);
    const issues = path.join(scratch, 'none.json');
    fs.writeFileSync(issues, '[]');
    assert.equal(run(['audit-plan', '--repo', clone, '--head', 'HEAD', '--adopted', '--issues', issues, '--now', '2026-11-10T03:00:00Z']).stderr, message);
  });

  test('the readers throw Unreadable, and planAudit works on data alone', () => {
    assert.throws(() => readEvidence(Buffer.from('[')), Unreadable);
    assert.throws(() => readIssues(Buffer.from('{}')), Unreadable);
    assert.equal(readEvidence(Buffer.from('{}')).size, 0);
    assert.deepEqual(readIssues(Buffer.from('[[{"number":3,"state":"open","title":"t","body":null,"user":null}],[]]')), [{ number: 3, state: 'open', title: 't', body: '', user: null }]);
    const result = { head: 'h', from: null, folder: 'docs/decisions', judged: 0, violations: [], excused: [] };
    assert.deepEqual(planAudit(result, [], '2026-11-10T03:00:00Z'), { run: { at: '2026-11-10T03:00:00Z', head: 'h', from: null, judged: 0, violations: 0, excused: 0 }, failed: false, issues: [], log: [] });
  });
});

describe('the approvals that are carried (the cases k01 to k17, with k12a and k12b)', () => {
  const group = cases.filter((c) => /^k\d\d[ab]?-/.test(c.id));
  const violationsOf = (c) => c.expect.plan.run.violations;

  test('the group is there, and shows both outcomes: no violation for a merge commit whose approved commit is in the history, A-03 otherwise', () => {
    assert.ok(group.length >= 19, `${group.length} cases`);
    assert.ok(group.some((c) => violationsOf(c) === 0));
    assert.ok(group.some((c) => violationsOf(c) > 0));
    assert.equal(violationsOf(cases.find((c) => c.id === 'k01-a-merge-commit-carries-the-approval')), 0);
    assert.equal(violationsOf(cases.find((c) => c.id === 'k02-the-same-with-head-is-not-met')), 1);
    assert.equal(violationsOf(cases.find((c) => c.id === 'k13-a-squash-merge-whose-commits-are-not-in-the-clone')), 1);
  });

  test('the same history and the same reviews with head and with change differ only in the settings of the first parent', () => {
    const [carried, plain] = ['k01-a-merge-commit-carries-the-approval', 'k02-the-same-with-head-is-not-met'].map((id) => cases.find((c) => c.id === id));
    assert.deepEqual(carried.evidence, plain.evidence);
    const settings = (c) => c.commits[0].changes.find((change) => change.write === '.github/record-keeper/settings.yml').content;
    assert.equal(settings(carried), `${settings(plain)}approval-covers: change\n`);
    assert.deepEqual(carried.commits.slice(1), plain.commits.slice(1));
  });

  test('every case of the group is a violation of A-03 or none, but the one of the clock, which is P-13', () => {
    for (const c of group) {
      const rules = new Set(c.expect.plan.issues.map(({ title }) => /\[(A-\d\d|P-\d\d)\]/.exec(title)?.[1]));
      assert.ok([...rules].every((rule) => rule === (c.id.startsWith('k12b-') ? 'P-13' : 'A-03')), `${c.id}: ${[...rules]}`);
    }
  });
});
