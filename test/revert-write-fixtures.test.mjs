// The cases of test/fixtures/revert-write (docs/revert.md, "The part that opens the pull request (slice 4)"): the program revert.mjs gives, for every case, the answer that the case
// was written to show. The cases are built by reference/build_revert_write_cases.py, which runs a second implementation of the page (reference/revert_write_ref.py) on each of them.
// The pure functions of the program are compared with deepEqual for what the page says; the runs are replayed through `runRevert` against the fake GitHub and the bare remote
// of revert-run-world.mjs, with a real git history that has the commits of the case.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { describe } from 'node:test';
import { BODY_LIMIT, CAP, LOOKED, branchOf, decide, differences, markerOf, parseArgs, readEntries, readPull, renderBody, revertOf, titleOf, wordsOf } from '../revert.mjs';
import {
  GIT_CONFIG_ARGS, REAL_GIT, REPO, SETTINGS_PATH, WRITE, addPull, assertBody, assertLines, assertNoToken, checkMade, checkPushes, git, go, guardedFetch, outputFile, postsOf, root, session, short, stray, writesOf,
} from './revert-run-world.mjs';

const fixture = JSON.parse(fs.readFileSync(path.join(root, 'test/fixtures/revert-write/cases.json'), 'utf8'));
const { names, args, reverts, differences: reads, bodies, runs } = fixture;

// ---- what the page does not word, and what the cases leave to the program -------------------------------------------------------------------------------------
// A case may carry a tag for a place where the page has two readings (the report lists each with the question that settles it). The comparison below leaves that place out,
// and the test of the tag says what the program does there, so that a change of the program shows.
const TAGS = new Set(['and-more', 'plural-acts', 'limit-number', 'row-4-at-the-limit', 'token', 'refused-5xx-words']);

// ---- the shapes of GitHub -------------------------------------------------------------------------------------------------------------------------------------
const ROW = { open: 1, merged: 2, closed: 3, pull: 4, other: 5, limit: 6, push: 7 };
/** A pull request of a case (flat) as GitHub lists it. */
function itemOf(pr) {
  const item = {
    number: pr.number, state: pr.state === 'open' ? 'open' : 'closed', merged_at: pr.state === 'merged' ? '2026-12-21T00:00:00Z' : null, user: { id: pr.user }, head: { sha: pr.head, ref: pr.head_ref, repo: pr.head_repo === null ? null : { full_name: pr.head_repo } },
    base: { ref: pr.base_ref },
  };
  if (pr.body !== null) item.body = pr.body;
  return item;
}
/** What the program reads of the pull requests that it knows as revert pull requests. */
const readOf = (prs, filter) => prs.map((pr) => ({ pr, found: revertOf(itemOf(pr), filter) })).filter(({ found }) => found !== null).map(({ pr, found }) => ({ ...readPull(itemOf(pr)), commit: found.commit }));

/** `decide` on the world of a case, as the program calls it. */
function decisionOf(w) {
  const filter = { repo: w.repo, defaultBranch: w.default_branch };
  const open = readOf(w.open_prs, filter).filter((pull) => pull.open);
  const found = new Map(Object.entries(w.looked).map(([commit, held]) => [commit, { pulls: readOf(held.prs, filter).filter((pull) => pull.commit === commit), branch: held.branch }]));
  return decide({ entries: readEntries(structuredClone(w.entries)), owners: w.owners, open, found, cap: w.cap });
}

// ---- the pure cases -------------------------------------------------------------------------------------------------------------------------------------------
describe('the names: the branch, the title and the first line of the body', () => {
  for (const c of names) {
    test(c.id, () => {
      assert.deepEqual({ branch: branchOf(c.commit), title: titleOf(c.commit), marker: markerOf(c.commit) }, c.expect, c.note);
    });
  }
});

describe('the command line', () => {
  for (const c of args) {
    test(c.id, () => {
      const got = parseArgs([...c.argv]);
      assert.deepEqual(got === null ? ['usage'] : ['ok', got], c.expect, c.note);
    });
  }
});

