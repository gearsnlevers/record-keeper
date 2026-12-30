// The pull request check (docs/workflow.md): check-pull-request.mjs against a local server that plays GitHub and against real git repositories.
// The repositories are built with `git fast-import`; the work directory is a clone, as it is in the job.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { after, before, describe } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CannotRun, checkPullRequest, readNeeds, runCli } from '../check-pull-request.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const script = path.join(root, 'check-pull-request.mjs');
const change = JSON.parse(fs.readFileSync(path.join(root, 'test/fixtures/change/cases.json'), 'utf8'));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'record-keeper-github-'));
const servers = [];
// Nothing here may reach the network: a request to anything but this machine is a failure of the test.
const realFetch = globalThis.fetch;
globalThis.fetch = (url, ...rest) => {
  const { hostname } = new URL(url);
  if (hostname !== '127.0.0.1' && hostname !== 'localhost') throw new Error(`a test made a request to ${url}`);
  return realFetch(url, ...rest);
};
after(() => {
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
  fs.rmSync(scratch, { recursive: true, force: true });
});

// ---- git ------------------------------------------------------------------------------------------------------------------------------

const CLEAN = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
const git = (cwd, args, input) => {
  const result = spawnSync('git', args, { cwd, input, env: { ...CLEAN, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } });
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.toString('utf8').trim();
};
const data = (text) => `data ${Buffer.byteLength(text)}\n${text}\n`;
const treeOf = (list) => new Map(list.map((f) => [f.path, f.content]));
const commitStream = (ref, tree, parent) => {
  const lines = [`commit refs/heads/${ref}\ncommitter T <t@example.com> 0 +0000\n${data('case')}`];
  if (parent) lines.push(`from refs/heads/${parent}\n`);
  lines.push('deleteall\n');
  for (const [file, content] of [...tree].sort((a, b) => (a[0] < b[0] ? -1 : 1))) lines.push(`M 100644 inline ${file}\n${data(content)}`);
  return Buffer.from(lines.join(''));
};

// The base: the fixture tree `owned` with one approval needed. The head: record 0007 is accepted (one act, `accept`).
const SETTINGS = '.github/record-keeper/settings.yml';
const baseTree = treeOf(change.trees.owned);
baseTree.set(SETTINGS, 'owners: [alice/1001, bob/1002]\napprovals: 1\n');
const headTree = new Map(baseTree);
for (const c of change.cases.find((x) => x.id === 'w22-accept-with-owners').changes) headTree.set(c.write, c.content);
// The tree `world` with owners, and three heads of it: an erratum, deviation notes (an issue and a pull request), and both together.
const worldTree = treeOf(change.trees.world);
worldTree.set(SETTINGS, 'owners: [alice/1001, bob/1002]\napprovals: 1\n');
const headOf = (id) => {
  const tree = new Map(worldTree);
  for (const c of change.cases.find((x) => x.id === id).changes) if (c.write !== undefined) tree.set(c.write, c.content);
  return tree;
};

let origin;
let ids;
before(() => {
  origin = path.join(scratch, 'origin.git');
  git(scratch, ['init', '-q', '--bare', origin]);
  const ahead = new Map(baseTree);
  ahead.set('NOTES.txt', 'the base moved on\n');
  git(origin, ['fast-import', '--quiet'], Buffer.concat([
    commitStream('main', baseTree),
    commitStream('release', baseTree),
    commitStream('pr', headTree, 'main'),
    commitStream('moved', ahead, 'main'),
    commitStream('world', worldTree),
    commitStream('erratum', headOf('r01-erratum'), 'world'),
    commitStream('notes', headOf('x10-deviation-two-notes-at-once'), 'world'),
    commitStream('both', headOf('x40-deviation-and-erratum-on-two-records'), 'world'),
  ]));
  ids = Object.fromEntries(['main', 'release', 'pr', 'moved', 'world', 'erratum', 'notes', 'both'].map((name) => [name, git(origin, ['rev-parse', `refs/heads/${name}`])]));
  git(origin, ['update-ref', 'refs/pull/1/head', ids.pr]);
  git(origin, ['update-ref', 'refs/pull/2/head', ids.erratum]);
  git(origin, ['update-ref', 'refs/pull/3/head', ids.notes]);
  git(origin, ['update-ref', 'refs/pull/4/head', ids.both]);
  git(origin, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
});

let clones = 0;
/** A fresh clone of a repository (the origin by default), where the check runs. */
function workdir(from = origin) {
  const dir = path.join(scratch, `work-${(clones += 1)}`);
  git(scratch, ['clone', '-q', from, dir]);
  return dir;
}

// ---- the server that plays GitHub -------------------------------------------------------------------------------------------------------

async function serve(handler) {
  const requests = [];
  const server = http.createServer((request, response) => {
    requests.push({ url: request.url, headers: request.headers });
    const answer = handler(request.url, requests.length, `http://${request.headers.host}`) ?? { status: 404, body: { message: 'Not Found' } };
    response.writeHead(answer.status ?? 200, { 'content-type': 'application/json', ...answer.headers });
    response.end(typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return { url: `http://127.0.0.1:${server.address().port}`, requests };
}

const TOKEN = 'ghs_testtoken1234567890';
// The last line of a failed check when an approval is missing (docs/approvals.md#what-it-prints), passed on as `check-pr` prints it.
const REVIEW_HINT = 'a review does not start this check: after the approval, press Re-run on this run, or push, or edit the pull request\n';
const T1 = '2026-11-01T09:00:00Z';
const T2 = '2026-11-02T09:00:00Z';
const T3 = '2026-11-03T09:00:00Z';
const review = (id, user, state, at, commit = ids.pr) => ({ id, user: { id: user, login: 'whoever' }, state, commit_id: commit, submitted_at: at });
const pullBody = (over = {}) => ({ number: 1, state: 'open', head: { sha: ids.pr }, base: { ref: 'main' }, user: { id: 4242 }, ...over });
const filler = (from, count) => Array.from({ length: count }, (_, i) => review(from + i, 5000 + i, 'COMMENTED', T1));

/**
 * GitHub for the repository o/r: `pulls` are the answers to the successive reads of the pull request (the last one repeats) and `pages`
 * the pages of the reviews. The Link header is written the way GitHub writes it, to the path `/repositories/7/...`.
 */
const github = ({ pulls = [pullBody()], pages = [[]], link, number: n = 1, extra } = {}) => {
  let reads = 0;
  return (url, count, origin) => {
    const address = new URL(url, origin);
    const more = extra?.(address, origin);
    if (more) return more;
    if (address.pathname === `/repos/o/r/pulls/${n}`) {
      reads += 1;
      return { body: pulls[Math.min(reads, pulls.length) - 1] };
    }
    if (address.pathname === `/repos/o/r/pulls/${n}/reviews` || address.pathname === `/repositories/7/pulls/${n}/reviews`) {
      const number = Number(address.searchParams.get('page') ?? 1);
      const here = (page) => `${origin}/repositories/7/pulls/${n}/reviews?per_page=100&page=${page}`;
      const parts = [];
      if (number < pages.length) parts.push(`<${here(number + 1)}>; rel="next"`, `<${here(pages.length)}>; rel="last"`);
      if (number > 1) parts.push(`<${here(1)}>; rel="first"`, `<${here(number - 1)}>; rel="prev"`);
      return { body: pages[number - 1], headers: link ? link(number, here, origin) : parts.length ? { link: parts.join(', ') } : {} };
    }
    return null;
  };
};
const play = (options) => serve(github(options));

// `sleep` waits for nothing, so that a read that is asked again does not make a test slow; a test that looks at the waits gives its own `sleep`.
async function check({ server, cwd = workdir(), number = 1, repo = 'o/r', token = TOKEN, api, now, fetch, sleep = async () => {} } = {}) {
  const run = await checkPullRequest({ repo, number, token, api: api ?? server.url, cwd, sleep, ...(now === undefined ? {} : { now }), ...(fetch === undefined ? {} : { fetch }) });
  assert.ok(!`${run.stdout}${run.stderr}`.includes(token ?? '\0'), 'the token is never printed');
  return run;
}
const cannotRun = (reason) => ({ code: 2, stdout: '', stderr: `Records integrity could not run: ${reason}\n` });

// ---- a fetch that answers as the test says, and a sleep that writes the waits down -------------------------------------------------------------

const reset = () => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }) });
/** What undici throws when the first write on a pooled connection that the network gave up on fails at once: `fetch failed`, with the error of the system as its cause. */
const timedOut = () => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('write ETIMEDOUT'), { code: 'ETIMEDOUT', syscall: 'write' }) });
/** The answer of GitHub (or of a proxy in front of it) to a request that it cannot serve: a page of HTML, not JSON. */
const unavailable = (status) => new Response('<html><body><h1>Service Unavailable</h1></body></html>', { status, headers: { 'content-type': 'text/html' } });
/** An answer that `Response` does not allow (a status outside 200 to 599), and that must not be read. */
const odd = (status) => ({ status, headers: new Headers(), body: null, json: async () => { throw new Error('this answer must not be read'); } });
/**
 * A `fetch` and a `sleep` for one run. `script(target, nth)` is given the path with its query and the number of times this address was asked for (this
 * time included), and answers with a status (a page of HTML with it), a ready answer, `'reset'` (the connection was reset), `'etimedout'` (the first write on
 * the connection failed with `write ETIMEDOUT`), an error (it is thrown) or `'ok'`/`undefined` (the request goes on to the server that plays GitHub). `calls`
 * lists every request, `waits` every wait.
 */
const trying = (script) => {
  const calls = [];
  const waits = [];
  const fetch = async (url, init) => {
    const target = url.slice(new URL(url).origin.length);
    const nth = calls.filter((call) => call.target === target).length + 1;
    calls.push({ target, url, init });
    const said = script(target, nth);
    if (said === 'reset') throw reset();
    if (said === 'etimedout') throw timedOut();
    if (said instanceof Error) throw said;
    if (said === undefined || said === 'ok') return globalThis.fetch(url, init);
    return typeof said === 'number' ? unavailable(said) : said;
  };
  const sleep = async (ms) => { waits.push(ms); };
  return { calls, waits, fetch, sleep, times: (target) => calls.filter((call) => call.target === target).length };
};
/** The script that answers the one address, in the order of its requests, with `answers`; whatever comes after them goes on to the server. */
const on = (target, ...answers) => (asked, nth) => (asked === target ? answers[nth - 1] : undefined);

// ---- the happy path and what it reads --------------------------------------------------------------------------------------------------

describe('a pull request that is judged', () => {
  test('an owner approved the head commit: the act is met, exit 0', async () => {
    const server = await play({ pages: [[review(1, 1001, 'APPROVED', T1)]] });
    assert.deepEqual(await check({ server }), { code: 0, stdout: 'approvals: 1 of 1 (alice/1001: approved, bob/1002: none)\ndocs/decisions: 0 problems, 1 act approved\n', stderr: '' });
  });

  test('nobody approved: the act is not met, exit 1, and the output of check-pr is passed on', async () => {
    const server = await play();
    const got = await check({ server });
    assert.equal(got.code, 1);
    assert.equal(got.stdout, '');
    assert.equal(got.stderr, "docs/decisions/0007-seventh.md: needs the owners' approval (accept)\napprovals: 0 of 1 (alice/1001: none, bob/1002: none)\ndocs/decisions: 0 problems, 1 act\n" + REVIEW_HINT);
  });

  test('a review that arrives after a red run starts nothing: the red run says to run it again, and the run after the review is green and says nothing', async () => {
    const before = await check({ server: await play() });
    assert.equal(before.code, 1);
    assert.ok(before.stderr.endsWith(`docs/decisions: 0 problems, 1 act\n${REVIEW_HINT}`), before.stderr);
    const after = await check({ server: await play({ pages: [[review(1, 1002, 'APPROVED', T3)]] }) });
    assert.deepEqual(after, { code: 0, stdout: 'approvals: 1 of 1 (alice/1001: none, bob/1002: approved)\ndocs/decisions: 0 problems, 1 act approved\n', stderr: '' });
  });

  test('the author of the pull request is the live one: an owner who opened it counts', async () => {
    const server = await play({ pulls: [pullBody({ user: { id: 1002 } })] });
    assert.deepEqual(await check({ server }), { code: 0, stdout: 'approvals: 1 of 1 (alice/1001: none, bob/1002: author)\ndocs/decisions: 0 problems, 1 act approved\n', stderr: '' });
  });

  test('the requests carry the token, ask for JSON and for 100 reviews at a time', async () => {
    const server = await play({ pages: [[]] });
    await check({ server });
    assert.deepEqual(server.requests.map((r) => r.url), ['/repos/o/r/pulls/1', '/repos/o/r/pulls/1/reviews?per_page=100', '/repos/o/r/pulls/1']);
    for (const { headers } of server.requests) {
      assert.equal(headers.authorization, `Bearer ${TOKEN}`);
      assert.equal(headers.accept, 'application/vnd.github+json');
      assert.equal(headers['x-github-api-version'], '2022-11-28');
    }
  });

  test('the head and the base are fetched as objects: nothing is checked out and the working tree is not touched', async () => {
    const server = await play({ pages: [[review(1, 1001, 'APPROVED', T1)]] });
    const cwd = workdir();
    const before = git(cwd, ['rev-parse', 'HEAD']);
    await check({ server, cwd });
    assert.equal(git(cwd, ['rev-parse', 'HEAD']), before);
    assert.equal(git(cwd, ['status', '--porcelain']), '');
    assert.ok(!fs.existsSync(path.join(cwd, 'docs/decisions/0007-seventh.md')), 'the file of the pull request is not in the working tree');
    assert.equal(git(cwd, ['rev-parse', 'refs/record-keeper/head']), ids.pr);
    assert.equal(git(cwd, ['rev-parse', 'refs/record-keeper/base']), ids.main);
  });

  test('the pull request is judged against the base branch it names, not against the default branch', async () => {
    const server = await play({ pulls: [pullBody({ base: { ref: 'release' } })], pages: [[review(1, 1001, 'APPROVED', T1)]] });
    const cwd = workdir();
    await check({ server, cwd });
    assert.equal(git(cwd, ['rev-parse', 'refs/record-keeper/base']), ids.release);
  });

  test('the tip of the base branch is the base: a branch that is behind fails (P-09)', async () => {
    // a copy of the origin in which main has moved on after the pull request was cut from it
    const moved = path.join(scratch, 'moved.git');
    git(scratch, ['clone', '-q', '--mirror', origin, moved]);
    git(moved, ['update-ref', 'refs/heads/main', ids.moved]);
    const server = await play({ pages: [[review(1, 1001, 'APPROVED', T1)]] });
    const got = await check({ server, cwd: workdir(moved) });
    assert.equal(got.code, 1);
    assert.match(got.stderr, /\[P-09\]/);
  });
});

