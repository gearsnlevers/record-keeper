// The audit (docs/audit.md): the histories of test/fixtures/audit, rebuilt with git fast-import, and the command `audit`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before, describe } from 'node:test';
import { fileURLToPath } from 'node:url';
import { AUDIT_RULES, Unreadable, audit, run } from '../record-keeper.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const { histories } = JSON.parse(fs.readFileSync(path.join(root, 'test/fixtures/audit/cases.json'), 'utf8'));
const page = fs.readFileSync(path.join(root, 'docs/audit.md'), 'utf8');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'record-keeper-audit-'));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const CLEAN = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
const git = (cwd, args, input) => {
  const result = spawnSync('git', args, { cwd, input, env: { ...CLEAN, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } });
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.toString('utf8').trim();
};
const data = (text) => Buffer.concat([Buffer.from(`data ${Buffer.byteLength(text)}\n`), Buffer.from(text), Buffer.from('\n')]);
const GITLINK = '0123456789012345678901234567890123456789';

function applyChanges(tree, changes) {
  const out = new Map(tree);
  for (const change of changes) {
    if (change.write !== undefined) out.set(change.write, [change.mode ?? '100644', change.content]);
    else if (change.remove !== undefined) out.delete(change.remove);
    else if (change.symlink !== undefined) out.set(change.symlink, ['120000', change.target]);
    else if (change.submodule !== undefined) out.set(change.submodule, ['160000', GITLINK]);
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
  for (const [entryPath, [mode, content]] of [...tree].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (mode === '160000') out.push(Buffer.from(`M 160000 ${content} ${entryPath}\n`));
    else out.push(Buffer.from(`M ${mode} inline ${entryPath}\n`), data(content));
  }
  return Buffer.concat(out);
}

/** Builds the repository of a history; returns { repo, ids } with the id of each commit by its label. */
function build(history) {
  const repo = path.join(scratch, `${history.id}.git`);
  git(scratch, ['init', '-q', '--bare', repo]);
  const trees = new Map();
  const ids = {};
  for (const commit of history.commits) {
    const before = commit.parents.length > 0 ? trees.get(commit.parents[0]) : new Map();
    trees.set(commit.id, applyChanges(before, commit.changes));
    git(repo, ['fast-import', '--quiet'], stream(commit.id, trees.get(commit.id), commit.message, commit.parents));
    ids[commit.id] = git(repo, ['rev-parse', commit.id]);
  }
  return { repo, ids };
}

const fillIds = (text, ids) => text.replace(/@([a-z0-9]+)@/g, (_, label) => ids[label]);
/** The option of a history (a label, @label@, or a literal id) as the id. */
const resolve = (value, ids) => (value === null || value === undefined ? undefined : /^@.+@$/.test(value) ? ids[value.slice(1, -1)] : (ids[value] ?? value));
const labelOf = (ids, id) => Object.keys(ids).find((label) => ids[label] === id);

const built = new Map();
before(() => {
  for (const history of histories) built.set(history.id, build(history));
});

describe('the histories of the page', () => {
  for (const history of histories) {
    test(`${history.id}: ${history.expect.violations.map((v) => v.rule).join(' ') || 'nothing'}${history.expect.undone.length > 0 ? `; undone: ${history.expect.undone.map((v) => v.rule).join(' ')}` : ''}`, () => {
      const { repo, ids } = built.get(history.id);
      const head = ids[history.head ?? history.commits.at(-1).id];
      const got = audit(repo, head, { from: resolve(history.from, ids), since: resolve(history.since, ids) });
      const swap = (text) => text.replace(/\b[0-9a-f]{40}\b/g, (id) => (labelOf(ids, id) ? `@${labelOf(ids, id)}@` : id));
      const at = (violation) => ({ commit: labelOf(ids, violation.commit), kind: violation.kind, file: violation.file, rule: violation.rule, detail: /^V-/.test(violation.rule) ? '' : swap(violation.detail), ...(violation.line ? { line: violation.line } : {}), paths: violation.paths });
      assert.equal(got.judged, history.expect.judged, history.note);
      assert.deepEqual(got.violations.map(at), history.expect.violations, history.note);
      assert.deepEqual(got.excused.map((violation) => ({ ...at(violation), note: { ...violation.note, case: swap(violation.note.case) } })), history.expect.excused, history.note);
      assert.deepEqual(got.undone.map(at), history.expect.undone, history.note);
      assert.deepEqual(got.acts.map((act) => ({ commit: labelOf(ids, act.commit), kind: act.kind, path: act.path, pull: act.pull, ...(act.sameChange === undefined ? {} : { sameChange: act.sameChange.map((id) => labelOf(ids, id)).sort() }) })), history.expect.acts, history.note);
      assert.deepEqual(got.cases.map((cited) => ({ commit: labelOf(ids, cited.commit), kind: cited.kind, number: cited.number })), history.expect.cases, history.note);
      assert.equal(got.head, head);
    });
  }

  test('the ids of the histories are unique', () => {
    assert.equal(new Set(histories.map((h) => h.id)).size, histories.length);
  });

  test('every rule of the audit is shown by a history', () => {
    const rules = new Set(histories.flatMap((h) => h.expect.violations.concat(h.expect.excused).map((v) => v.rule)));
    for (const rule of Object.keys(AUDIT_RULES)) if (rule !== 'A-03') assert.ok(rules.has(rule), rule); // A-03 needs evidence: test/fixtures/audit-effects
    const kinds = new Set(histories.flatMap((h) => h.expect.violations.map((v) => v.kind)));
    assert.deepEqual([...kinds].sort(), ['commit', 'history', 'register', 'state']);
  });

  test('the rules of the audit are on the page', () => {
    for (const rule of Object.keys(AUDIT_RULES)) assert.ok(page.includes(`| ${rule} |`), rule);
  });
});

describe('the command audit', () => {
  const history = (id) => {
    const { repo, ids } = built.get(id);
    const meta = histories.find((h) => h.id === id);
    const options = [];
    if (meta.from) options.push('--from', resolve(meta.from, ids));
    if (meta.since) options.push('--since', resolve(meta.since, ids));
    return { args: ['audit', '--repo', repo, '--head', ids[meta.head ?? meta.commits.at(-1).id], ...options], ids, repo };
  };

  test('no violation: exit 0, the count on the standard output', () => {
    assert.deepEqual(run(history('h02-from-the-first-commit').args), { code: 0, stdout: 'audit: 0 violations, 0 excused, 2 commits judged\n', stderr: '' });
    assert.deepEqual(run(history('h26-since-is-the-head').args).stderr.split('\n').at(-2), 'audit: 1 violation, 0 excused, 0 commits judged');
  });

  test('a violation of a record: the first twelve digits of the commit, the path, the rule, what is wrong and the detail', () => {
    const { args, ids } = history('h03-direct-edit-of-a-sealed-record');
    const got = run(args);
    assert.equal(got.code, 1);
    assert.equal(got.stdout, '');
    assert.equal(got.stderr, `${ids.c1.slice(0, 12)}: docs/decisions/0002-second.md: [P-02] is sealed and its text has changed (line 17)\n`
      + `${ids.c1.slice(0, 12)}: docs/decisions/0002-second.md: [P-06] says it is accepted and has no seal that verifies (seal does not match)\n`
      + 'audit: 2 violations, 0 excused, 1 commit judged\n');
  });

  test('a violation with no record names the folder; one of the settings names the file and the line; the tip and the history have their own words', () => {
    const folder = run(history('h30-a-workflow-that-names-the-check').args);
    assert.match(folder.stderr, /^[0-9a-f]{12}: docs\/decisions: \[P-15\] .*\(\.github\/workflows\/fake\.yml\)\n/);
    const settings = run(history('h29-a-problem-of-the-settings').args);
    assert.match(settings.stderr, /^[0-9a-f]{12}: \.github\/record-keeper\/settings\.yml:1: \[S-05\] .*\(branches\)\n/);
    const tip = run(history('h25-since-skips-the-commits-up-to-it').args);
    assert.match(tip.stderr, /^tip: docs\/decisions\/0002-second\.md: \[P-19\] is accepted and has an applies-to item that no file matches \(README\.md\)\n/);
    const rewritten = run(history('h10-the-start-is-unknown').args);
    assert.match(rewritten.stderr, new RegExp(`^history: docs/decisions: \\[A-01\\] ${AUDIT_RULES['A-01'].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\(from 1{40}\\)\\n`));
  });

  test('an excused violation is counted apart and not printed', () => {
    const got = run(history('h13-excused-by-the-commit').args);
    assert.deepEqual(got, { code: 0, stdout: 'audit: 0 violations, 1 excused, 2 commits judged\n', stderr: '' });
  });

  test('an undone violation is counted apart, after the excused, and not printed; only what stands makes the exit status 1', () => {
    assert.deepEqual(run(history('h68-a-stray-file-added-and-removed').args), { code: 0, stdout: 'audit: 0 violations, 0 excused, 1 undone, 2 commits judged\n', stderr: '' });
    assert.deepEqual(run(history('h04-the-edit-is-reverted').args), { code: 0, stdout: 'audit: 0 violations, 0 excused, 2 undone, 2 commits judged\n', stderr: '' });
    assert.deepEqual(run(history('h77-an-excused-violation-is-not-also-undone').args), { code: 0, stdout: 'audit: 0 violations, 1 excused, 2 undone, 3 commits judged\n', stderr: '' });
    const mixed = run(history('h64-the-revert-of-a-record-undoes-the-violation-and-adds-p-01').args);
    assert.equal(mixed.code, 1);
    assert.equal(mixed.stdout, '');
    const lines = mixed.stderr.split('\n');
    assert.equal(lines.length, 3, 'the line of the violation that stands and the count: the one that is undone has no line');
    assert.match(lines[0], /^[0-9a-f]{12}: docs\/decisions\/0007-seventh\.md: \[P-01\] /);
    assert.equal(lines[1], 'audit: 1 violation, 0 excused, 1 undone, 2 commits judged');
  });

  test('the count line is the one that it was when nothing is undone, whatever stands or is excused', () => {
    for (const [id, line] of [['h03-direct-edit-of-a-sealed-record', 'audit: 2 violations, 0 excused, 1 commit judged'], ['h13-excused-by-the-commit', 'audit: 0 violations, 1 excused, 2 commits judged'], ['h26-since-is-the-head', 'audit: 1 violation, 0 excused, 0 commits judged']]) {
      const got = run(history(id).args);
      assert.equal(got.code === 0 ? got.stdout : got.stderr.split('\n').at(-2) + '\n', `${line}\n`, id);
    }
  });

  test('wrong usage and unreadable input exit 2', () => {
    const { repo, ids } = history('h01-clean-history-judged-from-the-root');
    const head = ids.c2;
    const cases = [
      ['audit'], ['audit', '--repo', repo], ['audit', '--head'], ['audit', '--repo', repo, '--head', head, 'extra'], ['audit', '--repo', repo, '--head', head, '--wat', 'x'],
      ['audit', '--repo', repo, '--head', head, '--from', 'abc'], ['audit', '--repo', repo, '--head', head, '--from', ids.c0.toUpperCase()], ['audit', '--repo', repo, '--head', head, '--since', ids.c0.slice(1)],
      ['audit', '--repo', repo, '--head', head, '--since', `${ids.c0}0`], ['audit', '--repo', repo, '--head', head, '--from', 'main'], ['audit', '--repo', repo, '--head', head, '--from', ''],
    ];
    for (const args of cases) {
      const got = run(args);
      assert.equal(got.code, 2, args.join(' '));
      assert.match(got.stderr, /^Usage:/, args.join(' '));
    }
    for (const bad of ['no-such-branch', '-x', '']) {
      const got = run(['audit', '--repo', repo, '--head', bad]);
      assert.equal(got.code, 2, bad);
      assert.match(got.stderr, /^record-keeper: |^Usage:/, bad);
    }
    assert.equal(run(['audit', '--repo', scratch, '--head', 'HEAD']).code, 2);
    assert.throws(() => audit(scratch, 'HEAD'), Unreadable);
  });

  test('a commit id is forty or sixty-four lower case hexadecimal digits: digits only, letters only, and both are ids', () => {
    const { repo, ids } = history('h01-clean-history-judged-from-the-root');
    for (const id of ['1'.repeat(40), 'a'.repeat(40), 'f0'.repeat(20), '1'.repeat(64), 'a'.repeat(64), '9f'.repeat(32)]) {
      for (const option of ['--from', '--since']) {
        const got = run(['audit', '--repo', repo, '--head', ids.c2, option, id]);
        assert.equal(got.code, 1, `${option} ${id}`);
        assert.match(got.stderr, new RegExp(`^history: .*\\[A-01\\].*\\(${option.slice(2)} ${id}\\)\n`), `${option} ${id}`);
      }
    }
    for (const id of ['1'.repeat(39), '1'.repeat(41), '1'.repeat(63), '1'.repeat(65), `${'1'.repeat(39)}g`, `${'1'.repeat(39)}A`, `${'1'.repeat(39)}-`, ` ${'1'.repeat(40)}`]) {
      assert.equal(run(['audit', '--repo', repo, '--head', ids.c2, '--from', id]).code, 2, id);
    }
  });

  test('a shallow clone cannot be audited: its first commit would look like one that adds everything', () => {
    const { repo, ids } = history('h01-clean-history-judged-from-the-root');
    const clone = path.join(scratch, 'shallow');
    git(scratch, ['clone', '-q', '--depth', '1', '--branch', 'c2', `file://${repo}`, clone]);
    const got = run(['audit', '--repo', clone, '--head', 'HEAD']);
    assert.equal(got.code, 2);
    assert.equal(got.stderr, 'record-keeper: the repository is a shallow clone: the audit needs the whole history\n');
    assert.ok(ids.c2);
  });

  test('the usage text lists the command', () => {
    assert.match(run(['--help']).stdout, /record-keeper\.mjs audit --head <revision> \[--from <commit> \| --adopted\] \[--since <commit>\]/);
  });

  test('a real process: the exit code and the streams', () => {
    const { args } = history('h03-direct-edit-of-a-sealed-record');
    const result = spawnSync(process.execPath, [path.join(root, 'record-keeper.mjs'), ...args], { env: CLEAN });
    assert.equal(result.status, 1);
    assert.match(result.stderr.toString(), /\[P-02\].*\n.*\[P-06\].*\naudit: 2 violations, 0 excused, 1 commit judged\n$/);
    const clean = spawnSync(process.execPath, [path.join(root, 'record-keeper.mjs'), ...history('h02-from-the-first-commit').args], { env: CLEAN });
    assert.equal(clean.status, 0);
  });

  test('the repository is not changed: no object, no ref', () => {
    const { repo, args } = history('h13-excused-by-the-commit');
    const before = git(repo, ['count-objects', '-v']) + git(repo, ['for-each-ref']);
    run(args);
    assert.equal(git(repo, ['count-objects', '-v']) + git(repo, ['for-each-ref']), before);
  });
});

describe('the violations that are undone (docs/revert.md)', () => {
  const undone = histories.flatMap((h) => h.expect.undone.map((v) => ({ ...v, history: h.id })));

  test('the histories show an undone violation of a commit and one of the register, every one with paths; the kinds that have no path are never undone', () => {
    assert.ok(undone.length >= 20);
    assert.deepEqual([...new Set(undone.map((v) => v.kind))].sort(), ['commit', 'register']);
    for (const v of undone) assert.ok(v.paths.length > 0, `${v.history} ${v.rule}`);
    for (const h of histories) {
      for (const v of [...h.expect.violations, ...h.expect.excused, ...h.expect.undone]) {
        assert.deepEqual(v.paths, [...v.paths].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))), `${h.id}: paths are sorted by bytes`);
        if (v.kind === 'state' || v.kind === 'history') assert.deepEqual(v.paths, [], `${h.id}: ${v.kind} has no path`);
      }
    }
  });

  test('the rules that a history shows undone are rules of a record, of the register, of the settings, of a workflow and of another folder', () => {
    const rules = new Set(undone.map((v) => v.rule));
    for (const rule of ['P-02', 'P-06', 'P-01', 'V-08', 'V-05', 'V-32', 'T-01', 'T-03', 'A-02', 'S-05']) assert.ok(rules.has(rule), rule);
  });

  test('a violation has its paths after its detail, and after its line when it has one; a note comes after the paths', () => {
    const keys = (id, list) => {
      const { repo, ids } = built.get(id);
      const meta = histories.find((h) => h.id === id);
      return audit(repo, ids[meta.head ?? meta.commits.at(-1).id], { from: resolve(meta.from, ids) })[list].map((v) => Object.keys(v));
    };
    assert.deepEqual(keys('h03-direct-edit-of-a-sealed-record', 'violations')[0], ['commit', 'kind', 'file', 'rule', 'detail', 'paths']);
    assert.deepEqual(keys('h29-a-problem-of-the-settings', 'violations')[0], ['commit', 'kind', 'file', 'rule', 'detail', 'line', 'paths']);
    assert.deepEqual(keys('h13-excused-by-the-commit', 'excused')[0], ['commit', 'kind', 'file', 'rule', 'detail', 'paths', 'note']);
    assert.deepEqual(keys('h04-the-edit-is-reverted', 'undone')[0], ['commit', 'kind', 'file', 'rule', 'detail', 'paths']);
    assert.deepEqual(keys('h10-the-start-is-unknown', 'violations')[0], ['commit', 'kind', 'file', 'rule', 'detail', 'paths']);
  });

  test('the state of a path is its mode and its object: the content that comes back with another mode is not back, a folder is not an absent path, a path absent twice is the same', () => {
    const shape = (id) => histories.find((h) => h.id === id).expect;
    assert.deepEqual(shape('h72-the-content-comes-back-and-the-mode-does-not').undone, []);
    assert.deepEqual(shape('h72-the-content-comes-back-and-the-mode-does-not').violations.map((v) => [v.commit, v.rule]), [['c1', 'T-01'], ['c2', 'T-01']], 'the violation of the first commit stands, and the second commit has the same violation of its own');
    assert.equal(shape('h73-the-content-and-the-mode-come-back').undone.length, 1);
    assert.equal(shape('h80-a-folder-is-not-absent').undone.length, 0);
    assert.equal(shape('h68-a-stray-file-added-and-removed').undone.length, 1);
  });

  test('a violation of a commit before the tip is judged by the tip: the later commits on its paths take part, the ones on other paths do not', () => {
    const shape = (id) => histories.find((h) => h.id === id).expect;
    assert.deepEqual(shape('h70-the-newest-of-two-edits-is-reverted').undone.map((v) => v.commit), ['c2']);
    assert.deepEqual(shape('h69-a-stray-file-added-edited-and-removed').undone.map((v) => v.commit), ['c1']);
    assert.deepEqual(shape('h69-a-stray-file-added-edited-and-removed').violations.map((v) => v.commit), ['c2']);
  });
});