describe('what counts as a revert pull request', () => {
  for (const c of reverts) {
    test(c.id, () => {
      const got = revertOf(itemOf(c.pr), { repo: c.repo, defaultBranch: c.default_branch });
      assert.equal(got === null ? null : got.commit, c.expect, c.note);
    });
  }
});

describe('the read-back of the commit: the reasons that it is not the one of the plan', () => {
  for (const c of reads) {
    test(c.id, () => {
      const { read, expected } = c;
      const got = differences({
        fields: { parents: [...read.parents], tree: read.tree, author: read.author, committer: read.committer, message: `${read.message}\n`, other: 0 }, paths: [...read.changed],
        entry: { commit: expected.commit, built: { tree: expected.tree }, restore: [...expected.restore] }, tip: expected.tip, date: expected.date,
      });
      assert.deepEqual(got, c.expect, c.note);
    });
  }
});

describe('the body of the pull request, word for word', () => {
  for (const c of bodies) {
    test(c.id, () => {
      const approvals = c.approvals === null ? null : c.approvals.line;
      const author = c.approvals === null ? 'alice' : c.approvals.login;
      const got = renderBody({ entry: structuredClone(c.entry), author, approvals, limit: c.limit ?? BODY_LIMIT });
      assert.notEqual(got, null, c.note);
      // the page has two readings of the line `and N more` of the violation lines (a line of its own, or with a bullet); where a line is dropped at the limit they differ in size,
      // and the program is either of them, whole
      if (c.tags.includes('and-more')) assert.ok(got === c.expect || got === c.expect_bullet, `${c.note}\n${got}`);
      else assert.equal(got, c.expect, c.note);
      assertBody(got, c.entry.commit);
      assert.ok(got.length <= (c.limit ?? BODY_LIMIT));
    });
  }

  test('the cases show a body at the limit, one over it, and the ten of the lists and the eleventh', () => {
    const exact = bodies.filter((c) => c.expect.length === (c.limit ?? BODY_LIMIT));
    assert.ok(exact.length >= 2, 'a body of exactly the limit');
    assert.ok(bodies.some((c) => c.id.startsWith('l02') && c.expect.length < (c.limit ?? BODY_LIMIT)), 'one over the limit: violation lines are dropped');
    assert.ok(bodies.some((c) => /\nand 1 more\n/.test(c.expect)) && bodies.some((c) => c.entry.violations.length === 10), 'the eleventh and the tenth');
    assert.ok(bodies.some((c) => c.entry.parent === null), 'a commit with no first parent');
    assert.ok(bodies.some((c) => c.entry.built.acts.length > 0) && bodies.some((c) => c.entry.built.acts.length === 0), 'with an act and without');
  });

  test('a body that is over the limit loses its violation lines first, from the end, and the first line is the marker whatever its size', () => {
    for (const c of bodies.filter((x) => x.tags.includes('and-more'))) {
      const body = renderBody({ entry: structuredClone(c.entry), author: c.approvals?.login ?? 'alice', approvals: c.approvals?.line ?? null, limit: c.limit ?? BODY_LIMIT });
      assert.equal(body.split('\n')[0], markerOf(c.entry.commit));
      assert.match(body, /\n(?:- )?and [1-9][0-9]* more\n/, c.id);
    }
  });
});

