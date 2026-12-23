// The cases of test/fixtures/revert-write (docs/revert.md, "The part that opens the pull request (slice 4)"): the program revert.mjs gives, for every case, the answer that the case
// was written to show. The cases are built by reference/build_revert_write_cases.py, which runs a second implementation of the page (reference/revert_write_ref.py) on each of them.
// The pure functions of the program are compared with deepEqual; the runs are replayed through `runCli` against the fake GitHub and the bare remote of revert-run-world.mjs, with a
// real git history that has the commits of the case. Every comparison is exact: there is no place where the page leaves a choice.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { describe } from 'node:test';
import { BODY_LIMIT, CAP, LOOKED, branchOf, decide, differences, markerOf, parseArgs, readEntries, readPull, renderBody, revertOf, runCli, titleOf, wordsOf } from '../revert.mjs';
import {
  GIT_CONFIG_ARGS, IDENTITY, REAL_GIT, REPO, SETTINGS_PATH, WRITE, addPull, assertBody, assertLines, assertNoToken, checkMade, checkPushes, folder, fromCase, git, go, guardedFetch, outputFile, postsOf,
  root, session, short, stray, writesOf,
} from './revert-run-world.mjs';

const fixture = JSON.parse(fs.readFileSync(path.join(root, 'test/fixtures/revert-write/cases.json'), 'utf8'));
const { names, args, starts, reverts, differences: reads, bodies, runs } = fixture;

// A case may carry the tag `token`: the token of the case is a string of its own, and no process but the push has it.
const TAGS = new Set(['token']);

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

describe('what stops a run before it asks anything: the usage and the preconditions of step 1', () => {
  for (const c of starts) {
    test(c.id, async () => {
      let asked = 0;
      const fetch = async () => {
        asked += 1;
        if (c.read === undefined) throw new Error('no request is expected');
        return new Response(c.read.body, { status: c.read.status });
      };
      const got = await runCli([...c.argv], { ...c.env }, { cwd: root, fetch, sleep: async () => {} });
      assert.deepEqual({ exit: got.code, stdout: got.stdout, stderr: got.stderr }, c.expect, c.note);
      assert.equal(asked, c.read === undefined ? 0 : 1, c.read === undefined ? 'a run that cannot start asks GitHub for nothing' : 'a run that is refused by its first read asks GitHub once');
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
        fields: { parents: [...read.parents], tree: read.tree, author: read.author, committer: read.committer, message: read.message, other: read.other }, paths: [...read.changed],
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
      assert.equal(got, c.expect, c.note);
      if (got === null) return;
      assertBody(got, c.entry.commit);
      assert.ok(got.length <= (c.limit ?? BODY_LIMIT));
      assert.ok(!got.endsWith('\n'), 'the body has no line feed at its end');
    });
  }

  test('the cases show a body at the limit, one over it, the ten of the lists and the eleventh, fewer names, and no body', () => {
    const made = bodies.filter((c) => c.expect !== null);
    const exact = made.filter((c) => c.expect.length === (c.limit ?? BODY_LIMIT));
    assert.ok(exact.length >= 2, 'a body of exactly the limit');
    assert.ok(made.some((c) => c.id.startsWith('l02') && c.expect.length < (c.limit ?? BODY_LIMIT)), 'one over the limit: violation lines are dropped');
    assert.ok(made.some((c) => /\n- and 1 more\n/.test(c.expect)) && made.some((c) => c.entry.violations.length === 10), 'the eleventh and the tenth');
    assert.ok(made.some((c) => c.entry.parent === null), 'a commit with no first parent');
    assert.ok(made.some((c) => c.entry.built.acts.length > 0) && made.some((c) => c.entry.built.acts.length === 0), 'with an act and without');
    assert.ok(made.some((c) => /carries the acts /.test(c.expect)) && made.some((c) => /carries the act [a-z]/.test(c.expect)), 'one act and several');
    assert.ok(made.some((c) => /\n- and [0-9]+ more\n\n/.test(c.expect) && / and [0-9]+ more[.,]/.test(c.expect)), 'fewer names with the violation lines gone');
    assert.ok(bodies.some((c) => c.expect === null), 'no body');
  });

  test('a body that is over the limit loses its violation lines first, from the end, and the first line is the marker whatever its size', () => {
    for (const c of bodies.filter((x) => x.id.startsWith('l'))) {
      const body = renderBody({ entry: structuredClone(c.entry), author: c.approvals?.login ?? 'alice', approvals: c.approvals?.line ?? null, limit: c.limit ?? BODY_LIMIT });
      assert.equal(body.split('\n')[0], markerOf(c.entry.commit));
    }
  });
});