describe('the paths of a violation that has more than one, and the rules that name paths of other files (docs/revert.md)', () => {
  const shape = (id) => histories.find((h) => h.id === id).expect;
  const rulesOf = (list) => list.map((v) => v.rule).sort();

  test('a violation with two paths is undone only when both are back: one restored record leaves the gap and the two rows standing, two restored undo all of them', () => {
    const one = shape('h83-two-records-are-deleted-and-one-is-restored');
    assert.deepEqual(one.undone.map((v) => [v.rule, v.paths.length]), [['P-01', 1]]);
    assert.deepEqual(rulesOf(one.violations), ['P-01', 'V-08', 'V-32', 'V-32']);
    for (const v of one.violations.filter((q) => q.rule === 'V-08' || q.rule === 'V-32')) assert.equal(v.paths.length, 2, `${v.rule} concerns both records`);
    const both = shape('h84-two-records-are-deleted-and-both-are-restored');
    assert.deepEqual(both.violations, []);
    assert.deepEqual(rulesOf(both.undone), ['P-01', 'P-01', 'V-08', 'V-32', 'V-32']);
  });

  test('the paths of T-03 are the ones under the other folder: a file next to it and a file in a folder that begins with its name are not among them', () => {
    const history = histories.find((h) => h.id === 'h85-the-paths-of-a-second-folder-end-at-its-name');
    const added = history.commits.find((c) => c.id === 'c1').changes.map((change) => change.write).sort();
    assert.deepEqual(added, ['docs/adr-x/notes.txt', 'docs/adr.md', 'docs/adr/README.md']);
    assert.deepEqual(history.expect.undone.map((v) => [v.rule, v.detail, v.paths]), [['T-03', 'docs/adr', ['docs/adr/README.md']]]);
    const { repo, ids } = built.get(history.id);
    const got = audit(repo, ids.c2, { from: ids.c0 });
    assert.deepEqual(got.undone.map((v) => v.paths), [['docs/adr/README.md']]);
    assert.deepEqual(got.violations, []);
  });

  test('the path of T-02 is the attribute file that the commit changed, at any depth, when the commit did not change the record; the record itself when it did', () => {
    const paths = (id, list) => shape(id)[list].map((v) => [v.rule, v.paths]);
    assert.deepEqual(paths('h86-an-attribute-file-at-the-root-is-added-and-removed', 'undone'), [['T-02', ['.gitattributes']]]);
    assert.deepEqual(paths('h87-an-attribute-file-above-the-folder-is-added-and-removed', 'undone'), [['T-02', ['docs/.gitattributes']]]);
    assert.deepEqual(paths('h88-an-attribute-file-that-stays-keeps-the-violation', 'violations'), [['T-02', ['.gitattributes']]]);
    assert.deepEqual(paths('h89-the-attribute-file-of-the-records-folder-and-a-stray-file', 'undone'), [['T-02', ['docs/decisions/.gitattributes']]]);
    assert.deepEqual(paths('h89-the-attribute-file-of-the-records-folder-and-a-stray-file', 'violations'), [['V-05', ['docs/decisions/notes.txt']]]);
    assert.deepEqual(paths('h90-a-record-that-the-commit-changed-keeps-its-file', 'undone'), [['T-02', ['docs/decisions/0003-third.md']]]);
    assert.deepEqual(paths('h90-a-record-that-the-commit-changed-keeps-its-file', 'violations'), [['T-02', ['docs/decisions/0003-third.md']]]);
  });

  test('a commit that changes two attribute files has both as the paths of T-02: not undone while one is left, undone when both are gone; the commit that removes the first has a violation of its own', () => {
    const one = histories.find((h) => h.id === 'h91-two-attribute-files-and-one-is-removed');
    assert.deepEqual(one.expect.undone, []);
    assert.deepEqual(one.expect.violations.map((v) => [v.commit, v.rule, v.paths]), [['c1', 'T-02', ['.gitattributes', 'docs/.gitattributes']], ['c2', 'T-02', ['.gitattributes']]]);
    const all = histories.find((h) => h.id === 'h92-two-attribute-files-and-both-are-removed');
    assert.deepEqual(all.expect.undone.map((v) => [v.commit, v.rule, v.paths]), [['c1', 'T-02', ['.gitattributes', 'docs/.gitattributes']]]);
    assert.deepEqual(all.expect.violations.map((v) => [v.commit, v.rule, v.paths]), [['c2', 'T-02', ['.gitattributes']]]);
    for (const [history, tip] of [[one, 'c2'], [all, 'c3']]) {
      const { repo, ids } = built.get(history.id);
      const got = audit(repo, ids[tip], { from: ids.c0 });
      assert.deepEqual(got.violations.concat(got.undone).find((v) => v.commit === ids.c1).paths, ['.gitattributes', 'docs/.gitattributes'], history.id);
    }
  });

  test('an attribute file that a commit adds is not a path of a violation that is not about an attribute: removing it does not undo the deletion of a record', () => {
    const history = histories.find((h) => h.id === 'h93-an-attribute-file-is-not-the-path-of-a-deleted-record');
    assert.deepEqual(history.commits.find((c) => c.id === 'c1').changes.filter((change) => change.write).map((change) => [change.write, change.content]), [['.gitattributes', '* text=auto\n']]);
    assert.deepEqual(history.expect.undone, []);
    assert.deepEqual(history.expect.violations.map((v) => [v.rule, v.paths]).sort(), [['P-01', ['docs/decisions/0003-third.md']], ['V-08', ['docs/decisions/0003-third.md']], ['V-32', ['docs/decisions/0003-third.md']]]);
    const { repo, ids } = built.get(history.id);
    const got = audit(repo, ids.c2, { from: ids.c0 });
    assert.deepEqual(got.undone, []);
    assert.deepEqual(got.violations.map((v) => v.paths), [['docs/decisions/0003-third.md'], ['docs/decisions/0003-third.md'], ['docs/decisions/0003-third.md']]);
  });
});