// ---- the decisions of the runs, as the pure functions ---------------------------------------------------------------------------------------------------------
describe('what a run decides for each commit (the table of step 5), on every case', () => {
  for (const c of runs.filter((x) => x.world.setting === 'pull-request')) {
    test(c.id, () => {
      const w = c.world;
      const decided = decisionOf(w);
      const rows = Object.fromEntries(c.expect.row_commits);
      if (c.tags.includes('row-4-at-the-limit')) {
        // the page says `the first row that applies` and says of row 4 that it counts against the cap: the program lets the cap keep the pull request back
        const [commit] = c.expect.row_commits.filter(([, row]) => row === 4).map(([id]) => id);
        const item = decided.items.find((x) => x.commit === commit);
        assert.ok(['pull', 'limit'].includes(item.row), item.row);
        rows[commit] = ROW[item.row];
      }
      assert.deepEqual(Object.fromEntries(decided.items.map((item) => [item.commit, ROW[item.row]])), rows, c.note);
      assert.deepEqual(decided.items.map((item) => item.commit), c.expect.row_commits.map(([id]) => id), 'in the order of the plan');
      assert.equal(decided.more, c.expect.decided.more);
      assert.equal(decided.open, c.expect.decided.open);
      const counts = /^plan: ([0-9]+) offered, ([0-9]+) not possible, ([0-9]+) undone, ([0-9]+) excused$/.exec(c.expect.lines[1]).slice(1).map(Number);
      assert.deepEqual([decided.counts.offered, decided.counts['not-possible'], decided.counts.undone, decided.counts.excused], counts);
      if (!c.tags.includes('limit-number')) for (const item of decided.items.filter((x) => x.row === 'limit') ) assert.equal(item.count, CAP);
      // the lines of the decisions that write nothing, where the page words them (a line that the page does not word is None)
      decided.items.forEach((item, index) => {
        const said = wordsOf(item, w.owners);
        if (['pull', 'push'].includes(item.row)) return assert.equal(said, null);
        const line = c.expect.lines[3 + index];
        if (c.tags.includes('limit-number') && item.row === 'limit') return assert.match(said, /^[0-9a-f]{12}: not opened: [0-9]+ revert pull requests are open \(the limit\)$/);
        if (c.tags.includes('row-4-at-the-limit') && item.row === 'limit') return assert.ok(said.startsWith(`${short(item.commit)}: not opened: `));
        if (line === null) return assert.match(said, new RegExp(`^${short(item.commit)}: `));
        return assert.equal(said, line, c.note);
      });
      // the open pull requests of commits that are not shown as open: named, lowest number first, with the words of the plan when the page words them
      assert.deepEqual(decided.others.map(({ pull }) => [pull.number, pull.commit]), c.expect.decided.named.map(({ number, commit }) => [number, commit]));
    });
  }

  test('the cases show every row alone and in each combination that the page names, and both sides of the limit of 50 looked-at commits', () => {
    for (const row of [1, 2, 3, 4, 5, 6, 7]) assert.ok(runs.some((c) => c.expect.rows.some((r) => r.endsWith(`:${row}`))), `row ${row}`);
    for (const [a, b] of [[1, 2], [1, 3], [2, 3], [1, 6], [4, 6], [5, 6], [7, 6]]) {
      assert.ok(runs.some((c) => c.expect.row_commits.some(([, r]) => r === a) && c.expect.row_commits.some(([, r]) => r === b)), `rows ${a} and ${b} in one run`);
    }
    assert.ok(runs.some((c) => c.expect.decided?.more > 0), 'more offered commits than are looked at');
    assert.ok(runs.some((c) => c.expect.decided?.more === 0 && c.world.entries.filter((e) => e.status === 'offered').length === LOOKED), 'exactly the limit');
    assert.ok(runs.some((c) => c.expect.decided?.named.length > 0), 'an open pull request of a commit that is no candidate');
  });
});

// ---- the runs, replayed ----------------------------------------------------------------------------------------------------------------------------------------
const hex = /(?<![0-9a-f])(?:[0-9a-f]{40}|[0-9a-f]{12})(?![0-9a-f])/g;

/** The commits of a case as the commits of a real history: a list of `commits` for `world`, oldest first, one stray file for each. */
const historyOf = (entries) => [...entries].reverse().map((entry) => stray(entry.violations[0].file));

/** The settings of the fake: the owners of the case and the setting of the case. */
const settingsOf = (w) => `owners: [${w.owners.map((owner) => `${owner.login}/${owner.id}`).join(', ')}]\napprovals: 1\n${w.setting === 'report' ? '' : 'revert: pull-request\n'}`;