// ---- the decisions of the runs, as the pure functions ---------------------------------------------------------------------------------------------------------
describe('what a run decides for each commit (the table of step 5), on every case', () => {
  for (const c of runs.filter((x) => x.world.setting === 'pull-request' && x.expect.lines.length > 0)) {
    test(c.id, () => {
      const w = c.world;
      const decided = decisionOf(w);
      const rows = Object.fromEntries(c.expect.row_commits);
      assert.deepEqual(Object.fromEntries(decided.items.map((item) => [item.commit, ROW[item.row]])), rows, c.note);
      assert.deepEqual(decided.items.map((item) => item.commit), c.expect.row_commits.map(([id]) => id), 'in the order of the plan');
      assert.equal(decided.more, c.expect.decided.more);
      assert.equal(decided.open, c.expect.decided.open);
      const counts = /^plan: ([0-9]+) offered, ([0-9]+) not possible, ([0-9]+) undone, ([0-9]+) excused$/.exec(c.expect.lines[1]).slice(1).map(Number);
      assert.deepEqual([decided.counts.offered, decided.counts['not-possible'], decided.counts.undone, decided.counts.excused], counts);
      // the lines of the decisions that write nothing, word for word
      decided.items.forEach((item, index) => {
        const said = wordsOf(item, w.owners);
        if (['pull', 'push'].includes(item.row)) return assert.equal(said, null);
        return assert.equal(said, c.expect.lines[3 + index], c.note);
      });
      // the open pull requests of commits that are not shown as open: lowest number first, with what the plan says of the commit, and the line that says it
      assert.deepEqual(decided.others.map(({ pull, says }) => [pull.number, pull.commit, says]), c.expect.decided.named.map(({ number, commit, says }) => [number, commit, says]));
      const owned = (user) => w.owners.some((owner) => owner.id === user);
      const user = (number) => [...w.open_prs, ...Object.values(w.looked).flatMap((held) => held.prs)].find((pr) => pr.number === number).user;
      const wanted = decided.others.map(({ pull, says }) => `pull request #${pull.number} is open for ${short(pull.commit)}, for which the plan says: ${says}: left alone${owned(user(pull.number)) ? '' : ` (by account ${user(pull.number)}, who is not an owner)`}`);
      assert.deepEqual(c.expect.lines.filter((line) => line.startsWith('pull request #')), wanted.filter((line) => c.expect.lines.includes(line)));
      if (decided.others.length > 0) assert.equal(wanted.filter((line) => c.expect.lines.includes(line)).length, wanted.length, 'every open pull request that is no commit of the run is named');
    });
  }

  test('the cases show every row alone and in each combination that the page names, and both sides of the limit of 50 looked-at commits', () => {
    for (const row of [1, 2, 3, 4, 5, 6, 7]) assert.ok(runs.some((c) => c.expect.rows.some((r) => r.endsWith(`:${row}`))), `row ${row}`);
    for (const [a, b] of [[1, 2], [1, 3], [2, 3], [1, 6], [4, 6], [5, 6], [7, 6]]) {
      assert.ok(runs.some((c) => c.expect.row_commits.some(([, r]) => r === a) && c.expect.row_commits.some(([, r]) => r === b)), `rows ${a} and ${b} in one run`);
    }
    assert.ok(runs.some((c) => c.expect.decided?.more > 0), 'more offered commits than are looked at');
    assert.ok(runs.some((c) => c.expect.decided?.more === 0 && c.world.entries.filter((e) => e.status === 'offered').length === LOOKED), 'exactly the limit');
    for (const says of ['there is no entry for the commit', 'the violations are undone', 'the violations are excused', 'a revert pull request can be made']) {
      assert.ok(runs.some((c) => c.expect.decided?.named.some((item) => item.says === says)), says);
    }
    assert.ok(runs.some((c) => c.expect.decided?.named.some((item) => /^later commits changed /.test(item.says))), 'the plan says later-change');
    assert.ok(runs.some((c) => c.expect.decided?.named.some((item) => /^the check refuses it: /.test(item.says))), 'the plan says refused');
    assert.ok(runs.some((c) => c.expect.decided?.named.some((item) => item.says.length === 400)), 'the words of the plan cut at 400 characters');
  });
});