// ---- every page of the reviews --------------------------------------------------------------------------------------------------------

describe('the pages of the reviews', () => {
  // 250 reviews in 3 pages: alice approves on the first page and asks for changes, later, on the third
  const pages = () => [
    [review(1, 1001, 'APPROVED', T1), ...filler(10, 99)],
    filler(200, 100),
    [review(900, 1001, 'CHANGES_REQUESTED', T2), ...filler(400, 49)],
  ];

  test('all pages are read: a request for changes on the third page takes the approval of the first back', async () => {
    const server = await play({ pages: pages() });
    const got = await check({ server });
    assert.equal(got.code, 1);
    assert.match(got.stderr, /approvals: 0 of 1 \(alice\/1001: changes, bob\/1002: none\)/);
    assert.deepEqual(server.requests.filter((r) => r.url.includes('/reviews')).map((r) => r.url), [
      '/repos/o/r/pulls/1/reviews?per_page=100',
      '/repositories/7/pulls/1/reviews?per_page=100&page=2',
      '/repositories/7/pulls/1/reviews?per_page=100&page=3',
    ]);
  });

  test('the same reviews without the third page would pass: the page decides', async () => {
    const server = await play({ pages: pages().slice(0, 2) });
    assert.equal((await check({ server })).code, 0);
  });

  test('an approval on the last page counts, and a page may be empty', async () => {
    const server = await play({ pages: [[], [], [review(1, 1001, 'APPROVED', T1)]] });
    assert.equal((await check({ server })).code, 0);
  });

  test('a link with other relations than next (first, prev, last) is read for `next` only', async () => {
    const server = await play({ pages: [[], [], []] });
    const got = await check({ server });
    assert.equal(server.requests.filter((r) => r.url.includes('/reviews')).length, 3);
    assert.equal(got.code, 1);
  });

  test('a relation list that holds next among others is read', async () => {
    const server = await play({
      pages: [[], [review(1, 1001, 'APPROVED', T1)]],
      link: (number, here) => (number === 1 ? { link: `<${here(2)}>; rel="prefetch next"` } : {}),
    });
    assert.equal((await check({ server })).code, 0);
  });

  test('a relation that only contains the word `next` is not a next page', async () => {
    const server = await play({ pages: [[], [review(1, 1001, 'APPROVED', T1)]], link: (number, here) => (number === 1 ? { link: `<${here(2)}>; rel="nextish"` } : {}) });
    const got = await check({ server });
    assert.equal(server.requests.filter((r) => r.url.includes('/reviews')).length, 1);
    assert.equal(got.code, 1);
  });

  test('a link to another server is not followed and the token is not sent there', async () => {
    const elsewhere = await serve(() => ({ body: [] }));
    const server = await play({ pages: [[], []], link: (number) => (number === 1 ? { link: `<${elsewhere.url}/repositories/7/pulls/1/reviews?page=2>; rel="next"` } : {}) });
    assert.deepEqual(await check({ server }), cannotRun('the link to the next page is not the API'));
    assert.equal(elsewhere.requests.length, 0);
  });

  test('a link to a page that was already read ends the run', async () => {
    const server = await play({ pages: [[], []], link: (number, here) => ({ link: `<${here(number === 1 ? 2 : 1)}>; rel="next"` }) });
    assert.deepEqual(await check({ server }), cannotRun('the link to the next page is not the API'));
  });

  test('a link to the page itself ends the run', async () => {
    const server = await play({ pages: [[]], link: (number, here, origin) => ({ link: `<${origin}/repos/o/r/pulls/1/reviews?per_page=100>; rel="next"` }) });
    assert.deepEqual(await check({ server }), cannotRun('the link to the next page is not the API'));
  });

  test('a link that is not an address ends the run', async () => {
    const server = await play({ pages: [[]], link: () => ({ link: '<http://[>; rel="next"' }) });
    assert.deepEqual(await check({ server }), cannotRun('the link to the next page is not the API'));
  });

  test('a link to an address with credentials that starts like the API ends the run', async () => {
    const server = await play({ pages: [[]], link: () => ({ link: `<${server.url.replace('127.0.0.1', '127.0.0.1@evil.example')}/x>; rel="next"` }) });
    assert.deepEqual(await check({ server }), cannotRun('the link to the next page is not the API'));
  });

  test('200 pages are read and 201 are too many', async () => {
    const endless = (count) => (url, n, origin) => {
      const address = new URL(url, origin);
      if (address.pathname === '/repos/o/r/pulls/1') return { body: pullBody() };
      const page = Number(address.searchParams.get('page') ?? 1);
      return { body: [], headers: page < count ? { link: `<${origin}/repositories/7/pulls/1/reviews?per_page=100&page=${page + 1}>; rel="next"` } : {} };
    };
    const ok = await serve(endless(200));
    assert.equal((await check({ server: ok })).code, 1);
    assert.equal(ok.requests.filter((r) => r.url.includes('/reviews')).length, 200);
    const many = await serve(endless(201));
    assert.deepEqual(await check({ server: many }), cannotRun('more than 200 pages of reviews'));
    assert.equal(many.requests.filter((r) => r.url.includes('/reviews')).length, 200);
  });

  test('a page that is not a list ends the run', async () => {
    for (const body of [{ message: 'x' }, 'text', 7, null]) {
      const server = await serve((url, n, origin) => (new URL(url, origin).pathname.endsWith('/reviews') ? { body } : { body: pullBody() }));
      assert.deepEqual(await check({ server }), cannotRun('the answer to /repos/o/r/pulls/1/reviews?per_page=100 is not what the check needs'), JSON.stringify(body));
    }
  });

  test('a review that does not fit is check-pr\'s error, exit 2, and the entry is named', async () => {
    const server = await play({ pages: [[review(1, 1001, 'APPROVED', T1), { id: 2, user: { id: 'x' }, state: 'APPROVED', commit_id: ids.pr, submitted_at: T1 }]] });
    const got = await check({ server });
    assert.equal(got.code, 2);
    assert.match(got.stderr, /entry 2/);
  });
});

// ---- what the API says ----------------------------------------------------------------------------------------------------------------

describe('what GitHub answers', () => {
  test('anything but 200 ends the run, and names the status and the path', async () => {
    for (const status of [201, 204, 401, 403, 404, 422, 500, 502]) {
      const server = await serve(() => ({ status, body: { message: 'no' } }));
      assert.deepEqual(await check({ server }), cannotRun(`GET /repos/o/r/pulls/1 answered ${status}`));
    }
  });

  test('a failure on the second page of the reviews names the page', async () => {
    const server = await serve((url, n, origin) => {
      const address = new URL(url, origin);
      if (address.pathname === '/repos/o/r/pulls/1') return { body: pullBody() };
      if (address.searchParams.get('page') === '2') return { status: 502, body: {} };
      return { body: [], headers: { link: `<${origin}/repositories/7/pulls/1/reviews?per_page=100&page=2>; rel="next"` } };
    });
    assert.deepEqual(await check({ server }), cannotRun('GET /repositories/7/pulls/1/reviews?per_page=100&page=2 answered 502'));
  });

  test('an answer that is not JSON ends the run', async () => {
    const server = await serve(() => ({ body: '<html>' }));
    assert.deepEqual(await check({ server }), cannotRun('the answer to /repos/o/r/pulls/1 is not what the check needs'));
  });

  test('a redirect is not followed and the token is not sent on', async () => {
    const elsewhere = await serve(() => ({ body: pullBody() }));
    const server = await serve(() => ({ status: 301, headers: { location: `${elsewhere.url}/x` }, body: {} }));
    const got = await check({ server });
    assert.equal(got.code, 2);
    assert.match(got.stderr, /^Records integrity could not run: GET \/repos\/o\/r\/pulls\/1 failed: /);
    assert.equal(elsewhere.requests.length, 0);
  });

  test('a server that is not there ends the run', async () => {
    const got = await check({ api: 'http://127.0.0.1:1' });
    assert.equal(got.code, 2);
    assert.match(got.stderr, /^Records integrity could not run: GET \/repos\/o\/r\/pulls\/1 failed: .+\n$/);
  });

  test('a server that does not answer ends the run when the time is up', async () => {
    const silent = http.createServer(() => {});
    await new Promise((resolve) => silent.listen(0, '127.0.0.1', resolve));
    servers.push(silent);
    const got = await checkPullRequest({ repo: 'o/r', number: 1, token: TOKEN, api: `http://127.0.0.1:${silent.address().port}`, cwd: workdir(), timeout: 100 });
    assert.equal(got.code, 2);
    assert.match(got.stderr, /^Records integrity could not run: GET \/repos\/o\/r\/pulls\/1 failed: .*timeout/i);
  });

  const pulls = {
    'a list': [],
    'no head': pullBody({ head: undefined }),
    'a head that is text': pullBody({ head: 'abc' }),
    'no sha': pullBody({ head: {} }),
    'a short sha': pullBody({ head: { sha: ids.pr.slice(0, 39) } }),
    'an upper-case sha': pullBody({ head: { sha: ids.pr.toUpperCase() } }),
    'a sha that is not hexadecimal': pullBody({ head: { sha: 'g'.repeat(40) } }),
    'a sha of 41 digits': pullBody({ head: { sha: `${ids.pr}0` } }),
    'a number of another pull request': pullBody({ number: 2 }),
    'a number as text': pullBody({ number: '1' }),
    'no state': pullBody({ state: undefined }),
    'a state that is a number': pullBody({ state: 1 }),
    'no base': pullBody({ base: undefined }),
    'an empty base branch': pullBody({ base: { ref: '' } }),
    'a base branch that is a number': pullBody({ base: { ref: 5 } }),
    'a base branch with a line feed': pullBody({ base: { ref: 'ma\nin' } }),
    'a base branch with a control character': pullBody({ base: { ref: 'ma\u0001in' } }),
    'a base branch with a delete character': pullBody({ base: { ref: 'ma\u007fin' } }),
    'a base branch of 256 characters': pullBody({ base: { ref: 'a'.repeat(256) } }),
    'no user': pullBody({ user: undefined }),
    'a user that is text': pullBody({ user: 'alice' }),
    'a user without an id': pullBody({ user: { login: 'alice' } }),
    'an id as text': pullBody({ user: { id: '1001' } }),
    'an id of 0': pullBody({ user: { id: 0 } }),
    'a negative id': pullBody({ user: { id: -4 } }),
    'a fractional id': pullBody({ user: { id: 1.5 } }),
    'an id of 16 digits': pullBody({ user: { id: 1000000000000000 } }),
  };
  for (const [name, body] of Object.entries(pulls)) {
    test(`a pull request with ${name} ends the run`, async () => {
      const server = await serve(() => ({ body }));
      assert.deepEqual(await check({ server }), cannotRun('the answer to /repos/o/r/pulls/1 is not what the check needs'));
    });
  }

  test('a base branch of 255 characters and an id of 15 digits fit (git then says there is no such branch)', async () => {
    const server = await play({ pulls: [pullBody({ base: { ref: 'a'.repeat(255) }, user: { id: 999999999999999 } })] });
    const got = await check({ server });
    assert.equal(got.code, 2);
    assert.match(got.stderr, /^Records integrity could not run: git fetch failed/);
  });

  test('a pull request that is not open ends the run', async () => {
    for (const state of ['closed', 'merged', 'OPEN', '']) {
      const server = await play({ pulls: [pullBody({ state })] });
      assert.deepEqual(await check({ server }), cannotRun('the pull request is not open'), state);
    }
  });

  test('a pull request without an author (a deleted account) ends the run', async () => {
    const server = await play({ pulls: [pullBody({ user: null })] });
    assert.deepEqual(await check({ server }), cannotRun('the pull request has no author'));
  });

  test('a pull request that is closed on the second read ends the run', async () => {
    const server = await play({ pulls: [pullBody(), pullBody({ state: 'closed' })] });
    assert.deepEqual(await check({ server }), cannotRun('the pull request is not open'));
  });
});