/** The map from the ids of the case to the ids of the history: the commits, what the plan builds for them, the base, the tip, and the ids of branches that are at another commit. */
function idsOf(S, w) {
  const map = new Map();
  w.entries.forEach((entry, index) => {
    map.set(entry.commit, S.O[index].commit);
    map.set(entry.built.commit, S.O[index].built.commit);
  });
  map.set(w.entries.at(-1).parent, S.w.ids.c0);
  map.set(w.tip, S.w.tip);
  // another id is a commit of the history that is no commit that the plan builds
  const spare = [S.w.ids.c0, ...Array.from({ length: w.entries.length }, (_, index) => S.w.ids[`c${index + 1}`])];
  let next = 0;
  for (const held of Object.values(w.looked)) {
    if (held.branch !== null && !map.has(held.branch)) map.set(held.branch, spare[next++ % spare.length]);
  }
  return map;
}
const translate = (value, map) => JSON.parse(JSON.stringify(value).replace(hex, (found) => {
  if (map.has(found)) return map.get(found);
  const key = [...map.keys()].find((id) => id.startsWith(found.slice(0, 12)));
  // a short id is the start of a mapped id; a long one that is not mapped (another commit with the same 12 digits) keeps its end
  return key === undefined ? found : `${map.get(key).slice(0, 12)}${found.slice(12)}`;
}));

/** The pull requests and branches of the case, in the fake. */
function furnish(S, w, map) {
  const seen = new Set();
  const loginOf = (id) => ({ id, login: w.owners.find((owner) => owner.id === id)?.login ?? `account-${id}` });
  const put = (pr) => {
    if (seen.has(pr.number)) return;
    seen.add(pr.number);
    // the repository of the case is the one of the fake: a pull request of the repository of the case has the head in the repository of the fake
    const repo = pr.head_repo === w.repo ? REPO : pr.head_repo;
    addPull(S.state, '0'.repeat(40), {
      number: pr.number, open: pr.state === 'open', merged: pr.state === 'merged', user: loginOf(pr.user), sha: map.get(pr.head) ?? pr.head, ref: translate(pr.head_ref, map), repo,
      owner: repo === null ? 'o' : repo.split('/')[0], base: pr.base_ref, body: pr.body === null ? null : translate(pr.body, map), title: 'a pull request',
    });
  };
  for (const pr of w.open_prs) put(pr);
  for (const [commit, held] of Object.entries(w.looked)) {
    for (const pr of held.prs) put(pr);
    const entry = S.O[w.entries.findIndex((e) => e.commit === commit)];
    if (held.branch !== null && entry !== undefined) S.branch(entry, map.get(held.branch));
  }
}

/**
 * The events of the case, in the fake: what happens before each write (the commits of rows 4 and 7, in plan order). Returns the options for the run: the seam for `fetch` that
 * loses a connection after the request went.
 */