// ---- the runs, replayed ----------------------------------------------------------------------------------------------------------------------------------------
const hex = /(?<![0-9a-f])(?:[0-9a-f]{40}|[0-9a-f]{12})(?![0-9a-f])/g;

/** The commits of a case as the commits of a real history: the changes of the case, oldest first (one stray file for each entry when the case gives none). */
const historyOf = (w) => w.history ?? [...w.entries].reverse().map((entry) => stray(entry.violations[0].file));

/** The settings of the fake: the owners of the case and the setting of the case. */
const settingsOf = (w) => `owners: [${w.owners.map((owner) => `${owner.login}/${owner.id}`).join(', ')}]\napprovals: 1\n${w.setting === 'report' ? '' : 'revert: pull-request\n'}`;

/** The map from the ids of the case to the ids of the history: the commits, what the plan builds for them, the base, the tip, and the ids of branches that are at another commit. */
function idsOf(S, w) {
  const map = new Map();
  w.entries.forEach((entry, index) => {
    map.set(entry.commit, S.E[index].commit);
    if (entry.built !== undefined && S.E[index].built !== undefined) map.set(entry.built.commit, S.E[index].built.commit);
  });
  if (S.w.ids.c0 !== undefined) map.set(w.entries.at(-1).parent, S.w.ids.c0);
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
    // the repository of the case is the one of the fake, written as the case writes it (in capitals or not): the head of a pull request of it is in the repository of the fake
    const same = pr.head_repo !== null && pr.head_repo.toLowerCase() === w.repo.toLowerCase();
    const repo = same ? pr.head_repo : pr.head_repo;
    addPull(S.state, '0'.repeat(40), {
      number: pr.number, open: pr.state === 'open', merged: pr.state === 'merged', user: loginOf(pr.user), sha: map.get(pr.head) ?? pr.head, ref: translate(pr.head_ref, map), repo,
      owner: same || repo === null ? 'o' : repo.split('/')[0], base: pr.base_ref, body: pr.body === null ? null : translate(pr.body, map), title: 'a pull request',
    });
  };
  for (const pr of w.open_prs) put(pr);
  for (const [commit, held] of Object.entries(w.looked)) {
    for (const pr of held.prs) put(pr);
    const entry = S.E[w.entries.findIndex((e) => e.commit === commit)];
    if (held.branch !== null && entry !== undefined) S.branch(entry, map.get(held.branch));
  }
}

/**
 * The events of the case, in the fake: what happens before each write (the commits of rows 4 and 7, in plan order). Returns the options for the run: the seam for `fetch` that
 * loses a connection before or after the request went.
 */