// ---- the head moves -------------------------------------------------------------------------------------------------------------------

describe('a pull request that moves while it is read', () => {
  test('another head commit on the second read ends the run', async () => {
    const server = await play({ pulls: [pullBody(), pullBody({ head: { sha: ids.main } })], pages: [[review(1, 1001, 'APPROVED', T1)]] });
    assert.deepEqual(await check({ server }), cannotRun('the head moved'));
  });

  test('another base branch on the second read ends the run', async () => {
    const server = await play({ pulls: [pullBody(), pullBody({ base: { ref: 'release' } })] });
    assert.deepEqual(await check({ server }), cannotRun('the head moved'));
  });

  test('another author on the second read is not a move (an author cannot change)', async () => {
    const server = await play({ pulls: [pullBody(), pullBody({ user: { id: 1 } })], pages: [[review(1, 1001, 'APPROVED', T1)]] });
    assert.equal((await check({ server })).code, 0);
  });

  test('a head commit that git does not hold under refs/pull/N/head ends the run', async () => {
    const server = await play({ pulls: [pullBody({ head: { sha: ids.main } })] });
    assert.deepEqual(await check({ server }), cannotRun('the head moved'));
  });
});

// ---- git ------------------------------------------------------------------------------------------------------------------------------

describe('git', () => {
  test('a pull request that origin does not have ends the run, with the message of git', async () => {
    const server = await serve((url, n, origin) => {
      const address = new URL(url, origin);
      return address.pathname.includes('/pulls/9/reviews') ? { body: [] } : { body: pullBody({ number: 9 }) };
    });
    const got = await check({ server, number: 9 });
    assert.equal(got.code, 2);
    assert.match(got.stderr, /^Records integrity could not run: git fetch failed: /);
  });

  test('a base branch that origin does not have ends the run', async () => {
    const server = await play({ pulls: [pullBody({ base: { ref: 'gone' } })] });
    const got = await check({ server });
    assert.equal(got.code, 2);
    assert.match(got.stderr, /^Records integrity could not run: git fetch failed: /);
  });

  test('a directory that is not a repository ends the run', async () => {
    const server = await play();
    const lonely = fs.mkdtempSync(path.join(scratch, 'lonely-'));
    const got = await check({ server, cwd: lonely });
    assert.equal(got.code, 2);
    assert.match(got.stderr, /^Records integrity could not run: git fetch failed: /);
  });

  test('a message of git is printed without control characters', async () => {
    const server = await play({ pulls: [pullBody({ base: { ref: 'a\u202eb' } })] });
    const got = await check({ server });
    assert.equal(got.code, 2);
    assert.ok(!got.stderr.includes('\u202e'));
  });
});

// ---- the arguments --------------------------------------------------------------------------------------------------------------------

describe('what the check is given', () => {
  test('no token, or one with white space, ends the run before any request', async () => {
    const server = await play();
    for (const token of [undefined, '', 'a b', 'a\nb', ' ']) {
      assert.deepEqual(await checkPullRequest({ repo: 'o/r', number: 1, token, api: server.url }), cannotRun('no token'), JSON.stringify(token));
    }
    assert.equal(server.requests.length, 0);
  });

  test('a repository that is not owner/name ends the run', async () => {
    const server = await play();
    for (const repo of ['o', 'o/r/x', '/r', 'o/', '../r', 'o/..', './r', 'o/.', 'o /r', 'o/r\n', 'o/r?x', 'o/r\u00e9', `o/${'r'.repeat(101)}`, undefined, 7]) {
      assert.deepEqual(await checkPullRequest({ repo, number: 1, token: TOKEN, api: server.url }), cannotRun('repository: must be owner/name'), String(repo));
    }
    assert.equal(server.requests.length, 0);
  });

  test('names with dots, hyphens and underscores are repositories', async () => {
    const server = await serve(() => ({ status: 404, body: {} }));
    for (const repo of ['o/.github', 'my-org/my_repo.js', `${'a'.repeat(100)}/${'b'.repeat(100)}`]) {
      const got = await checkPullRequest({ repo, number: 1, token: TOKEN, api: server.url });
      assert.equal(got.stderr, `Records integrity could not run: GET /repos/${repo}/pulls/1 answered 404\n`);
    }
  });

  test('a number that is not a positive integer of at most 9 digits ends the run', async () => {
    const server = await play();
    for (const number of [0, -1, 1.5, 1e9, NaN, '1', undefined, Number.MAX_SAFE_INTEGER]) {
      assert.deepEqual(await checkPullRequest({ repo: 'o/r', number, token: TOKEN, api: server.url }), cannotRun('pull request number: must be a positive integer of at most 9 digits'), String(number));
    }
    const got = await checkPullRequest({ repo: 'o/r', number: 999999999, token: TOKEN, api: server.url });
    assert.match(got.stderr, /answered 404/);
  });

  test('the API address must be https, or http for the machine itself; no credentials, query or fragment', async () => {
    for (const api of ['', 'api.github.com', 'ftp://api.github.com', 'http://api.github.com', 'http://localhost.example', 'https://u:p@api.github.com', 'https://u@api.github.com', 'https://api.github.com?x=1', 'https://api.github.com#x', 'https://api.github.com/?']) {
      const got = await checkPullRequest({ repo: 'o/r', number: 1, token: TOKEN, api });
      assert.equal(got.code, 2, api);
      assert.match(got.stderr, /^Records integrity could not run: API address: /, api);
    }
  });

  test('an address with a path and a closing slash is used as written, without the slash', async () => {
    const server = await serve((url) => (url === '/api/v3/repos/o/r/pulls/1' ? { body: pullBody({ state: 'closed' }) } : null));
    const got = await check({ api: `${server.url}/api/v3/` });
    assert.deepEqual(got, cannotRun('the pull request is not open'));
  });

  test('http://localhost is accepted too', async () => {
    const server = await serve(() => ({ status: 404, body: {} }));
    const got = await check({ api: server.url.replace('127.0.0.1', 'localhost') });
    assert.match(got.stderr, /answered 404/);
  });
});

// ---- the command line -----------------------------------------------------------------------------------------------------------------

describe('the command line', () => {
  const USAGE = 'Usage:\n  check-pull-request.mjs --repo <owner/name> --pr <number>\n';
  const usage = { code: 2, stdout: '', stderr: USAGE };

  test('wrong usage prints the usage and exits 2', async () => {
    const cases = [[], ['--repo'], ['--repo', 'o/r'], ['--pr', '1'], ['--repo', 'o/r', '--pr'], ['--repo', 'o/r', '--pr', '1', '--pr', '2'], ['--repo', 'o/r', '--repo', 'o/s'], ['--repo', 'o/r', '--pr', '1', 'x'],
      ['--repo', 'o/r', '--pr', '0'], ['--repo', 'o/r', '--pr', '01'], ['--repo', 'o/r', '--pr', '1234567890'], ['--repo', 'o/r', '--pr', '-1'], ['--repo', 'o/r', '--pr', '1.5'], ['--repo', 'o/r', '--pr', ' 1'],
      ['--repo', 'o/r', '--num', '1'], ['--help'], ['--pr', '1', '--repo']];
    for (const argv of cases) assert.deepEqual(await runCli(argv, { GITHUB_TOKEN: TOKEN }), usage, argv.join(' '));
  });

  test('the arguments may come in either order, and the token and the address come from the environment', async () => {
    const server = await play({ pages: [[review(1, 1001, 'APPROVED', T1)]] });
    const cwd = workdir();
    const got = await runCli(['--pr', '1', '--repo', 'o/r'], { GITHUB_TOKEN: TOKEN, GITHUB_API_URL: server.url }, { cwd });
    assert.equal(got.code, 0);
    assert.equal(server.requests[0].headers.authorization, `Bearer ${TOKEN}`);
  });

  test('an empty address in the environment is the default one; no token ends the run', async () => {
    assert.deepEqual(await runCli(['--repo', 'o/r', '--pr', '1'], { GITHUB_API_URL: '' }), cannotRun('no token'));
  });

  test('as a program: the standard output, the error output and the exit status are those of the check', async () => {
    const server = await play({ pages: [[review(1, 1001, 'APPROVED', T1)]] });
    const exec = (args, env) => new Promise((resolve) => {
      const child = spawn(process.execPath, [script, ...args], { cwd: env.cwd, env: { ...CLEAN, ...env.vars } });
      const out = [];
      const err = [];
      child.stdout.on('data', (chunk) => out.push(chunk));
      child.stderr.on('data', (chunk) => err.push(chunk));
      child.on('close', (code) => resolve({ code, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString() }));
    });
    const passed = await exec(['--repo', 'o/r', '--pr', '1'], { cwd: workdir(), vars: { GITHUB_TOKEN: TOKEN, GITHUB_API_URL: server.url } });
    assert.deepEqual(passed, { code: 0, stdout: 'approvals: 1 of 1 (alice/1001: approved, bob/1002: none)\ndocs/decisions: 0 problems, 1 act approved\n', stderr: '' });
    const failed = await exec(['--repo', 'o/r', '--pr', '1'], { cwd: workdir(), vars: { GITHUB_TOKEN: TOKEN, GITHUB_API_URL: 'http://127.0.0.1:1' } });
    assert.equal(failed.code, 2);
    assert.equal(failed.stdout, '');
    assert.match(failed.stderr, /^Records integrity could not run: GET \/repos\/o\/r\/pulls\/1 failed: /);
    const wrong = await exec([], { cwd: workdir(), vars: {} });
    assert.deepEqual(wrong, { code: 2, stdout: '', stderr: USAGE });
  });

  test('the program is the same when it is reached through a link', async () => {
    const link = path.join(scratch, 'link.mjs');
    fs.symlinkSync(script, link);
    const got = spawnSync(process.execPath, [link], { env: CLEAN });
    assert.equal(got.status, 2);
    assert.equal(got.stderr.toString(), USAGE);
  });

  test('CannotRun is exported', () => {
    assert.ok(new CannotRun('x') instanceof Error);
  });
});

// ---- what the survivors of the first round of mutation testing showed -------------------------------------------------------------------

describe('the address of the API', () => {
  const stub = (status = 404) => {
    const urls = [];
    return { urls, fetch: async (url) => { urls.push(url); return new Response('{}', { status }); } };
  };

  test('without an address it is GitHub.com, over https', async () => {
    const { urls, fetch } = stub();
    const got = await checkPullRequest({ repo: 'o/r', number: 1, token: TOKEN, fetch });
    assert.deepEqual(urls, ['https://api.github.com/repos/o/r/pulls/1']);
    assert.equal(got.stderr, 'Records integrity could not run: GET /repos/o/r/pulls/1 answered 404\n');
  });

  test('an https address of another server is used, with its path and without the closing slash', async () => {
    for (const api of ['https://ghe.example.com/api/v3/', 'https://ghe.example.com/api/v3', 'https://ghe.example.com/api/v3//']) {
      const { urls, fetch } = stub();
      await checkPullRequest({ repo: 'o/r', number: 1, token: TOKEN, api, fetch });
      assert.deepEqual(urls, ['https://ghe.example.com/api/v3/repos/o/r/pulls/1'], api);
    }
  });

  test('an address that is not one, and one that is not allowed, are named', async () => {
    const { fetch } = stub();
    const notOne = await checkPullRequest({ repo: 'o/r', number: 1, token: TOKEN, api: 'api.github.com', fetch });
    assert.deepEqual(notOne, cannotRun('API address: not an address'));
    for (const api of ['http://api.github.com', 'https://u:p@api.github.com', 'https://u@api.github.com', 'https://api.github.com/?', 'https://api.github.com/#x']) {
      const got = await checkPullRequest({ repo: 'o/r', number: 1, token: TOKEN, api, fetch });
      assert.deepEqual(got, cannotRun('API address: must be an https address without credentials, query or fragment'), api);
    }
  });

  test('the request says who asks', async () => {
    const server = await play();
    await check({ server });
    for (const { headers } of server.requests) assert.equal(headers['user-agent'], 'record-keeper');
  });
});