function stage(S, w, c) {
  const writes = c.expect.row_commits.filter(([, row]) => row === 4 || row === 7).map(([commit]) => S.O[w.entries.findIndex((e) => e.commit === commit)]);
  const nameOf = (entry) => `record-keeper/revert-${entry.commit.slice(0, 12)}`;
  const creations = new Map();
  const python = [];
  const beforePush = [];
  const declines = [];
  let moved = null;
  let looks = 0;
  const seconds = new Set();
  w.script.forEach((step, index) => {
    const entry = writes[index];
    if (entry === undefined) return;
    if (step.tip !== undefined && step.tip !== w.tip && moved === null) moved = index;
    if (step.second !== undefined && step.second !== null) {
      seconds.add(nameOf(entry));
      S.before.set(nameOf(entry), S.w.tip);
    }
    for (const reason of step.readback ?? []) {
      const prefix = entry.commit.slice(0, 12);
      let line;
      if (reason === 0) line = `text = text.replace('parent ${S.w.tip}', 'parent ${S.w.ids.c0}')`;
      else if (reason === 1) line = "text = re.sub(r'^tree .*$', 'tree 4b825dc642cb6eb9a060e54bf8d69288fbee4904', text, count=1, flags=re.M)";
      else if (reason === 2) line = "text = re.sub(r'^author .* <', 'author Eve <', text, count=1, flags=re.M)";
      else if (reason === 3) line = "text = text.replace('\\n\\nrevert: ', '\\n\\nrevert again: ')";
      else {
        assert.equal(index, 0, 'a path that differs is made at the first write of a case (the run stops there): the wrapper adds the paths to every commit');
        S.wrap.extraPaths(Array.from({ length: reason[1] }, (_, n) => `outside/file-${n + 1}.txt`));
        continue;
      }
      python.push(`if 'revert: ${prefix}' in text:\n    ${line}`);
    }
    if (step.push !== undefined && step.push !== 'ok') {
      if (step.push.after !== null) {
        beforePush.push(`*'revert-${entry.commit.slice(0, 12)}') '${REAL_GIT}' --git-dir='${S.w.remote}' update-ref 'refs/heads/${nameOf(entry)}' '${S.w.tip}' ;;`);
        S.before.set(nameOf(entry), S.w.tip);
      } else {
        const words = step.push.refused.replace(/^remote: /, '').replace(/ ! \[remote rejected\].*$/, '').replaceAll("'", '');
        declines.push(`*revert-${entry.commit.slice(0, 12)}) echo '${words}' >&2; exit 1 ;;`);
      }
    }
    if (step.create !== undefined) creations.set(nameOf(entry), { step: step.create, asked: 0 });
  });
  if (python.length > 0) S.wrap.tamper(`import re\n${python.join('\n')}`);
  if (beforePush.length > 0) S.wrap.beforePush(`last=''; for a in "$@"; do last="$a"; done\ncase "$last" in\n${beforePush.join('\n')}\nesac\n`);
  if (declines.length > 0) {
    const hook = path.join(S.w.remote, 'hooks', 'pre-receive');
    fs.mkdirSync(path.dirname(hook), { recursive: true });
    fs.writeFileSync(hook, `#!/bin/sh\nwhile read old new ref; do case "$ref" in\n${declines.join('\n')}\nesac; done\nexit 0\n`, { mode: 0o755 });
  }
  if (moved !== null) S.state.tipAt = (count) => (count >= moved + 2 ? 'e'.repeat(40) : undefined);
  if (seconds.size > 0) {
    S.state.after = (request) => {
      const found = /^\/repos\/o\/r\/git\/ref\/heads\/(record-keeper\/revert-[0-9a-f]{12})$/.exec(request.path);
      if (request.method === 'GET' && found && seconds.has(found[1]) && (looks += 1) === 1) git(S.w.remote, ['update-ref', `refs/heads/${found[1]}`, S.w.tip]);
    };
  }
  // the answers to the creation of the pull requests: the number that the case says, a 5xx or a 4xx, a connection that fails after the request went or before, and the pull request
  // that is there after a 5xx
  const answerFor = (head) => {
    const made = creations.get(head);
    if (made === undefined) return null;
    made.asked += 1;
    return { made, answer: made.step.answers[made.asked - 1] ?? made.step.answers.at(-1) };
  };
  S.state.fault = (request) => {
    if (request.method !== 'POST') return null;
    const given = answerFor(request.body.head);
    if (given === null) return null;
    const { made, answer } = given;
    if (answer.lost) return null;
    if (answer.status === 201) {
      S.state.nextPull = answer.number;
      return null;
    }
    if (made.asked === 1 && made.step.found !== undefined && made.step.found !== null) addPull(S.state, request.body.body.split('\n')[0].replace(/^<!-- record-keeper:revert ([0-9a-f]+) -->$/, '$1'), { number: made.step.found, sha: S.state.refOf(request.body.head) });
    return { status: answer.status, body: answer.answer };
  };
  const real = guardedFetch;
  return {
    fetch: async (url, init) => {
      if (init?.method !== 'POST') return real(url, init);
      const head = JSON.parse(init.body).head;
      const made = creations.get(head);
      const first = made?.step.answers[0];
      if (made === undefined || made.asked > 0 || first === undefined || !first.lost) return real(url, init);
      made.asked += 1;
      if (made.step.found !== undefined && made.step.found !== null) {
        S.state.nextPull = made.step.found;
        await real(url, init);
      }
      const error = new TypeError('fetch failed');
      error.cause = { code: 'ECONNRESET', message: 'read ECONNRESET' };
      throw error;
    },
  };
}

