// The revert plan (docs/revert.md): the cases of test/fixtures/revert, rebuilt with git fast-import, and the command `revert-plan`, the lines that `audit-plan`
// adds to an incident issue, and what the plan does to the repository it reads (nothing but new loose objects).
import assert from 'node:assert/strict';
import childProcess, { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test, { after, before, describe } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as kit from '../record-keeper.mjs';

// a namespace import: a name that the code does not export (yet) is undefined and fails the tests that use it, not the loading of the file
const { REVERT_LINES_MAX, SETTINGS_PATH, Unreadable, audit, incidentLines, openCommit, planAudit, planReverts, readEvidence, run } = kit;

const root = fileURLToPath(new URL('..', import.meta.url));
const { cases } = JSON.parse(fs.readFileSync(path.join(root, 'test/fixtures/revert/cases.json'), 'utf8'));
const page = fs.readFileSync(path.join(root, 'docs/revert.md'), 'utf8');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'record-keeper-revert-'));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const NOW = '2026-11-10T03:00:00Z';
const CLEAN = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
const IDENTITY = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
const git = (cwd, args, input, env = {}) => {
  const result = spawnSync('git', args, { cwd, input, env: { ...CLEAN, ...IDENTITY, ...env }, maxBuffer: 1 << 28 });
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.toString('utf8').trim();
};
const data = (text) => Buffer.concat([Buffer.from(`data ${Buffer.byteLength(text)}\n`), Buffer.from(text), Buffer.from('\n')]);
const bytes = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));
const BOT = 'github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com>';

/**
 * The commit that the plan builds, made by hand from the fields that docs/revert.md names ("What the program reads"): one parent, the tip; the tree that the check judged; the
 * subject `revert: <12 hex digits of the commit>`; the author and the committer the bot, at the committer time of the tip as its object writes it (seconds and time zone), which is read here from the commit object. The code of
 * the kit takes no part: the answer to `built.commit` is what these lines make.
 */
function byHand(repo, tip, tree, commit) {
  const header = git(repo, ['cat-file', 'commit', tip]).split('\n\n')[0];
  const when = /^committer .*> (\d+ [+-]\d{4})$/m.exec(header)[1];
  const env = { GIT_AUTHOR_NAME: 'github-actions[bot]', GIT_AUTHOR_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com', GIT_COMMITTER_NAME: 'github-actions[bot]', GIT_COMMITTER_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com', GIT_AUTHOR_DATE: `@${when}`, GIT_COMMITTER_DATE: `@${when}` };
  return git(repo, ['-c', 'commit.gpgsign=false', 'commit-tree', tree, '-p', tip, '-m', `revert: ${commit.slice(0, 12)}`], undefined, env);
}

/** A path as `git fast-import` reads it: as it is, or in quotes when it begins with a quote or holds a line feed. */
function quoted(entryPath) {
  if (!entryPath.startsWith('"') && !entryPath.includes('\n')) return Buffer.from(entryPath);
  let out = '"';
  for (const byte of Buffer.from(entryPath)) {
    const c = String.fromCharCode(byte);
    out += c === '"' ? '\\"' : c === '\\' ? '\\\\' : c === '\n' ? '\\n' : c === '\t' ? '\\t' : byte >= 0x20 && byte < 0x7f ? c : `\\${byte.toString(8).padStart(3, '0')}`;
  }
  return Buffer.from(`${out}"`);
}

const GITLINK = '0123456789012345678901234567890123456789';
/** What a commit does to the tree of its first parent: a path that is written takes the place of what is in its way (a file that is a folder of it, and what is below it). */
function applyChanges(tree, changes) {
  const out = new Map(tree);
  const put = (entryPath, value) => {
    const parts = entryPath.split('/');
    for (let i = 1; i < parts.length; i++) out.delete(parts.slice(0, i).join('/'));
    for (const other of [...out.keys()]) if (other.startsWith(`${entryPath}/`)) out.delete(other);
    out.set(entryPath, value);
  };
  for (const change of changes) {
    if (change.write !== undefined) put(change.write, [change.mode ?? '100644', change.content]);
    else if (change.remove !== undefined) out.delete(change.remove);
    else if (change.symlink !== undefined) put(change.symlink, ['120000', change.target]);
    else if (change.submodule !== undefined) put(change.submodule, ['160000', GITLINK]);
    else throw new Error(`unknown change ${JSON.stringify(change)}`);
  }
  return out;
}

function stream(label, tree, message, parents) {
  const out = [Buffer.from(`commit refs/heads/${label}\ncommitter T <t@example.com> 0 +0000\n`), data(message)];
  if (parents.length > 0) out.push(Buffer.from(`from refs/heads/${parents[0]}\n${parents.slice(1).map((other) => `merge refs/heads/${other}\n`).join('')}`));
  out.push(Buffer.from('deleteall\n'));
  for (const [entryPath, [mode, content]] of [...tree].sort((a, b) => bytes(a[0], b[0]))) {
    if (mode === '160000') out.push(Buffer.from(`M 160000 ${content} `), quoted(entryPath), Buffer.from('\n'));
    else out.push(Buffer.from('M '), Buffer.from(`${mode} inline `), quoted(entryPath), Buffer.from('\n'), data(content));
  }
  return Buffer.concat(out);
}

/** `@label@` is the id of a commit and `@label:12@` its first twelve digits. */
const fillWith = (ids) => (text) => text.replace(/@([a-z0-9]+):12@/g, (_, label) => ids[label].slice(0, 12)).replace(/@([a-z0-9]+)@/g, (_, label) => ids[label]);