describe('the setting shared-changes', () => {
  const judged = (id) => {
    const { repo, ids } = built.get(id);
    const meta = histories.find((h) => h.id === id);
    const got = audit(repo, ids[meta.head ?? meta.commits.at(-1).id], { from: resolve(meta.from, ids) });
    return { got, ids, repo, meta };
  };
  const shape = (id) => {
    const { got, ids } = judged(id);
    return got.violations.map((violation) => [labelOf(ids, violation.commit), violation.file, violation.rule]);
  };

  test('allow in the settings of the first parent of a commit: a change in the shared folder is not a violation', () => {
    assert.deepEqual(shape('h50-shared-changes-allow-at-the-base'), []);
    assert.equal(judged('h50-shared-changes-allow-at-the-base').got.judged, 3);
  });

  test('refuse, no key, and no settings at the first parent: the same change is P-08', () => {
    for (const id of ['h51-shared-changes-refuse-at-the-base', 'h52-shared-changes-no-key-at-the-base', 'h53-shared-changes-no-settings-at-the-base']) {
      assert.deepEqual(shape(id), [['c1', 'shared/0001-shared.md', 'P-08']], id);
    }
  });

  test('each commit is judged by the settings of its first parent: the commit that adds allow is refused, the next one is not; the commit that takes it away is not, the next one is', () => {
    assert.deepEqual(shape('h54-shared-changes-allow-and-the-edit-in-one-commit'), [['c1', 'shared/0001-shared.md', 'P-08']]);
    assert.deepEqual(shape('h55-shared-changes-allow-taken-away-and-the-edit-in-one-commit'), [['c2', 'shared/0002-new.md', 'P-08']]);
  });

  test('the settings of the tip take no part, and a merge commit is judged by its first parent', () => {
    const { got, ids } = judged('h57-shared-changes-allow-in-a-merge-commit-is-judged-by-the-first-parent');
    assert.deepEqual(got.violations, []);
    assert.deepEqual(got.acts.map((act) => [labelOf(ids, act.commit), act.kind]), [['c3', 'settings']]);
  });

  test('allow takes away P-08 and nothing else', () => {
    assert.deepEqual(shape('h56-shared-changes-allow-leaves-the-other-rules'), [['c1', '0002-second.md', 'P-02'], ['c1', '0002-second.md', 'P-06']]);
  });

  test('the command: exit 0 for the allowed history, and the line of P-08 for the refused one', () => {
    const args = (id) => {
      const { repo, ids, meta } = judged(id);
      return ['audit', '--repo', repo, '--head', ids[meta.head ?? meta.commits.at(-1).id], '--from', resolve(meta.from, ids)];
    };
    assert.deepEqual(run(args('h50-shared-changes-allow-at-the-base')), { code: 0, stdout: 'audit: 0 violations, 0 excused, 3 commits judged\n', stderr: '' });
    const refused = run(args('h51-shared-changes-refuse-at-the-base'));
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /^[0-9a-f]{12}: docs\/decisions\/shared\/0001-shared\.md: \[P-08\] is in the shared folder, which this version does not check\naudit: 1 violation, 0 excused, 1 commit judged\n$/);
  });
});