describe('a request that fails', () => {
  const failing = (error) => async () => { throw error; };
  const run = (error) => checkPullRequest({ repo: 'o/r', number: 1, token: TOKEN, fetch: failing(error) });
  const failed = (why) => cannotRun(`GET /repos/o/r/pulls/1 failed: ${why}`);

  test('names the cause when there is one, else its code, else the error itself', async () => {
    assert.deepEqual(await run(Object.assign(new TypeError('fetch failed'), { cause: new Error('connect ECONNREFUSED 1.2.3.4:443') })), failed('connect ECONNREFUSED 1.2.3.4:443'));
    assert.deepEqual(await run(Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(''), { code: 'ENOTFOUND' }) })), failed('ENOTFOUND'));
    assert.deepEqual(await run(new TypeError('fetch failed')), failed('fetch failed'));
    assert.deepEqual(await run(Object.assign(new Error('outer'), { cause: Object.assign(new Error('inner'), { code: 'CODE' }) })), failed('inner'));
  });

  test('says at most 200 characters, and no control characters', async () => {
    assert.deepEqual(await run(new Error('x'.repeat(300))), failed('x'.repeat(200)));
    assert.deepEqual(await run(new Error('x'.repeat(200))), failed('x'.repeat(200)));
    assert.deepEqual(await run(new Error('a\nb\u202ec')), failed('a\\u{a}b\\u{202e}c'));
  });
});

describe('the link to the next page, in the forms GitHub and others write it', () => {
  const second = [[], [review(1, 1001, 'APPROVED', T1)]];
  const followed = async (link) => {
    const server = await play({ pages: second, link: (number, here) => (number === 1 ? { link: link(here(2)) } : {}) });
    const got = await check({ server });
    return { reads: server.requests.filter((r) => r.url.includes('/reviews')).length, code: got.code };
  };

  test('is followed when the relation is next, with or without spaces, alone or in a list', async () => {
    for (const form of [(u) => `<${u}>; rel="next"`, (u) => `<${u}>;rel="next"`, (u) => `<${u}>;   rel="next"`, (u) => `<${u}>; rel="next "`, (u) => `<${u}>; rel=" next"`,
      (u) => `<${u}>; rel="prev next"`, (u) => `<${u}>; rel="next last"`, (u) => `<${u}>; rel="a  next  b"`, (u) => `<x>; rel="last", <${u}>; rel="next"`, (u) => `<${u}>; title="x"; rel="next"`]) {
      assert.deepEqual(await followed(form), { reads: 2, code: 0 }, form('U'));
    }
  });

  test('is not followed when the relation only looks like next', async () => {
    for (const form of [(u) => `<${u}>; rel="nextish"`, (u) => `<${u}>; rel="prenext"`, (u) => `<${u}>; rel="last"`, (u) => `<${u}>; rev="next"`, (u) => `<${u}>; rel=next`, (u) => `<${u}>`, (u) => `<${u}>; title="rel=\"next\""x`, () => '']) {
      assert.deepEqual(await followed(form), { reads: 1, code: 1 }, form('U'));
    }
  });

  test('an empty address is the page itself, which was read: the run ends', async () => {
    const server = await play({ pages: second, link: () => ({ link: '<>; rel="next"' }) });
    assert.deepEqual(await check({ server }), cannotRun('the link to the next page is not the API'));
  });
});