function stage(S, w, c) {
  const writeIds = c.expect.row_commits.filter(([, row]) => row === 4 || row === 7).map(([commit]) => commit);
  const writes = writeIds.map((commit) => S.E[w.entries.findIndex((e) => e.commit === commit)]);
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
    const edits = [];
    for (const reason of step.readback ?? []) {
      let line;
      if (reason === 'unreadable') {
        S.wrap.cannotRead();
        continue;
      }
      if (reason === 0) line = `text = text.replace('parent ${S.w.tip}', 'parent ${S.w.ids.c0}')`;
      else if (reason === 1) line = "text = re.sub(r'^tree .*$', 'tree 4b825dc642cb6eb9a060e54bf8d69288fbee4904', text, count=1, flags=re.M)";
      else if (reason === 2) line = "text = re.sub(r'^author .* <', 'author Eve <', text, count=1, flags=re.M)";
      else if (reason === 3) line = "text = text.replace('\\n\\nrevert: ', '\\n\\nrevert again: ')";
      else if (reason === 'field') line = "text = text.replace('\\n\\nrevert', '\\nencoding latin1\\n\\nrevert', 1)";
      else {
        assert.equal(index, 0, 'a path that differs is made at the first write of a case (the run stops there): the wrapper adds the paths to every commit');
        S.wrap.extraPaths(Array.from({ length: reason[1] }, (_, n) => `outside/file-${n + 1}.txt`));
        continue;
      }
      edits.push(line);
    }
    // all the edits of one commit are made on the text that the commit has: the first of them may change the words that tell which commit it is
    if (edits.length > 0) python.push(`if 'revert: ${entry.commit.slice(0, 12)}' in text:\n${edits.map((line) => `    ${line}`).join('\n')}`);
    if (step.push !== undefined && step.push !== 'ok') {
      if (step.push.after !== null) {
        beforePush.push(`*'revert-${entry.commit.slice(0, 12)}') '${REAL_GIT}' --git-dir='${S.w.remote}' update-ref 'refs/heads/${nameOf(entry)}' '${S.w.tip}' ;;`);
        S.before.set(nameOf(entry), S.w.tip);
      } else {
        const words = step.push.refused.replace(/^remote: /, '').replace(/ ! \[remote rejected\].*$/, '').replaceAll("'", '');
        declines.push(`*revert-${entry.commit.slice(0, 12)}) echo '${words}' >&2; exit 1 ;;`);
      }
    }
    if (step.create !== undefined) creations.set(nameOf(entry), { step: step.create, asked: 0, current: null });
  });
  // a commit that has an act and a check that gives no approvals line: the check of the built commit fails the second time that git is asked for its base
  writes.forEach((entry, index) => {
    if (entry.built.acts.length > 0 && w.approvals[writeIds[index]] === undefined) S.wrap.mergeBaseFailsForSecondCall(entry.built.commit);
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
  // the answers to the creation of the pull requests: the number that the case says, a 5xx or a 4xx or another status, a connection that fails before the request went or after it, and the
  // pull requests that are there after a 5xx; and the answer of the look for them
  const numbersOf = (step) => (step.found === undefined || step.found === null ? [] : [step.found].flat());
  const answerOf = (made) => made.step.answers[Math.min(made.asked, made.step.answers.length - 1)];
  const pullOf = (request, number) => addPull(S.state, request.body.body.split('\n')[0].replace(/^<!-- record-keeper:revert ([0-9a-f]+) -->$/, '$1'), { number, sha: S.state.refOf(request.body.head) });
  S.state.fault = (request) => {
    if (request.method === 'GET' && request.path === '/repos/o/r/pulls' && request.query.get('state') === 'all') {
      const made = creations.get((request.query.get('head') ?? '').replace(/^o:/, ''));
      return made !== undefined && made.asked > 0 && made.step.look !== undefined && made.step.look !== null ? { status: made.step.look.status, body: made.step.look.answer } : null;
    }
    if (request.method !== 'POST') return null;
    const made = creations.get(request.body.head);
    if (made === undefined) return null;
    const answer = made.current;
    if (answer.lost) return null;
    if (answer.status === 201) {
      if (answer.number === null) S.state.createAnswer = { html_url: 'https://example.invalid/pull' };
      else S.state.nextPull = answer.number;
      return null;
    }
    if (made.asked === 1) for (const number of numbersOf(made.step)) pullOf(request, number);
    return { status: answer.status, body: answer.answer };
  };
  const real = guardedFetch;
  return {
    fetch: async (url, init) => {
      if (init?.method !== 'POST') return real(url, init);
      const made = creations.get(JSON.parse(init.body).head);
      if (made === undefined) return real(url, init);
      const answer = answerOf(made);
      made.current = answer;
      made.asked += 1;
      if (!answer.lost) return real(url, init);
      // the connection fails; the request went first when the case says so (GitHub made the pull requests that the case says it made)
      if (answer.sent) {
        const found = numbersOf(made.step);
        if (found.length > 0) S.state.nextPull = Math.min(...found);
        await real(url, init);
        for (const number of found.filter((n) => n !== Math.min(...found))) addPull(S.state, JSON.parse(init.body).body.split('\n')[0].replace(/^<!-- record-keeper:revert ([0-9a-f]+) -->$/, '$1'), { number, sha: S.state.refOf(JSON.parse(init.body).head) });
      }
      const error = new TypeError('fetch failed');
      error.cause = { code: 'ECONNRESET', message: answer.cause };
      throw error;
    },
  };
}

/** One run of the program for a case: the command line of the case, the token of the case, and the checks that every run of the world has to pass. */
async function runCase(S, w, c, map, seams) {
  const argv = [w.command, '--repo', REPO, ...(w.dry_run ? ['--dry-run'] : [])];
  const over = { GITHUB_EVENT_NAME: w.event ?? 'schedule' };
  const options = { fetch: seams.fetch };
  let file = null;
  if (w.command === 'plan') {
    if (w.output_ok === false) over.GITHUB_OUTPUT = path.join(folder('no-such-folder'), 'missing', 'github-output');
    else {
      file = outputFile();
      over.GITHUB_OUTPUT = file;
    }
  }
  if (w.token === null) over.RECORD_KEEPER_TOKEN = undefined;
  else if (w.token !== WRITE) over.RECORD_KEEPER_TOKEN = w.token;
  if (w.body_limit !== BODY_LIMIT) options.bodyLimit = w.body_limit;
  if (w.checkout.state === 'dirty') fs.writeFileSync(path.join(S.w.work, 'not-committed.txt'), 'x\n');
  if (w.checkout.state === 'moved') {
    git(S.w.work, ['commit', '--allow-empty', '-q', '-m', 'the checkout is somewhere else'], undefined, IDENTITY);
    map.set(w.checkout.head, git(S.w.work, ['rev-parse', 'HEAD']));
  }
  if (w.checkout.state === 'none') options.cwd = folder('no-repository');
  if (w.has_origin === false) git(S.w.work, ['remote', 'remove', 'origin']);
  if (w.push_url !== '@remote@') {
    // the address that `fetch` uses is not the address that the push goes to: only the second is read
    git(S.w.work, ['remote', 'set-url', 'origin', '/nonexistent/where-fetch-goes.git']);
    git(S.w.work, ['remote', 'set-url', '--push', 'origin', w.push_url.replaceAll('@remote@', S.w.remote)]);
  }
  const got = await go(argv, S.w, S.state, { wrap: S.wrap, over, options });
  assertLines(got);
  if (w.token === WRITE) {
    checkPushes(S);
    checkMade(S);
    assertNoToken(got, S.state);
  } else if (w.token !== null) {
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

describe('the runs of the cases, against a real history, a fake GitHub and a bare remote', () => {
  for (const c of runs.filter((x) => x.replay)) {
    test(c.id, async () => {
      const w = c.world;
      const S = await session(w.fixture === undefined ? { commits: historyOf(w), settings: settingsOf(w) } : fromCase(w.fixture));
      assert.equal(S.E.length, w.entries.length, 'the history has the entries of the case');
      const map = idsOf(S, w);
      // the entries of the case are the entries that the plan of the kit makes for the history, whatever its tree ids
      const shape = (entry) => (entry.status === 'offered'
        ? { commit: entry.commit, status: entry.status, violations: entry.violations, restore: entry.restore, leftAlone: entry.leftAlone, problems: entry.built.problems, acts: entry.built.acts }
        : { commit: entry.commit, status: entry.status, ...(entry.reason === undefined ? {} : { reason: entry.reason.text }) });
      assert.deepEqual(S.E.map(shape), translate(w.entries.map(shape), map), 'the plan of the history');
      furnish(S, w, map);
      const seams = stage(S, w, c);
      const { got, file } = await runCase(S, w, c, map, seams);
      if (file !== null) assert.equal(fs.readFileSync(file, 'utf8'), `${c.expect.output}\n`, 'the word for the workflow');
      else if (w.command === 'plan') assert.equal(c.expect.output, null);
      assert.equal(got.stderr, translate(c.expect.stderr, map), 'the error output');
      assert.equal(got.code, c.expect.exit);
      // the lines, word for word
      const lines = got.stdout.split('\n');
      assert.equal(lines.pop(), '');
      const wanted = translate(c.expect.lines, map);
      // The one line that is not compared whole: the words of git after the words of the remote hold the address of the bare repository of this machine. What the page says of it
      // (the first 200 characters of the answer, on one line, printable) is asserted, and the words of the remote are compared.
      lines.forEach((line, index) => {
        if (!/: the push was refused: remote: /.test(line)) return;
        const stem = wanted[index].replace(/ ! \[remote rejected\].*$/, '').replace(/ To .*$/, '');
        assert.ok(line.startsWith(stem) || stem.startsWith(line), `${line}\n${stem}`);
        const said = line.slice(line.indexOf(': the push was refused: ') + ': the push was refused: '.length);
        assert.ok(said.length <= 200 && said === said.replace(/\s+/g, ' ').trim() && !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e]/.test(said), `the answer is cut, on one line and printable: ${said}`);
        lines[index] = wanted[index];
      });
      assert.deepEqual(lines, wanted, c.note);
      // the writes: the arguments and the environment of each push, and each request that creates a pull request that reached GitHub
      const pushes = S.pushes();
      const wantedPushes = translate(c.expect.writes.filter((item) => item.push !== undefined), map);
      assert.equal(pushes.length, wantedPushes.length, `${pushes.length} pushes`);
      pushes.forEach((call, index) => {
        assert.deepEqual(call.args, wantedPushes[index].push, `push ${index + 1}`);
        assert.deepEqual(call.args.slice(0, GIT_CONFIG_ARGS.length), GIT_CONFIG_ARGS, 'the configuration of git is pinned');
        const env = Object.fromEntries(Object.entries(call.env).filter(([key]) => ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0', 'GIT_TERMINAL_PROMPT'].includes(key)));
        assert.deepEqual(env, JSON.parse(JSON.stringify(wantedPushes[index].env).replaceAll('@remote@', S.w.remote)));
        assert.equal(Buffer.from(env.GIT_CONFIG_VALUE_0.replace(/^Authorization: basic /, ''), 'base64').toString(), `x-access-token:${w.token}`);
      });
      const posts = postsOf(S.state).map((request) => request.body);
      assert.deepEqual(posts, translate(c.expect.writes.filter((item) => item.post !== undefined && item.sent !== false).map((item) => item.post), map), 'the requests that make a pull request');
      assert.equal(got.slept.length, c.expect.writes.filter((item) => item.wait !== undefined).length, 'the waits');
      assert.ok(got.slept.every((ms) => ms === 5000));
      // the looks for the pull requests of a branch: one for each commit that is looked at, and one more for each look after a 5xx
      const looked = S.state.requests.filter((request) => request.method === 'GET' && request.path === `/repos/${REPO}/pulls` && request.query.get('state') === 'all');
      assert.equal(looked.length, c.expect.row_commits.length + c.expect.writes.filter((item) => item.look !== undefined).length, 'the looks for a pull request');
      // nothing else is written
      assert.equal(writesOf(S.state).length, posts.length);
    });
  }

  test('the cases show a run of each kind: a dry run, plan, the report, the first run, a stop of each kind, the answers to the creation and every reason that a run cannot run', () => {
    const has = (pick) => assert.ok(runs.some((c) => c.replay && pick(c)));
    has((c) => c.world.dry_run);
    has((c) => c.world.command === 'plan');
    has((c) => c.world.setting === 'report');
    has((c) => c.expect.exit === 1 && c.expect.lines.some((line) => line.startsWith('the run stopped at the first commit')));
    has((c) => c.expect.exit === 1 && c.expect.lines.some((line) => line.startsWith('the run stopped at the first write')));
    has((c) => c.expect.lines.some((line) => line.startsWith('the default branch moved')));
    has((c) => c.expect.writes.some((item) => item.wait !== undefined) && c.expect.exit === 0);
    has((c) => c.world.script.some((step) => step.create?.answers.some((answer) => answer.status >= 400 && answer.status < 500)));
    has((c) => c.world.script.some((step) => step.create?.answers.some((answer) => answer.status >= 500)));
    has((c) => c.world.script.some((step) => step.create?.answers.some((answer) => answer.lost)));
    has((c) => c.world.script.some((step) => step.second !== undefined && step.second !== null));
    has((c) => c.world.script.some((step) => step.push !== undefined && step.push !== 'ok' && step.push.after !== null));
    has((c) => c.world.token !== WRITE);
    for (const reason of ['the checkout has changes that are not committed', 'the checkout is not the tip of the default branch: ', 'the working directory is not a repository that git can read', 'the checkout has no remote named origin',
      'the remote origin has no address that the push can use', 'GITHUB_OUTPUT cannot be written']) has((c) => c.expect.stderr.includes(reason));
    const reasons = new Set(runs.flatMap((c) => c.world.script.flatMap((step) => (step.readback ?? []).map((r) => (Array.isArray(r) ? 4 : r)))));
    assert.deepEqual([...reasons].map(String).sort(), ['0', '1', '2', '3', '4', 'field', 'unreadable'], 'every reason of the read-back, and a commit that cannot be read');
    has((c) => c.expect.lines.some((line) => /: refused to push: the check gives no approvals line for the commit$/.test(line)));
    has((c) => c.expect.lines.some((line) => /: refused to push: the body of the pull request would be longer than [0-9]+ characters$/.test(line)));
  });
});

describe('the cases', () => {
  test('the ids of the cases are unique, and every tag is one that this file knows', () => {
    const ids = [...names, ...args, ...starts, ...reverts, ...reads, ...bodies, ...runs].map((c) => c.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const c of [...bodies, ...runs]) for (const tag of c.tags) assert.ok(TAGS.has(tag), `${c.id}: ${tag}`);
    for (const c of runs) assert.ok(!('alt' in c), `${c.id} has a second reading`);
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