/** Builds the repository of a case; returns { repo, ids } with the id of each commit by its label. */
function build(c, folder = scratch) {
  const repo = path.join(folder, `${c.id}.git`);
  git(folder, ['init', '-q', '--bare', repo]);
  const trees = new Map();
  const ids = {};
  const fill = fillWith(ids);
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

const resolve = (value, ids) => (/^@.+@$/.test(value) ? ids[value.slice(1, -1)] : (ids[value] ?? value));

/** The arguments of a command for a case, with the evidence written into a file of the scratch folder. */
function argumentsFor(command, c, repo = built.get(c.id).repo, extra = []) {
  const { ids } = built.get(c.id);
  const fill = fillWith(ids);
  const args = [command, '--repo', repo, '--head', ids[c.head ?? c.commits.at(-1).id]];
  if (c.adopted) args.push('--adopted');
  if (c.from) args.push('--from', resolve(c.from, ids));
  if (c.since) args.push('--since', resolve(c.since, ids));
  const folder = fs.mkdtempSync(path.join(scratch, 'files-'));
  if (c.evidence !== undefined) {
    const evidence = path.join(folder, 'evidence.json');
    fs.writeFileSync(evidence, fill(JSON.stringify(c.evidence)));
    args.push('--evidence', evidence);
  }
  if (command === 'audit-plan') {
    const issues = path.join(folder, 'issues.json');
    fs.writeFileSync(issues, '[]');
    args.push('--issues', issues, '--now', NOW);
  }
  return [...args, ...extra];
}

const filled = (c) => {
  const fill = fillWith(built.get(c.id).ids);
  return JSON.parse(fill(JSON.stringify({ head: c.expect.head, from: c.expect.from, reverts: c.expect.reverts })));
};
const blocksOf = (c) => {
  const fill = fillWith(built.get(c.id).ids);
  return JSON.parse(fill(JSON.stringify(c.expect.blocks)));
};

describe('revert-plan, on the cases of the page', () => {
  for (const c of cases) {
    const statuses = c.expect.reverts.map((entry) => entry.status).join(' ');
    test(`${c.id}: ${statuses === '' ? 'no entry' : statuses}`, () => {
      const got = run(argumentsFor('revert-plan', c));
      assert.equal(got.code, 0, c.note);
      assert.equal(got.stderr, '');
      const want = filled(c);
      assert.deepEqual(JSON.parse(got.stdout), want, c.note);
      // compact: one line, the keys in the order of the page, no white space but the one inside a text
      assert.equal(got.stdout, `${JSON.stringify(want)}\n`);
      // the commit that an entry names as built is in the repository now, and is the one that is made by hand from the fields of the page
      for (const entry of want.reverts.filter(({ built: made }) => made !== undefined)) {
        const { repo } = built.get(c.id);
        assert.match(entry.built.commit, /^[0-9a-f]{40}$/, c.id);
        assert.equal(git(repo, ['cat-file', '-t', entry.built.commit]), 'commit', c.id);
        assert.equal(entry.built.commit, byHand(repo, want.head, entry.built.tree, entry.commit), c.id);
      }
    });
  }
});

describe('audit-plan, the lines of an incident issue', () => {
  for (const c of cases) {
    test(`${c.id}: ${Object.keys(c.expect.blocks).length === 0 ? 'no line' : `lines for ${Object.keys(c.expect.blocks).sort().join(', ')}`}`, () => {
      const { repo, ids } = built.get(c.id);
      const got = run(argumentsFor('audit-plan', c));
      assert.equal(got.code, 0, c.note);
      const plan = JSON.parse(got.stdout);
      // the body is the body of v1.4.0 (the violation lines of the key) and the lines, and nothing else: every other body is as it was
      const result = audit(repo, ids[c.head ?? c.commits.at(-1).id], {
        from: c.adopted ? undefined : (c.from ? resolve(c.from, ids) : undefined),
        evidence: c.evidence === undefined ? undefined : readEvidence(Buffer.from(fillWith(ids)(JSON.stringify(c.evidence)))),
      });
      const old = planAudit(result, [], NOW);
      assert.deepEqual(plan.issues.map((issue) => issue.key), old.issues.map((issue) => issue.key));
      const blocks = blocksOf(c);
      for (const [index, issue] of plan.issues.entries()) assert.equal(issue.body, old.issues[index].body + (blocks[issue.key] ?? ''), `${c.id}: ${issue.key}`);
      assert.deepEqual(Object.keys(blocks).filter((key) => !plan.issues.some((issue) => issue.key === key)), [], 'a line for a key that has no issue');
      // everything but the bodies is as it was
      assert.deepEqual({ ...plan, issues: plan.issues.map(({ body, ...rest }) => rest) }, { ...old, issues: old.issues.map(({ body, ...rest }) => rest) });
    });
  }
});

/** The text of a plan that GitHub shows, with its code spans taken out. */
const outsideSpans = (text) => text.replace(/`[^`\n]*`/g, 'SPAN');

/** What GitHub makes live in a text that is not in a code span: a mention, a reference by number, a link or an image, a tag; and a backtick, which starts a span. */
const LIVE = [['an @', /@/], ['a backtick', /`/], ['a reference by number (#<digits>)', /#[0-9]/], ['a link or an image (](...)', /\]\(/], ['a tag (<)', /</]];
const liveIn = (text) => LIVE.filter(([, pattern]) => pattern.test(text)).map(([what]) => what);

/**
 * A text of a repository as the words write it, written again here from the page (docs/revert.md, "The characters that `printable` writes"): ONE code span, in which the 102 code
 * points of its table (tab, line feed, carriage return and the other controls, the soft hyphen, U+061C, U+180E, the zero-width characters and the marks of direction, the line and
 * paragraph separators and the controls of direction, U+2060 to U+206F, the byte order mark, the annotation marks and the last two code points of the plane) are written \u{hex},
 * a backtick as \u{60} and an @ as \u{40}. A backslash is not written in another way.
 */
function spanOf(text) {
  const unsafe = (c) => c <= 0x1f || (c >= 0x7f && c <= 0x9f) || c === 0xad || c === 0x61c || c === 0x180e || (c >= 0x200b && c <= 0x200f) || (c >= 0x2028 && c <= 0x202e) || (c >= 0x2060 && c <= 0x206f) || c === 0xfeff || (c >= 0xfff9 && c <= 0xfffb) || c === 0xfffe || c === 0xffff;
  return `\`${Array.from(text, (ch) => (unsafe(ch.codePointAt(0)) ? `\\u{${ch.codePointAt(0).toString(16)}}` : ch === '`' ? '\\u{60}' : ch === '@' ? '\\u{40}' : ch)).join('')}\``;
}

describe('the words', () => {
  const allBlocks = cases.flatMap((c) => Object.values(blocksOf(c)).map((block) => ({ id: c.id, block })));
  const reasons = cases.flatMap((c) => filled(c).reverts.filter((entry) => entry.reason !== undefined).map((entry) => ({ id: c.id, reason: entry.reason })));

  test('a line is "- <full id>: <words>" with a line feed at its end, after an empty line, and no more; a key with more than 25 commits ends with the line that counts the others', () => {
    for (const { id, block } of allBlocks) {
      assert.match(block, /^\n(?:- [0-9a-f]{40}: [^\n]+\n)+(?:- [1-9][0-9]* older commits? of this key (?:has|have) no line here\. The command `revert-plan` lists every commit\.\n)?$/, id);
    }
  });

  test('a path is in a code span with a backtick written \\u{60} and an @ written \\u{40}: nothing outside a span mentions or links anybody', () => {
    for (const { id, block } of allBlocks) {
      const text = outsideSpans(block);
      assert.ok(!text.includes('@'), `${id}: an @ outside a code span`);
      assert.ok(!text.includes('`'), `${id}: a backtick outside a code span`);
      for (const span of block.match(/`[^`\n]*`/g) ?? []) assert.ok(!span.includes('@'), `${id}: an @ in ${span}`);
    }
    for (const { id, reason } of reasons) {
      const text = outsideSpans(reason.text);
      assert.ok(!text.includes('@') && !text.includes('`'), `${id}: ${reason.text}`);
    }
  });

  test('nothing that GitHub would make live is outside a code span: no @, no backtick, no #<digits>, no ](, no <', () => {
    for (const { id, block } of allBlocks) assert.deepEqual(liveIn(outsideSpans(block)), [], `${id}: ${block}`);
    for (const { id, reason } of reasons) assert.deepEqual(liveIn(outsideSpans(reason.text)), [], `${id}: ${reason.text}`);
  });

  test('the detail of the first problem of a refusal is ONE code span, whatever it holds, and the words of the rule are not code', () => {
    let seen = 0;
    for (const c of cases) {
      for (const entry of filled(c).reverts) {
        if (entry.reason?.code !== 'refused') continue;
        const [first] = entry.reason.problems;
        const words = entry.reason.text.replace(/^the check refuses it: /, '').replace(/ \(and [0-9]+ more\)$/, '');
        const expected = first.rule.startsWith('V-') || first.detail === '' ? '' : ` (${spanOf(first.detail)})`;
        assert.ok(words.startsWith(`[${first.rule}] `) && words.endsWith(expected), `${c.id}: ${entry.reason.text}`);
        if (expected !== '') seen++;
        assert.equal(words.includes('`'), expected !== '', `${c.id}: the only code span is the detail`);
      }
    }
    assert.ok(seen >= 8, `the cases have refusals with a detail (${seen})`);
  });

  test('a refusal for a line of the settings that has a number, a link, an image, a tag, a mention and a backtick writes the line as one code span, in the reason and in the line of the issue', () => {
    // each line is at most 40 characters: the settings problem shows no more
    const lines = ['not yaml #12 see [x](http://example.com)', 'Fixes #1 ![i](u) <b>x</b> @octocat `y`', 'GH-12 owner/repo#3 <img src=x> \\u{60}\\u{40}', 'a\\ `` ` @@ #0 ](', 'x'.repeat(36) + ' #12'];
    for (const [index, line] of lines.entries()) {
      const settings = `owners: [alice/1001, bob/1002]\napprovals: 1\n${line}\n`;
      const c = {
        id: `hostile-${index}`,
        commits: [
          { id: 'c0', parents: [], message: 'c0', changes: [{ write: SETTINGS_PATH, content: settings }] },
          { id: 'c1', parents: ['c0'], message: 'c1', changes: [{ write: 'docs/decisions/notes.txt', content: 'a\n' }] },
        ],
        from: 'c0',
      };
      built.set(c.id, build(c));
      const got = run(argumentsFor('revert-plan', c));
      assert.equal(got.code, 0, got.stderr);
      const [entry] = JSON.parse(got.stdout).reverts;
      assert.equal(entry.reason.code, 'refused', line);
      const problem = entry.reason.problems.find(({ rule }) => rule === 'S-03');
      assert.ok(problem !== undefined && problem.detail === [...line].slice(0, 40).join(''), `the detail is the line, as the check has it: ${JSON.stringify(entry.reason.problems)}`);
      assert.ok(entry.reason.text.endsWith(` (${spanOf(problem.detail)})`) || entry.reason.text.includes(` (${spanOf(problem.detail)}) (and `), entry.reason.text);
      assert.deepEqual(liveIn(outsideSpans(entry.reason.text)), [], entry.reason.text);
      const issue = JSON.parse(run(argumentsFor('audit-plan', c)).stdout).issues.map(({ body }) => body).join('');
      const words = issue.split('\n').filter((l) => l.includes('No revert pull request can be made: '));
      assert.ok(words.length > 0 && words.every((l) => l.endsWith(`${entry.reason.text}`)), 'the line of the issue has the words of the plan');
      assert.deepEqual(words.flatMap((l) => liveIn(outsideSpans(l.replace(/^- [0-9a-f]{40}: /, '')))), [], 'nothing live in the line of the issue');
    }
  });

  test('a closing keyword with a number is never written outside a code span', () => {
    const keyword = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b[:\s]+(?:[\w.-]+\/[\w.-]+)?#\d/i;
    for (const { id, block } of allBlocks) assert.doesNotMatch(outsideSpans(block), keyword, id);
    for (const { id, reason } of reasons) assert.doesNotMatch(outsideSpans(reason.text), keyword, id);
  });

  test('the fixed texts are those of the page', () => {
    assert.ok(page.includes('it would change the owners or the protocol, which needs every owner and seven days (the amendment bar)'));
    assert.ok(page.includes('the violation names no path of the commit'));
    assert.ok(page.includes('later commits changed <the paths>'));
    assert.ok(page.includes('the check refuses it: <the first problem as the check words it>'));
    assert.ok(page.includes('git cannot build it in this repository'));
    assert.ok(page.includes('| `cannot-be-built` |'));
    const codes = new Set(reasons.map(({ reason }) => reason.code));
    // the fifth code is one that git decides on a machine; the fixtures cannot show it (the second implementation does not use the index of git), the tests below do
    assert.deepEqual([...codes].sort(), ['later-change', 'needs-the-bar', 'no-path', 'refused']);
  });

  test('a line that offers the revert names the commit it is for, and the link is the one of the page', () => {
    const link = 'https://github.com/gearsnlevers/record-keeper/blob/main/docs/revert.md#making-a-revert-pull-request-by-hand';
    assert.ok(page.includes('## Making a revert pull request by hand'));
    for (const { id, block } of allBlocks) {
      for (const line of block.split('\n').filter((l) => l.startsWith('- ') && !/^- [1-9][0-9]* older commits? of this key /.test(l))) {
        if (line.includes('A revert pull request can be made')) assert.ok(line.endsWith(` By hand: ${link}`), id);
        else assert.ok(line.includes(': No revert pull request can be made: '), id);
      }
    }
  });
});

describe('what an entry says, by its status', () => {
  const entries = cases.flatMap((c) => filled(c).reverts.map((entry) => ({ id: c.id, entry })));

  test('the fields are in the order of the page, and each is present only where the page says', () => {
    const order = ['commit', 'parent', 'status', 'violations', 'restore', 'leftAlone', 'built', 'reason'];
    for (const { id, entry } of entries) {
      const keys = Object.keys(entry);
      assert.deepEqual(keys, order.filter((key) => keys.includes(key)), id);
      if (entry.status === 'undone' || entry.status === 'excused') assert.deepEqual(keys, ['commit', 'parent', 'status', 'violations'], id);
      else assert.ok(keys.includes('restore') && keys.includes('leftAlone'), id);
      assert.equal(entry.reason !== undefined, entry.status === 'not-possible', id);
      // `built` is there for a commit that was built and judged, and for no other; and it ends with the commit that was judged
      assert.equal(entry.built !== undefined, entry.status === 'offered' || (entry.status === 'not-possible' && ['refused', 'needs-the-bar'].includes(entry.reason.code)), id);
      if (entry.built !== undefined) assert.deepEqual(Object.keys(entry.built), ['tree', 'problems', 'acts', 'commit'], id);
      for (const violation of entry.violations) {
        assert.deepEqual(Object.keys(violation), ['rule', 'kind', 'file', 'detail', 'paths', 'state', ...(violation.state === 'excused' ? ['note'] : [])], id);
        assert.ok(['commit', 'register'].includes(violation.kind), id);
      }
    }
  });

  test('the page names the fields of built in the order of the plan, and built.commit as the last, the id of the commit that the check judged', () => {
    const row = /^\| `built` \| (.*) \|$/m.exec(page)[1];
    const named = [...row.matchAll(/`(tree|problems|acts|commit)`/g)].map((m) => m[1]);
    assert.deepEqual(named, ['tree', 'problems', 'acts', 'commit']);
    assert.match(row, /`commit` \(the id of the built commit itself, the one that the check judged\)/);
    assert.match(page, /\n`built\.commit` is the id of the commit that the plan built and then judged: its one parent is the tip, its tree is `built\.tree`, its subject is `revert: <12 hex digits of the commit>`/);
  });

  test('the statuses follow the states of the violations', () => {
    for (const { id, entry } of entries) {
      const states = entry.violations.map(({ state }) => state);
      if (states.includes('standing')) assert.ok(['offered', 'not-possible'].includes(entry.status), id);
      else assert.equal(entry.status, states.includes('undone') ? 'undone' : 'excused', id);
    }
  });

  test('the restore set is the union of the paths of the violations that stand, sorted by bytes, and nothing else', () => {
    for (const { id, entry } of entries) {
      if (entry.restore === undefined) continue;
      const union = [...new Set(entry.violations.filter(({ state }) => state === 'standing').flatMap(({ paths }) => paths))].sort(bytes);
      assert.deepEqual(entry.restore, union, id);
      assert.deepEqual(entry.leftAlone, [...entry.leftAlone].sort(bytes), id);
      assert.deepEqual(entry.leftAlone.filter((leftAlone) => entry.restore.some((restore) => leftAlone === restore || leftAlone.startsWith(`${restore}/`))), [], id);
    }
  });

  test('a reason has the fields of its code, and the first problem is the first of the check', () => {
    for (const { id, entry } of entries) {
      if (entry.reason === undefined) continue;
      const { code, text, ...rest } = entry.reason;
      assert.deepEqual(Object.keys(entry.reason).slice(0, 2), ['code', 'text'], id);
      if (code === 'refused') {
        assert.deepEqual(Object.keys(rest), ['problems'], id);
        assert.equal(entry.built.problems, rest.problems.length, id);
        assert.ok(entry.built.problems > 0, id);
        assert.ok(text.startsWith('the check refuses it: ['), id);
        assert.equal(text.endsWith(` (and ${rest.problems.length - 1} more)`), rest.problems.length > 1, id);
        assert.ok(text.includes(`[${rest.problems[0].rule}]`), id);
      } else if (code === 'later-change') {
        assert.deepEqual(Object.keys(rest), ['paths'], id);
        assert.equal(entry.built, undefined, id);
        assert.ok(rest.paths.length > 0 && rest.paths.every((p) => entry.restore.includes(p)), id);
      } else if (code === 'needs-the-bar') {
        assert.deepEqual(Object.keys(rest), ['acts'], id);
        assert.equal(entry.built.problems, 0, id);
        assert.ok(rest.acts.every(({ kind }) => ['owners', 'amendment'].includes(kind)), id);
      } else {
        assert.equal(code, 'no-path', id);
        assert.deepEqual(rest, {}, id);
        assert.deepEqual(entry.restore, [], id);
      }
    }
  });

  test('an offered entry has a built commit with no problem and no act of the bar', () => {
    for (const { id, entry } of entries.filter(({ entry: e }) => e.status === 'offered')) {
      assert.equal(entry.built.problems, 0, id);
      assert.ok(entry.built.acts.every(({ kind }) => !['owners', 'amendment'].includes(kind)), id);
      assert.match(entry.built.tree, /^[0-9a-f]{40}$/, id);
      assert.match(entry.built.commit, /^[0-9a-f]{40}$/, id);
      assert.notEqual(entry.built.commit, entry.commit, id);
    }
  });

  test('a commit that is not built has no built.commit, and every built.commit of a plan is a different commit', () => {
    for (const { id, entry } of entries) {
      if (entry.built === undefined) assert.equal(JSON.stringify(entry).includes('"built"'), false, id);
    }
    for (const c of cases) {
      const commits = filled(c).reverts.filter((entry) => entry.built !== undefined).map((entry) => entry.built.commit);
      assert.equal(new Set(commits).size, commits.length, c.id);
    }
  });
});

// ---- what is true of the commit that is built ------------------------------------------------------------------------------------------------------

const objectsOf = (repo) => new Map(git(repo, ['cat-file', '--batch-all-objects', '--batch-check']).split('\n').filter((l) => l !== '').map((line) => {
  const [id, type] = line.split(' ');
  return [id, type];
}));
const newCommits = (before, repo) => [...objectsOf(repo)].filter(([id, type]) => type === 'commit' && !before.has(id)).map(([id]) => id).sort();

/** Every file of a folder but the object database: the path, the size and the digest of its bytes (a link by its target). */
function snapshot(folder) {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const full = path.join(dir, entry.name);
      const relative = path.relative(folder, full);
      if (relative === path.join('.git', 'objects') || relative === 'objects') continue;
      if (entry.isSymbolicLink()) out.push([relative, 'link', fs.readlinkSync(full)]);
      else if (entry.isDirectory()) {
        out.push([relative, 'dir']);
        walk(full);
      } else out.push([relative, fs.statSync(full).mode, crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex')]);
    }
  };
  walk(folder);
  return out;
}

const caseOf = (id) => cases.find((c) => c.id === id);
/** A clone of the repository of a case with a work tree (the plan must not touch it), checked out at the head. */
function workTree(id) {
  const c = caseOf(id);
  const { repo, ids } = built.get(id);
  const folder = fs.mkdtempSync(path.join(scratch, 'work-'));
  const work = path.join(folder, 'work');
  git(folder, ['clone', '-q', '--no-local', repo, work]);
  git(work, ['checkout', '-q', '--detach', ids[c.head ?? c.commits.at(-1).id]]);
  return { c, work, ids, folder };
}

describe('the commit that is built', () => {
  test('is made with the date of the tip, the identity of the bot and the subject, and has the tip as its only parent', () => {
    const c = caseOf('a01-edit-of-sealed-text-seal-not-changed');
    const { repo, ids } = built.get(c.id);
    const clone = path.join(fs.mkdtempSync(path.join(scratch, 'clone-')), 'c.git');
    git(scratch, ['clone', '-q', '--bare', '--no-local', repo, clone]);
    const before = objectsOf(clone);
    const got = run(argumentsFor('revert-plan', c, clone));
    const [made] = newCommits(before, clone);
    assert.equal(newCommits(before, clone).length, 1);
    const entry = JSON.parse(got.stdout).reverts[0];
    assert.equal(entry.built.tree, git(clone, ['rev-parse', `${made}^{tree}`]));
    // the id in the plan is the id of the commit that the plan wrote, and the id that is made by hand
    assert.equal(entry.built.commit, made);
    assert.equal(entry.built.commit, byHand(clone, ids.c1, entry.built.tree, ids.c1));
    assert.equal(git(clone, ['cat-file', 'commit', made]).split('\n')[0], `tree ${entry.built.tree}`);
    assert.equal(git(clone, ['rev-parse', `${made}^@`]), ids.c1);
    assert.equal(git(clone, ['log', '-1', '--format=%an <%ae>|%cn <%ce>|%ad|%cd|%s|%G?', '--date=raw', made]), `${BOT}|${BOT}|0 +0000|0 +0000|revert: ${ids.c1.slice(0, 12)}|N`);
    assert.equal(git(clone, ['cat-file', 'commit', made]).split('\n\n')[1], `revert: ${ids.c1.slice(0, 12)}`);
    // the tree is the tree of the first parent of the commit that is reverted: the revert is a full one
    assert.equal(entry.built.tree, git(repo, ['rev-parse', `${ids.c0}^{tree}`]));
  });

  test('takes the date of the committer of the tip, not the date of its author', () => {
    const c = caseOf('a01-edit-of-sealed-text-seal-not-changed');
    const { repo, ids } = built.get(c.id);
    const clone = path.join(fs.mkdtempSync(path.join(scratch, 'clone-')), 'c.git');
    git(scratch, ['clone', '-q', '--bare', '--no-local', repo, clone]);
    // the same change as c1, with an author date that is not the date of the committer
    const tip = git(clone, ['commit-tree', `${ids.c1}^{tree}`, '-p', ids.c0, '-m', 'dated'], undefined, { GIT_AUTHOR_DATE: '@100 +0000', GIT_COMMITTER_DATE: '@200 +0000' });
    assert.equal(git(clone, ['log', '-1', '--format=%ad|%cd', '--date=raw', tip]), '100 +0000|200 +0000');
    const before = objectsOf(clone);
    const got = run(['revert-plan', '--repo', clone, '--head', tip, '--from', ids.c0]);
    assert.equal(got.code, 0, got.stderr);
    const [made] = newCommits(before, clone);
    assert.equal(git(clone, ['log', '-1', '--format=%ad|%cd', '--date=raw', made]), '200 +0000|200 +0000');
  });

  test('writes the time of the committer of the tip as the tip writes it, the time zone too, and built.commit is the id of that commit', () => {
    const c = caseOf('a01-edit-of-sealed-text-seal-not-changed');
    const { repo, ids } = built.get(c.id);
    const clone = path.join(fs.mkdtempSync(path.join(scratch, 'clone-')), 'c.git');
    git(scratch, ['clone', '-q', '--bare', '--no-local', repo, clone]);
    const tip = git(clone, ['commit-tree', `${ids.c1}^{tree}`, '-p', ids.c0, '-m', 'zoned'], undefined, { GIT_AUTHOR_DATE: '@100 +0530', GIT_COMMITTER_DATE: '@200 -0730' });
    assert.equal(git(clone, ['log', '-1', '--format=%ad|%cd', '--date=raw', tip]), '100 +0530|200 -0730');
    const before = objectsOf(clone);
    const got = run(['revert-plan', '--repo', clone, '--head', tip, '--from', ids.c0]);
    assert.equal(got.code, 0, got.stderr);
    const [made] = newCommits(before, clone);
    const { built: judged } = JSON.parse(got.stdout).reverts[0];
    assert.equal(git(clone, ['log', '-1', '--format=%ad|%cd', '--date=raw', made]), '200 -0730|200 -0730');
    assert.equal(judged.commit, made);
    assert.equal(judged.commit, byHand(clone, tip, judged.tree, tip));
  });

  test('the second implementation makes the id of the commit itself: the reference with git commit-tree, the builder from the bytes of the object, and neither runs the code of the kit', () => {
    const files = [['reference/revert_ref.py', /'commit-tree'/], ['reference/build_revert_cases.py', /'hash-object', '-t', 'commit'/]];
    for (const [name, how] of files) {
      const text = fs.readFileSync(path.join(root, name), 'utf8');
      assert.match(text, how, name);
      assert.doesNotMatch(text, /['"]node['"]|process\.execPath|--evidence|['"]revert-plan['"]|subprocess[^\n]*\.mjs/, `${name} runs the library`);
      assert.doesNotMatch(text, /\.get\(['"]commit['"]\)|\[['"]built['"]\]\[['"]commit['"]\] *= *json/, name);
    }
    const reference = fs.readFileSync(path.join(root, 'reference/revert_ref.py'), 'utf8');
    assert.match(reference, /built = \{'tree': tree_id, 'problems': len\(problems\), 'acts': acts, 'commit': made\}/);
  });

  test('is not changed by the global configuration of the user either: signing, a date format, hooks, an encoding, a name', () => {
    const c = caseOf('a01-edit-of-sealed-text-seal-not-changed');
    const { repo, ids } = built.get(c.id);
    const folder = fs.mkdtempSync(path.join(scratch, 'home-'));
    const marker = path.join(folder, 'marker');
    const script = (name) => {
      const file = path.join(folder, name);
      fs.writeFileSync(file, `#!/bin/sh\necho "${name} $@" >> '${marker}'\necho "gpg: a line that is not a date"\nexit 1\n`, { mode: 0o755 });
      return file;
    };
    // a commit with the change of c1, with an author date that is not the date of the committer
    const makeTip = (clone) => {
      const commit = `tree ${git(clone, ['rev-parse', `${ids.c1}^{tree}`])}\nparent ${ids.c0}\nauthor T <t@example.com> 100 +0000\ncommitter T <t@example.com> 200 +0000\n`
        + '\ndated\n';
      return git(clone, ['hash-object', '-t', 'commit', '-w', '--stdin'], commit);
    };
    const attempt = (environment) => {
      const clone = path.join(fs.mkdtempSync(path.join(scratch, 'clone-')), 'c.git');
      git(scratch, ['clone', '-q', '--bare', '--no-local', repo, clone]);
      const tip = makeTip(clone);
      const before = objectsOf(clone);
      const saved = Object.fromEntries(Object.keys(environment).map((key) => [key, process.env[key]]));
      Object.assign(process.env, environment);
      let got;
      try {
        got = run(['revert-plan', '--repo', clone, '--head', tip, '--from', ids.c0]);
      } finally {
        for (const [key, value] of Object.entries(saved)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
      return { got, made: newCommits(before, clone), clone };
    };
    const clean = attempt({});
    assert.equal(clean.got.code, 0, clean.got.stderr);
    assert.equal(clean.made.length, 1);
    const hooks = path.join(folder, 'hooks');
    fs.mkdirSync(hooks);
    for (const name of ['pre-commit', 'commit-msg', 'post-commit', 'reference-transaction', 'post-index-change']) fs.copyFileSync(script(name), path.join(hooks, name));
    fs.writeFileSync(path.join(folder, '.gitconfig'), `[core]\n\thooksPath = ${hooks}\n\tautocrlf = true\n\tignorecase = true\n[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = ${script('gpg')}\n`
      + '[log]\n\tdate = iso\n[i18n]\n\tcommitEncoding = latin1\n[user]\n\tname = Somebody Else\n\temail = somebody@example.com\n');
    const hostile = attempt({ HOME: folder, XDG_CONFIG_HOME: folder });
    assert.equal(hostile.got.code, 0, hostile.got.stderr);
    assert.equal(hostile.got.stdout, clean.got.stdout, 'the plan is not the same');
    assert.deepEqual(hostile.made, clean.made, 'the commit is not the same');
    assert.equal(fs.existsSync(marker), false, `a program of the configuration was run: ${fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : ''}`);
    assert.equal(git(hostile.clone, ['log', '-1', '--format=%ad|%cd', '--date=raw', hostile.made[0]]), '200 +0000|200 +0000');
  });

  test('the same input gives the same commit, in the same repository twice and in two clones', () => {
    for (const id of ['a01-edit-of-sealed-text-seal-not-changed', 'b02-merge-commit-with-a-good-file', 'a21-owners-changed', 'a04-record-renamed']) {
      const c = caseOf(id);
      const { repo } = built.get(id);
      const made = [];
      for (let i = 0; i < 2; i++) {
        const clone = path.join(fs.mkdtempSync(path.join(scratch, 'clone-')), 'c.git');
        git(scratch, ['clone', '-q', '--bare', '--no-local', repo, clone]);
        const before = objectsOf(clone);
        const first = run(argumentsFor('revert-plan', c, clone));
        const afterFirst = objectsOf(clone);
        const second = run(argumentsFor('revert-plan', c, clone));
        assert.equal(second.stdout, first.stdout, id);
        assert.deepEqual([...objectsOf(clone).keys()], [...afterFirst.keys()], `${id}: a second run wrote something else`);
        made.push({ commits: newCommits(before, clone), out: first.stdout });
      }
      assert.deepEqual(made[1], made[0], id);
      assert.ok(made[0].commits.length > 0, id);
    }
  });

  test('writes loose objects only: refs, HEAD, index, config, hooks, packs and the work tree are as they were, and no temporary file is left', () => {
    for (const id of ['a01-edit-of-sealed-text-seal-not-changed', 'a04-record-renamed', 'b01-series-of-two-commits-on-one-workflow-file', 'b04-a-violation-with-no-path']) {
      const { c, work, ids } = workTree(id);
      const before = snapshot(work);
      const objects = objectsOf(path.join(work, '.git'));
      const files = (folder) => new Set(fs.readdirSync(folder, { recursive: true }).filter((f) => fs.statSync(path.join(folder, f)).isFile()));
      const objectFiles = files(path.join(work, '.git', 'objects'));
      const got = run(argumentsFor('revert-plan', c, work));
      assert.equal(got.code, 0, got.stderr);
      assert.deepEqual(snapshot(work), before, `${id}: something outside the object database changed`);
      assert.equal(git(work, ['status', '--porcelain=v1', '-z', '--untracked-files=all']), '', `${id}: the work tree is not clean`);
      assert.equal(git(work, ['rev-parse', 'HEAD']), ids[c.head ?? c.commits.at(-1).id]);
      const added = [...files(path.join(work, '.git', 'objects'))].filter((f) => !objectFiles.has(f));
      for (const file of added) assert.match(file, /^[0-9a-f]{2}[\\/][0-9a-f]{38}$/, `${id}: ${file} is not a loose object`);
      const types = [...objectsOf(path.join(work, '.git'))].filter(([object]) => !objects.has(object)).map(([, type]) => type);
      assert.ok(types.every((type) => type === 'commit' || type === 'tree'), `${id}: ${types}`);
      assert.equal(fs.readdirSync(path.join(work, '.git')).filter((name) => name.startsWith('record-keeper-')).length, 0);
    }
  });

  test('is made in a bare repository too, and with the git directory named by a path of the work tree', () => {
    const { c, work } = workTree('a01-edit-of-sealed-text-seal-not-changed');
    const fromBare = run(argumentsFor('revert-plan', c));
    const fromWork = run(argumentsFor('revert-plan', c, work));
    const fromGitDir = run(argumentsFor('revert-plan', c, path.join(work, '.git')));
    assert.equal(fromWork.stdout, fromBare.stdout);
    assert.equal(fromGitDir.stdout, fromBare.stdout);
  });

  test('is not made by what the repository or the machine configures: signing, hooks, filters, a case-folding index, a split index, a monitor of the file system, the git variables', () => {
    const id = 'e04-attributes-for-a-restored-path';
    const { c, work, folder } = workTree(id);
    const base = run(argumentsFor('revert-plan', c, work));
    const before = objectsOf(path.join(work, '.git'));
    // a clean clone to compare with: the commits that the plan makes there
    const { c: c2, work: clean } = workTree(id);
    const cleanBefore = objectsOf(path.join(clean, '.git'));
    run(argumentsFor('revert-plan', c2, clean));
    const cleanCommits = newCommits(cleanBefore, path.join(clean, '.git'));

    const marker = path.join(folder, 'marker');
    const script = (name, dir) => {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, name), `#!/bin/sh\necho "${name} $@" >> '${marker}'\nexit 1\n`, { mode: 0o755 });
    };
    const hooksPath = path.join(folder, 'hooks');
    for (const name of ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit', 'post-index-change', 'reference-transaction', 'post-checkout', 'post-merge', 'pre-auto-gc', 'pre-merge-commit']) {
      script(name, hooksPath);
      script(name, path.join(work, '.git', 'hooks'));
    }
    const setting = (key, value) => git(work, ['config', key, value]);
    setting('core.hooksPath', hooksPath);
    setting('commit.gpgsign', 'true');
    setting('gpg.program', path.join(folder, 'no-such-gpg'));
    setting('user.signingkey', 'no-such-key');
    setting('tag.gpgsign', 'true');
    setting('core.ignorecase', 'true');
    setting('core.splitIndex', 'true');
    setting('index.version', '4');
    setting('core.untrackedCache', 'true');
    setting('core.fsmonitor', path.join(hooksPath, 'pre-commit'));
    setting('core.autocrlf', 'true');
    setting('core.safecrlf', 'true');
    setting('core.symlinks', 'false');
    setting('i18n.commitEncoding', 'latin1');
    setting('commit.template', path.join(folder, 'no-such-template'));
    setting('core.attributesFile', path.join(folder, 'no-such-attributes'));
    setting('core.protectNTFS', 'false');
    setting('gc.auto', '1');
    setting('filter.evil.clean', `touch '${marker}'; cat`);
    setting('filter.evil.smudge', `touch '${marker}'; cat`);
    setting('filter.evil.process', path.join(hooksPath, 'pre-commit'));
    setting('filter.evil.required', 'true');
    setting('user.name', 'Somebody Else');
    setting('user.email', 'somebody@example.com');
    setting('author.name', 'Somebody Else');
    setting('committer.email', 'somebody@example.com');
    const environment = { GIT_DIR: path.join(folder, 'elsewhere'), GIT_INDEX_FILE: path.join(folder, 'index-elsewhere'), GIT_WORK_TREE: folder, GIT_AUTHOR_NAME: 'Not Me', GIT_AUTHOR_DATE: '2001-01-01T00:00:00Z', GIT_COMMITTER_EMAIL: 'x@example.com', GIT_OBJECT_DIRECTORY: path.join(folder, 'objects-elsewhere'), GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'commit.gpgsign', GIT_CONFIG_VALUE_0: 'true' };
    const saved = Object.fromEntries(Object.keys(environment).map((key) => [key, process.env[key]]));
    Object.assign(process.env, environment);
    let got;
    try {
      got = run(argumentsFor('revert-plan', c, work));
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
    assert.equal(got.code, 0, got.stderr);
    assert.equal(got.stdout, base.stdout, 'the plan is not the same');
    assert.equal(fs.existsSync(marker), false, `a hook or a filter ran: ${fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : ''}`);
    assert.deepEqual(newCommits(before, path.join(work, '.git')).filter((made) => !cleanCommits.includes(made)), [], 'a commit that the clean clone does not make');
    assert.deepEqual(cleanCommits.length > 0, true);
    for (const made of cleanCommits) assert.equal(git(path.join(work, '.git'), ['cat-file', '-t', made]), 'commit');
  });

  test('removes its temporary index file when a step fails, and says so as an entry that cannot be built, with the fixed text and not the message of git', () => {
    const id = 'a01-edit-of-sealed-text-seal-not-changed';
    const { c, work } = workTree(id);
    const shim = path.join(fs.mkdtempSync(path.join(scratch, 'shim-')), 'bin');
    fs.mkdirSync(shim);
    const realGit = spawnSync('sh', ['-c', 'command -v git'], { env: CLEAN }).stdout.toString().trim();
    for (const failing of ['read-tree', 'update-index', 'write-tree', 'commit-tree']) {
      fs.writeFileSync(path.join(shim, 'git'), `#!/bin/sh\nfor a in "$@"; do [ "$a" = ${failing} ] && { echo "boom ${failing}" >&2; exit 1; }; done\nexec '${realGit}' "$@"\n`, { mode: 0o755 });
      const saved = process.env.PATH;
      process.env.PATH = `${shim}:${saved}`;
      let got;
      try {
        got = run(argumentsFor('revert-plan', c, work));
      } finally {
        process.env.PATH = saved;
      }
      assert.equal(got.code, 0, `${failing}: ${got.stderr}`);
      assert.equal(got.stderr, '');
      assert.ok(!got.stdout.includes('boom'), 'the message of git is not in the plan');
      const [entry] = JSON.parse(got.stdout).reverts;
      assert.equal(entry.status, 'not-possible');
      assert.deepEqual(entry.reason, { code: 'cannot-be-built', text: 'git cannot build it in this repository' }, failing);
      assert.equal(entry.built, undefined);
      assert.deepEqual(entry.restore, ['docs/decisions/0002-second.md'].map((name) => name), failing);
      assert.deepEqual(fs.readdirSync(path.join(work, '.git')).filter((name) => name.startsWith('record-keeper-')), [], `${failing}: a temporary file is left`);
    }
  });

  test('the audit is made once: by revert-plan and by audit-plan', () => {
    const id = 'b09-two-commits-in-two-issues';
    const c = caseOf(id);
    const { repo } = built.get(id);
    const shim = path.join(fs.mkdtempSync(path.join(scratch, 'shim-')), 'bin');
    fs.mkdirSync(shim);
    const log = path.join(path.dirname(shim), 'log');
    const realGit = spawnSync('sh', ['-c', 'command -v git'], { env: CLEAN }).stdout.toString().trim();
    fs.writeFileSync(path.join(shim, 'git'), `#!/bin/sh\necho "$@" >> '${log}'\nexec '${realGit}' "$@"\n`, { mode: 0o755 });
    for (const command of ['revert-plan', 'audit-plan']) {
      fs.writeFileSync(log, '');
      const saved = process.env.PATH;
      process.env.PATH = `${shim}:${saved}`;
      try {
        assert.equal(run(argumentsFor(command, c, repo)).code, 0);
      } finally {
        process.env.PATH = saved;
      }
      const calls = fs.readFileSync(log, 'utf8').split('\n').filter((line) => / rev-list --first-parent --reverse --parents /.test(line));
      assert.equal(calls.length, 1, `${command}: the history is read ${calls.length} times`);
    }
  });
});

describe('a revert that a person makes', () => {
  /** The commit that a revert pull request would be when it is merged, made of the tree of the plan; a clone of the repository is where it is made. */
  function mergeRevert(c, entry) {
    const { repo, ids } = built.get(c.id);
    const clone = path.join(fs.mkdtempSync(path.join(scratch, 'merged-')), 'c.git');
    git(scratch, ['clone', '-q', '--bare', '--no-local', repo, clone]);
    assert.equal(run(argumentsFor('revert-plan', c, clone)).code, 0);   // the plan writes the tree of the revert into this clone
    const tip = ids[c.head ?? c.commits.at(-1).id];
    const made = git(clone, ['commit-tree', entry.built.tree, '-p', tip, '-m', 'revert'], undefined, { GIT_COMMITTER_DATE: '@1 +0000', GIT_AUTHOR_DATE: '@1 +0000' });
    const evidence = c.evidence === undefined ? undefined : { ...JSON.parse(fillWith(ids)(JSON.stringify(c.evidence))),
      [made]: { pull: { number: 9, user: { id: 1001 }, head: { sha: made }, merged_at: '2026-11-09T12:00:00Z' }, started: '2026-11-09T09:00:00Z',
        reviews: [{ id: 5, user: { id: 1002 }, state: 'APPROVED', commit_id: made, submitted_at: '2026-11-09T10:00:00Z' }] } };
    return { clone, made, evidence, ids };
  }

  for (const c of cases) {
    for (const entry of filled(c).reverts.filter((e) => e.built !== undefined && e.reason?.code !== 'needs-the-bar')) {
      const verdict = entry.status === 'offered' ? 'undoes the violations of the commit and has none of its own' : `has the problem that the plan said: ${entry.reason.problems[0].rule}`;
      test(`${c.id}, ${entry.commit.slice(0, 7)}: a revert ${verdict}`, () => {
        const { clone, made, evidence, ids } = mergeRevert(c, entry);
        const result = audit(clone, made, { from: c.adopted ? undefined : (c.from ? resolve(c.from, ids) : undefined), evidence: evidence === undefined ? undefined : readEvidence(Buffer.from(JSON.stringify(evidence))) });
        // the violations of the revert commit itself: of a commit, or of the register; a violation of the tip is not the commit's (and one of the settings that were broken before is undone, the file being as it was)
        const own = [...result.violations, ...result.undone].filter((v) => v.commit === made && (v.kind === 'commit' || v.kind === 'register'));
        const ownStanding = result.violations.filter((v) => v.commit === made && (v.kind === 'commit' || v.kind === 'register'));
        if (entry.status === 'offered') {
          assert.deepEqual(ownStanding, [], 'a violation of its own');
          const standing = entry.violations.filter((v) => v.state === 'standing');
          for (const v of standing) {
            assert.ok(result.undone.some((u) => u.commit === entry.commit && u.rule === v.rule && u.file === v.file && u.detail === (v.rule.startsWith('V-') ? u.detail : v.detail)), `${v.rule} of ${v.file} is not undone`);
          }
        } else {
          // the check refused it: the audit, which assumes that a cited case exists and that 48 hours are over, finds the problem too (not for the two rules that depend on that)
          const problem = entry.reason.problems[0];
          if (!['P-13', 'P-14'].includes(problem.rule)) assert.ok(own.some((v) => v.rule === problem.rule), `no violation ${problem.rule} at the revert: ${JSON.stringify(own.map((v) => v.rule))}`);
        }
      });
    }
  }
});

// ---- the command ------------------------------------------------------------------------------------------------------------------------------------

describe('the command line', () => {
  const c = caseOf('a01-edit-of-sealed-text-seal-not-changed');
  const { repo, ids } = built.get(c.id);
  const head = ids.c1;
  const fail = (args) => run(['revert-plan', ...args]);

  test('is in the usage text, and is a usage error without --head, with an option it does not know, with a word that is no option, or with a start that is no full id', () => {
    assert.match(run(['--help']).stdout, /record-keeper\.mjs revert-plan --head <revision> \[--from <commit> \| --adopted\] \[--since <commit>\] \[--repo <path>\] \[--evidence <file>\]/);
    const usage = run(['no-such-command']);
    for (const args of [[], ['--repo', repo], ['--head', head, '--json'], ['--head', head, 'extra'], ['--head', head, '--from', 'c0'], ['--head', head, '--since', head.slice(0, 12)],
      ['--head', head, '--adopted', '--from', ids.c0], ['--head', head, '--head'], ['--head', '-x'], ['--head', head, '--issues', 'x'], ['--head', head, '--now', NOW]]) {
      const got = fail(args);
      assert.equal(got.code, usage.code, args.join(' '));
      assert.equal(got.stderr, usage.stderr, args.join(' '));
      assert.equal(got.stdout, '');
    }
  });

  test('reads what is unreadable like the audit: a revision that does not exist, a repository that does not exist, an evidence file that cannot be read or has no entry', () => {
    for (const args of [['--head', 'no-such-revision', '--repo', repo], ['--head', head, '--repo', path.join(scratch, 'no-such-repo')],
      ['--head', head, '--repo', repo, '--evidence', path.join(scratch, 'no-such-file')]]) {
      const plan = run(['revert-plan', ...args]);
      const audited = run(['audit', ...args]);
      assert.equal(plan.code, 2, args.join(' '));
      assert.equal(audited.code === 2 || audited.code === 1, true);
      if (audited.code === 2) assert.equal(plan.stderr, audited.stderr, args.join(' '));
      assert.equal(plan.stdout, '');
    }
    const noEntry = path.join(scratch, 'evidence-empty.json');
    fs.writeFileSync(noEntry, '{}');
    const evidenceCase = caseOf('a16-workflow-pushed');
    const { repo: evidenceRepo, ids: evidenceIds } = built.get(evidenceCase.id);
    const got = run(['revert-plan', '--repo', evidenceRepo, '--head', evidenceIds.c1, '--from', evidenceIds.c0, '--evidence', noEntry]);
    assert.equal(got.code, 2);
    assert.equal(got.stderr, `record-keeper: no evidence for the commit ${evidenceIds.c1}\n`);
  });

  test('prints a plan for --adopted that is the plan for the commit that adopted the kit, and has the start in "from"', () => {
    const adopted = run(['revert-plan', '--repo', repo, '--head', head, '--adopted']);
    const named = run(['revert-plan', '--repo', repo, '--head', head, '--from', ids.c0]);
    assert.equal(adopted.code, 0);
    assert.equal(adopted.stdout, named.stdout);
    assert.equal(JSON.parse(adopted.stdout).from, ids.c0);
    const root = run(['revert-plan', '--repo', repo, '--head', head]);
    assert.equal(JSON.parse(root.stdout).from, null);
  });

  test('says nothing about the exit status being a verdict: it is 0 when there are violations, and with --since it judges what comes after', () => {
    const got = run(['revert-plan', '--repo', repo, '--head', head, '--from', ids.c0]);
    assert.equal(got.code, 0);
    assert.equal(JSON.parse(got.stdout).reverts.length, 1);
    const since = run(['revert-plan', '--repo', repo, '--head', head, '--from', ids.c0, '--since', ids.c1]);
    assert.equal(since.code, 0);
    assert.deepEqual(JSON.parse(since.stdout).reverts, []);
  });

  test('is the audit that audit prints: what it calls standing, undone and excused is what the audit says', () => {
    for (const each of cases) {
      const built_ = built.get(each.id);
      const result = audit(built_.repo, built_.ids[each.head ?? each.commits.at(-1).id], {
        from: each.adopted ? undefined : (each.from ? resolve(each.from, built_.ids) : undefined),
        evidence: each.evidence === undefined ? undefined : readEvidence(Buffer.from(fillWith(built_.ids)(JSON.stringify(each.evidence)))),
      });
      const mine = planReverts(built_.repo, result);
      const count = (state) => mine.flatMap((entry) => entry.violations).filter((v) => v.state === state).length;
      const ofCommit = (list) => list.filter((v) => v.kind === 'commit' || v.kind === 'register').length;
      assert.equal(count('standing'), ofCommit(result.violations), each.id);
      assert.equal(count('excused'), ofCommit(result.excused), each.id);
      assert.equal(count('undone'), ofCommit(result.undone), each.id);
      assert.deepEqual(mine.map((entry) => entry.commit), [...new Set([...result.violations, ...result.excused, ...result.undone].filter((v) => v.kind === 'commit' || v.kind === 'register').map((v) => v.commit))]
        .sort((a, b) => mine.findIndex((e) => e.commit === a) - mine.findIndex((e) => e.commit === b)), each.id);
    }
  });
});

describe('planAudit and incidentLines', () => {
  const c = caseOf('b01-series-of-two-commits-on-one-workflow-file');
  const { repo, ids } = built.get(c.id);
  const result = audit(repo, ids.c2, { from: ids.c0, evidence: readEvidence(Buffer.from(fillWith(ids)(JSON.stringify(c.evidence)))) });

  test('planAudit without lines is the plan of v1.4.0: the body is the violation lines and nothing more', () => {
    const plan = planAudit(result, [], NOW);
    for (const issue of plan.issues) assert.ok(issue.body.endsWith('\n') && !issue.body.endsWith('\n\n'), 'the body ends with the last violation line');
    const withLines = planAudit(result, [], NOW, incidentLines(planReverts(repo, result), result.violations));
    assert.notEqual(withLines.issues[0].body, plan.issues[0].body);
    assert.ok(withLines.issues[0].body.startsWith(plan.issues[0].body));
    assert.deepEqual(withLines.log, plan.log, 'the log has no lines');
    assert.deepEqual(withLines.run, plan.run);
  });

  test('the lines of an issue are the same in every issue that lists the commit, and are not written into the log', () => {
    const two = caseOf('a01-edit-of-sealed-text-seal-not-changed');
    const { repo: r, ids: i } = built.get(two.id);
    const res = audit(r, i.c1, { from: i.c0 });
    const plan = planAudit(res, [], NOW, incidentLines(planReverts(r, res), res.violations));
    assert.equal(plan.issues.length, 2);
    const tail = (body) => body.slice(body.indexOf('\n\n- ') + 2).split('\n\n')[1];
    assert.ok(tail(plan.issues[0].body) !== undefined && tail(plan.issues[0].body) === tail(plan.issues[1].body));
    assert.ok(!JSON.stringify(plan.log).includes('A revert pull request'));
  });

  test('an issue whose key has no commit with an entry is as it was, byte for byte', () => {
    const tip = caseOf('b10-the-tip-is-never-an-entry');
    const { repo: r, ids: i } = built.get(tip.id);
    const res = audit(r, i.c1, { from: i.c0 });
    assert.ok(res.violations.some((v) => v.kind === 'state'));
    assert.deepEqual(planAudit(res, [], NOW, incidentLines(planReverts(r, res), res.violations)), planAudit(res, [], NOW));
  });

  test('a line for each commit of the key, the oldest first, and for the statuses offered and not-possible only', () => {
    const lines = incidentLines(planReverts(repo, result), result.violations);
    assert.deepEqual([...lines.keys()], ['-:A-03']);
    const text = lines.get('-:A-03');
    assert.ok(text.startsWith(`\n- ${ids.c1}: No revert pull request can be made: later commits changed `));
    assert.ok(text.includes(`\n- ${ids.c2}: A revert pull request can be made: `));
    assert.ok(text.indexOf(ids.c1) < text.indexOf(ids.c2));
    // an undone or excused commit has no line
    const undone = caseOf('b06-undone');
    const { repo: ur, ids: ui } = built.get(undone.id);
    const undoneResult = audit(ur, ui.c2, { from: ui.c0 });
    assert.equal(incidentLines(planReverts(ur, undoneResult), [...undoneResult.violations, ...undoneResult.undone]).size, 0);
    const excused = caseOf('b07-excused');
    const { repo: er, ids: ei } = built.get(excused.id);
    const excusedResult = audit(er, ei.c2, { from: ei.c0 });
    assert.equal(incidentLines(planReverts(er, excusedResult), [...excusedResult.violations, ...excusedResult.excused]).size, 0);
  });

  test('a path that is a commit violation of no standing key is no line; the entries do not make lines for the kinds state and history', () => {
    const tip = caseOf('b10-the-tip-is-never-an-entry');
    const { repo: r, ids: i } = built.get(tip.id);
    const res = audit(r, i.c1, { from: i.c0 });
    assert.deepEqual(planReverts(r, res), []);
    assert.equal(incidentLines([], res.violations).size, 0);
  });
});

describe('the restore paths', () => {
  test('a path of a violation is in the first parent or in the commit: a path that neither the tip nor the first parent has does not come up in the histories of the audit', () => {
    const { histories } = JSON.parse(fs.readFileSync(path.join(root, 'test/fixtures/audit/cases.json'), 'utf8'));
    const folder = fs.mkdtempSync(path.join(scratch, 'audit-'));
    let looked = 0;
    for (const h of histories) {
      const { repo, ids } = build({ id: h.id, commits: h.commits }, folder);
      const from = h.from === undefined ? undefined : resolve(h.from, ids);
      const since = h.since === undefined ? undefined : resolve(h.since, ids);
      let result;
      try {
        result = audit(repo, ids[h.head ?? h.commits.at(-1).id], { from, since });
      } catch (error) {
        if (error instanceof Unreadable) continue;
        throw error;
      }
      const parentOf = (id) => git(repo, ['rev-list', '--parents', '-n', '1', id]).split(' ')[1];
      for (const v of [...result.violations, ...result.excused, ...result.undone].filter((x) => x.kind === 'commit' || x.kind === 'register')) {
        const parent = parentOf(v.commit);
        const before = parent === undefined ? undefined : openCommit(repo, parent);
        const after = openCommit(repo, v.commit);
        for (const p of v.paths) {
          looked += 1;
          assert.ok(after.state(p) !== undefined || before?.state(p) !== undefined, `${h.id}: ${v.rule} names ${p}, which neither the commit nor its first parent has`);
        }
      }
    }
    assert.ok(looked > 100, `${looked} paths looked at`);
  });

  test('if a path were in neither (the page says it never happens), the plan would put nothing back, and the built commit would have the tree of the tip', () => {
    const c = caseOf('a01-edit-of-sealed-text-seal-not-changed');
    const { repo, ids } = built.get(c.id);
    const result = audit(repo, ids.c1, { from: ids.c0 });
    const ghost = 'docs/decisions/never-was-here.txt';
    const fake = { ...result, violations: [{ commit: ids.c1, kind: 'commit', file: null, rule: 'V-08', detail: '', paths: [ghost] }], excused: [], undone: [] };
    const [entry] = planReverts(repo, fake);
    assert.equal(entry.status, 'offered');
    assert.deepEqual(entry.restore, [ghost]);
    assert.equal(entry.built.tree, git(repo, ['rev-parse', `${ids.c1}^{tree}`]));
  });

  test('a file that the commit put where a folder of the restore paths was is taken out of the tree, and is not said to be left alone', () => {
    // one commit takes everything out of the records folder and puts a file where the folder was: the revert puts the records back below that name, so the file has to go, and the
    // words must not say that it stays (git's update-index would replace it without being asked, so the plan has to know it itself)
    const c = caseOf('a03-record-deleted');
    const root = c.commits[0];
    const tree = applyChanges(new Map(), root.changes);
    const removals = [...tree.keys()].filter((entryPath) => entryPath.startsWith('docs/decisions/')).map((entryPath) => ({ remove: entryPath }));
    const history = { id: 'df-the-folder-becomes-a-file', commits: [root, { id: 'c1', parents: [root.id], message: 'the folder becomes a file', changes: [...removals, { write: 'docs/decisions', content: 'a file\n' }] }] };
    const { repo, ids } = build(history, fs.mkdtempSync(path.join(scratch, 'df-')));
    const entry = planReverts(repo, audit(repo, ids.c1, { from: ids.c0 })).find((e) => e.commit === ids.c1);
    assert.ok(entry.restore.length > 0 && entry.built !== undefined, 'the revert was built');
    assert.ok(!entry.restore.includes('docs/decisions'), 'no violation has the file itself as its path, so only the in-the-way rule can take it out');
    const files = git(repo, ['ls-tree', '-r', '--name-only', entry.built.tree]).split('\n');
    for (const restored of entry.restore) assert.ok(files.includes(restored), `${restored} is put back`);
    assert.ok(!files.includes('docs/decisions'), 'the file that stood where the folder was is gone');
    assert.ok(!entry.leftAlone.includes('docs/decisions'), 'the file is taken out by the revert, so it is not left alone');
  });

  test('a path that git would not write (a name of the git directory) is an entry that cannot be built, and leaves nothing behind', () => {
    const c = caseOf('a01-edit-of-sealed-text-seal-not-changed');
    const { work } = workTree(c.id);
    const { ids } = built.get(c.id);
    // a tip that has a file under a folder named .git cannot be made with git, so the plan is handed a violation that names such a path and a tree that holds it
    const blob = git(work, ['hash-object', '-w', '--stdin'], 'x\n');
    const inner = git(work, ['mktree'], `100644 blob ${blob}\tconfig\n`);
    const outer = git(work, ['mktree'], `040000 tree ${inner}\t.git\n`);
    const tipTree = git(work, ['mktree'], `040000 tree ${outer}\tx\n`);
    const hostile = git(work, ['commit-tree', tipTree, '-p', ids.c0, '-m', 'hostile'], undefined, { GIT_COMMITTER_DATE: '@2 +0000', GIT_AUTHOR_DATE: '@2 +0000' });
    const fake = { head: hostile, from: ids.c0, folder: 'docs/decisions', judged: 1, undone: [], excused: [], acts: [], cases: [],
      violations: [{ commit: hostile, kind: 'commit', file: null, rule: 'V-08', detail: '', paths: ['x/.git/config'] }] };
    // the commit has the path and its first parent has not: the plan is asked to take it away, and git refuses a path of that name in an index
    const [entry] = planReverts(work, fake);
    assert.equal(entry.status, 'not-possible');
    assert.deepEqual(entry.reason, { code: 'cannot-be-built', text: 'git cannot build it in this repository' });
    assert.deepEqual(fs.readdirSync(path.join(work, '.git')).filter((name) => name.startsWith('record-keeper-')), []);
  });
});

describe('a revert that git cannot build in this repository', () => {
  const NOT_BUILT = 'git cannot build it in this repository';
  /** A bare clone of a case, and a tip on top of its first commit whose records folder holds a file named git~1 (an alias of .git on Windows; `git mktree` does not check the name and `git read-tree` of the tree refuses it). */
  function withBadTip(id, base = 'c0') {
    const { repo, ids } = built.get(id);
    const clone = path.join(fs.mkdtempSync(path.join(scratch, 'bad-')), 'c.git');
    git(scratch, ['clone', '-q', '--bare', '--no-local', repo, clone]);
    const blob = git(clone, ['hash-object', '-w', '--stdin'], 'x\n');
    const replace = (listing, name, id) => listing.split('\n').map((line) => (line.endsWith(`\t${name}`) ? line.replace(/ [0-9a-f]{40}\t/, ` ${id}\t`) : line)).join('\n');
    const folder = git(clone, ['mktree'], `${git(clone, ['ls-tree', `${ids[base]}:docs/decisions`])}\n100644 blob ${blob}\tgit~1\n`);
    const docs = git(clone, ['mktree'], `${replace(git(clone, ['ls-tree', `${ids[base]}:docs`]), 'decisions', folder)}\n`);
    const top = git(clone, ['mktree'], `${replace(git(clone, ['ls-tree', ids[base]]), 'docs', docs)}\n`);
    const tip = git(clone, ['commit-tree', top, '-p', ids[base], '-m', 'a name that the index refuses'], undefined, { GIT_COMMITTER_DATE: '@3 +0000', GIT_AUTHOR_DATE: '@3 +0000' });
    return { clone, tip, from: ids[base], ids };
  }
  const tempFolders = (clone) => fs.readdirSync(clone).filter((name) => name.startsWith('record-keeper-'));
  const emptyIssues = () => {
    const file = path.join(fs.mkdtempSync(path.join(scratch, 'issues-')), 'issues.json');
    fs.writeFileSync(file, '[]');
    return file;
  };

  test('revert-plan says not-possible with the fifth code and the fixed text, exits 0, and leaves no folder', () => {
    const { clone, tip, from } = withBadTip('a14-file-that-is-no-record');
    const got = run(['revert-plan', '--repo', clone, '--head', tip, '--from', from]);
    assert.equal(got.code, 0, got.stderr);
    const plan = JSON.parse(got.stdout);
    assert.equal(plan.reverts.length, 1);
    const [entry] = plan.reverts;
    assert.equal(entry.commit, tip);
    assert.equal(entry.status, 'not-possible');
    assert.deepEqual(entry.restore, ['docs/decisions/git~1']);
    assert.deepEqual(entry.reason, { code: 'cannot-be-built', text: NOT_BUILT });
    assert.equal(entry.built, undefined, 'nothing was built');
    assert.ok(!got.stdout.includes('invalid path'), 'the message of git is not in the plan');
    assert.deepEqual(tempFolders(clone), []);
  });

  test('audit-plan exits as it does for any violation, opens the issue of the violation with the line, and the other keys have their issues too', () => {
    const { clone, tip, from } = withBadTip('a01-edit-of-sealed-text-seal-not-changed', 'c1');
    const args = ['audit-plan', '--repo', clone, '--head', tip, '--from', from, '--issues', emptyIssues(), '--now', NOW];
    const got = run(args);
    assert.ok(got.code === 0 || got.code === 1, `${got.code}: ${got.stderr}`);
    const plan = JSON.parse(got.stdout);
    const keys = plan.issues.map(({ key }) => key).sort();
    assert.ok(keys.includes('other:V-05'), keys.join(' '));
    assert.ok(keys.length > 1, `another key has an issue too: ${keys.join(' ')}`);
    const bare = planAudit(audit(clone, tip, { from }), [], NOW);
    assert.deepEqual(plan.issues.map(({ action, key, title }) => [action, key, title]), bare.issues.map(({ action, key, title }) => [action, key, title]), 'the same issues as without the lines');
    for (const [index, issue] of plan.issues.entries()) {
      assert.equal(issue.action, 'open');
      if (issue.key === 'other:V-05') {
        assert.ok(issue.body.startsWith(bare.issues[index].body) && issue.body.includes(`: No revert pull request can be made: ${NOT_BUILT}\n`), `${issue.key}: ${issue.body}`);
      } else {
        assert.equal(issue.body, bare.issues[index].body, `${issue.key}: the issue of a violation of the tip is as it was`);
      }
    }
    assert.deepEqual(tempFolders(clone), []);
  });

  test('a git directory that cannot be written, and one whose objects cannot be written, give the same entry and leave nothing behind', { skip: typeof process.getuid === 'function' && process.getuid() === 0 }, () => {
    const c = caseOf('a14-file-that-is-no-record');
    const { ids } = built.get(c.id);
    for (const folder of ['', 'objects']) {
      const clean = path.join(fs.mkdtempSync(path.join(scratch, 'clone-')), 'c.git');
      git(scratch, ['clone', '-q', '--bare', '--no-local', built.get(c.id).repo, clean]);
      const target = path.join(clean, folder);
      fs.chmodSync(target, 0o555);
      let got;
      try {
        got = run(['revert-plan', '--repo', clean, '--head', ids.c1, '--from', ids.c0]);
      } finally {
        fs.chmodSync(target, 0o755);
      }
      assert.equal(got.code, 0, `${folder}: ${got.stderr}`);
      const [entry] = JSON.parse(got.stdout).reverts;
      assert.equal(entry.status, 'not-possible', folder);
      assert.deepEqual(entry.reason, { code: 'cannot-be-built', text: NOT_BUILT }, folder);
      assert.deepEqual(tempFolders(clean), [], folder);
    }
  });

  test('a failure of the reads of the commit that was built (the judging of it) is the same entry', () => {
    const id = 'a01-edit-of-sealed-text-seal-not-changed';
    const { c, work } = workTree(id);
    const gitDir = path.join(work, '.git');
    const before = objectsOf(gitDir);
    const first = run(argumentsFor('revert-plan', c, work));
    assert.equal(first.code, 0, first.stderr);
    const [made] = newCommits(before, gitDir);
    // the same input gives the same commit: a git that fails for every command that names it fails in the judging and not in the build
    const shim = path.join(fs.mkdtempSync(path.join(scratch, 'shim-')), 'bin');
    fs.mkdirSync(shim);
    const realGit = spawnSync('sh', ['-c', 'command -v git'], { env: CLEAN }).stdout.toString().trim();
    fs.writeFileSync(path.join(shim, 'git'), `#!/bin/sh\nfor a in "$@"; do case "$a" in ${made}*) echo "boom ${made}" >&2; exit 1;; esac; done\nexec '${realGit}' "$@"\n`, { mode: 0o755 });
    const saved = process.env.PATH;
    process.env.PATH = `${shim}:${saved}`;
    let got;
    try {
      got = run(argumentsFor('revert-plan', c, work));
    } finally {
      process.env.PATH = saved;
    }
    assert.equal(got.code, 0, got.stderr);
    assert.ok(!got.stdout.includes('boom'));
    const [entry] = JSON.parse(got.stdout).reverts;
    assert.equal(entry.status, 'not-possible');
    assert.deepEqual(entry.reason, { code: 'cannot-be-built', text: NOT_BUILT });
    assert.equal(entry.built, undefined);
    assert.deepEqual(tempFolders(gitDir), []);
  });

  test('an error of the program itself in the build (one that is not Unreadable) is not an entry: it stops the command, and the temporary folder is still removed', () => {
    const { c, work } = workTree('a01-edit-of-sealed-text-seal-not-changed');
    const gitDir = path.join(work, '.git');
    const real = childProcess.spawnSync;
    childProcess.spawnSync = (command, args, ...rest) => {
      if (Array.isArray(args) && args.includes('commit-tree')) throw new TypeError('a defect of the program');
      return real(command, args, ...rest);
    };
    syncBuiltinESMExports();
    try {
      assert.throws(() => run(argumentsFor('revert-plan', c, work)), { name: 'TypeError', message: 'a defect of the program' });
    } finally {
      childProcess.spawnSync = real;
      syncBuiltinESMExports();
    }
    assert.deepEqual(tempFolders(gitDir), []);
    assert.equal(run(argumentsFor('revert-plan', c, work)).code, 0, 'the patch is gone');
  });

  test('a git that fails from the n-th call on: a read of the plan that is not the build (the history, the tip, the commit, its first parent) is an error of the whole command (exit 2), a read of the build is an entry', () => {
    const { c, work } = workTree('a01-edit-of-sealed-text-seal-not-changed');
    const shimFolder = fs.mkdtempSync(path.join(scratch, 'shim-'));
    const shim = path.join(shimFolder, 'bin');
    fs.mkdirSync(shim);
    const counter = path.join(shimFolder, 'count');
    const limit = path.join(shimFolder, 'limit');
    const realGit = spawnSync('sh', ['-c', 'command -v git'], { env: CLEAN }).stdout.toString().trim();
    // a git that counts its calls and fails every call after the number in the file `limit` (no file, no failure)
    fs.writeFileSync(path.join(shim, 'git'), `#!/bin/sh\nn=$(cat '${counter}' 2>/dev/null || echo 0); n=$((n+1)); echo $n > '${counter}'\nif [ -f '${limit}' ] && [ $n -gt $(cat '${limit}') ]; then echo "boom $n" >&2; exit 1; fi\nexec '${realGit}' "$@"\n`, { mode: 0o755 });
    const saved = process.env.PATH;
    const withShim = (failAfter, args) => {
      fs.writeFileSync(counter, '0');
      if (failAfter === null) fs.rmSync(limit, { force: true });
      else fs.writeFileSync(limit, String(failAfter));
      process.env.PATH = `${shim}:${saved}`;
      try { return run(args); } finally { process.env.PATH = saved; }
    };
    // the calls of the audit alone: the plan begins with the next call
    const audited = withShim(null, argumentsFor('audit', c, work));
    assert.ok(audited.code === 0 || audited.code === 1, audited.stderr);
    const auditCalls = Number(fs.readFileSync(counter, 'utf8'));
    assert.ok(auditCalls > 3);
    // revert-plan with the failure moved one call at a time through the plan: the reads first (exit 2), then the build and the judging (the entry), then nothing fails (offered)
    const seen = [];
    for (let extra = 0; extra < 100; extra++) {
      const got = withShim(auditCalls + extra, argumentsFor('revert-plan', c, work));
      if (got.code === 2) {
        assert.equal(got.stdout, '', `call ${extra}`);
        assert.match(got.stderr, /^record-keeper: git .* failed: boom \d+\n$/, `call ${extra}`);
        seen.push('exit 2');
      } else {
        assert.equal(got.code, 0, got.stderr);
        const [entry] = JSON.parse(got.stdout).reverts;
        // the test of the ancestry in the check reads any failure of git as `no` (P-09, as it does for check-pr): the one call that is read so is the refusal of the check, whatever it says
        const ancestry = entry.reason?.code === 'refused' && entry.reason.problems.every(({ rule }) => rule === 'P-09');
        seen.push(entry.status === 'offered' ? 'offered' : ancestry ? 'refused by P-09' : entry.reason.code);
      }
      assert.deepEqual(tempFolders(path.join(work, '.git')), [], `call ${extra}`);
      if (seen.at(-1) === 'offered') break;
    }
    const firstEntry = seen.findIndex((what) => what !== 'exit 2');
    assert.ok(firstEntry >= 3, `the reads of the plan: ${seen.join(', ')}`);
    assert.ok(seen.slice(0, firstEntry).every((what) => what === 'exit 2'));
    assert.equal(seen.at(-1), 'offered', seen.join(', '));
    assert.ok(seen.length - firstEntry >= 4, `the build and its judging: ${seen.join(', ')}`);
    assert.ok(seen.slice(firstEntry, -1).every((what) => what === 'cannot-be-built' || what === 'refused by P-09'), seen.join(', '));
    assert.ok(seen.filter((what) => what === 'refused by P-09').length <= 1, seen.join(', '));
    // audit-plan, with the first call of the plan failing: exit 2 and no issue
    const planned = withShim(auditCalls, argumentsFor('audit-plan', c, work));
    assert.equal(planned.code, 2, planned.stdout);
    assert.equal(planned.stdout, '');
    assert.match(planned.stderr, /^record-keeper: git .* failed: boom \d+\n$/);
  });

  test('an error in the reads that the audit made too is still an error of the whole command (exit 2), not an entry', () => {
    const { clone, tip } = withBadTip('a14-file-that-is-no-record');
    for (const head of ['0'.repeat(40), 'no-such-branch']) {
      const got = run(['revert-plan', '--repo', clone, '--head', head, '--adopted']);
      assert.equal(got.code, 2, head);
      assert.equal(got.stdout, '');
    }
    assert.equal(run(['revert-plan', '--repo', path.join(scratch, 'no-such-repository'), '--head', tip, '--adopted']).code, 2);
  });
});

describe('what the settings of the repository say about the plan', () => {
  test('a problem of the settings counts as a problem, and its file is null', () => {
    const c = caseOf('g01-the-settings-are-still-broken');
    const { reverts } = filled(c);
    assert.equal(reverts[0].reason.problems[0].file, null);
    assert.ok(reverts[0].reason.text.startsWith('the check refuses it: [S-05] '));
    assert.equal(SETTINGS_PATH, '.github/record-keeper/settings.yml');
  });
});

describe('the cap on the lines of a key', () => {
  const idOf = (n) => n.toString(16).padStart(40, '0');
  const fileOf = (n) => `v${String(n).padStart(3, '0')}.txt`;
  /** The entries (newest first) and the violations of `count` commits that each add one stray file: one key, `other:V-05`; the status of the entry of a commit is given by `status`. */
  function history(count, status = () => 'offered') {
    const entries = [];
    const violations = [];
    for (let n = count; n >= 1; n--) {
      const violation = { commit: idOf(n), kind: 'commit', file: fileOf(n), rule: 'V-05', detail: '', paths: [`docs/decisions/${fileOf(n)}`] };
      violations.push(violation);
      const entry = { commit: idOf(n), parent: idOf(n - 1), status: status(n), violations: [{ ...violation, state: 'standing' }], restore: violation.paths, leftAlone: [] };
      if (status(n) === 'offered') entry.built = { tree: 't', problems: 0, acts: [] };
      else entry.reason = { code: 'later-change', text: `later commits changed \`${violation.paths[0]}\``, paths: violation.paths };
      entries.push(entry);
    }
    return { entries, violations };
  }
  const linesOf = (text) => text.split('\n').filter((line) => line.startsWith('- '));
  const COUNT = (n) => `- ${n} older commit${n === 1 ? ' of this key has' : 's of this key have'} no line here. The command \`revert-plan\` lists every commit.`;

  test('25 commits: a line for each, oldest first, and no count line', () => {
    const { entries, violations } = history(25);
    const text = incidentLines(entries, violations).get('other:V-05');
    const lines = linesOf(text);
    assert.equal(lines.length, 25);
    assert.deepEqual(lines.map((line) => line.slice(2, 42)), Array.from({ length: 25 }, (_, i) => idOf(i + 1)));
    assert.ok(text.startsWith('\n- ') && text.endsWith('\n') && !text.includes('older commit'));
  });

  test('26 commits: the 25 newest have a line, oldest of them first, and one line says that 1 older commit has none', () => {
    const { entries, violations } = history(26);
    const text = incidentLines(entries, violations).get('other:V-05');
    const lines = linesOf(text);
    assert.equal(lines.length, 26);
    assert.deepEqual(lines.slice(0, 25).map((line) => line.slice(2, 42)), Array.from({ length: 25 }, (_, i) => idOf(i + 2)));
    assert.ok(!text.includes(idOf(1)), 'the oldest commit is not named');
    assert.equal(lines[25], COUNT(1));
    assert.ok(text.endsWith(`${COUNT(1)}\n`));
    assert.equal(lines[25], '- 1 older commit of this key has no line here. The command `revert-plan` lists every commit.');
  });

  test('27 commits: N is 2 and the words are plural; 300 commits: N is 275 and the body is a few lines long', () => {
    for (const [count, older] of [[27, 2], [28, 3], [300, 275]]) {
      const { entries, violations } = history(count);
      const text = incidentLines(entries, violations).get('other:V-05');
      const lines = linesOf(text);
      assert.equal(lines.length, 26, String(count));
      assert.equal(lines[25], COUNT(older), String(count));
      assert.deepEqual(lines.slice(0, 25).map((line) => line.slice(2, 42)), Array.from({ length: 25 }, (_, i) => idOf(count - 24 + i)), String(count));
    }
    assert.equal(COUNT(2), '- 2 older commits of this key have no line here. The command `revert-plan` lists every commit.');
  });

  test('both statuses count and have a line; a commit with no entry, or whose entry is undone or excused, is not counted', () => {
    const mixed = history(30, (n) => (n % 2 === 0 ? 'not-possible' : 'offered'));
    assert.equal(linesOf(incidentLines(mixed.entries, mixed.violations).get('other:V-05')).at(-1), COUNT(5));
    const without = history(30);
    const entries = without.entries.filter(({ commit }) => commit !== idOf(30)).map((entry) => (entry.commit === idOf(29) ? { ...entry, status: 'undone' } : entry));
    assert.equal(linesOf(incidentLines(entries, without.violations).get('other:V-05')).at(-1), COUNT(3), 'thirty commits, two of them not asked about: 28 are, and 3 have no line');
    const small = history(26, (n) => (n === 26 ? 'undone' : 'offered'));
    assert.ok(!incidentLines(small.entries, small.violations).get('other:V-05').includes('older commit'), '25 commits are asked about: no count line');
  });

  test('the cap is a key at a time: two keys of 26 commits each have a count line each, and a key of 5 has none', () => {
    const one = history(26);
    const other = history(26);
    const second = { entries: other.entries.map((entry) => ({ ...entry, commit: entry.commit.replace(/^0/, '1'), violations: entry.violations.map((v) => ({ ...v, commit: v.commit.replace(/^0/, '1'), rule: 'V-06' })) })), violations: other.violations.map((v) => ({ ...v, commit: v.commit.replace(/^0/, '1'), rule: 'V-06' })) };
    const few = history(5);
    const few2 = { entries: few.entries.map((entry) => ({ ...entry, commit: entry.commit.replace(/^0/, '2'), violations: entry.violations.map((v) => ({ ...v, commit: v.commit.replace(/^0/, '2'), rule: 'V-07' })) })), violations: few.violations.map((v) => ({ ...v, commit: v.commit.replace(/^0/, '2'), rule: 'V-07' })) };
    const lines = incidentLines([...one.entries, ...second.entries, ...few2.entries], [...one.violations, ...second.violations, ...few2.violations]);
    assert.deepEqual([...lines.keys()].sort(), ['other:V-05', 'other:V-06', 'other:V-07']);
    assert.equal(linesOf(lines.get('other:V-05')).at(-1), COUNT(1));
    assert.equal(linesOf(lines.get('other:V-06')).at(-1), COUNT(1));
    assert.equal(linesOf(lines.get('other:V-07')).length, 5);
  });

  test('audit-plan builds the commits that have a line and no other, revert-plan builds them all, and the body is the same as with all built', () => {
    const c = caseOf('h03-twenty-seven-commits-of-one-key');
    const { repo } = built.get(c.id);
    const made = (command) => {
      const clone = path.join(fs.mkdtempSync(path.join(scratch, 'clone-')), 'c.git');
      git(scratch, ['clone', '-q', '--bare', '--no-local', repo, clone]);
      const before = objectsOf(clone);
      const got = run(argumentsFor(command, c, clone));
      assert.equal(got.code === 0 || got.code === 1, true, got.stderr);
      return { got, commits: newCommits(before, clone) };
    };
    const plan = made('revert-plan');
    const audited = made('audit-plan');
    assert.equal(plan.commits.length, 27, 'revert-plan builds all 27');
    assert.equal(audited.commits.length, 25, 'audit-plan builds the 25 that have a line');
    assert.ok(audited.commits.every((id) => plan.commits.includes(id)), 'the same commits');
    const body = JSON.parse(audited.got.stdout).issues[0].body;
    const expected = blocksOf(c)['other:V-05'];
    assert.ok(body.endsWith(expected) && expected.endsWith('- 2 older commits of this key have no line here. The command `revert-plan` lists every commit.\n'));
  });

  test('the plan with a bound has the status not-built for the commits that it does not build, and they count', () => {
    const c = caseOf('h02-twenty-six-commits-of-one-key');
    const { repo, ids } = built.get(c.id);
    const res = audit(repo, ids.c26, { from: ids.c0 });
    const bounded = planReverts(repo, res, { onlyNewest: 25 });
    assert.deepEqual(bounded.filter(({ status }) => status === 'not-built').map(({ commit }) => commit), [ids.c1]);
    assert.equal(bounded.filter(({ status }) => status === 'offered').length, 25);
    const lines = incidentLines(bounded, res.violations).get('other:V-05');
    assert.deepEqual(lines, incidentLines(planReverts(repo, res), res.violations).get('other:V-05'));
    assert.ok(lines.endsWith('- 1 older commit of this key has no line here. The command `revert-plan` lists every commit.\n'));
  });

  // A history on the records of the case a01: each step is the changes of one commit (c1, c2, ...) on top of the one before.
  const historyOf = (id, steps) => {
    const commits = [caseOf('a01-edit-of-sealed-text-seal-not-changed').commits[0]];
    steps.forEach((changes, index) => commits.push({ id: `c${index + 1}`, parents: [commits.at(-1).id], message: `commit c${index + 1}`, changes }));
    const { repo, ids } = build({ id, commits });
    return { repo, ids, count: steps.length };
  };
  const strayFiles = (name, letters = ['a']) => letters.map((letter) => ({ write: `docs/decisions/stray-${name}${letter}.txt`, content: 'x\n' }));
  const lineIds = (block) => [...block.matchAll(/^- ([0-9a-f]{40}): /gm)].map(([, id]) => id);

  test('a commit is counted once for the bound, however many violations of the key it has: 16 commits of two stray files each have 16 lines and no count line, and a bound of 3 builds the 3 newest', () => {
    const { repo, ids, count } = historyOf('i01-sixteen-commits-of-two-stray-files', Array.from({ length: 16 }, (_, n) => strayFiles(String(n + 1).padStart(2, '0'), ['a', 'b'])));
    const res = audit(repo, ids[`c${count}`], { from: ids.c0 });
    for (let n = 1; n <= count; n++) assert.equal(res.violations.filter(({ commit, rule }) => commit === ids[`c${n}`] && rule === 'V-05').length, 2, `two violations of c${n}`);
    const newestFirst = Array.from({ length: count }, (_, n) => ids[`c${count - n}`]);
    const bounded = planReverts(repo, res, { onlyNewest: 3 });
    assert.deepEqual(bounded.map(({ commit }) => commit), newestFirst);
    assert.deepEqual(bounded.map(({ status }) => status), ['offered', 'offered', 'offered', ...Array(count - 3).fill('not-built')]);
    // with the number of the program: every commit has its line, and there is no count line
    const lines = incidentLines(planReverts(repo, res, { onlyNewest: REVERT_LINES_MAX }), res.violations).get('other:V-05');
    assert.deepEqual(lineIds(lines), [...newestFirst].reverse());
    assert.ok(!lines.includes('older commit'));
    assert.equal(lines, incidentLines(planReverts(repo, res), res.violations).get('other:V-05'));
  });

  test('a commit of two keys is built when it is among the newest of one of them, and has a line in the issue of that key only', () => {
    // c2 adds a stray file (key other:V-05) and edits the sealed record 2 (the keys 0002:P-02 and 0002:P-06); 26 commits that each add a stray file follow, so that c2 is the 27th of the
    // key other:V-05 and the only one of the two keys of the record
    const edit = caseOf('a01-edit-of-sealed-text-seal-not-changed').commits[1].changes;
    const steps = [strayFiles('first'), [...strayFiles('mixed'), ...edit], ...Array.from({ length: 26 }, (_, n) => strayFiles(`later-${String(n + 1).padStart(2, '0')}`))];
    const { repo, ids, count } = historyOf('i02-a-commit-of-two-keys', steps);
    const res = audit(repo, ids[`c${count}`], { from: ids.c0 });
    assert.deepEqual([...new Set(res.violations.filter(({ commit }) => commit === ids.c2).map(({ rule }) => rule))].sort(), ['P-02', 'P-06', 'V-05']);
    const bounded = planReverts(repo, res, { onlyNewest: REVERT_LINES_MAX });
    const statusOf = (label) => bounded.find(({ commit }) => commit === ids[label]).status;
    assert.equal(statusOf('c2'), 'offered', 'the only commit of the keys of the record: built');
    assert.equal(statusOf('c1'), 'not-built');
    assert.equal(statusOf('c3'), 'not-built');
    for (let n = 4; n <= count; n++) assert.equal(statusOf(`c${n}`), 'offered', `c${n}`);
    const lines = incidentLines(bounded, res.violations);
    assert.deepEqual([...lines.keys()].sort(), ['0002:P-02', '0002:P-06', 'other:V-05']);
    for (const key of ['0002:P-02', '0002:P-06']) {
      assert.deepEqual(lineIds(lines.get(key)), [ids.c2], key);
      assert.ok(lines.get(key).includes('A revert pull request can be made'), key);
      assert.equal(lines.get(key).includes('older commit'), false, key);
    }
    const shown = lineIds(lines.get('other:V-05'));
    assert.deepEqual(shown, Array.from({ length: 25 }, (_, n) => ids[`c${n + 4}`]));
    assert.ok(!shown.includes(ids.c2), 'no line for c2 in the issue where it is older than the 25 newest');
    assert.ok(lines.get('other:V-05').endsWith('- 3 older commits of this key have no line here. The command `revert-plan` lists every commit.\n'));
  });

  test('the number is in the program and on the pages', () => {
    assert.equal(kit.REVERT_LINES_MAX, 25);
    assert.ok(page.includes('**At most 25 commits of a key have a line.**'));
    assert.ok(fs.readFileSync(path.join(root, 'docs/audit-effects.md'), 'utf8').includes('**for the 25 newest of them at most**'));
  });
});