describe('what git is given', () => {
  test('the work directory gets two refs and the objects, and no tags, even when the head commit has one', async () => {
    const tagged = path.join(scratch, 'tagged.git');
    git(scratch, ['clone', '-q', '--mirror', origin, tagged]);
    const server = await play();
    const cwd = workdir(tagged);
    git(tagged, ['tag', 'v1', ids.pr]);
    git(tagged, ['tag', '-a', '-m', 'm', 'v2', ids.main]);
    const before = git(cwd, ['for-each-ref', '--format=%(refname)']).split('\n');
    await check({ server, cwd });
    const after = git(cwd, ['for-each-ref', '--format=%(refname)']).split('\n');
    assert.deepEqual(after.filter((ref) => !before.includes(ref)).sort(), ['refs/record-keeper/base', 'refs/record-keeper/head']);
    assert.deepEqual(before.filter((ref) => !after.includes(ref)), []);
    assert.equal(git(cwd, ['tag']), '');
  });

  test('a message of git is cut at 400 characters', async () => {
    const server = await play();
    const cwd = workdir();
    git(cwd, ['remote', 'set-url', 'origin', `/nonexistent/${'x'.repeat(100)}/${'y'.repeat(100)}/${'z'.repeat(100)}/${'w'.repeat(100)}`]);
    const got = await check({ server, cwd });
    const message = got.stderr.replace(/^Records integrity could not run: /, '').replace(/\n$/, '');
    assert.equal(got.code, 2);
    assert.equal(message.length, 400);
    assert.ok(message.startsWith('git fetch failed: fatal: '));
  });

  test('a repository that keeps its objects under SHA-256 is judged the same', async () => {
    const wide = path.join(scratch, 'wide.git');
    git(scratch, ['init', '-q', '--bare', '--object-format=sha256', wide]);
    git(wide, ['fast-import', '--quiet'], Buffer.concat([commitStream('main', baseTree), commitStream('pr', headTree, 'main')]));
    git(wide, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
    const head = git(wide, ['rev-parse', 'refs/heads/pr']);
    assert.equal(head.length, 64);
    git(wide, ['update-ref', 'refs/pull/1/head', head]);
    const server = await play({ pulls: [pullBody({ head: { sha: head } })], pages: [[review(1, 1001, 'APPROVED', T1, head)]] });
    assert.deepEqual(await check({ server, cwd: workdir(wide) }), { code: 0, stdout: 'approvals: 1 of 1 (alice/1001: approved, bob/1002: none)\ndocs/decisions: 0 problems, 1 act approved\n', stderr: '' });
  });

  test('a head commit written with 64 hexadecimal digits of any kind has the shape of an object id; 63 and 65 do not', async () => {
    for (const sha of ['1'.repeat(64), 'a'.repeat(64), 'f0'.repeat(32)]) {
      const server = await play({ pulls: [pullBody({ head: { sha } })] });
      assert.deepEqual(await check({ server }), cannotRun('the head moved'), sha);
    }
    for (const sha of ['1'.repeat(63), 'a'.repeat(65), '1'.repeat(41), 'a'.repeat(39), '1'.repeat(40).replace(/.$/, 'g')]) {
      const server = await play({ pulls: [pullBody({ head: { sha } })] });
      assert.deepEqual(await check({ server }), cannotRun('the answer to /repos/o/r/pulls/1 is not what the check needs'), sha);
    }
  });
});

describe('names and numbers that fit', () => {
  test('a repository may have capitals and digits in both names', async () => {
    const server = await serve(() => ({ status: 404, body: {} }));
    for (const repo of ['Org1/Repo2', 'ORG/Repo9', '9/0', 'A-Z/a_z.js']) {
      const got = await checkPullRequest({ repo, number: 1, token: TOKEN, api: server.url });
      assert.equal(got.stderr, `Records integrity could not run: GET /repos/${repo}/pulls/1 answered 404\n`, repo);
    }
  });

  test('a number of 9 digits is a number for the command line, one of 10 is not', async () => {
    const server = await serve(() => ({ status: 404, body: {} }));
    const got = await runCli(['--repo', 'o/r', '--pr', '999999999'], { GITHUB_TOKEN: TOKEN, GITHUB_API_URL: server.url });
    assert.equal(got.stderr, 'Records integrity could not run: GET /repos/o/r/pulls/999999999 answered 404\n');
    assert.equal((await runCli(['--repo', 'o/r', '--pr', '1000000000'], { GITHUB_TOKEN: TOKEN })).stderr, 'Usage:\n  check-pull-request.mjs --repo <owner/name> --pr <number>\n');
  });

  test('importing the file runs nothing', () => {
    const got = spawnSync(process.execPath, ['--input-type=module', '-e', `import ${JSON.stringify(pathToFileURL(script).href)}`], { env: CLEAN });
    assert.deepEqual({ status: got.status, out: got.stdout.toString(), err: got.stderr.toString() }, { status: 0, out: '', err: '' });
  });
});

// ---- errata and deviation notes: what the program looks up (docs/errata-and-deviations.md) -----------------------------------------------

describe('errata and deviation notes', () => {
  const NOW = Date.parse('2026-11-10T00:00:00Z');
  const hoursAgo = (h) => new Date(NOW - h * 3600 * 1000).toISOString().replace(/\.\d+Z$/, 'Z');
  const run = (started_at, over = {}) => ({ id: 1, name: 'Records integrity', app: { slug: 'github-actions' }, status: 'completed', started_at, ...over });
  /** Pull request `number` with the head `ids[head]`, approved by alice, and the check runs `runs` (pages) for that head. */
  const notes = ({ number, head, runs = [[]], issues = {}, approved = true, extra } = {}) => github({
    number,
    pulls: [pullBody({ number, head: { sha: ids[head] }, base: { ref: 'world' } })],
    pages: [approved ? [review(1, 1001, 'APPROVED', T1, ids[head])] : []],
    extra: (address, origin) => {
      const given = extra?.(address, origin);
      if (given) return given;
      if (address.pathname === `/repos/o/r/commits/${ids[head]}/check-runs`) {
        const page = Number(address.searchParams.get('page') ?? 1);
        const headers = page < runs.length ? { link: `<${origin}/repos/o/r/commits/${ids[head]}/check-runs?check_name=Records%20integrity&filter=all&per_page=100&page=${page + 1}>; rel="next"` } : {};
        return { body: { total_count: 1, check_runs: runs[page - 1] }, headers };
      }
      const issue = /^\/repos\/o\/r\/issues\/(\d+)$/.exec(address.pathname);
      if (issue) return issues[issue[1]] ?? { status: 404, body: { message: 'Not Found' } };
      return null;
    },
  });
  const go = async (options, extra = {}) => {
    const server = await serve(notes(options));
    return { got: await check({ server, number: options.number, now: () => NOW, ...extra }), server };
  };
  const ERRATUM = { number: 2, head: 'erratum' };
  const mentions = (server, part) => server.requests.filter(({ url }) => url.includes(part));

  test('an erratum that has been open for three days is met by the approval', async () => {
    const { got, server } = await go({ ...ERRATUM, runs: [[run(hoursAgo(72)), run(hoursAgo(1))]] });
    assert.deepEqual(got, { code: 0, stdout: 'approvals: 1 of 1 (alice/1001: approved, bob/1002: none)\ndocs/decisions: 0 problems, 1 act approved\n', stderr: '' });
    const asked = mentions(server, '/check-runs');
    assert.equal(asked.length, 1);
    assert.equal(asked[0].url, `/repos/o/r/commits/${ids.erratum}/check-runs?check_name=Records%20integrity&filter=all&per_page=100`);
    assert.equal(asked[0].headers.authorization, `Bearer ${TOKEN}`);
  });

  test('an erratum of one hour fails with the hours it has had', async () => {
    const { got } = await go({ ...ERRATUM, runs: [[run(hoursAgo(1))]] });
    assert.equal(got.code, 1);
    assert.match(got.stderr, /\[P-13\] .*\(1h of 48h\)\n/);
  });

  test('the earliest run counts, in any order and on any page; other names, other apps and runs that never began do not', async () => {
    const early = run(hoursAgo(100));
    const others = [run(hoursAgo(200), { name: 'Test (Node 22)' }), run(hoursAgo(300), { app: { slug: 'someone-else' } }), run(hoursAgo(400), { app: null }), run(null, { status: 'queued' })];
    for (const runs of [[[run(hoursAgo(2)), early, ...others]], [[run(hoursAgo(2)), ...others], [early]], [[early], [run(hoursAgo(2)), ...others]]]) {
      const { got } = await go({ ...ERRATUM, runs });
      assert.equal(got.code, 0, JSON.stringify(runs).slice(0, 80));
    }
    const { got } = await go({ ...ERRATUM, runs: [[run(hoursAgo(3)), ...others]] });
    assert.match(got.stderr, /\(3h of 48h\)/);
  });

  test('a start is read in every form GitHub writes it: the days 01, 10 to 19, 30 and 31', async () => {
    for (const day of ['2026-10-01', '2026-10-10', '2026-10-19', '2026-10-20', '2026-10-30', '2026-10-31']) {
      const { got } = await go({ ...ERRATUM, runs: [[run(`${day}T00:00:00Z`)]] });
      assert.equal(got.code, 0, day);
    }
    const { got } = await go({ ...ERRATUM, runs: [[run('2026-09-30T23:59:59Z')]] });
    assert.equal(got.code, 0);
  });

  test('no run listed counts as no time at all', async () => {
    const { got } = await go({ ...ERRATUM, runs: [[]] });
    assert.match(got.stderr, /\(0h of 48h\)/);
    const { got: nameless } = await go({ ...ERRATUM, runs: [[run(hoursAgo(100), { name: 'Other' })]] });
    assert.match(nameless.stderr, /\(0h of 48h\)/);
  });

  test('the clock of the process is the default for now', async () => {
    const server = await serve(notes({ ...ERRATUM, runs: [[run(new Date(Date.now() - 72 * 3600 * 1000).toISOString().replace(/\.\d+Z$/, 'Z'))]] }));
    assert.equal((await check({ server, number: 2 })).code, 0);
    const fresh = await serve(notes({ ...ERRATUM, runs: [[]] }));
    assert.match((await check({ server: fresh, number: 2 })).stderr, /\(0h of 48h\)/);
  });

  test('a list of check runs that does not fit ends the run', async () => {
    const bad = [
      { total_count: 0 }, [], 'x', { check_runs: {} }, { check_runs: [null] }, { check_runs: ['x'] }, { check_runs: [{ started_at: hoursAgo(1) }] },
      ...['yesterday', 5, '2026-11-09T00:00:00.000Z', 'x2026-10-31T00:00:00Z', '2026-10-31T00:00:00Zx', '2026-10-32T00:00:00Z', '2026-13-01T00:00:00Z', '2026-10-31T24:00:00Z', '2026-10-31 00:00:00Z']
        .map((started_at) => ({ check_runs: [{ name: 'Records integrity', app: { slug: 'github-actions' }, started_at }] })), { check_runs: [{ name: 'Records integrity', started_at: hoursAgo(1), app: 'x' }] },
      { check_runs: [{ name: 5, started_at: hoursAgo(1) }] },
    ];
    for (const body of bad) {
      const server = await serve(notes({ ...ERRATUM, extra: (address) => (address.pathname.endsWith('/check-runs') ? { body } : null) }));
      const got = await check({ server, number: 2, now: () => NOW });
      assert.equal(got.code, 2, JSON.stringify(body));
      assert.match(got.stderr, /^Records integrity could not run: the answer to \/repos\/o\/r\/commits\/[0-9a-f]{40}\/check-runs\?check_name=Records%20integrity&filter=all&per_page=100 is not what the check needs\n$/, JSON.stringify(body));
    }
  });

  test('check runs that cannot be read end the run: an error, a redirect, a link to another place', async () => {
    const failing = (answer) => notes({ ...ERRATUM, extra: (address) => (address.pathname.endsWith('/check-runs') ? answer : null) });
    const server500 = await serve(failing({ status: 500, body: {} }));
    assert.match((await check({ server: server500, number: 2, now: () => NOW })).stderr, /^Records integrity could not run: GET \/repos\/o\/r\/commits\/[0-9a-f]{40}\/check-runs\?[^ ]+ answered 500\n$/);
    const redirect = await serve(failing({ status: 302, headers: { location: 'https://example.com/' }, body: {} }));
    assert.match((await check({ server: redirect, number: 2, now: () => NOW })).stderr, /failed: /);
    const elsewhere = await serve(failing({ body: { check_runs: [] }, headers: { link: '<https://example.com/x?page=2>; rel="next"' } }));
    assert.equal((await check({ server: elsewhere, number: 2, now: () => NOW })).stderr, 'Records integrity could not run: the link to the next page is not the API\n');
    const endless = await serve(notes({ ...ERRATUM, extra: (address, origin) => (address.pathname.endsWith('/check-runs') ? { body: { check_runs: [] }, headers: { link: `<${origin}/repos/o/r/commits/${ids.erratum}/check-runs?page=${Number(address.searchParams.get('page') ?? 1) + 1}>; rel="next"` } } : null) }));
    assert.equal((await check({ server: endless, number: 2, now: () => NOW })).stderr, 'Records integrity could not run: more than 200 pages of check runs\n');
  });

  test('a pull request that needs nothing makes no request for it', async () => {
    const server = await play({ pages: [[review(1, 1001, 'APPROVED', T1)]] });
    await check({ server });
    assert.equal(mentions(server, '/check-runs').length + mentions(server, '/issues/').length, 0);
  });

  test('deviation notes: the cases are looked up in the order they are needed, an issue and a pull request by their kind', async () => {
    const issues = { 3: { body: { number: 3 } }, 5: { body: { number: 5, pull_request: { url: 'x' } } } };
    const { got, server } = await go({ number: 3, head: 'notes', issues });
    assert.deepEqual(got, { code: 0, stdout: 'approvals: 1 of 1 (alice/1001: approved, bob/1002: none)\ndocs/decisions: 0 problems, 1 act approved\n', stderr: '' });
    assert.deepEqual(mentions(server, '/issues/').map(({ url }) => url), ['/repos/o/r/issues/3', '/repos/o/r/issues/5']);
    assert.equal(mentions(server, '/check-runs').length, 0);
  });

  test('a case that is the other kind, or absent, or gone, does not resolve', async () => {
    const wrongKind = await go({ number: 3, head: 'notes', issues: { 3: { body: { number: 3, pull_request: {} } }, 5: { body: { number: 5 } } } });
    assert.match(wrongKind.got.stderr, /\[P-14\] .*\(entry 1: case does not resolve\)\n.*\[P-14\] .*\(entry 2: case does not resolve\)\n.*\[P-14\] .*\(entry 3: case does not resolve\)/s);
    const absent = await go({ number: 3, head: 'notes', issues: { 3: { body: { number: 3 } } } });
    assert.match(absent.got.stderr, /\(entry 1: case does not resolve\)/);
    assert.doesNotMatch(absent.got.stderr, /entry 2/);
    assert.match(absent.got.stderr, /\(entry 3: case does not resolve\)/);
    const gone = await go({ number: 3, head: 'notes', issues: { 3: { status: 410, body: { message: 'Gone' } }, 5: { body: { number: 5, pull_request: {} } } } });
    assert.match(gone.got.stderr, /\(entry 2: case does not resolve\)/);
    assert.doesNotMatch(gone.got.stderr, /entry 1|entry 3/);
  });

  test('an answer about a case that does not fit, or an error, ends the run', async () => {
    const bodies = [{ number: 4 }, { number: '3' }, 'x', [], null, { number: 3, pull_request: 'yes' }, { number: 3, pull_request: null }];
    for (const body of bodies) {
      const { got } = await go({ number: 3, head: 'notes', issues: { 3: { body }, 5: { body: { number: 5, pull_request: {} } } } });
      assert.equal(got.code, 2, JSON.stringify(body));
      assert.equal(got.stderr, 'Records integrity could not run: the answer to /repos/o/r/issues/3 is not what the check needs\n', JSON.stringify(body));
    }
    const { got } = await go({ number: 3, head: 'notes', issues: { 3: { status: 500, body: {} } } });
    assert.equal(got.stderr, 'Records integrity could not run: GET /repos/o/r/issues/3 answered 500\n');
    const { got: forbidden } = await go({ number: 3, head: 'notes', issues: { 3: { status: 403, body: {} } } });
    assert.equal(forbidden.stderr, 'Records integrity could not run: GET /repos/o/r/issues/3 answered 403\n');
  });

  test('a pull request with an erratum and a note asks for both', async () => {
    const issues = { 5: { body: { number: 5, pull_request: {} } } };
    const { got, server } = await go({ number: 4, head: 'both', runs: [[run(hoursAgo(72))]], issues });
    assert.equal(got.code, 0, got.stderr);
    assert.deepEqual(mentions(server, '/issues/').map(({ url }) => url), ['/repos/o/r/issues/5']);
    assert.equal(mentions(server, '/check-runs').length, 1);
  });

  test('more than 50 cases are too many to look up', async () => {
    const entries = Array.from({ length: 51 }, (_, i) => `### Deviation ${i + 1}\n\n- date: 2026-11-08\n- case: issue ${i + 1}\n- reason: One.`).join('\n\n');
    const bigTree = new Map(worldTree);
    const second = change.trees.world.find((f) => f.path.endsWith('0002-second.md')).content;
    bigTree.set('docs/decisions/0002-second.md', second.replace('\n## Alternatives considered', `\n## Known deviations\n\n${entries}\n\n## Alternatives considered`));
    const repo = path.join(scratch, 'many-cases.git');
    git(scratch, ['init', '-q', '--bare', repo]);
    git(repo, ['fast-import', '--quiet'], Buffer.concat([commitStream('world', worldTree), commitStream('pr', bigTree, 'world')]));
    git(repo, ['update-ref', 'refs/pull/5/head', git(repo, ['rev-parse', 'refs/heads/pr'])]);
    const head = git(repo, ['rev-parse', 'refs/heads/pr']);
    const server = await serve(github({ number: 5, pulls: [pullBody({ number: 5, head: { sha: head }, base: { ref: 'world' } })] }));
    const got = await check({ server, number: 5, cwd: workdir(repo), now: () => NOW });
    assert.equal(got.stderr, 'Records integrity could not run: more than 50 cases to look up\n');
    assert.equal(mentions(server, '/issues/').length, 0);
  });

  describe('a lookup that GitHub answers with 5xx, or whose connection is reset, is asked again (docs/workflow.md)', () => {
    const issues = { 3: { body: { number: 3 } }, 5: { body: { number: 5, pull_request: { url: 'x' } } } };
    const PASSED = { code: 0, stdout: 'approvals: 1 of 1 (alice/1001: approved, bob/1002: none)\ndocs/decisions: 0 problems, 1 act approved\n', stderr: '' };
    const ISSUE_3 = '/repos/o/r/issues/3';
    const CHECK_RUNS = `/repos/o/r/commits/${ids.erratum}/check-runs?check_name=Records%20integrity&filter=all&per_page=100`;

    test('a 503 on the lookup of a case and then a 200: the case resolves, after one wait of a second, and the 503 never reached the server', async () => {
      const t = trying(on(ISSUE_3, 503, 'ok'));
      const { got, server } = await go({ number: 3, head: 'notes', issues }, { fetch: t.fetch, sleep: t.sleep });
      assert.deepEqual(got, PASSED);
      assert.deepEqual(t.waits, [1000]);
      assert.equal(t.times(ISSUE_3), 2);
      assert.deepEqual(mentions(server, '/issues/').map(({ url }) => url), [ISSUE_3, '/repos/o/r/issues/5']);
    });

    test('a 503 three times on the lookup of a case ends the run with the status, after two waits, three requests and no lookup of the next case', async () => {
      const t = trying(on(ISSUE_3, 503, 503, 503, 'ok'));
      const { got, server } = await go({ number: 3, head: 'notes', issues }, { fetch: t.fetch, sleep: t.sleep });
      assert.deepEqual(got, cannotRun('GET /repos/o/r/issues/3 answered 503'));
      assert.deepEqual(t.waits, [1000, 2000]);
      assert.equal(t.times(ISSUE_3), 3);
      assert.equal(mentions(server, '/issues/').length, 0);
    });

    test('a case that is absent (404) or gone (410) is no failure and is asked once, with no wait; a 503 before the 404 is asked again', async () => {
      for (const status of [404, 410]) {
        const t = trying(() => undefined);
        const { got } = await go({ number: 3, head: 'notes', issues: { 3: { status, body: { message: 'no' } }, 5: { body: { number: 5, pull_request: {} } } } }, { fetch: t.fetch, sleep: t.sleep });
        assert.match(got.stderr, /\(entry 2: case does not resolve\)/, String(status));
        assert.doesNotMatch(got.stderr, /entry 1|entry 3/, String(status));
        assert.deepEqual(t.waits, [], String(status));
        assert.equal(t.times(ISSUE_3), 1, String(status));
      }
      const t = trying(on(ISSUE_3, 503, 'ok'));
      const { got } = await go({ number: 3, head: 'notes', issues: { 5: { body: { number: 5, pull_request: {} } } } }, { fetch: t.fetch, sleep: t.sleep });
      assert.match(got.stderr, /\(entry 2: case does not resolve\)/);
      assert.deepEqual(t.waits, [1000]);
      assert.equal(t.times(ISSUE_3), 2);
    });

    test('the lookup of the check runs is asked again too: a 502 and then a 200', async () => {
      const t = trying(on(CHECK_RUNS, 502, 'ok'));
      const { got } = await go({ ...ERRATUM, runs: [[run(hoursAgo(72))]] }, { fetch: t.fetch, sleep: t.sleep });
      assert.deepEqual(got, PASSED);
      assert.deepEqual(t.waits, [1000]);
      assert.equal(t.times(CHECK_RUNS), 2);
    });

    test('a 503 on the second page of the check runs: that page is asked again and the first is not', async () => {
      const second = `${CHECK_RUNS}&page=2`;
      const t = trying(on(second, 503, 'ok'));
      const { got } = await go({ ...ERRATUM, runs: [[run(hoursAgo(1))], [run(hoursAgo(72))]] }, { fetch: t.fetch, sleep: t.sleep });
      assert.deepEqual(got, PASSED);
      assert.deepEqual(t.waits, [1000]);
      assert.equal(t.times(second), 2);
      assert.equal(t.times(CHECK_RUNS), 1);
    });

    test('a connection that the network gave up on (write ETIMEDOUT), on the lookup of the check runs, is asked again, and three of them end the run', async () => {
      const once = trying(on(CHECK_RUNS, 'etimedout', 'ok'));
      assert.deepEqual((await go({ ...ERRATUM, runs: [[run(hoursAgo(72))]] }, { fetch: once.fetch, sleep: once.sleep })).got, PASSED);
      assert.deepEqual(once.waits, [1000]);
      const always = trying(on(CHECK_RUNS, 'etimedout', 'etimedout', 'etimedout', 'ok'));
      const { got } = await go({ ...ERRATUM, runs: [[run(hoursAgo(72))]] }, { fetch: always.fetch, sleep: always.sleep });
      assert.deepEqual(got, cannotRun(`GET ${CHECK_RUNS} failed: write ETIMEDOUT`));
      assert.deepEqual(always.waits, [1000, 2000]);
      assert.equal(always.times(CHECK_RUNS), 3);
    });

    test('a connection that is reset on the lookup of the check runs is asked again, and three resets end the run', async () => {
      const once = trying(on(CHECK_RUNS, 'reset', 'ok'));
      assert.deepEqual((await go({ ...ERRATUM, runs: [[run(hoursAgo(72))]] }, { fetch: once.fetch, sleep: once.sleep })).got, PASSED);
      assert.deepEqual(once.waits, [1000]);
      const always = trying(on(CHECK_RUNS, 'reset', 'reset', 'reset', 'ok'));
      const { got } = await go({ ...ERRATUM, runs: [[run(hoursAgo(72))]] }, { fetch: always.fetch, sleep: always.sleep });
      assert.deepEqual(got, cannotRun(`GET ${CHECK_RUNS} failed: read ECONNRESET`));
      assert.deepEqual(always.waits, [1000, 2000]);
      assert.equal(always.times(CHECK_RUNS), 3);
    });
  });


  test('what record-keeper needs prints is read strictly', () => {
    assert.deepEqual(readNeeds(''), { cited: [], clock: false });
    assert.deepEqual(readNeeds('case issue 3\ncase pull 5\nclock\n'), { cited: [{ kind: 'issue', number: 3 }, { kind: 'pull', number: 5 }], clock: true });
    assert.deepEqual(readNeeds('clock\n').clock, true);
    assert.deepEqual(readNeeds('case issue 123456789\ncase pull 999999999\n').cited, [{ kind: 'issue', number: 123456789 }, { kind: 'pull', number: 999999999 }]);
    for (const bad of ['xcase issue 3\n', 'case issue 0\n', 'case issue 05\n', 'case commit 3\n', 'case issue 3 \n', 'Clock\n', 'case  issue 3\n', 'x\n', 'case issue 1234567890\n']) {
      assert.throws(() => readNeeds(bad), (error) => error instanceof CannotRun && error.message === 'record-keeper needs printed something that is not a need', bad);
    }
    const many = Array.from({ length: 51 }, (_, i) => `case issue ${i + 1}\n`).join('');
    assert.throws(() => readNeeds(many), (error) => error.message === 'more than 50 cases to look up');
    assert.equal(readNeeds(many.split('\n').slice(0, 50).join('\n')).cited.length, 50);
  });
});

// ---- the 48 hours follow the change, with approval-covers: change (docs/errata-and-deviations.md) --------------------------------------------

describe('the clock of an erratum that follows the change', () => {
  const NOW = Date.parse('2026-11-10T00:00:00Z');
  const hoursAgo = (h) => new Date(NOW - h * 3600 * 1000).toISOString().replace(/\.\d+Z$/, 'Z');
  const run = (started_at, over = {}) => ({ id: 1, name: 'Records integrity', app: { slug: 'github-actions' }, status: 'completed', started_at, ...over });
  const mergeStream = (ref, tree, parents) => {
    const [first, ...others] = parents;
    const lines = [`commit refs/heads/${ref}\ncommitter T <t@example.com> 0 +0000\n${data('case')}from refs/heads/${first}\n${others.map((other) => `merge refs/heads/${other}\n`).join('')}deleteall\n`];
    for (const [file, content] of [...tree].sort((a, b) => (a[0] < b[0] ? -1 : 1))) lines.push(`M 100644 inline ${file}\n${data(content)}`);
    return Buffer.from(lines.join(''));
  };

  /**
   * A repository with the tree `world` and owners, `settings` as its settings file, and the branches of the pull requests of this describe: `s1` the
   * erratum, `s2` a push that changes nothing, `s3` the merge of `moved` (a file of the base branch that the change does not touch), so that the
   * head `s3` has the commits `s1` and `s2` with the same change; `q1` a draft of the erratum and `q2` the erratum, whose draft is another change;
   * and `c0` to `c101`, a chain of 102 commits with the same change (`c99` is the 100th).
   */
  function origin(settings) {
    const world = new Map(worldTree);
    world.set(SETTINGS, settings);
    const final = new Map(world);
    for (const c of change.cases.find((x) => x.id === 'r01-erratum').changes) if (c.write !== undefined) final.set(c.write, c.content);
    const draft = new Map(final);
    draft.set('docs/decisions/0002-second.md', `${final.get('docs/decisions/0002-second.md')}\n<!-- a draft -->\n`);
    const moved = new Map(world);
    moved.set('NOTES.txt', 'the base moved on\n');
    const merged = new Map(final);
    merged.set('NOTES.txt', 'the base moved on\n');
    const repo = path.join(scratch, `chain-${(clones += 1)}.git`);
    git(scratch, ['init', '-q', '--bare', repo]);
    const streams = [commitStream('base', world), commitStream('moved', moved, 'base'), commitStream('s1', final, 'base'), commitStream('s2', final, 's1'), mergeStream('s3', merged, ['s2', 'moved']),
      commitStream('q1', draft, 'base'), commitStream('q2', final, 'q1'), commitStream('c0', final, 'base')];
    for (let i = 1; i <= 101; i += 1) streams.push(commitStream(`c${i}`, final, `c${i - 1}`));
    git(repo, ['fast-import', '--quiet'], Buffer.concat(streams));
    const named = Object.fromEntries(['base', 'moved', 's1', 's2', 's3', 'q1', 'q2', 'c0', 'c99', 'c101'].map((name) => [name, git(repo, ['rev-parse', `refs/heads/${name}`])]));
    return { repo, named };
  }
  const withChange = origin('owners: [alice/1001, bob/1002]\napprovals: 1\napproval-covers: change\n');
  const withHead = origin('owners: [alice/1001, bob/1002]\napprovals: 1\n');

  /** The pull request 2 with the head `head` against the base branch `base`, alice's approval of the head, and the check runs `runs` of each commit (pages). */
  const play = ({ world, head, base = 'moved', runs = {}, answer = {} }) => {
    const sha = world.named[head];
    const byCommit = Object.fromEntries(Object.entries(runs).map(([name, pages]) => [world.named[name], pages]));
    const failing = Object.fromEntries(Object.entries(answer).map(([name, given]) => [world.named[name], given]));
    const served = serve(github({
      number: 2,
      pulls: [pullBody({ number: 2, head: { sha }, base: { ref: base } })],
      pages: [[review(1, 1001, 'APPROVED', T1, sha)]],
      extra: (address, from) => {
        const found = /^\/repos\/o\/r\/commits\/([0-9a-f]+)\/check-runs$/.exec(address.pathname);
        if (!found) return null;
        if (failing[found[1]] !== undefined) return failing[found[1]];
        const pages = byCommit[found[1]] ?? [[]];
        const page = Number(address.searchParams.get('page') ?? 1);
        const headers = page < pages.length ? { link: `<${from}${address.pathname}?check_name=Records%20integrity&filter=all&per_page=100&page=${page + 1}>; rel="next"` } : {};
        return { body: { total_count: 1, check_runs: pages[page - 1] }, headers };
      },
    }));
    return served.then((server) => Object.assign(server, { head }));
  };
  const go = async (server, world) => {
    git(world.repo, ['update-ref', 'refs/pull/2/head', world.named[server.head]]);
    return check({ server, number: 2, cwd: workdir(world.repo), now: () => NOW });
  };
  const asked = (server, world, name) => server.requests.filter(({ url }) => url.startsWith(`/repos/o/r/commits/${world.named[name]}/check-runs`)).length;
  const lookups = (server) => server.requests.filter(({ url }) => url.includes('/check-runs')).length;
  const OK = 'approvals: 1 of 1 (alice/1001: approved, bob/1002: none)\ndocs/decisions: 0 problems, 1 act approved\n';

  test('the earliest first run on the commits that have the same change is the start: the head was first seen an hour ago', async () => {
    const server = await play({ world: withChange, head: 's3', runs: { s3: [[run(hoursAgo(1))]], s2: [[run(hoursAgo(80))]], s1: [[run(hoursAgo(90)), run(hoursAgo(100))]] } });
    assert.deepEqual(await go(server, withChange), { code: 0, stdout: OK, stderr: '' });
    for (const name of ['s3', 's2', 's1']) assert.equal(asked(server, withChange, name), 1, name);
    assert.equal(lookups(server), 3);
    assert.ok(!server.requests.some(({ url }) => url.includes(withChange.named.base)), 'the base is not asked about');
  });

  test('the lookups are made as the others are: with the token, the name of the check, every page', async () => {
    const server = await play({ world: withChange, head: 's3', runs: { s3: [[run(hoursAgo(1))]], s1: [[run(hoursAgo(10))], [run(hoursAgo(5))], [run(hoursAgo(100))]] } });
    assert.deepEqual(await go(server, withChange), { code: 0, stdout: OK, stderr: '' });
    const own = server.requests.filter(({ url }) => url.startsWith(`/repos/o/r/commits/${withChange.named.s1}/check-runs`));
    assert.deepEqual(own.map(({ url }) => url), [`/repos/o/r/commits/${withChange.named.s1}/check-runs?check_name=Records%20integrity&filter=all&per_page=100`,
      `/repos/o/r/commits/${withChange.named.s1}/check-runs?check_name=Records%20integrity&filter=all&per_page=100&page=2`, `/repos/o/r/commits/${withChange.named.s1}/check-runs?check_name=Records%20integrity&filter=all&per_page=100&page=3`]);
    for (const { headers } of own) assert.equal(headers.authorization, `Bearer ${TOKEN}`);
  });

  test('a run of another name, another app or one that never began is not a first run', async () => {
    const others = [run(hoursAgo(200), { name: 'Test (Node 22)' }), run(hoursAgo(300), { app: { slug: 'someone-else' } }), run(hoursAgo(400), { app: null }), run(null, { status: 'queued' })];
    const server = await play({ world: withChange, head: 's3', runs: { s3: [[run(hoursAgo(1))]], s1: [others] } });
    const got = await go(server, withChange);
    assert.match(got.stderr, /\[P-13\] .*\(1h of 48h\)\n/);
  });

  test('a commit that does not have the same change is not asked about: the draft of an erratum does not start the 48 hours', async () => {
    const server = await play({ world: withChange, head: 'q2', base: 'base', runs: { q2: [[run(hoursAgo(1))]], q1: [[run(hoursAgo(100))]] } });
    const got = await go(server, withChange);
    assert.match(got.stderr, /\[P-13\] .*\(1h of 48h\)\n/);
    assert.equal(asked(server, withChange, 'q1'), 0);
    assert.equal(lookups(server), 1);
  });

  test('no run on any of them: the 48 hours count from the head, as without the setting', async () => {
    const server = await play({ world: withChange, head: 's3', runs: { s3: [[run(hoursAgo(1))]] } });
    const got = await go(server, withChange);
    assert.match(got.stderr, /\[P-13\] .*\(1h of 48h\)\n/);
    assert.equal(asked(server, withChange, 's1'), 1);
    assert.equal(asked(server, withChange, 's2'), 1);
    const nothing = await play({ world: withChange, head: 's3' });
    assert.match((await go(nothing, withChange)).stderr, /\(0h of 48h\)/);
  });

  test('a later first run on a commit with the same change does not move the start of the head', async () => {
    const server = await play({ world: withChange, head: 's3', runs: { s3: [[run(hoursAgo(3))]], s1: [[run(hoursAgo(2))]] } });
    assert.match((await go(server, withChange)).stderr, /\(3h of 48h\)/);
  });

  test('with head in the settings of the base nothing is looked up beyond the head, and the 48 hours count from it', async () => {
    const server = await play({ world: withHead, head: 's3', runs: { s3: [[run(hoursAgo(1))]], s1: [[run(hoursAgo(100))]] } });
    const got = await go(server, withHead);
    assert.match(got.stderr, /\[P-13\] .*\(1h of 48h\)\n/);
    assert.equal(lookups(server), 1);
    assert.equal(asked(server, withHead, 's3'), 1);
  });

  test('a lookup that fails ends the run, as the lookup for the head does', async () => {
    const failing = await play({ world: withChange, head: 's3', runs: { s3: [[run(hoursAgo(1))]] }, answer: { s1: { status: 500, body: {} } } });
    assert.equal((await go(failing, withChange)).stderr, `Records integrity could not run: GET /repos/o/r/commits/${withChange.named.s1}/check-runs?check_name=Records%20integrity&filter=all&per_page=100 answered 500\n`);
    const misfit = await play({ world: withChange, head: 's3', runs: { s3: [[run(hoursAgo(1))]] }, answer: { s2: { body: { check_runs: 'x' } } } });
    assert.equal((await go(misfit, withChange)).stderr, `Records integrity could not run: the answer to /repos/o/r/commits/${withChange.named.s2}/check-runs?check_name=Records%20integrity&filter=all&per_page=100 is not what the check needs\n`);
    const elsewhere = await play({ world: withChange, head: 's3', runs: { s3: [[run(hoursAgo(1))]] }, answer: { s1: { body: { check_runs: [] }, headers: { link: '<https://example.com/x?page=2>; rel="next"' } } } });
    assert.equal((await go(elsewhere, withChange)).stderr, 'Records integrity could not run: the link to the next page is not the API\n');
  });

  test('a pull request of more than 100 commits is looked at as it was: only the head is asked about', async () => {
    const server = await play({ world: withChange, head: 'c101', base: 'base', runs: { c101: [[run(hoursAgo(1))]], c0: [[run(hoursAgo(100))]] } });
    const got = await go(server, withChange);
    assert.match(got.stderr, /\[P-13\] .*\(1h of 48h\)\n/);
    assert.equal(lookups(server), 1);
  });

  test('a pull request of exactly 100 commits is looked at: the other 99 are asked about besides the head', async () => {
    const server = await play({ world: withChange, head: 'c99', base: 'base', runs: { c99: [[run(hoursAgo(1))]], c0: [[run(hoursAgo(100))]] } });
    assert.deepEqual(await go(server, withChange), { code: 0, stdout: OK, stderr: '' });
    assert.equal(lookups(server), 100);
  });

  test('what record-keeper needs prints about the same change is read strictly', () => {
    const id = 'a'.repeat(40);
    assert.deepEqual(readNeeds(`clock\nsame-change ${id}\nsame-change ${'b'.repeat(64)}\n`), { cited: [], clock: true, sameChange: [id, 'b'.repeat(64)] });
    assert.deepEqual(readNeeds('clock\n'), { cited: [], clock: true });
    for (const bad of [`same-change ${id.toUpperCase()}\n`, `same-change ${id.slice(1)}\n`, `same-change ${id}a\n`, 'same-change\n', `same-change  ${id}\n`, `same-change ${id} \n`, `xsame-change ${id}\n`, `same-change ${'a'.repeat(41)}\n`]) {
      assert.throws(() => readNeeds(bad), (error) => error instanceof CannotRun && error.message === 'record-keeper needs printed something that is not a need', bad);
    }
    const many = Array.from({ length: 101 }, (_, i) => `same-change ${String(i).padStart(40, '0')}\n`).join('');
    assert.throws(() => readNeeds(many), (error) => error.message === 'more than 100 commits with the same change to look up');
    assert.equal(readNeeds(many.split('\n').slice(0, 100).join('\n')).sameChange.length, 100);
  });
});

// ---- a read that GitHub answers with 5xx, or whose connection is reset, is asked again (docs/workflow.md) -------------------------------------

describe('a read that GitHub answers with 5xx, or whose connection is reset, is asked again (docs/workflow.md)', () => {
  const PULL = '/repos/o/r/pulls/1';
  const REVIEWS = '/repos/o/r/pulls/1/reviews?per_page=100';
  const REVIEWS_2 = '/repositories/7/pulls/1/reviews?per_page=100&page=2';
  const PASSED = { code: 0, stdout: 'approvals: 1 of 1 (alice/1001: approved, bob/1002: none)\ndocs/decisions: 0 problems, 1 act approved\n', stderr: '' };
  const approved = () => play({ pages: [[review(1, 1001, 'APPROVED', T1)]] });
  const go = (server, t, extra = {}) => check({ server, fetch: t.fetch, sleep: t.sleep, ...extra });

  test('a 503 and then a 200: the check goes on, after one wait of a second, and the 503 never reached the server', async () => {
    const server = await approved();
    const t = trying(on(PULL, 503, 'ok'));
    assert.deepEqual(await go(server, t), PASSED);
    assert.deepEqual(t.waits, [1000]);
    assert.deepEqual(server.requests.map((r) => r.url), [PULL, REVIEWS, PULL]);
    assert.equal(t.times(PULL), 3, 'the first read twice, the second read once');
  });

  test('a 502, a 503 and then a 200: two waits, a second and two seconds, and the check goes on', async () => {
    const server = await approved();
    const t = trying(on(PULL, 502, 503, 'ok'));
    assert.deepEqual(await go(server, t), PASSED);
    assert.deepEqual(t.waits, [1000, 2000]);
    assert.equal(t.times(PULL), 4);
  });

  test('a 503 three times: the check ends with the status, after two waits and three requests, and asks for nothing else', async () => {
    const server = await approved();
    const t = trying(on(PULL, 503, 503, 503, 'ok'));
    assert.deepEqual(await go(server, t), cannotRun('GET /repos/o/r/pulls/1 answered 503'));
    assert.deepEqual(t.waits, [1000, 2000]);
    assert.equal(t.calls.length, 3, 'three requests in all, and no fourth, and none for anything else');
    assert.equal(server.requests.length, 0);
  });

  test('the status that is named is the one of the last answer', async () => {
    const server = await approved();
    const t = trying(on(PULL, 500, 502, 504, 'ok'));
    assert.deepEqual(await go(server, t), cannotRun('GET /repos/o/r/pulls/1 answered 504'));
    assert.deepEqual(t.waits, [1000, 2000]);
  });

  test('the whole range from 500 to 599 is asked again, one answer of each kind', async () => {
    for (const status of [500, 501, 502, 503, 504, 507, 511, 599]) {
      const server = await approved();
      const t = trying(on(PULL, status, 'ok'));
      const got = await go(server, t);
      assert.deepEqual(got, PASSED, String(status));
      assert.deepEqual(t.waits, [1000], String(status));
    }
  });

  test('a status below 500 or above 599 is asked once, with no wait', async () => {
    for (const status of [400, 401, 403, 404, 405, 409, 410, 422, 429, 499]) {
      const server = await approved();
      const t = trying(on(PULL, status, 'ok'));
      assert.deepEqual(await go(server, t), cannotRun(`GET /repos/o/r/pulls/1 answered ${status}`), String(status));
      assert.deepEqual(t.waits, [], String(status));
      assert.equal(t.calls.length, 1, String(status));
    }
    const server = await approved();
    const beyond = trying(on(PULL, odd(600), 'ok'));
    assert.deepEqual(await go(server, beyond), cannotRun('GET /repos/o/r/pulls/1 answered 600'));
    assert.deepEqual(beyond.waits, []);
    assert.equal(beyond.calls.length, 1);
  });

  describe('a reset and an answer 5xx share one limit of three attempts', () => {
    const reading = [
      ['a reset and then a 200', ['reset', 'ok'], 2, [1000], null],
      ['a reset, a 503 and then a 200', ['reset', 503, 'ok'], 3, [1000, 2000], null],
      ['a 503, a reset and then a 200', [503, 'reset', 'ok'], 3, [1000, 2000], null],
      ['two resets and then a 200', ['reset', 'reset', 'ok'], 3, [1000, 2000], null],
      ['three resets', ['reset', 'reset', 'reset', 'ok'], 3, [1000, 2000], 'GET /repos/o/r/pulls/1 failed: read ECONNRESET'],
      ['a reset and two 503: the limit is shared, so there is no fourth attempt', ['reset', 503, 503, 'ok'], 3, [1000, 2000], 'GET /repos/o/r/pulls/1 answered 503'],
      ['two 503 and a reset: the last attempt is the one that is named', [503, 503, 'reset', 'ok'], 3, [1000, 2000], 'GET /repos/o/r/pulls/1 failed: read ECONNRESET'],
      ['two resets and a 503', ['reset', 'reset', 503, 'ok'], 3, [1000, 2000], 'GET /repos/o/r/pulls/1 answered 503'],
      ['a 503, a reset and a 503', [503, 'reset', 503, 'ok'], 3, [1000, 2000], 'GET /repos/o/r/pulls/1 answered 503'],
    ];
    const timing = [
      ['an ETIMEDOUT and then a 200', ['etimedout', 'ok'], 2, [1000], null],
      ['two ETIMEDOUT and then a 200', ['etimedout', 'etimedout', 'ok'], 3, [1000, 2000], null],
      ['three ETIMEDOUT: the check ends at the third attempt, with the reason of the system', ['etimedout', 'etimedout', 'etimedout', 'ok'], 3, [1000, 2000], 'GET /repos/o/r/pulls/1 failed: write ETIMEDOUT'],
      ['an ETIMEDOUT, a reset and then a 200', ['etimedout', 'reset', 'ok'], 3, [1000, 2000], null],
      ['a 503, an ETIMEDOUT and then a 200', [503, 'etimedout', 'ok'], 3, [1000, 2000], null],
      ['an ETIMEDOUT and two 503: the limit is shared, so there is no fourth attempt', ['etimedout', 503, 503, 'ok'], 3, [1000, 2000], 'GET /repos/o/r/pulls/1 answered 503'],
    ];
    for (const [name, answers, calls, waits, message] of [...reading, ...timing]) {
      test(name, async () => {
        const server = await approved();
        const t = trying(on(PULL, ...answers));
        const got = await go(server, t);
        if (message === null) assert.deepEqual(got, PASSED);
        else assert.deepEqual(got, cannotRun(message));
        assert.equal(t.times(PULL), message === null ? calls + 1 : calls, 'the first read, and for a check that goes on the second read once');
        assert.deepEqual(t.waits, waits);
      });
    }
  });

  test('a connection that is reset or dropped is asked again whatever the code that says so; a refused connection, a name that is not found, the connect timeout of the client (UND_ERR_CONNECT_TIMEOUT) and an abort are not', async () => {
    const error = (code) => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(code), { code }) });
    for (const code of ['ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET', 'ETIMEDOUT']) {
      const server = await approved();
      const t = trying(on(PULL, error(code), 'ok'));
      assert.deepEqual(await go(server, t), PASSED, code);
      assert.deepEqual(t.waits, [1000], code);
    }
    for (const code of ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT', 'ABORT_ERR']) {
      const server = await approved();
      const t = trying(on(PULL, error(code), 'ok'));
      assert.deepEqual(await go(server, t), cannotRun(`GET /repos/o/r/pulls/1 failed: ${code}`), code);
      assert.deepEqual(t.waits, [], code);
      assert.equal(t.calls.length, 1, code);
    }
  });

  test('a 503 on the second read of the pull request is asked again too, and what the second read says is what counts', async () => {
    const server = await play({ pulls: [pullBody(), pullBody({ head: { sha: ids.moved } })], pages: [[review(1, 1001, 'APPROVED', T1)]] });
    const t = trying((target, nth) => (target === PULL && nth === 2 ? 503 : undefined));
    assert.deepEqual(await go(server, t), cannotRun('the head moved'));
    assert.deepEqual(t.waits, [1000]);
    assert.equal(t.times(PULL), 3);
  });

  test('a 503 on the second page of the reviews: the second page is asked again and the first is not', async () => {
    const server = await play({ pages: [[], [review(1, 1001, 'APPROVED', T1)]] });
    const t = trying(on(REVIEWS_2, 503, 'ok'));
    assert.deepEqual(await go(server, t), PASSED);
    assert.deepEqual(t.waits, [1000]);
    assert.equal(t.times(REVIEWS_2), 2);
    assert.equal(t.times(REVIEWS), 1, 'the first page was asked once');
    assert.equal(server.requests.filter((r) => r.url === REVIEWS_2).length, 1, 'the 503 never reached the server');
  });

  test('a 503 three times on the second page ends the check and names that page', async () => {
    const server = await play({ pages: [[], []] });
    const t = trying(on(REVIEWS_2, 503, 503, 503, 'ok'));
    assert.deepEqual(await go(server, t), cannotRun(`GET ${REVIEWS_2} answered 503`));
    assert.deepEqual(t.waits, [1000, 2000]);
    assert.equal(t.times(REVIEWS), 1);
  });

  test('the answer of a 5xx is not read as JSON: a page of HTML is not "what the check needs", and its body is let go', async () => {
    const seen = { cancelled: 0, read: 0 };
    const spy = (status) => ({ status, headers: new Headers({ 'content-type': 'text/html' }), body: { cancel: async () => { seen.cancelled += 1; } }, json: async () => { seen.read += 1; throw new SyntaxError('Unexpected token <'); } });
    const once = trying(on(PULL, spy(503), 'ok'));
    assert.deepEqual(await go(await approved(), once), PASSED);
    assert.deepEqual(seen, { cancelled: 1, read: 0 });
    seen.cancelled = 0;
    const always = trying(on(PULL, spy(503), spy(503), spy(503), 'ok'));
    assert.deepEqual(await go(await approved(), always), cannotRun('GET /repos/o/r/pulls/1 answered 503'));
    assert.equal(seen.read, 0, 'not read, not even the last one');
    assert.equal(seen.cancelled, 2, 'the two that are asked again are let go');
    const html = trying(on(PULL, 503, 503, 503, 'ok'));
    assert.deepEqual(await go(await approved(), html), cannotRun('GET /repos/o/r/pulls/1 answered 503'));
  });

  test('an answer that has no body to let go is asked again all the same', async () => {
    const bare = { status: 503, headers: new Headers(), json: async () => { throw new Error('this answer must not be read'); } };
    const t = trying(on(PULL, bare, 'ok'));
    assert.deepEqual(await go(await approved(), t), PASSED);
    assert.deepEqual(t.waits, [1000]);
  });

  test('every attempt is the same request: the same address, the token only for the API, no redirect followed', async () => {
    const server = await approved();
    const t = trying(on(PULL, 502, 503, 'ok'));
    await go(server, t);
    const attempts = t.calls.filter(({ target }) => target === PULL).slice(0, 3);
    assert.equal(attempts.length, 3);
    for (const { url, init } of attempts) {
      assert.equal(url, `${server.url}${PULL}`);
      assert.equal(init.method, undefined, 'a read: the default method of fetch');
      assert.equal(init.redirect, 'error');
      assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`);
      assert.equal(init.headers.Accept, 'application/vnd.github+json');
      assert.equal(init.body, undefined);
    }
    assert.deepEqual(attempts.map(({ init }) => init.headers), [attempts[0].init.headers, attempts[0].init.headers, attempts[0].init.headers]);
    for (const { url } of t.calls) assert.ok(url.startsWith(`${server.url}/`), url);
  });

  test('a call that is given no function to wait with waits for real: a second', async () => {
    const server = await approved();
    const t = trying(on(PULL, 503, 'ok'));
    const started = Date.now();
    const got = await checkPullRequest({ repo: 'o/r', number: 1, token: TOKEN, api: server.url, cwd: workdir(), fetch: t.fetch });
    const took = Date.now() - started;
    assert.deepEqual(got, PASSED);
    assert.ok(took >= 900, `${took} ms`);
  });

  test('the command line takes the same function to wait with', async () => {
    const server = await approved();
    const t = trying(on(PULL, 503, 'ok'));
    const got = await runCli(['--repo', 'o/r', '--pr', '1'], { GITHUB_TOKEN: TOKEN, GITHUB_API_URL: server.url }, { cwd: workdir(), fetch: t.fetch, sleep: t.sleep });
    assert.deepEqual(got, PASSED);
    assert.deepEqual(t.waits, [1000]);
  });
});

// ---- a read that GitHub asks to wait for is asked again after the wait: the rule of the updater (docs/workflow.md) ---------------------------------

describe('a read that GitHub asks to wait for is asked again after the wait, as the updater does (docs/workflow.md)', () => {
  const PULL = '/repos/o/r/pulls/1';
  const REVIEWS_2 = '/repositories/7/pulls/1/reviews?per_page=100&page=2';
  const PASSED = { code: 0, stdout: 'approvals: 1 of 1 (alice/1001: approved, bob/1002: none)\ndocs/decisions: 0 problems, 1 act approved\n', stderr: '' };
  const approved = () => play({ pages: [[review(1, 1001, 'APPROVED', T1)]] });
  const go = (server, t, extra = {}) => check({ server, fetch: t.fetch, sleep: t.sleep, ...extra });
  /** What GitHub answers when it asks to wait (the secondary limit): a status, with the headers that the test gives. */
  const limit = (status, headers = {}) => new Response('{"message":"You have exceeded a secondary rate limit."}', { status, headers: { 'content-type': 'application/json', ...headers } });

  test('a 403 that asks for 2 seconds, and a 429 that does: the check waits 2000 milliseconds and goes on', async () => {
    for (const status of [403, 429]) {
      const server = await approved();
      const t = trying(on(PULL, limit(status, { 'retry-after': '2' }), 'ok'));
      assert.deepEqual(await go(server, t), PASSED, String(status));
      assert.deepEqual(t.waits, [2000], String(status));
      assert.deepEqual(server.requests.map((r) => r.url), [PULL, '/repos/o/r/pulls/1/reviews?per_page=100', PULL], 'the 403 never reached the server');
    }
  });

  test('the wait is what GitHub asks for, any number above 0 and up to 60: 1.5 seconds, half a second, and 60', async () => {
    for (const [value, wait] of [['1.5', 1500], ['0.5', 500], ['1', 1000], ['7', 7000], ['60', 60000], ['60.0', 60000], ['1e1', 10000]]) {
      const server = await approved();
      const t = trying(on(PULL, limit(403, { 'retry-after': value }), 'ok'));
      assert.deepEqual(await go(server, t), PASSED, value);
      assert.deepEqual(t.waits, [wait], value);
    }
  });

  test('a wait that is not a number above 0 and up to 60 is not made: 61, 60.001, 0, -1, -0.5, abc, nothing and Infinity are asked once', async () => {
    for (const value of ['61', '60.001', '3600', '0', '-1', '-0.5', 'abc', '', 'Infinity', 'NaN']) {
      for (const status of [403, 429]) {
        const server = await approved();
        const t = trying(on(PULL, limit(status, { 'retry-after': value }), 'ok'));
        assert.deepEqual(await go(server, t), cannotRun(`GET /repos/o/r/pulls/1 answered ${status}`), `${status} ${JSON.stringify(value)}`);
        assert.deepEqual(t.waits, [], `${status} ${JSON.stringify(value)}`);
        assert.equal(t.calls.length, 1, `${status} ${JSON.stringify(value)}`);
      }
    }
  });

  test('a 403 or a 429 with no retry-after is asked once, with no wait', async () => {
    for (const [status, headers] of [[403, {}], [429, {}], [403, { 'x-ratelimit-remaining': '4999' }], [403, { 'x-ratelimit-reset': '1800000000' }]]) {
      const server = await approved();
      const t = trying(on(PULL, limit(status, headers), 'ok'));
      assert.deepEqual(await go(server, t), cannotRun(`GET /repos/o/r/pulls/1 answered ${status}`), `${status} ${JSON.stringify(headers)}`);
      assert.deepEqual(t.waits, []);
      assert.equal(t.calls.length, 1);
    }
  });

  test('the primary limit used up (x-ratelimit-remaining: 0) is not waited for, however short the wait that GitHub names: the check ends at once', async () => {
    for (const status of [403, 429]) {
      const server = await approved();
      const t = trying(on(PULL, limit(status, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1800000000', 'retry-after': '5' }), 'ok'));
      assert.deepEqual(await go(server, t), cannotRun(`GET /repos/o/r/pulls/1 answered ${status}`), String(status));
      assert.deepEqual(t.waits, []);
      assert.equal(t.calls.length, 1);
    }
  });

  test('a remaining count that is not 0 does not stop the wait', async () => {
    for (const remaining of ['1', '4999', '10']) {
      const server = await approved();
      const t = trying(on(PULL, limit(403, { 'x-ratelimit-remaining': remaining, 'retry-after': '3' }), 'ok'));
      assert.deepEqual(await go(server, t), PASSED, remaining);
      assert.deepEqual(t.waits, [3000], remaining);
    }
  });

  test('only a 403 and a 429 are waited for: any other status with retry-after is asked once, and a 5xx waits as it always did', async () => {
    for (const status of [400, 401, 404, 410, 422, 499]) {
      const server = await approved();
      const t = trying(on(PULL, limit(status, { 'retry-after': '3' }), 'ok'));
      assert.deepEqual(await go(server, t), cannotRun(`GET /repos/o/r/pulls/1 answered ${status}`), String(status));
      assert.deepEqual(t.waits, [], String(status));
      assert.equal(t.calls.length, 1, String(status));
    }
    const server = await approved();
    const t = trying(on(PULL, limit(503, { 'retry-after': '30' }), limit(502, { 'retry-after': '30', 'x-ratelimit-remaining': '0' }), 'ok'));
    assert.deepEqual(await go(server, t), PASSED);
    assert.deepEqual(t.waits, [1000, 2000], 'the wait after a 5xx is not the one that retry-after names, and a limit that is used up does not stop it');
  });

  test('the wait counts towards the limit of three attempts: three answers that ask to wait end the check with the status, after two waits', async () => {
    const server = await approved();
    const t = trying(on(PULL, limit(403, { 'retry-after': '1' }), limit(429, { 'retry-after': '2' }), limit(403, { 'retry-after': '3' }), 'ok'));
    assert.deepEqual(await go(server, t), cannotRun('GET /repos/o/r/pulls/1 answered 403'));
    assert.deepEqual(t.waits, [1000, 2000]);
    assert.equal(t.calls.length, 3, 'three requests in all');
    assert.equal(server.requests.length, 0);
  });

  test('a wait, a reset and a 5xx share the one limit, and each waits as its own rule says', async () => {
    const mixed = [
      ['a 403 that asks to wait, a 503 and then a 200', [limit(403, { 'retry-after': '3' }), 503, 'ok'], [3000, 2000], null],
      ['a reset, a 429 that asks to wait and then a 200', ['reset', limit(429, { 'retry-after': '4' }), 'ok'], [1000, 4000], null],
      ['a 503, a reset and a 403 that asks to wait: the limit is reached', [503, 'reset', limit(403, { 'retry-after': '2' }), 'ok'], [1000, 2000], 'GET /repos/o/r/pulls/1 answered 403'],
      ['a 429 that asks to wait, a reset and a 503: the last answer is named', [limit(429, { 'retry-after': '2' }), 'reset', 503, 'ok'], [2000, 2000], 'GET /repos/o/r/pulls/1 answered 503'],
      ['a 403 that asks to wait and then a 403 that does not', [limit(403, { 'retry-after': '2' }), limit(403), 'ok'], [2000], 'GET /repos/o/r/pulls/1 answered 403'],
      ['a 403 that asks to wait and then one that says the limit is used up', [limit(403, { 'retry-after': '2' }), limit(403, { 'retry-after': '2', 'x-ratelimit-remaining': '0' }), 'ok'], [2000], 'GET /repos/o/r/pulls/1 answered 403'],
    ];
    for (const [name, answers, waits, message] of mixed) {
      const server = await approved();
      const t = trying(on(PULL, ...answers));
      const got = await go(server, t);
      if (message === null) assert.deepEqual(got, PASSED, name);
      else assert.deepEqual(got, cannotRun(message), name);
      assert.deepEqual(t.waits, waits, name);
    }
  });

  test('a 403 that asks to wait on the second page of the reviews: that page is asked again and the first is not', async () => {
    const server = await play({ pages: [[], [review(1, 1001, 'APPROVED', T1)]] });
    const t = trying(on(REVIEWS_2, limit(403, { 'retry-after': '2' }), 'ok'));
    assert.deepEqual(await go(server, t), PASSED);
    assert.deepEqual(t.waits, [2000]);
    assert.equal(t.times(REVIEWS_2), 2);
    assert.equal(t.times('/repos/o/r/pulls/1/reviews?per_page=100'), 1);
  });

  test('the answer that asks to wait is not read as JSON, and its body is let go', async () => {
    const seen = { cancelled: 0, read: 0 };
    const spy = (status) => ({ status, headers: new Headers({ 'retry-after': '2' }), body: { cancel: async () => { seen.cancelled += 1; } }, json: async () => { seen.read += 1; throw new SyntaxError('no'); } });
    const once = trying(on(PULL, spy(403), 'ok'));
    assert.deepEqual(await go(await approved(), once), PASSED);
    assert.deepEqual(seen, { cancelled: 1, read: 0 });
    seen.cancelled = 0;
    const always = trying(on(PULL, spy(429), spy(429), spy(429), 'ok'));
    assert.deepEqual(await go(await approved(), always), cannotRun('GET /repos/o/r/pulls/1 answered 429'));
    assert.equal(seen.read, 0, 'not read, not even the last one');
    assert.equal(seen.cancelled, 2, 'the two that are asked again are let go');
  });

  test('every attempt is the same request, and the wait is made with the function that the call was given', async () => {
    const server = await approved();
    const t = trying(on(PULL, limit(403, { 'retry-after': '2' }), limit(429, { 'retry-after': '1' }), 'ok'));
    assert.deepEqual(await go(server, t), PASSED);
    const attempts = t.calls.filter(({ target }) => target === PULL).slice(0, 3);
    assert.equal(attempts.length, 3);
    for (const { url, init } of attempts) {
      assert.equal(url, `${server.url}${PULL}`);
      assert.equal(init.redirect, 'error');
      assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`);
    }
    assert.deepEqual(t.waits, [2000, 1000]);
  });
});