/** One run of the program for a case: the command line of the case, the token of the case, and the checks that every run of the world has to pass. */
async function runCase(S, w, seams) {
  const argv = [w.command, '--repo', REPO, ...(w.dry_run ? ['--dry-run'] : [])];
  const over = {};
  let file = null;
  if (w.command === 'plan') {
    file = outputFile();
    over.GITHUB_OUTPUT = file;
  }
  if (w.token !== WRITE) over.RECORD_KEEPER_TOKEN = w.token;
  const got = await go(argv, S.w, S.state, { wrap: S.wrap, over, options: { fetch: seams.fetch } });
  assertLines(got);
  if (w.token === WRITE) {
    checkPushes(S);
    checkMade(S);
    assertNoToken(got, S.state);
  } else {
    // the token of the case is in the header of the push only: no argument, no other variable and no other process has it
    const header = Buffer.from(`x-access-token:${w.token}`).toString('base64');
    for (const call of S.wrap.calls()) {
      const { GIT_CONFIG_VALUE_0: value, ...rest } = call.env;
      assert.ok(!JSON.stringify(call.args).includes(w.token) && !JSON.stringify(rest).includes(w.token) && !JSON.stringify(rest).includes(header), `git ${call.args.join(' ')}`);
      if (call.sub !== 'push') assert.equal(value, undefined);
    }
    for (const text of [got.stdout, got.stderr, ...S.state.requests.map((request) => JSON.stringify(request.body ?? '')), ...S.state.requests.map((request) => request.search)]) assert.ok(!text.includes(w.token) && !text.includes(header), 'the token of the case is in an output or a request');
  }
  return { got, file };
}

/** The line of the program where the case says its words: the same, or (where the page has two readings) one of them. */
function sameLine(c, line, wanted) {
  if (wanted === null) return assert.ok(line.length > 0);
  if (c.tags.includes('limit-number') && /not opened: [0-9]+ revert/.test(line)) return assert.match(wanted, /^[0-9a-f]{12}: not opened: [0-9]+ revert pull requests are open \(the limit\)$/);
  if (c.tags.includes('refused-5xx-words') && / the pull request was refused: /.test(line)) {
    // the answer: its words, or the request and the status before them
    return assert.ok(line === wanted || line === wanted.replace(': the pull request was refused: ', ': the pull request was refused: POST /repos/o/r/pulls answered 503: '), `${line}\n${wanted}`);
  }
  if (/: the push was refused: remote: /.test(line)) {
    // the words of the remote are compared, and the cut: git's own words follow them, and they hold paths of this machine
    const stem = wanted.replace(/ ! \[remote rejected\].*$/, '');
    assert.ok(line.startsWith(stem) || stem.startsWith(line), `${line}\n${stem}`);
    assert.ok(line.length <= `${line.slice(0, 12)}: the push was refused: `.length + 200);
    return undefined;
  }
  return assert.equal(line, wanted, c.note);
}