// What a later commit does to a violation (docs/revert.md): the audit judges every commit against its first parent, again on every run, and a violation of a commit or of the register
// whose paths are, at the tip, as they were at the first parent of the commit is undone. The revert is a commit like any other, and it is judged as one. The histories are h64 to h67 of the fixtures.
describe('what a later commit does to a violation', () => {
  const judged = (id, head, { from = 'c0' } = {}) => {
    const { repo, ids } = built.get(id);
    const got = audit(repo, ids[head], { from: ids[from] });
    const shape = (list) => list.map((violation) => [labelOf(ids, violation.commit), violation.kind, violation.file, violation.rule, violation.detail]);
    return { got, ids, shape: shape(got.violations), undone: shape(got.undone) };
  };

  test('the revert of a commit that added a record with no seal undoes the violation of that commit, and has its own: P-01, a record is never removed', () => {
    const before = judged('h64-the-revert-of-a-record-undoes-the-violation-and-adds-p-01', 'c1');
    assert.deepEqual(before.shape, [['c1', 'commit', '0007-seventh.md', 'P-06', 'no seal']]);
    assert.deepEqual(before.undone, []);
    const after = judged('h64-the-revert-of-a-record-undoes-the-violation-and-adds-p-01', 'c2');
    assert.deepEqual(after.shape, [['c2', 'commit', '0007-seventh.md', 'P-01', '']], 'undoing is not hiding: the revert is judged, and it has a violation of its own');
    assert.deepEqual(after.undone, [['c1', 'commit', '0007-seventh.md', 'P-06', 'no seal']]);
    assert.equal(after.got.excused.length, 0);
  });

  test('the revert of a change of the settings undoes the violation of the settings', () => {
    assert.deepEqual(judged('h65-the-revert-of-a-change-of-the-settings-undoes-the-violation', 'c1').shape, [['c1', 'commit', null, 'S-05', 'branches']]);
    const after = judged('h65-the-revert-of-a-change-of-the-settings-undoes-the-violation', 'c2');
    assert.deepEqual(after.shape, []);
    assert.deepEqual(after.undone, [['c1', 'commit', null, 'S-05', 'branches']]);
  });

  test('a seal that comes later does not take away the violation at the commit that accepted the record with no seal', () => {
    const accepted = judged('h66-sealing-a-record-later-keeps-the-violation-at-its-commit', 'c1');
    const sealed = judged('h66-sealing-a-record-later-keeps-the-violation-at-its-commit', 'c2');
    assert.deepEqual(accepted.shape, [['c1', 'commit', '0003-third.md', 'P-06', 'no seal']]);
    assert.deepEqual(sealed.shape, accepted.shape, 'the tip has the seal, and the violation of the commit is the same');
    assert.deepEqual(sealed.undone, [], 'the record is not as it was before the commit: the violation is not undone');
  });

  test('a violation of the tip, which no commit reported, closes when the tip is fixed', () => {
    const open = judged('h67-a-violation-of-the-tip-closes-when-the-tip-is-fixed', 'c0');
    assert.deepEqual(open.shape, [['c0', 'state', '0003-third.md', 'P-06', 'no seal']]);
    assert.deepEqual(open.undone, [], 'a violation of the tip is never undone: it has no commit');
    const fixed = judged('h67-a-violation-of-the-tip-closes-when-the-tip-is-fixed', 'c1');
    assert.deepEqual(fixed.shape, []);
    assert.deepEqual(fixed.undone, [], 'it closes because the tip does not have it, not because it was undone');
    assert.equal(fixed.got.excused.length, 0);
  });

  test('only a note that names the commit takes the violation away (h47: the record is accepted with no seal, and a note cites that commit)', () => {
    const { repo, ids } = built.get('h47-a-note-excuses-an-acceptance-without-a-seal');
    const got = audit(repo, ids.c2, { from: ids.c0 });
    assert.deepEqual(got.violations, []);
    assert.deepEqual(got.excused.map((violation) => [labelOf(ids, violation.commit), violation.rule, violation.detail]), [['c1', 'P-06', 'no seal']]);
    assert.deepEqual(got.undone, []);
  });

  test('a note does not excuse a violation of the tip', () => {
    const { repo, ids } = built.get('h46-a-note-cannot-excuse-the-state-of-the-tip');
    const got = audit(repo, ids.c2, { from: ids.c0, since: ids.c1 });
    assert.deepEqual(got.violations.map((violation) => [violation.kind, violation.rule]), [['state', 'P-19']]);
    assert.equal(got.excused.length, 0);
  });
});