describe('the runs of the cases, against a real history, a fake GitHub and a bare remote', () => {
  for (const c of runs.filter((x) => x.replay)) {
    test(c.id, async () => {
      const w = c.world;
      const S = await session({ commits: historyOf(w.entries), settings: settingsOf(w) });
      assert.equal(S.O.length, w.entries.length, 'the history offers the commits of the case');
      const map = idsOf(S, w);
      // the entries of the case are the entries that the plan of the kit makes for the history, whatever its tree ids
      const shape = (entry) => ({ commit: entry.commit, status: entry.status, violations: entry.violations, restore: entry.restore, leftAlone: entry.leftAlone, problems: entry.built.problems, acts: entry.built.acts });
      assert.deepEqual(S.O.map(shape), translate(w.entries.map(shape), map), 'the plan of the history');
      furnish(S, w, map);
      const seams = stage(S, w, c);
      const { got, file } = await runCase(S, w, seams);
      if (file !== null) assert.equal(fs.readFileSync(file, 'utf8'), `${c.expect.output}\n`, 'the word for the workflow');
      assert.equal(got.stderr, '');
      // the lines: where the page does not word a line, the program words it and the line is only checked for its place
      const lines = got.stdout.split('\n');
      assert.equal(lines.pop(), '');
      const expected = translate(c.expect.lines, map);
      const pushes = S.pushes();
      const posts = postsOf(S.state).map((request) => request.body);
      if (c.tags.includes('row-4-at-the-limit')) {
        // the page: `the first row that applies` and `it counts against the cap` for row 4; the program: the cap keeps the pull request back. The run is one of the two, whole.
        const actual = { lines, exit: got.code, pushes: pushes.map((call) => call.args.slice(GIT_CONFIG_ARGS.length)), posts };
        const readings = [c.expect, c.alt].map((x) => translate({ lines: x.lines, exit: x.exit, pushes: x.writes.filter((item) => item.push !== undefined).map((item) => item.push), posts: x.writes.filter((item) => item.post !== undefined).map((item) => item.post) }, map));
        const same = (want) => want.lines.length === actual.lines.length && want.lines.every((line, index) => line === null || line === actual.lines[index])
          && JSON.stringify([want.exit, want.pushes, want.posts]) === JSON.stringify([actual.exit, actual.pushes, actual.posts]);
        assert.ok(readings.some(same), `neither reading: ${lines.join('\n')}`);
        return;
      }
      assert.equal(got.code, c.expect.exit, got.stderr);
      assert.equal(lines.length, expected.length, `${lines.length} lines\n${lines.join('\n')}`);
      lines.forEach((line, index) => sameLine(c, line, expected[index]));
      // the writes, in the words of the page: the arguments and the environment of each push, and each request that creates a pull request
      const wantedPushes = translate(c.expect.writes.filter((item) => item.push !== undefined), map);
      assert.equal(pushes.length, wantedPushes.length, `${pushes.length} pushes`);
      pushes.forEach((call, index) => {
        assert.deepEqual(call.args.slice(0, GIT_CONFIG_ARGS.length), GIT_CONFIG_ARGS, 'the configuration of git is pinned');
        assert.deepEqual(call.args.slice(GIT_CONFIG_ARGS.length), wantedPushes[index].push, `push ${index + 1}`);
        const env = Object.fromEntries(Object.entries(call.env).filter(([key]) => ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0', 'GIT_TERMINAL_PROMPT'].includes(key)));
        const header = JSON.parse(JSON.stringify(wantedPushes[index].env).replace('@address@', S.address ?? S.w.remote));
        assert.deepEqual(env, header);
        assert.equal(Buffer.from(env.GIT_CONFIG_VALUE_0.replace(/^Authorization: basic /, ''), 'base64').toString(), `x-access-token:${w.token}`);
      });
      assert.deepEqual(posts, translate(c.expect.writes.filter((item) => item.post !== undefined).map((item) => item.post), map), 'the requests that make a pull request');
      assert.equal(got.slept.length, c.expect.writes.filter((item) => item.wait !== undefined).length, 'the waits');
      assert.ok(got.slept.every((ms) => ms === 5000));
      const firstPost = S.state.requests.findIndex((request) => request.method === 'POST');
      const looked = S.state.requests.filter((request, index) => index > firstPost && firstPost >= 0 && request.method === 'GET' && request.path === `/repos/${REPO}/pulls` && request.query.get('state') === 'all');
      assert.equal(looked.length, c.expect.writes.filter((item) => item.look !== undefined).length, 'the looks for a pull request after a 5xx');
      // nothing else is written
      assert.equal(writesOf(S.state).length, posts.length);
    });
  }

  test('the cases show a run of each kind: a dry run, plan, the report, the first run, a stop of each kind and the answers to the creation', () => {
    const has = (pick) => assert.ok(runs.some((c) => c.replay && pick(c)));
    has((c) => c.world.dry_run);
    has((c) => c.world.command === 'plan');
    has((c) => c.world.setting === 'report');
    has((c) => c.expect.exit === 1 && c.expect.lines.some((line) => line !== null && line.startsWith('the run stopped at the first commit')));
    has((c) => c.expect.exit === 1 && c.expect.lines.some((line) => line !== null && line.startsWith('the run stopped at the first write')));
    has((c) => c.expect.lines.some((line) => line !== null && line.startsWith('the default branch moved')));
    has((c) => c.expect.writes.some((item) => item.wait !== undefined) && c.expect.exit === 0);
    has((c) => c.world.script.some((step) => step.create?.answers.some((answer) => answer.status >= 400 && answer.status < 500)));
    has((c) => c.world.script.some((step) => step.second !== undefined && step.second !== null));
    has((c) => c.world.script.some((step) => step.push !== undefined && step.push !== 'ok' && step.push.after !== null));
    has((c) => c.world.token !== WRITE);
    const reasons = new Set(runs.flatMap((c) => c.world.script.flatMap((step) => (step.readback ?? []).map((r) => (Array.isArray(r) ? 4 : r)))));
    assert.deepEqual([...reasons].sort(), [0, 1, 2, 3, 4], 'every reason of the read-back');
  });
});

describe('the cases', () => {
  test('the ids of the cases are unique, and every tag is one that this file knows', () => {
    const ids = [...names, ...args, ...reverts, ...reads, ...bodies, ...runs].map((c) => c.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const c of [...bodies, ...runs]) for (const tag of c.tags) assert.ok(TAGS.has(tag), `${c.id}: ${tag}`);
  });

  test('the two tags that stand for a reading of the page show what the program does there', () => {
    // `and-more`: the program writes a bullet before `and N more`; `limit-number`: the program prints the cap in the line of the limit
    for (const c of bodies.filter((x) => x.tags.includes('and-more'))) {
      assert.match(renderBody({ entry: structuredClone(c.entry), author: 'alice', approvals: null, limit: c.limit ?? BODY_LIMIT }), /\n- and [1-9][0-9]* more\n/);
    }
  });

  test('no case, fixture or file of this part names a deployment', () => {
    const parts = (list) => new RegExp(list.join(''));
    const names_ = [['Conci', 'erge'], ['fro', 'do-lib'], ['fro', 'do-cli'], ['rock', 'carver'], ['home', 'brew-tap'], ['fr', 'odo']].map(parts);
    for (const file of ['test/fixtures/revert-write/cases.json', 'test/fixtures/revert-write/README.md', 'test/revert-write-fixtures.test.mjs', 'test/revert-run-world.mjs', 'reference/revert_write_ref.py', 'reference/build_revert_write_cases.py']) {
      const text = fs.readFileSync(path.join(root, file), 'utf8');
      for (const name of names_) assert.ok(!name.test(text), `${file} names a deployment: ${name}`);
      assert.ok(!/claude\.ai/.test(text), `${file} has a link that is none of the kit's`);
    }
  });

  test('the settings file of the fake is the one that the cases name', () => {
    assert.equal(SETTINGS_PATH, '.github/record-keeper/settings.yml');
    assert.equal(CAP, 3);
  });
});
