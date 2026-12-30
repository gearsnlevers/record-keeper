// The re-run (docs/rerun.md): rerun.mjs against a local server that plays GitHub and against settings files in folders that the tests make. Nothing here reaches the
// network, reads the real working tree or waits for the real clock.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { after, describe } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CannotRun, rerun, runCli } from '../rerun.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const script = path.join(root, 'rerun.mjs');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'record-keeper-rerun-'));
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

// The environment of a program that a test starts has nothing of the runner that runs the test (on GitHub it says GITHUB_ACTIONS and more).
const CLEAN = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_') && !name.startsWith('GITHUB_') && !name.endsWith('RECORD_KEEPER_TOKEN')));
const TOKEN = 'a-test-token-1234567890';
const HEAD = '0123456789abcdef0123456789abcdef01234567';
const MOVED = 'fedcba9876543210fedcba9876543210fedcba98';
const NOW = Date.parse('2026-12-03T21:01:24Z');
const STAMP = '2026-12-03T21:01:24Z';
const SETTINGS = '.github/record-keeper/settings.yml';
const OWNERS = 'owners: [alice/1001, bob/1002]\napprovals: 1\n';

// ---- the settings, in a folder --------------------------------------------------------------------------------------------------------

let made = 0;
/** A checkout of the default branch: the settings file only, as the program reads nothing else of it. `null` leaves the file out. */
function checkout(settings = OWNERS) {
  const dir = path.join(scratch, `work-${(made += 1)}`);
  fs.mkdirSync(path.join(dir, '.github/record-keeper'), { recursive: true });
  if (settings !== null) fs.writeFileSync(path.join(dir, SETTINGS), settings);
  return dir;
}

// ---- the server that plays GitHub -----------------------------------------------------------------------------------------------------

async function serve(handler) {
  const requests = [];
  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      const entry = { method: request.method, url: request.url, headers: request.headers, body: Buffer.concat(chunks).toString() };
      requests.push(entry);
      const answer = handler(entry, requests.length, `http://${request.headers.host}`) ?? { status: 404, body: { message: 'Not Found' } };
      response.writeHead(answer.status ?? 200, { 'content-type': 'application/json', ...answer.headers });
      response.end(typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return { url: `http://127.0.0.1:${server.address().port}`, requests };
}

const review = (id, user, state, commit = HEAD) => ({ id, user: user === null ? null : { id: user, login: 'whoever' }, state, commit_id: commit, submitted_at: '2026-12-03T21:01:01Z' });
const run = (id, over = {}) => ({ id, status: 'completed', conclusion: 'success', event: 'pull_request_target', head_sha: HEAD, created_at: '2026-12-03T21:00:30Z', run_attempt: 1, pull_requests: [{ number: 1 }], ...over });
const pull = (number = 1, over = {}) => ({ number, state: 'open', head: { sha: HEAD }, ...over });

/**
 * GitHub for the repository o/r, as the program asks it. `listing` is what the commit is listed with, `pulls` the pull requests by number, `reviews` their
 * reviews by number, `runs` the runs of the check, and `states` the successive answers about one run that is asked for by its number (the last repeats).
 * `fail` makes a kind of request answer with a status: listing, pull, reviews, runs, run or rerun. `extra` answers first when it can.
 */
function github({ listing = [{ number: 1, state: 'open' }], pulls = { 1: pull(1) }, reviews = { 1: [review(1, 1001, 'APPROVED')] }, runs = [run(900)], states = {}, fail = {}, extra } = {}) {
  const reads = new Map();
  return (request, count, origin) => {
    const address = new URL(request.url, origin);
    const more = extra?.(address, origin, request);
    if (more) return more;
    const where = address.pathname;
    let found;
    const kind = (name, answer) => (fail[name] === undefined ? answer : { status: fail[name], body: { message: 'no' } });
    if (request.method === 'POST' && (found = /^\/repos\/o\/r\/actions\/runs\/(\d+)\/rerun$/.exec(where))) return kind('rerun', { status: 201, body: {} });
    if (request.method !== 'GET') return null;
    if (where === `/repos/o/r/commits/${HEAD}/pulls`) return kind('listing', { body: listing });
    if ((found = /^\/repos\/o\/r\/pulls\/(\d+)$/.exec(where))) return kind('pull', pulls[found[1]] === undefined ? null : { body: pulls[found[1]] });
    if ((found = /^\/repos\/o\/r\/pulls\/(\d+)\/reviews$/.exec(where))) return kind('reviews', reviews[found[1]] === undefined ? null : { body: reviews[found[1]] });
    if (/^\/repos\/o\/r\/actions\/workflows\/records-integrity\.yml\/runs$/.test(where)) return kind('runs', { body: { total_count: runs.length, workflow_runs: runs } });
    if ((found = /^\/repos\/o\/r\/actions\/runs\/(\d+)$/.exec(where))) {
      const id = Number(found[1]);
      const seen = reads.get(id) ?? 0;
      reads.set(id, seen + 1);
      const list = states[id] ?? ['completed'];
      const status = list[Math.min(seen, list.length - 1)];
      return kind('run', { body: run(id, { status, conclusion: status === 'completed' ? 'success' : null }) });
    }
    return null;
  };
}

/** What the program asked, as `METHOD path?query`. */
const asked = (server) => server.requests.map(({ method, url }) => `${method} ${url}`);
const LISTING = `GET /repos/o/r/commits/${HEAD}/pulls?per_page=100`;
const PULL = 'GET /repos/o/r/pulls/1';
const REVIEWS = 'GET /repos/o/r/pulls/1/reviews?per_page=100';
const RUNS = `GET /repos/o/r/actions/workflows/records-integrity.yml/runs?event=pull_request_target&head_sha=${HEAD}&per_page=100`;
const RERUN = 'POST /repos/o/r/actions/runs/900/rerun';

/** One call of the program, with a clock that stands still and a wait that takes no time and is written down. */
async function go({ server, cwd = checkout(), repo = 'o/r', headSha = HEAD, token = TOKEN, api, ...rest } = {}) {
  const lines = [];
  const sleeps = [];
  const got = await rerun({ repo, headSha, token, api: api ?? server?.url, cwd, now: () => NOW, sleep: async (ms) => { sleeps.push(ms); }, write: (line) => lines.push(line), ...rest });
  assert.equal(lines.join(''), got.stdout, 'every line is written as it is printed, and is also in the output');
  assert.ok(!`${got.stdout}${got.stderr}`.includes(token ?? '\0'), 'the token is never printed');
  return { ...got, sleeps };
}
// ---- a fetch that answers as the test says -----------------------------------------------------------------------------------------------

const reset = () => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }) });
/** What undici throws when the first write on a pooled connection that the network gave up on fails at once: `fetch failed`, with the error of the system as its cause. */
const timedOut = () => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('write ETIMEDOUT'), { code: 'ETIMEDOUT', syscall: 'write' }) });
/** The answer of GitHub (or of a proxy in front of it) to a request that it cannot serve: a page of HTML, not JSON. */
const unavailable = (status) => new Response('<html><body><h1>Service Unavailable</h1></body></html>', { status, headers: { 'content-type': 'text/html' } });
/** An answer that `Response` does not allow (a status outside 200 to 599), and that must not be read. */
const odd = (status) => ({ status, headers: new Headers(), body: null, json: async () => { throw new Error('this answer must not be read'); } });
/**
 * A `fetch` for one call. `script(method, target, nth)` is given the method, the path with its query and the number of times this request was made (this
 * time included), and answers with a status (a page of HTML with it), a ready answer, `'reset'` (the connection was reset), `'etimedout'` (the first write on
 * the connection failed with `write ETIMEDOUT`), an error (it is thrown) or `'ok'`/`undefined` (the request goes on to the server that plays GitHub). `calls`
 * lists every request. The waits are those that `go` writes down.
 */
const trying = (script) => {
  const calls = [];
  const fetch = async (url, init) => {
    const target = url.slice(new URL(url).origin.length);
    const nth = calls.filter((call) => call.method === init.method && call.target === target).length + 1;
    calls.push({ method: init.method, target, url, init });
    const said = script(init.method, target, nth);
    if (said === 'reset') throw reset();
    if (said === 'etimedout') throw timedOut();
    if (said instanceof Error) throw said;
    if (said === undefined || said === 'ok') return globalThis.fetch(url, init);
    return typeof said === 'number' ? unavailable(said) : said;
  };
  return { calls, fetch, times: (method, target) => calls.filter((call) => call.method === method && call.target === target).length };
};
/** The script that answers the one request, in the order of its attempts, with `answers`; whatever comes after them goes on to the server. */
const on = (method, target, ...answers) => (asked, route, nth) => (asked === method && route === target ? answers[nth - 1] : undefined);

const say = (...lines) => lines.map((line) => `${STAMP} ${line}\n`).join('');
const cannot = (reason) => `Re-run of the check could not be made: ${reason}\n`;

// ---- the happy path ---------------------------------------------------------------------------------------------------------------------

describe('an owner has reviewed a pull request', () => {
  test('the latest run of the check is run again, and every step is printed with the time', async () => {
    const server = await serve(github());
    const got = await go({ server });
    assert.deepEqual(got, {
      code: 0,
      stdout: say(
        `re-run of the check for commit ${HEAD} in o/r`,
        'owners of the default branch: alice (1001), bob (1002)',
        `open pull requests for ${HEAD}: 1`,
        `pull request 1: head ${HEAD}`,
        'pull request 1: 1 review read',
        'pull request 1: review by an owner: alice (1001) APPROVED',
        `pull request 1: 1 run of records-integrity.yml for ${HEAD}: 900 (completed, success)`,
        'pull request 1: newest run: 900, completed, success, attempt 1',
        're-run of run 900 for pull request 1 requested',
      ),
      stderr: '',
      sleeps: [],
    });
    assert.deepEqual(asked(server), [LISTING, PULL, REVIEWS, RUNS, RERUN]);
  });

  test('every request carries the token, the API version and a name, and the request for the re-run has no body', async () => {
    const server = await serve(github());
    await go({ server });
    for (const { headers } of server.requests) {
      assert.equal(headers.authorization, `Bearer ${TOKEN}`);
      assert.equal(headers.accept, 'application/vnd.github+json');
      assert.equal(headers['x-github-api-version'], '2022-11-28');
      assert.equal(headers['user-agent'], 'record-keeper');
    }
    assert.equal(server.requests.at(-1).method, 'POST');
    assert.equal(server.requests.at(-1).body, '');
    assert.equal(server.requests.filter(({ method }) => method !== 'GET').length, 1, 'the one thing that it writes is the request for the re-run');
  });

  test('a run that succeeded is run again, and so is one that failed or was cancelled: the whole run is asked for', async () => {
    for (const conclusion of ['success', 'failure', 'cancelled', 'skipped', 'timed_out']) {
      const server = await serve(github({ runs: [run(900, { conclusion })] }));
      const got = await go({ server });
      assert.equal(got.code, 0, conclusion);
      assert.deepEqual(asked(server).slice(-1), [RERUN], conclusion);
    }
  });

  test('an owner whose login was changed is still the owner: the account is matched by its number', async () => {
    const server = await serve(github({ reviews: { 1: [review(1, 1001, 'APPROVED')] } }));
    const got = await go({ server, cwd: checkout('owners: [the-old-name/1001]\napprovals: 1\n') });
    assert.equal(got.code, 0);
    assert.deepEqual(asked(server).slice(-1), [RERUN]);
    assert.match(got.stdout, /review by an owner: the-old-name \(1001\) APPROVED/);
  });

  test('each state that counts asks for a re-run, and each that does not asks for nothing', async () => {
    for (const [state, rerunAsked] of [['APPROVED', true], ['CHANGES_REQUESTED', true], ['DISMISSED', true], ['COMMENTED', false], ['PENDING', false]]) {
      const server = await serve(github({ reviews: { 1: [review(1, 1001, state)] } }));
      const got = await go({ server });
      assert.equal(got.code, 0, state);
      assert.equal(asked(server).includes(RERUN), rerunAsked, state);
      if (!rerunAsked) {
        assert.ok(got.stdout.endsWith(say('pull request 1: no review by an owner: nothing to re-run')), state);
        assert.deepEqual(asked(server), [LISTING, PULL, REVIEWS], 'no run is looked at when there is nothing to re-run');
      }
    }
  });

  test('a review by someone who is not an owner asks for nothing, however it ended', async () => {
    for (const state of ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED']) {
      const server = await serve(github({ reviews: { 1: [review(1, 2002, state), review(2, null, state)] } }));
      const got = await go({ server });
      assert.equal(got.code, 0, state);
      assert.ok(got.stdout.endsWith(say('pull request 1: no review by an owner: nothing to re-run')), state);
      assert.ok(!asked(server).includes(RERUN), state);
    }
  });

  test('the line about the reviews says one review or the number of reviews, and an owner with two states says both', async () => {
    const server = await serve(github({ reviews: { 1: [review(1, 1001, 'CHANGES_REQUESTED'), review(2, 1001, 'APPROVED'), review(3, 2002, 'COMMENTED')] } }));
    const got = await go({ server });
    assert.ok(got.stdout.includes('pull request 1: 3 reviews read\n'), got.stdout);
    assert.ok(got.stdout.includes('pull request 1: review by an owner: alice (1001) APPROVED, CHANGES_REQUESTED\n'), got.stdout);
    const none = await serve(github({ reviews: { 1: [] } }));
    assert.ok((await go({ server: none })).stdout.includes('pull request 1: 0 reviews read\n'));
  });

  test('a review of an earlier commit still counts: the check reads the reviews of the head as they are now', async () => {
    const server = await serve(github({ reviews: { 1: [review(1, 1001, 'APPROVED', MOVED)] } }));
    assert.equal((await go({ server })).code, 0);
    assert.deepEqual(asked(server).slice(-1), [RERUN]);
  });
});

// ---- more than one pull request, the head that moved, the run that is not there ------------------------------------------------------

describe('which pull requests and which run', () => {
  test('no pull request is open for the commit: it says so and asks for nothing', async () => {
    for (const listing of [[], [{ number: 1, state: 'closed' }, { number: 2, state: 'merged' }]]) {
      const server = await serve(github({ listing }));
      assert.deepEqual(await go({ server }), { code: 0, stdout: say(`re-run of the check for commit ${HEAD} in o/r`, 'owners of the default branch: alice (1001), bob (1002)', `no open pull request for ${HEAD}`), stderr: '', sleeps: [] });
      assert.deepEqual(asked(server), [LISTING]);
    }
  });

  test('a pull request from a fork that the listing does not find is no pull request: the same line, and no guess', async () => {
    const server = await serve(github({ listing: [] }));
    const got = await go({ server });
    assert.equal(got.code, 0);
    assert.ok(got.stdout.endsWith(say(`no open pull request for ${HEAD}`)));
  });

  test('a pull request from a fork that the listing finds is judged like any other, and its run lists no pull request', async () => {
    const server = await serve(github({ runs: [run(900, { pull_requests: [] })] }));
    const got = await go({ server });
    assert.equal(got.code, 0);
    assert.deepEqual(asked(server).slice(-1), [RERUN]);
  });

  test('several pull requests for one commit are judged one by one, in the order of their numbers, each with its own run', async () => {
    const server = await serve(github({
      listing: [{ number: 9, state: 'open' }, { number: 3, state: 'open' }, { number: 5, state: 'closed' }],
      pulls: { 3: pull(3), 9: pull(9) },
      reviews: { 3: [review(1, 1002, 'DISMISSED')], 9: [review(2, 1001, 'COMMENTED')] },
      runs: [run(930, { pull_requests: [{ number: 3 }] }), run(990, { pull_requests: [{ number: 9 }], created_at: '2026-12-03T22:00:00Z' })],
    }));
    const got = await go({ server });
    assert.equal(got.code, 0);
    assert.ok(got.stdout.includes('open pull requests for '), got.stdout);
    assert.match(got.stdout, /open pull requests for [0-9a-f]{40}: 3, 9\n/);
    assert.match(got.stdout, /pull request 3: review by an owner: bob \(1002\) DISMISSED\n/);
    assert.match(got.stdout, /pull request 9: no review by an owner: nothing to re-run\n/);
    assert.deepEqual(asked(server).filter((line) => line.startsWith('POST')), ['POST /repos/o/r/actions/runs/930/rerun'], 'the run of pull request 3, not the newer run of pull request 9');
  });

  test('the same pull request listed twice is judged once', async () => {
    const server = await serve(github({ listing: [{ number: 1, state: 'open' }, { number: 1, state: 'open' }] }));
    await go({ server });
    assert.equal(asked(server).filter((line) => line === PULL).length, 1);
  });

  test('a pull request that is not open when it is read is left alone', async () => {
    const server = await serve(github({ pulls: { 1: pull(1, { state: 'closed' }) } }));
    const got = await go({ server });
    assert.equal(got.code, 0);
    assert.ok(got.stdout.endsWith(say('pull request 1: not open any more: nothing to re-run')));
    assert.deepEqual(asked(server), [LISTING, PULL]);
  });

  test('the run is looked for by the head of the pull request as it is now, and the line says that it has moved on', async () => {
    const server = await serve(github({
      pulls: { 1: pull(1, { head: { sha: MOVED } }) },
      extra: (address) => (address.pathname.endsWith('/records-integrity.yml/runs') ? { body: { workflow_runs: address.searchParams.get('head_sha') === MOVED ? [run(901, { head_sha: MOVED })] : [run(900)] } } : null),
    }));
    const got = await go({ server });
    assert.equal(got.code, 0);
    assert.ok(got.stdout.includes(`pull request 1: head ${MOVED} (not the commit of the review: the pull request has moved on)\n`), got.stdout);
    assert.ok(asked(server).includes(`GET /repos/o/r/actions/workflows/records-integrity.yml/runs?event=pull_request_target&head_sha=${MOVED}&per_page=100`));
    assert.deepEqual(asked(server).slice(-1), ['POST /repos/o/r/actions/runs/901/rerun']);
  });

  test('no run of the check for the head: it says so and asks for nothing', async () => {
    const server = await serve(github({ runs: [] }));
    const got = await go({ server });
    assert.equal(got.code, 0);
    assert.ok(got.stdout.endsWith(say(`pull request 1: 0 runs of records-integrity.yml for ${HEAD}: none`, 'pull request 1: no run of records-integrity.yml for this head: nothing to re-run')), got.stdout);
    assert.ok(!asked(server).includes(RERUN));
  });

  test('runs of another event, of another commit, and of another pull request are not the run: the newest of the rest is', async () => {
    const server = await serve(github({
      runs: [
        run(910, { event: 'push', created_at: '2026-12-03T23:00:00Z' }),
        run(911, { head_sha: MOVED, created_at: '2026-12-03T23:00:00Z' }),
        run(912, { pull_requests: [{ number: 2 }], created_at: '2026-12-03T23:00:00Z' }),
        run(900, { created_at: '2026-12-03T21:00:30Z' }),
        run(905, { created_at: '2026-12-03T21:30:00Z' }),
      ],
    }));
    const got = await go({ server });
    assert.equal(got.code, 0);
    assert.deepEqual(asked(server).slice(-1), ['POST /repos/o/r/actions/runs/905/rerun']);
    assert.ok(got.stdout.includes('newest run: 905, completed, success, attempt 1\n'));
    assert.ok(got.stdout.includes(`pull request 1: 5 runs of records-integrity.yml for ${HEAD}: 910 (completed, success), 911 (completed, success), 912 (completed, success), 900 (completed, success), 905 (completed, success)\n`), got.stdout);
  });

  test('a run that has no attempt number is run again all the same', async () => {
    const server = await serve(github({ runs: [{ ...run(900), run_attempt: undefined }] }));
    const got = await go({ server });
    assert.equal(got.code, 0);
    assert.ok(got.stdout.includes('newest run: 900, completed, success\n'));
    assert.deepEqual(asked(server).slice(-1), [RERUN]);
  });
});

// ---- a check that is running, and two reviews in quick succession ---------------------------------------------------------------------

describe('a check that is still running', () => {
  test('it waits for the run, ten seconds at a time, and asks for the re-run when the run has completed', async () => {
    const server = await serve(github({ runs: [run(900, { status: 'in_progress', conclusion: null })], states: { 900: ['in_progress', 'in_progress', 'completed'] } }));
    const got = await go({ server });
    assert.equal(got.code, 0);
    assert.deepEqual(got.sleeps, [10_000, 10_000, 10_000]);
    assert.deepEqual(asked(server), [LISTING, PULL, REVIEWS, RUNS, 'GET /repos/o/r/actions/runs/900', 'GET /repos/o/r/actions/runs/900', 'GET /repos/o/r/actions/runs/900', RERUN]);
    assert.ok(got.stdout.includes('pull request 1: newest run: 900, in_progress, attempt 1\n'));
    assert.ok(got.stdout.includes('pull request 1: run 900 is in_progress: waiting 10 seconds (0 of 120 used)\n'));
    assert.ok(got.stdout.includes('pull request 1: run 900 is in_progress: waiting 10 seconds (10 of 120 used)\n'));
    assert.ok(got.stdout.includes('pull request 1: run 900 is in_progress: waiting 10 seconds (20 of 120 used)\n'));
    assert.ok(got.stdout.endsWith(say('re-run of run 900 for pull request 1 requested')));
  });

  test('every state that is not completed is waited for', async () => {
    for (const status of ['queued', 'in_progress', 'waiting', 'requested', 'pending']) {
      const server = await serve(github({ runs: [run(900, { status, conclusion: null })], states: { 900: ['completed'] } }));
      const got = await go({ server });
      assert.equal(got.code, 0, status);
      assert.deepEqual(got.sleeps, [10_000], status);
      assert.deepEqual(asked(server).slice(-1), [RERUN], status);
    }
  });

  test('it waits for 120 seconds and no longer: a run that has not completed by then ends the call, with no re-run', async () => {
    const server = await serve(github({ runs: [run(900, { status: 'in_progress', conclusion: null })], states: { 900: ['in_progress'] } }));
    const got = await go({ server });
    assert.equal(got.code, 2);
    assert.deepEqual(got.sleeps, Array(12).fill(10_000));
    assert.equal(server.requests.filter(({ url }) => url === '/repos/o/r/actions/runs/900').length, 12);
    assert.ok(!asked(server).includes(RERUN));
    assert.equal(got.stderr, cannot('pull request 1: run 900 did not complete within 120 seconds (in_progress)'));
  });

  test('a run that completes on the last look is run again', async () => {
    const server = await serve(github({ runs: [run(900, { status: 'queued', conclusion: null })], states: { 900: [...Array(11).fill('in_progress'), 'completed'] } }));
    const got = await go({ server });
    assert.equal(got.code, 0);
    assert.equal(got.sleeps.length, 12);
    assert.deepEqual(asked(server).slice(-1), [RERUN]);
  });

  test('a failure while it waits ends that pull request, and the others are still looked at', async () => {
    const server = await serve(github({
      listing: [{ number: 1, state: 'open' }, { number: 2, state: 'open' }],
      pulls: { 1: pull(1), 2: pull(2) },
      reviews: { 1: [review(1, 1001, 'APPROVED')], 2: [review(2, 1002, 'APPROVED')] },
      runs: [run(900, { status: 'in_progress', conclusion: null, pull_requests: [{ number: 1 }] }), run(901, { pull_requests: [{ number: 2 }] })],
      extra: (address) => (address.pathname === '/repos/o/r/actions/runs/900' ? { status: 502, body: {} } : null),
    }));
    const got = await go({ server });
    assert.equal(got.code, 2);
    assert.equal(got.stderr, cannot('pull request 1: GET /repos/o/r/actions/runs/900 answered 502'));
    assert.deepEqual(asked(server).filter((line) => line.startsWith('POST')), ['POST /repos/o/r/actions/runs/901/rerun']);
    assert.ok(got.stdout.includes('pull request 1: failed: GET /repos/o/r/actions/runs/900 answered 502\n'));
  });
});

describe('two reviews in quick succession', () => {
  test('the second call waits for the run that the first one started, and then asks for another: two re-runs, one after the other', async () => {
    // GitHub's answers after the first request for the re-run: the run is queued, then runs, then has completed.
    let posted = 0;
    let reads = 0;
    const server = await serve((request, count, origin) => {
      const address = new URL(request.url, origin);
      if (request.method === 'POST') {
        posted += 1;
        reads = 0;
        return { status: 201, body: {} };
      }
      if (address.pathname === '/repos/o/r/actions/runs/900') {
        reads += 1;
        const status = posted === 0 ? 'completed' : reads === 1 ? 'in_progress' : 'completed';
        return { body: run(900, { status, conclusion: status === 'completed' ? 'success' : null, run_attempt: 1 + posted }) };
      }
      if (address.pathname.endsWith('/records-integrity.yml/runs')) {
        const status = posted === 0 ? 'completed' : 'queued';
        return { body: { workflow_runs: [run(900, { status, conclusion: status === 'completed' ? 'success' : null, run_attempt: 1 + posted })] } };
      }
      return github()(request, count, origin);
    });
    const first = await go({ server });
    const second = await go({ server });
    assert.equal(first.code, 0);
    assert.equal(second.code, 0);
    assert.deepEqual(first.sleeps, []);
    assert.deepEqual(second.sleeps, [10_000, 10_000], 'the second call saw the run queued, then running, and waited for it');
    assert.equal(posted, 2);
    const order = asked(server);
    assert.ok(order.lastIndexOf(RERUN) > order.indexOf('GET /repos/o/r/actions/runs/900'), 'the second request for a re-run comes after the run completed');
    assert.ok(second.stdout.includes('newest run: 900, queued, attempt 2\n'));
  });
});

// ---- what GitHub answers ---------------------------------------------------------------------------------------------------------------

describe('what GitHub answers', () => {
  const kinds = [
    ['the list of the pull requests of the commit', 'listing', LISTING, ''],
    ['the pull request', 'pull', PULL, 'pull request 1: '],
    ['its reviews', 'reviews', REVIEWS, 'pull request 1: '],
    ['the list of the runs', 'runs', RUNS, 'pull request 1: '],
    ['the request for the re-run', 'rerun', RERUN, 'pull request 1: '],
  ];
  for (const [name, kind, line, scope] of kinds) {
    test(`${name}: anything else than success ends the call with exit 2, names the status and the path, and asks for no re-run`, async () => {
      for (const status of [401, 403, 404, 422, 429, 500, 502, 503]) {
        const server = await serve(github({ fail: { [kind]: status } }));
        const got = await go({ server });
        assert.equal(got.code, 2, `${status}`);
        assert.equal(got.stderr, cannot(`${scope}${line} answered ${status}`), `${kind} ${status}`);
        if (kind !== 'rerun') assert.ok(!asked(server).includes(RERUN), `${kind} ${status}`);
      }
    });
  }

  test('a status of success that is not the one that was asked for is a failure too: 200 for the request for the re-run, and 201 for a read', async () => {
    const wrongRerun = await serve(github({ extra: (address, origin, request) => (request.method === 'POST' ? { status: 200, body: {} } : null) }));
    assert.equal((await go({ server: wrongRerun })).stderr, cannot('pull request 1: POST /repos/o/r/actions/runs/900/rerun answered 200'));
    for (const status of [201, 202, 204]) {
      const server = await serve(() => ({ status, body: [] }));
      assert.equal((await go({ server })).stderr, cannot(`GET /repos/o/r/commits/${HEAD}/pulls?per_page=100 answered ${status}`), `${status}`);
    }
  });

  test('a failure on one pull request does not keep the others from their re-run, and the call ends with 2', async () => {
    const server = await serve(github({
      listing: [{ number: 1, state: 'open' }, { number: 2, state: 'open' }],
      pulls: { 2: pull(2) },
      reviews: { 2: [review(2, 1001, 'APPROVED')] },
      runs: [run(902, { pull_requests: [{ number: 2 }] })],
    }));
    const got = await go({ server });
    assert.equal(got.code, 2);
    assert.equal(got.stderr, cannot('pull request 1: GET /repos/o/r/pulls/1 answered 404'));
    assert.deepEqual(asked(server).filter((line) => line.startsWith('POST')), ['POST /repos/o/r/actions/runs/902/rerun']);
  });

  test('two failures are both told', async () => {
    const server = await serve(github({ listing: [{ number: 1, state: 'open' }, { number: 2, state: 'open' }], pulls: {} }));
    const got = await go({ server });
    assert.equal(got.code, 2);
    assert.equal(got.stderr, cannot('pull request 1: GET /repos/o/r/pulls/1 answered 404; pull request 2: GET /repos/o/r/pulls/2 answered 404'));
  });

  test('an answer that is not JSON ends the call', async () => {
    for (const where of ['/commits/', '/pulls/1', '/reviews', '/runs', '/actions/runs/900']) {
      const server = await serve(github({
        states: { 900: ['in_progress'] },
        runs: [run(900, { status: 'in_progress', conclusion: null })],
        extra: (address) => (address.pathname.includes(where) && !(where === '/pulls/1' && address.pathname.endsWith('/reviews')) && !(where === '/runs' && address.pathname.startsWith('/repos/o/r/actions/runs/')) ? { body: '<html>' } : null),
      }));
      const got = await go({ server });
      assert.equal(got.code, 2, where);
      assert.match(got.stderr, /is not what the re-run needs/, where);
    }
  });

  test('a redirect is not followed and the token is not sent on', async () => {
    const elsewhere = await serve(() => ({ body: [] }));
    for (const status of [301, 302, 307, 308]) {
      const server = await serve(() => ({ status, headers: { location: `${elsewhere.url}/x` }, body: {} }));
      const got = await go({ server });
      assert.equal(got.code, 2, `${status}`);
      assert.match(got.stderr, new RegExp(`^Re-run of the check could not be made: GET /repos/o/r/commits/${HEAD}/pulls\\?per_page=100 failed: `));
    }
    assert.equal(elsewhere.requests.length, 0);
  });

  test('a redirect of the request for the re-run is not followed either', async () => {
    const elsewhere = await serve(() => ({ status: 201, body: {} }));
    const server = await serve(github({ extra: (address, origin, request) => (request.method === 'POST' ? { status: 307, headers: { location: `${elsewhere.url}/x` }, body: {} } : null) }));
    const got = await go({ server });
    assert.equal(got.code, 2);
    assert.match(got.stderr, /pull request 1: POST \/repos\/o\/r\/actions\/runs\/900\/rerun failed: /);
    assert.equal(elsewhere.requests.length, 0);
  });

  test('a server that is not there ends the call', async () => {
    const got = await go({ api: 'http://127.0.0.1:1' });
    assert.equal(got.code, 2);
    assert.match(got.stderr, /^Re-run of the check could not be made: GET \/repos\/o\/r\/commits\/[0-9a-f]{40}\/pulls\?per_page=100 failed: .+\n$/);
  });

  test('a server that does not answer ends the call when the time is up', async () => {
    const silent = http.createServer(() => {});
    await new Promise((resolve) => silent.listen(0, '127.0.0.1', resolve));
    servers.push(silent);
    const got = await go({ api: `http://127.0.0.1:${silent.address().port}`, timeout: 100 });
    assert.equal(got.code, 2);
    assert.match(got.stderr, /failed: .*timeout/i);
  });

  test('the cause of a failure is said at most 200 characters long, and without control characters', async () => {
    const got = await go({ api: 'http://127.0.0.1:1', fetch: async () => { throw Object.assign(new Error('x'), { cause: { message: `line\none\u001b[31m${'y'.repeat(400)}` } }); } });
    assert.equal(got.code, 2);
    assert.ok(!/[\u0000-\u0009\u000b-\u001f]/.test(got.stderr.slice(0, -1)), 'no control character but the last line feed');
    assert.equal(got.stderr, cannot(`GET /repos/o/r/commits/${HEAD}/pulls?per_page=100 failed: line\\u{a}one\\u{1b}[31m${'y'.repeat(200 - 'line\\u{a}one\\u{1b}[31m'.length)}`));
  });

  test('the shape of what is read is checked: what does not fit ends the call', async () => {
    const bad = (name, over) => ({ name, over });
    const cases = [
      bad('a listing that is not a list', { listing: {} }),
      bad('a listing entry without a number', { listing: [{ state: 'open' }] }),
      bad('a listing entry with a number as text', { listing: [{ number: '1', state: 'open' }] }),
      bad('a listing entry with a number of zero', { listing: [{ number: 0, state: 'open' }] }),
      bad('a listing entry with a number of ten digits', { listing: [{ number: 1_000_000_000, state: 'open' }] }),
      bad('a listing entry without a state', { listing: [{ number: 1 }] }),
      bad('a listing entry that is null', { listing: [null] }),
      bad('a pull request that is a list', { pulls: { 1: [] } }),
      bad('a pull request of another number', { pulls: { 1: pull(2) } }),
      bad('a pull request without a state', { pulls: { 1: pull(1, { state: undefined }) } }),
      bad('a pull request without a head', { pulls: { 1: pull(1, { head: undefined }) } }),
      bad('a head without a commit', { pulls: { 1: pull(1, { head: {} }) } }),
      bad('a head with a short commit', { pulls: { 1: pull(1, { head: { sha: HEAD.slice(1) } }) } }),
      bad('a head with a commit in capitals', { pulls: { 1: pull(1, { head: { sha: HEAD.toUpperCase() } }) } }),
      bad('reviews that are not a list', { reviews: { 1: {} } }),
      bad('a review that is text', { reviews: { 1: ['APPROVED'] } }),
      bad('a review without a state', { reviews: { 1: [{ ...review(1, 1001, 'APPROVED'), state: undefined }] } }),
      bad('a review without a time', { reviews: { 1: [{ ...review(1, 1001, 'APPROVED'), submitted_at: undefined }] } }),
      bad('a review of an account without a number', { reviews: { 1: [{ ...review(1, 1001, 'APPROVED'), user: { login: 'x' } }] } }),
      bad('runs that are a list', { runsAnswer: [] }),
      bad('runs without the list', { runsAnswer: {} }),
      bad('a run without an identifier', { runs: [{ ...run(900), id: undefined }] }),
      bad('a run with an identifier as text', { runs: [{ ...run(900), id: '900' }] }),
      bad('a run with an identifier of zero', { runs: [{ ...run(900), id: 0 }] }),
      bad('a run with an identifier of 16 digits', { runs: [{ ...run(900), id: 1e15 }] }),
      bad('a run without a status', { runs: [{ ...run(900), status: undefined }] }),
      bad('a run with a conclusion that is a number', { runs: [{ ...run(900), conclusion: 1 }] }),
      bad('a run without an event', { runs: [{ ...run(900), event: undefined }] }),
      bad('a run without a commit', { runs: [{ ...run(900), head_sha: undefined }] }),
      bad('a run without a time', { runs: [{ ...run(900), created_at: undefined }] }),
      bad('a run with a time that is not UTC', { runs: [{ ...run(900), created_at: '2026-12-03T21:00:30+01:00' }] }),
      bad('a run without the list of its pull requests', { runs: [{ ...run(900), pull_requests: undefined }] }),
      bad('a run with a list of pull requests that holds text', { runs: [{ ...run(900), pull_requests: ['1'] }] }),
      bad('a run with a pull request without a number', { runs: [{ ...run(900), pull_requests: [{}] }] }),
      bad('a run with an attempt of zero', { runs: [{ ...run(900), run_attempt: 0 }] }),
      bad('a run with an attempt of ten digits', { runs: [{ ...run(900), run_attempt: 1_000_000_000 }] }),
    ];
    for (const { name, over } of cases) {
      const { runsAnswer, ...config } = over;
      const server = await serve(github({ ...config, ...(runsAnswer === undefined ? {} : { extra: (address) => (address.pathname.endsWith('/records-integrity.yml/runs') ? { body: runsAnswer } : null) }) }));
      const got = await go({ server });
      assert.equal(got.code, 2, name);
      assert.match(got.stderr, /is not what the re-run needs/, name);
      assert.ok(!asked(server).includes(RERUN), name);
    }
  });

  test('the run that is read while waiting must be the run that was asked for', async () => {
    const server = await serve(github({ runs: [run(900, { status: 'queued', conclusion: null })], extra: (address) => (address.pathname === '/repos/o/r/actions/runs/900' ? { body: run(901) } : null) }));
    const got = await go({ server });
    assert.equal(got.code, 2);
    assert.match(got.stderr, /GET \/repos\/o\/r\/actions\/runs\/900 is not what the re-run needs|the answer to \/repos\/o\/r\/actions\/runs\/900 is not what the re-run needs/);
    assert.ok(!asked(server).includes(RERUN));
  });
});

// ---- pages ----------------------------------------------------------------------------------------------------------------------------

describe('the numbers that fit', () => {
  test('a pull request of 9 digits and a run of 15 digits are asked for; one more digit is not a number that the program takes', async () => {
    const one = await serve(github({ runs: [run(1)] }));
    assert.equal((await go({ server: one })).code, 0);
    assert.deepEqual(asked(one).slice(-1), ['POST /repos/o/r/actions/runs/1/rerun']);
    const big = 999_999_999;
    const server = await serve(github({
      listing: [{ number: big, state: 'open' }],
      pulls: { [big]: pull(big) },
      reviews: { [big]: [review(1, 1001, 'APPROVED')] },
      runs: [run(999_999_999_999_999, { pull_requests: [{ number: big }] })],
    }));
    const got = await go({ server });
    assert.equal(got.code, 0);
    assert.deepEqual(asked(server).slice(-1), ['POST /repos/o/r/actions/runs/999999999999999/rerun']);
  });

  test('a time of a run is read in every form that GitHub writes it, and in no other', async () => {
    for (const created of ['2026-01-01T00:00:00Z', '2026-12-31T23:59:59Z', '2026-10-10T10:10:10Z', '2026-11-30T19:00:00Z', '2026-09-20T20:20:20Z', '2026-03-31T09:09:09Z', '2026-02-29T01:01:01Z']) {
      const server = await serve(github({ runs: [run(900, { created_at: created })] }));
      assert.equal((await go({ server })).code, 0, created);
    }
    for (const created of ['2026-00-01T00:00:00Z', '2026-13-01T00:00:00Z', '2026-01-00T00:00:00Z', '2026-01-32T00:00:00Z', '2026-01-01T24:00:00Z', '2026-01-01T00:60:00Z', '2026-01-01T00:00:60Z', '2026-01-01T00:00:00', '2026-01-01T00:00:00.000Z',
      '2026-01-01T00:00:00z', ' 2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z\n', '2026-01-01 00:00:00Z', '26-01-01T00:00:00Z', 'x2026-01-01T00:00:00Z']) {
      const server = await serve(github({ runs: [run(900, { created_at: created })] }));
      const got = await go({ server });
      assert.equal(got.code, 2, created);
      assert.match(got.stderr, /is not what the re-run needs/, created);
    }
  });
});

describe('the pages of a listing', () => {
  /** Answers `count` pages of a listing at `where`: page n holds `item(n)` and links to the next page, the way GitHub writes it. */
  const paged = (where, count, item, wrap = (items) => items) => (address, origin) => {
    if (address.pathname !== where) return null;
    const page = Number(address.searchParams.get('page') ?? 1);
    return { body: wrap(item(page)), headers: page < count ? { link: `<${origin}${where}?per_page=100&page=${page + 1}>; rel="next", <${origin}${where}?per_page=100&page=${count}>; rel="last"` } : {} };
  };
  const reviewPages = (count) => paged('/repos/o/r/pulls/1/reviews', count, (page) => (page === count ? [review(page, 1001, 'APPROVED')] : [review(page, 2002, 'COMMENTED')]));
  const listingPages = (count) => paged(`/repos/o/r/commits/${HEAD}/pulls`, count, (page) => (page === count ? [{ number: 1, state: 'open' }] : [{ number: 100 + page, state: 'closed' }]));
  const runPages = (count) => paged('/repos/o/r/actions/workflows/records-integrity.yml/runs', count, (page) => (page === count ? [run(900)] : [run(100 + page, { head_sha: MOVED })]), (workflowRuns) => ({ workflow_runs: workflowRuns }));

  test('an approval on the last page of the reviews is found, and so is a pull request on the last page of the listing and a run on the last page of the runs', async () => {
    for (const extra of [reviewPages(3), listingPages(3), runPages(3)]) {
      const server = await serve(github({ extra }));
      const got = await go({ server });
      assert.equal(got.code, 0);
      assert.deepEqual(asked(server).slice(-1), [RERUN]);
    }
  });

  test('20 pages are read and 21 are too many, for each listing', async () => {
    for (const [noun, make] of [['reviews', reviewPages], ['pull requests', listingPages], ['runs', runPages]]) {
      const fine = await serve(github({ extra: make(20) }));
      assert.equal((await go({ server: fine })).code, 0, noun);
      const tooMany = await serve(github({ extra: make(21) }));
      const got = await go({ server: tooMany });
      assert.equal(got.code, 2, noun);
      assert.equal(got.stderr, cannot(`${noun === 'pull requests' ? '' : 'pull request 1: '}more than 20 pages of ${noun}`), noun);
      assert.ok(!asked(tooMany).includes(RERUN), noun);
    }
  });

  test('a link to another server is not followed, and the token is not sent there', async () => {
    const elsewhere = await serve(() => ({ body: [review(1, 1001, 'APPROVED')] }));
    const server = await serve(github({ extra: (address) => (address.pathname === '/repos/o/r/pulls/1/reviews' ? { body: [], headers: { link: `<${elsewhere.url}/repos/o/r/pulls/1/reviews?page=2>; rel="next"` } } : null) }));
    const got = await go({ server });
    assert.equal(got.code, 2);
    assert.equal(got.stderr, cannot('pull request 1: the link to the next page is not the API'));
    assert.equal(elsewhere.requests.length, 0);
  });

  test('a link to a page that was read, to the page itself, to an address that is not one and to one with credentials ends the call', async () => {
    for (const link of ['<REPEAT>; rel="next"', '<http://[::1>; rel="next"', '<http://user:pass@127.0.0.1/x>; rel="next"']) {
      const server = await serve(github({ extra: (address, origin) => (address.pathname === '/repos/o/r/pulls/1/reviews' ? { body: [], headers: { link: link.replace('REPEAT', `${origin}/repos/o/r/pulls/1/reviews?per_page=100`) } } : null) }));
      const got = await go({ server });
      assert.equal(got.code, 2, link);
      assert.equal(got.stderr, cannot('pull request 1: the link to the next page is not the API'), link);
    }
  });

  test('an empty address is the page itself, which was read: the call ends', async () => {
    const server = await serve(github({ extra: (address) => (address.pathname === '/repos/o/r/pulls/1/reviews' ? { body: [], headers: { link: '<>; rel="next"' } } : null) }));
    const got = await go({ server });
    assert.equal(got.code, 2);
    assert.equal(got.stderr, cannot('pull request 1: the link to the next page is not the API'));
  });

  test('a relation that only looks like next is not a next page, and a list of relations that holds next is read', async () => {
    const answer = (link) => async () => serve(github({ extra: (address, origin) => (address.pathname === '/repos/o/r/pulls/1/reviews' && address.searchParams.get('page') === null ? { body: [review(1, 2002, 'COMMENTED')], headers: { link: link(origin) } } : address.pathname === '/repos/o/r/pulls/1/reviews' ? { body: [review(2, 1001, 'APPROVED')] } : null) }));
    for (const [link, found] of [
      [(origin) => `<${origin}/repos/o/r/pulls/1/reviews?page=2>; rel="nextpage"`, false],
      [(origin) => `<${origin}/repos/o/r/pulls/1/reviews?page=2>; rel="prev"`, false],
      [(origin) => `<${origin}/repos/o/r/pulls/1/reviews?page=2>; rel="prev next"`, true],
      [(origin) => `<${origin}/repos/o/r/pulls/1/reviews?page=2>;rel="next"`, true],
      [(origin) => `<${origin}/repos/o/r/pulls/1/reviews?page=2>; rel="first", <${origin}/repos/o/r/pulls/1/reviews?page=2>; rel="next"`, true],
    ]) {
      const server = await answer(link)();
      const got = await go({ server });
      assert.equal(got.code, 0);
      assert.equal(asked(server).includes(RERUN), found, link('o'));
    }
  });
});

// ---- the settings of the default branch ----------------------------------------------------------------------------------------------

describe('the owners of the default branch', () => {
  test('a checkout without a settings file has no owners: nothing to re-run, said so, and exit 0', async () => {
    const server = await serve(github());
    const got = await go({ server, cwd: checkout(null) });
    assert.equal(got.code, 0);
    assert.ok(got.stdout.includes(`${STAMP} .github/record-keeper/settings.yml is not in this checkout: no owners\n`));
    assert.ok(got.stdout.endsWith(say('pull request 1: no review by an owner: nothing to re-run')));
    assert.ok(!asked(server).includes(RERUN));
  });

  test('a settings file with no owners says none, and nothing is re-run', async () => {
    const server = await serve(github());
    const got = await go({ server, cwd: checkout('approvals: 1\n') });
    assert.equal(got.code, 0);
    assert.ok(got.stdout.includes(`${STAMP} owners of the default branch: none\n`));
    assert.ok(!asked(server).includes(RERUN));
  });

  test('the file is read as the kit reads it: spaces around the items, a comment and lines that end with CRLF', async () => {
    for (const text of ['owners: [ alice/1001 ,  bob/1002 ]\n# a comment\napprovals: 1\n', 'owners: [alice/1001, bob/1002]\r\napprovals: 1\r\n']) {
      const server = await serve(github({ reviews: { 1: [review(1, 1002, 'APPROVED')] } }));
      const got = await go({ server, cwd: checkout(text) });
      assert.equal(got.code, 0);
      assert.ok(got.stdout.includes('owners of the default branch: alice (1001), bob (1002)\n'));
      assert.deepEqual(asked(server).slice(-1), [RERUN]);
    }
  });

  test('a file that has a problem (a key that is not a setting, a bad owner, a duplicate, text that is not UTF-8) ends the call before any request', async () => {
    for (const text of ['owners: [alice/1001]\nsurprise: 1\n', 'owners: [alice]\n', 'owners: [alice/1001]\nowners: [bob/1002]\n', 'owners: [alice/1001]\napprovals: zero\n', Buffer.from([0xff, 0xfe, 0x00]), 'owners: [alice/1001]\n\tapprovals: 1\n', 'owners:\n  - alice/1001\n']) {
      const server = await serve(github());
      const cwd = checkout(text);
      const got = await go({ server, cwd });
      assert.equal(got.code, 2, String(text));
      assert.match(got.stderr, /^Re-run of the check could not be made: \.github\/record-keeper\/settings\.yml has (a problem|\d+ problems) \(the first is S-0\d( at line \d+)?\): the owners are not read from a file that is not right\n$/, String(text));
      assert.equal(server.requests.length, 0, 'nothing is asked of GitHub with owners that are not known');
    }
  });

  test('the problems of the file are counted in the words: a problem, or the number of problems', async () => {
    for (const [text, said] of [['owners: [alice]\n', 'has a problem (the first is S-07 at line 1)'], ['owners: [alice]\nowners: [bob]\n', 'has 2 problems (the first is S-04 at line 1)'], ['owners: [alice/1001]\nsurprise: 1\nsurprise2: 1\nsurprise3: 1\n', 'has 3 problems (the first is S-05 at line 2)']]) {
      const got = await go({ server: await serve(github()), cwd: checkout(text) });
      assert.equal(got.stderr, cannot(`.github/record-keeper/settings.yml ${said}: the owners are not read from a file that is not right`));
    }
  });

  test('a problem that has no line says so', async () => {
    const got = await go({ server: await serve(github()), cwd: checkout(Buffer.from([0xff, 0xfe])) });
    assert.equal(got.stderr, cannot('.github/record-keeper/settings.yml has a problem (the first is S-02): the owners are not read from a file that is not right'));
  });

  test('a settings file that is a link, a folder or in front of which a file stands is not read', async () => {
    const link = checkout(null);
    fs.writeFileSync(path.join(link, 'real.yml'), OWNERS);
    fs.symlinkSync('../../real.yml', path.join(link, SETTINGS));
    const folder = checkout(null);
    fs.mkdirSync(path.join(folder, SETTINGS));
    const blocked = path.join(scratch, `work-${(made += 1)}`);
    fs.mkdirSync(path.join(blocked, '.github'), { recursive: true });
    fs.writeFileSync(path.join(blocked, '.github/record-keeper'), 'a file\n');
    for (const [cwd, reason] of [[link, 'is not a regular file'], [folder, 'is not a regular file'], [blocked, 'cannot be read (ENOTDIR)']]) {
      const server = await serve(github());
      const got = await go({ server, cwd });
      assert.equal(got.code, 2, reason);
      assert.equal(got.stderr, cannot(`.github/record-keeper/settings.yml ${reason}`));
      assert.equal(server.requests.length, 0);
    }
  });

  test('a settings file that cannot be read is said, with the code of the error', async () => {
    if (process.getuid?.() === 0) return;
    const cwd = checkout();
    fs.chmodSync(path.join(cwd, SETTINGS), 0o000);
    const server = await serve(github());
    const got = await go({ server, cwd });
    assert.equal(got.stderr, cannot('.github/record-keeper/settings.yml cannot be read (EACCES)'));
    assert.equal(server.requests.length, 0);
  });

  test('a login with a control character cannot be printed as one', async () => {
    // The settings reader refuses it; the line that prints owners goes through the same safe printing as everything that came from a file.
    const server = await serve(github());
    const got = await go({ server, cwd: checkout('owners: ["al\\nice/1001"]\n') });
    assert.equal(got.code, 2);
    assert.equal(server.requests.length, 0);
  });
});

// ---- what the program is given -------------------------------------------------------------------------------------------------------

describe('what the program is given', () => {
  test('no token, or one with white space, ends the call before any request', async () => {
    const server = await serve(github());
    for (const token of [undefined, '', 'a b', ' x-token', 'x-token\n', 5]) {
      const got = await rerun({ repo: 'o/r', headSha: HEAD, token, api: server.url, cwd: checkout(), now: () => NOW });
      assert.deepEqual(got, { code: 2, stdout: '', stderr: cannot('no token') }, String(token));
    }
    assert.equal(server.requests.length, 0);
  });

  test('a repository that is not owner/name ends the call before any request', async () => {
    const server = await serve(github());
    for (const repo of [undefined, '', 'o', 'o/', '/r', 'o/r/x', 'o/../r', '../r', './r', 'o/.', 'o/ r', 'o/r?x=1', 'o\\r', 'o/r\n', 'ö/r', `o/${'r'.repeat(101)}`, 5]) {
      const got = await rerun({ repo, headSha: HEAD, token: TOKEN, api: server.url, cwd: checkout(), now: () => NOW });
      assert.deepEqual(got, { code: 2, stdout: '', stderr: cannot('repository: must be owner/name') }, String(repo));
    }
    assert.equal(server.requests.length, 0);
  });

  test('a commit that is not 40 hexadecimal digits in lower case ends the call before any request, and is not put into an address', async () => {
    const server = await serve(github());
    for (const headSha of [undefined, '', HEAD.slice(1), `${HEAD}0`, HEAD.toUpperCase(), `${HEAD.slice(1)}g`, `${HEAD.slice(0, 39)} `, `${HEAD}\n`, '../../x', `${HEAD.slice(0, 20)}/../x`, `${HEAD.slice(0, 30)}?a=b`.padEnd(40, '0'), 'main', `${HEAD}${HEAD.slice(0, 24)}`, 5]) {
      const got = await rerun({ repo: 'o/r', headSha, token: TOKEN, api: server.url, cwd: checkout(), now: () => NOW });
      assert.deepEqual(got, { code: 2, stdout: '', stderr: cannot('head sha: must be 40 hexadecimal digits, in lower case') }, String(headSha));
    }
    assert.equal(server.requests.length, 0);
  });

  test('names with dots, hyphens and underscores, capitals and digits are repositories', async () => {
    for (const repo of ['a.b/c_d', 'A-1/Z.9', `${'o'.repeat(100)}/${'r'.repeat(100)}`, '_/_', '-/-']) {
      const server = await serve(() => ({ body: [] }));
      const got = await go({ server, repo });
      assert.equal(got.code, 0, repo);
      assert.equal(server.requests[0].url, `/repos/${repo}/commits/${HEAD}/pulls?per_page=100`);
    }
  });

  test('the API address must be https, or http for the machine itself; no credentials, query or fragment', async () => {
    const wrong = ['ftp://127.0.0.1', 'http://example.com', 'http://127.0.0.1.example.com', 'https://user@api.github.com', 'https://user:pass@api.github.com', 'https://:pass@api.github.com', 'https://api.github.com/?x=1', 'https://api.github.com/#x', 'file:///etc'];
    for (const api of wrong) {
      const got = await rerun({ repo: 'o/r', headSha: HEAD, token: TOKEN, api, cwd: checkout(), now: () => NOW, fetch: () => { throw new Error('a request was made'); } });
      assert.deepEqual(got, { code: 2, stdout: '', stderr: cannot('API address: must be an https address without credentials, query or fragment') }, api);
    }
    const nothing = await rerun({ repo: 'o/r', headSha: HEAD, token: TOKEN, api: 'not an address', cwd: checkout(), now: () => NOW, fetch: () => { throw new Error('a request was made'); } });
    assert.deepEqual(nothing, { code: 2, stdout: '', stderr: cannot('API address: not an address') });
  });

  test('an address with a path and a closing slash is used as written, without the slash; http://localhost is accepted too', async () => {
    const server = await serve(() => ({ body: [] }));
    await go({ server, api: `${server.url}/api/v3///` });
    assert.equal(server.requests[0].url, `/api/v3/repos/o/r/commits/${HEAD}/pulls?per_page=100`);
    await go({ server, api: server.url.replace('127.0.0.1', 'localhost') });
    assert.equal(server.requests.length, 2);
  });

  test('without an address it is GitHub.com, over https', async () => {
    let seen;
    const got = await rerun({ repo: 'o/r', headSha: HEAD, token: TOKEN, cwd: checkout(), now: () => NOW, fetch: async (url) => { seen = url; return { status: 200, headers: new Headers(), json: async () => [] }; } });
    assert.equal(got.code, 0);
    assert.equal(seen, `https://api.github.com/repos/o/r/commits/${HEAD}/pulls?per_page=100`);
  });

  test('the clock of the process is the default for now: every line begins with a time of today', async () => {
    const server = await serve(() => ({ body: [] }));
    const before = Date.now();
    const got = await rerun({ repo: 'o/r', headSha: HEAD, token: TOKEN, api: server.url, cwd: checkout() });
    for (const line of got.stdout.split('\n').filter(Boolean)) {
      const stamp = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ) /.exec(line);
      assert.ok(stamp, line);
      assert.ok(Date.parse(stamp[1]) >= before - 1000 && Date.parse(stamp[1]) <= Date.now() + 1000, line);
    }
  });

  test('the real wait is a timer: a run that is queued is waited for without a clock of the test', async () => {
    const server = await serve(github({ runs: [run(900, { status: 'queued', conclusion: null })], states: { 900: ['queued', 'completed'] } }));
    const started = Date.now();
    const got = await rerun({ repo: 'o/r', headSha: HEAD, token: TOKEN, api: server.url, cwd: checkout(), now: () => NOW, sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms / 1000); }) });
    assert.equal(got.code, 0);
    assert.ok(Date.now() - started < 5000);
  });
});

// ---- a read that GitHub answers with 5xx, or whose connection is reset, is asked again; a write never is ---------------------------------------

describe('a read that GitHub answers with 5xx, or whose connection is reset, is asked again, and a write never is (docs/rerun.md)', () => {
  const LISTING_PATH = `/repos/o/r/commits/${HEAD}/pulls?per_page=100`;
  const PULL_PATH = '/repos/o/r/pulls/1';
  const REVIEWS_PATH = '/repos/o/r/pulls/1/reviews?per_page=100';
  const REVIEWS_2 = '/repos/o/r/pulls/1/reviews?per_page=100&page=2';
  const RUNS_PATH = `/repos/o/r/actions/workflows/records-integrity.yml/runs?event=pull_request_target&head_sha=${HEAD}&per_page=100`;
  const RUN_PATH = '/repos/o/r/actions/runs/900';
  const RERUN_PATH = '/repos/o/r/actions/runs/900/rerun';
  const everything = [LISTING, PULL, REVIEWS, RUNS, RERUN];
  const done = async () => (await go({ server: await serve(github()) })).stdout;

  test('a 503 and then a 200: the call goes on, after one wait of a second, and the 503 never reached the server', async () => {
    const server = await serve(github());
    const t = trying(on('GET', LISTING_PATH, 503, 'ok'));
    const got = await go({ server, fetch: t.fetch });
    assert.equal(got.code, 0, got.stderr);
    assert.deepEqual(got.sleeps, [1000]);
    assert.deepEqual(asked(server), everything);
    assert.equal(t.times('GET', LISTING_PATH), 2);
    assert.equal(got.stdout, await done(), 'a wait that was made to ask again is not a line of the output');
  });

  test('a 502, a 503 and then a 200: two waits, a second and two seconds, and the call goes on', async () => {
    const server = await serve(github());
    const t = trying(on('GET', LISTING_PATH, 502, 503, 'ok'));
    const got = await go({ server, fetch: t.fetch });
    assert.equal(got.code, 0, got.stderr);
    assert.deepEqual(got.sleeps, [1000, 2000]);
    assert.equal(t.times('GET', LISTING_PATH), 3);
  });

  test('a 503 three times: the call ends with the status, after two waits and three requests, and asks for nothing else', async () => {
    const server = await serve(github());
    const t = trying(on('GET', LISTING_PATH, 503, 503, 503, 'ok'));
    const got = await go({ server, fetch: t.fetch });
    assert.equal(got.code, 2);
    assert.equal(got.stderr, cannot(`GET ${LISTING_PATH} answered 503`));
    assert.deepEqual(got.sleeps, [1000, 2000]);
    assert.equal(t.calls.length, 3, 'three requests in all, and no fourth, and none for anything else');
    assert.equal(server.requests.length, 0);
  });

  test('the status that is named is the one of the last answer', async () => {
    const server = await serve(github());
    const t = trying(on('GET', LISTING_PATH, 500, 502, 504, 'ok'));
    const got = await go({ server, fetch: t.fetch });
    assert.equal(got.stderr, cannot(`GET ${LISTING_PATH} answered 504`));
    assert.deepEqual(got.sleeps, [1000, 2000]);
  });

  test('the whole range from 500 to 599 is asked again, one answer of each kind', async () => {
    for (const status of [500, 501, 502, 503, 504, 507, 511, 599]) {
      const server = await serve(github());
      const t = trying(on('GET', LISTING_PATH, status, 'ok'));
      const got = await go({ server, fetch: t.fetch });
      assert.equal(got.code, 0, `${status}: ${got.stderr}`);
      assert.deepEqual(got.sleeps, [1000], String(status));
      assert.equal(t.times('GET', LISTING_PATH), 2, String(status));
    }
  });

  test('a status below 500 or above 599 is asked once, with no wait', async () => {
    for (const status of [400, 401, 403, 404, 405, 409, 410, 422, 429, 499]) {
      const server = await serve(github());
      const t = trying(on('GET', LISTING_PATH, status, 'ok'));
      const got = await go({ server, fetch: t.fetch });
      assert.equal(got.stderr, cannot(`GET ${LISTING_PATH} answered ${status}`), String(status));
      assert.deepEqual(got.sleeps, [], String(status));
      assert.equal(t.calls.length, 1, String(status));
    }
    const server = await serve(github());
    const beyond = trying(on('GET', LISTING_PATH, odd(600), 'ok'));
    const got = await go({ server, fetch: beyond.fetch });
    assert.equal(got.stderr, cannot(`GET ${LISTING_PATH} answered 600`));
    assert.deepEqual(got.sleeps, []);
    assert.equal(beyond.calls.length, 1);
  });

  describe('every read is asked again', () => {
    const reads = [
      ['the list of the pull requests of the commit', LISTING_PATH, ''],
      ['the pull request', PULL_PATH, 'pull request 1: '],
      ['its reviews', REVIEWS_PATH, 'pull request 1: '],
      ['the list of the runs', RUNS_PATH, 'pull request 1: '],
    ];
    for (const [name, target, scope] of reads) {
      test(`${name}: a 503 and then a 200 goes on, and a 503 three times ends the call with that status`, async () => {
        const server = await serve(github());
        const once = trying(on('GET', target, 503, 'ok'));
        const got = await go({ server, fetch: once.fetch });
        assert.equal(got.code, 0, got.stderr);
        assert.deepEqual(got.sleeps, [1000]);
        assert.deepEqual(asked(server), everything);
        const failing = await serve(github());
        const never = trying(on('GET', target, 503, 503, 503, 'ok'));
        const ended = await go({ server: failing, fetch: never.fetch });
        assert.equal(ended.code, 2);
        assert.equal(ended.stderr, cannot(`${scope}GET ${target} answered 503`));
        assert.deepEqual(ended.sleeps, [1000, 2000]);
        assert.equal(never.times('GET', target), 3);
        assert.ok(!asked(failing).includes(RERUN), 'no re-run is asked for');
      });
    }

    for (const [name, target, scope] of reads) {
      test(`${name}: an ETIMEDOUT and then a 200 goes on, and an ETIMEDOUT three times ends the call with the reason of the system`, async () => {
        const server = await serve(github());
        const once = trying(on('GET', target, 'etimedout', 'ok'));
        const got = await go({ server, fetch: once.fetch });
        assert.equal(got.code, 0, got.stderr);
        assert.deepEqual(got.sleeps, [1000]);
        assert.deepEqual(asked(server), everything);
        const failing = await serve(github());
        const never = trying(on('GET', target, 'etimedout', 'etimedout', 'etimedout', 'ok'));
        const ended = await go({ server: failing, fetch: never.fetch });
        assert.equal(ended.code, 2);
        assert.equal(ended.stderr, cannot(`${scope}GET ${target} failed: write ETIMEDOUT`));
        assert.deepEqual(ended.sleeps, [1000, 2000]);
        assert.equal(never.times('GET', target), 3);
        assert.ok(!asked(failing).includes(RERUN), 'no re-run is asked for');
      });
    }

    test('the run that is waited for: its read is asked again, and the wait for the retry is the same clock as the wait for the run', async () => {
      const server = await serve(github({ runs: [run(900, { status: 'in_progress', conclusion: null })], states: { 900: ['completed'] } }));
      const t = trying(on('GET', RUN_PATH, 503, 'ok'));
      const got = await go({ server, fetch: t.fetch });
      assert.equal(got.code, 0, got.stderr);
      assert.deepEqual(got.sleeps, [10000, 1000], 'ten seconds for the run, one second before the read is asked again');
      assert.equal(t.times('GET', RUN_PATH), 2);
      assert.deepEqual(asked(server).slice(-2), [`GET ${RUN_PATH}`, RERUN]);
      const failing = await serve(github({ runs: [run(900, { status: 'in_progress', conclusion: null })], states: { 900: ['completed'] } }));
      const never = trying(on('GET', RUN_PATH, 503, 503, 503, 'ok'));
      const ended = await go({ server: failing, fetch: never.fetch });
      assert.equal(ended.stderr, cannot(`pull request 1: GET ${RUN_PATH} answered 503`));
      assert.deepEqual(ended.sleeps, [10000, 1000, 2000]);
    });
  });

  describe('a reset and an answer 5xx share one limit of three attempts', () => {
    const reading = [
      ['a reset and then a 200', ['reset', 'ok'], 2, [1000], null],
      ['a reset, a 503 and then a 200', ['reset', 503, 'ok'], 3, [1000, 2000], null],
      ['a 503, a reset and then a 200', [503, 'reset', 'ok'], 3, [1000, 2000], null],
      ['two resets and then a 200', ['reset', 'reset', 'ok'], 3, [1000, 2000], null],
      ['three resets', ['reset', 'reset', 'reset', 'ok'], 3, [1000, 2000], `GET ${LISTING_PATH} failed: read ECONNRESET`],
      ['a reset and two 503: the limit is shared, so there is no fourth attempt', ['reset', 503, 503, 'ok'], 3, [1000, 2000], `GET ${LISTING_PATH} answered 503`],
      ['two 503 and a reset: the last attempt is the one that is named', [503, 503, 'reset', 'ok'], 3, [1000, 2000], `GET ${LISTING_PATH} failed: read ECONNRESET`],
      ['two resets and a 503', ['reset', 'reset', 503, 'ok'], 3, [1000, 2000], `GET ${LISTING_PATH} answered 503`],
      ['a 503, a reset and a 503', [503, 'reset', 503, 'ok'], 3, [1000, 2000], `GET ${LISTING_PATH} answered 503`],
      ['an ETIMEDOUT and then a 200', ['etimedout', 'ok'], 2, [1000], null],
      ['two ETIMEDOUT and then a 200', ['etimedout', 'etimedout', 'ok'], 3, [1000, 2000], null],
      ['three ETIMEDOUT: the call ends at the third attempt, with the reason of the system', ['etimedout', 'etimedout', 'etimedout', 'ok'], 3, [1000, 2000], `GET ${LISTING_PATH} failed: write ETIMEDOUT`],
      ['an ETIMEDOUT, a reset and then a 200', ['etimedout', 'reset', 'ok'], 3, [1000, 2000], null],
      ['a 503, an ETIMEDOUT and then a 200', [503, 'etimedout', 'ok'], 3, [1000, 2000], null],
      ['an ETIMEDOUT and two 503: the limit is shared, so there is no fourth attempt', ['etimedout', 503, 503, 'ok'], 3, [1000, 2000], `GET ${LISTING_PATH} answered 503`],
    ];
    for (const [name, answers, calls, waits, message] of reading) {
      test(name, async () => {
        const server = await serve(github());
        const t = trying(on('GET', LISTING_PATH, ...answers));
        const got = await go({ server, fetch: t.fetch });
        if (message === null) assert.equal(got.code, 0, got.stderr);
        else assert.equal(got.stderr, cannot(message));
        assert.equal(t.times('GET', LISTING_PATH), calls);
        assert.deepEqual(got.sleeps, waits);
      });
    }
  });

  test('a connection that is reset or dropped is asked again whatever the code that says so; a refused connection, a name that is not found, the connect timeout of the client (UND_ERR_CONNECT_TIMEOUT) and an abort are not', async () => {
    const error = (code) => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(code), { code }) });
    for (const code of ['ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET', 'ETIMEDOUT']) {
      const server = await serve(github());
      const t = trying(on('GET', LISTING_PATH, error(code), 'ok'));
      const got = await go({ server, fetch: t.fetch });
      assert.equal(got.code, 0, `${code}: ${got.stderr}`);
      assert.deepEqual(got.sleeps, [1000], code);
    }
    for (const code of ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT', 'ABORT_ERR']) {
      const server = await serve(github());
      const t = trying(on('GET', LISTING_PATH, error(code), 'ok'));
      const got = await go({ server, fetch: t.fetch });
      assert.equal(got.stderr, cannot(`GET ${LISTING_PATH} failed: ${code}`), code);
      assert.deepEqual(got.sleeps, [], code);
      assert.equal(t.calls.length, 1, code);
    }
  });

  test('a 503 on the second page of a listing: the second page is asked again and the first is not', async () => {
    const pages = (address, origin) => {
      if (address.pathname !== '/repos/o/r/pulls/1/reviews') return null;
      const page = Number(address.searchParams.get('page') ?? 1);
      return page === 1
        ? { body: [review(1, 2002, 'COMMENTED')], headers: { link: `<${origin}/repos/o/r/pulls/1/reviews?per_page=100&page=2>; rel="next"` } }
        : { body: [review(2, 1001, 'APPROVED')] };
    };
    const server = await serve(github({ extra: pages }));
    const t = trying(on('GET', REVIEWS_2, 503, 'ok'));
    const got = await go({ server, fetch: t.fetch });
    assert.equal(got.code, 0, got.stderr);
    assert.deepEqual(asked(server).slice(-1), [RERUN], 'the approval on the second page was read');
    assert.deepEqual(got.sleeps, [1000]);
    assert.equal(t.times('GET', REVIEWS_2), 2);
    assert.equal(t.times('GET', REVIEWS_PATH), 1, 'the first page was asked once');
    assert.equal(server.requests.filter(({ url }) => url === REVIEWS_2).length, 1, 'the 503 never reached the server');
  });

  test('the answer of a 5xx is not read as JSON: a page of HTML is not "what the re-run needs", and its body is let go', async () => {
    const seen = { cancelled: 0, read: 0 };
    const spy = (status) => ({ status, headers: new Headers({ 'content-type': 'text/html' }), body: { cancel: async () => { seen.cancelled += 1; } }, json: async () => { seen.read += 1; throw new SyntaxError('Unexpected token <'); } });
    const once = trying(on('GET', LISTING_PATH, spy(503), 'ok'));
    const got = await go({ server: await serve(github()), fetch: once.fetch });
    assert.equal(got.code, 0, got.stderr);
    assert.deepEqual(seen, { cancelled: 1, read: 0 });
    seen.cancelled = 0;
    const always = trying(on('GET', LISTING_PATH, spy(503), spy(503), spy(503), 'ok'));
    const ended = await go({ server: await serve(github()), fetch: always.fetch });
    assert.equal(ended.stderr, cannot(`GET ${LISTING_PATH} answered 503`));
    assert.equal(seen.read, 0, 'not read, not even the last one');
    assert.equal(seen.cancelled, 2, 'the two that are asked again are let go');
    const html = trying(on('GET', LISTING_PATH, 503, 503, 503, 'ok'));
    assert.equal((await go({ server: await serve(github()), fetch: html.fetch })).stderr, cannot(`GET ${LISTING_PATH} answered 503`));
  });

  test('an answer that has no body to let go is asked again all the same', async () => {
    const bare = { status: 503, headers: new Headers(), json: async () => { throw new Error('this answer must not be read'); } };
    const t = trying(on('GET', LISTING_PATH, bare, 'ok'));
    const got = await go({ server: await serve(github()), fetch: t.fetch });
    assert.equal(got.code, 0, got.stderr);
    assert.deepEqual(got.sleeps, [1000]);
  });

  test('every attempt is the same request: the same address, the token only for the API, no redirect followed', async () => {
    const server = await serve(github());
    const t = trying(on('GET', LISTING_PATH, 502, 503, 'ok'));
    await go({ server, fetch: t.fetch });
    const attempts = t.calls.filter(({ target }) => target === LISTING_PATH);
    assert.equal(attempts.length, 3);
    for (const { url, init } of attempts) {
      assert.equal(url, `${server.url}${LISTING_PATH}`);
      assert.equal(init.method, 'GET');
      assert.equal(init.redirect, 'error');
      assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`);
      assert.equal(init.headers.Accept, 'application/vnd.github+json');
      assert.equal(init.body, undefined);
    }
    assert.deepEqual(attempts.map(({ init }) => init.headers), [attempts[0].init.headers, attempts[0].init.headers, attempts[0].init.headers]);
    for (const { url } of t.calls) assert.ok(url.startsWith(`${server.url}/`), url);
  });

  test('the request for the re-run is made once, also when GitHub answers it with 503: it may have been received', async () => {
    for (const status of [500, 502, 503, 504, 599]) {
      const server = await serve(github());
      const t = trying(on('POST', RERUN_PATH, status, status, status, status));
      const got = await go({ server, fetch: t.fetch });
      assert.equal(got.code, 2, String(status));
      assert.equal(got.stderr, cannot(`pull request 1: POST ${RERUN_PATH} answered ${status}`), String(status));
      assert.equal(t.times('POST', RERUN_PATH), 1, String(status));
      assert.deepEqual(got.sleeps, [], 'no wait: nothing is asked again');
      assert.equal(server.requests.filter(({ method }) => method === 'POST').length, 0, 'the answer was made up by the test, so the server saw no request');
    }
  });

  test('the request for the re-run is not made again when its connection was reset either: a second one could start a second run', async () => {
    const server = await serve(github());
    const t = trying(on('POST', RERUN_PATH, 'reset', 'reset', 'reset', 'ok'));
    const got = await go({ server, fetch: t.fetch });
    assert.equal(got.stderr, cannot(`pull request 1: POST ${RERUN_PATH} failed: read ECONNRESET`));
    assert.equal(t.times('POST', RERUN_PATH), 1);
    assert.deepEqual(got.sleeps, []);
  });

  test('the request for the re-run is not made again when it ends with ETIMEDOUT either: it may have been received, and a second one could start a second run', async () => {
    const server = await serve(github());
    const t = trying(on('POST', RERUN_PATH, 'etimedout', 'etimedout', 'etimedout', 'ok'));
    const got = await go({ server, fetch: t.fetch });
    assert.equal(got.stderr, cannot(`pull request 1: POST ${RERUN_PATH} failed: write ETIMEDOUT`));
    assert.equal(t.times('POST', RERUN_PATH), 1);
    assert.deepEqual(got.sleeps, []);
    assert.equal(server.requests.filter(({ method }) => method === 'POST').length, 0, 'the request was refused by the test, so the server saw no request');
  });

  test('the reads before the request for the re-run are asked again, and the re-run is requested once', async () => {
    const server = await serve(github());
    const t = trying((method, target, nth) => (method === 'GET' && nth === 1 && [PULL_PATH, REVIEWS_PATH, RUNS_PATH].includes(target) ? 503 : undefined));
    const got = await go({ server, fetch: t.fetch });
    assert.equal(got.code, 0, got.stderr);
    assert.deepEqual(got.sleeps, [1000, 1000, 1000]);
    assert.equal(asked(server).filter((line) => line === RERUN).length, 1);
    assert.equal(t.times('POST', RERUN_PATH), 1);
  });

  test('a call that is given no function to wait with waits for real: a second', async () => {
    const server = await serve(github());
    const t = trying(on('GET', LISTING_PATH, 503, 'ok'));
    const started = Date.now();
    const got = await rerun({ repo: 'o/r', headSha: HEAD, token: TOKEN, api: server.url, cwd: checkout(), now: () => NOW, fetch: t.fetch });
    const took = Date.now() - started;
    assert.equal(got.code, 0, got.stderr);
    assert.ok(took >= 900, `${took} ms`);
  });
});

// ---- a read that GitHub asks to wait for is asked again after the wait: the rule of the updater; a write never is --------------------------------

describe('a read that GitHub asks to wait for is asked again after the wait, and a write never is (docs/rerun.md)', () => {
  const LISTING_PATH = `/repos/o/r/commits/${HEAD}/pulls?per_page=100`;
  const REVIEWS_2 = '/repos/o/r/pulls/1/reviews?per_page=100&page=2';
  const RERUN_PATH = '/repos/o/r/actions/runs/900/rerun';
  const RUN_PATH = '/repos/o/r/actions/runs/900';
  const RUNS_PATH = `/repos/o/r/actions/workflows/records-integrity.yml/runs?event=pull_request_target&head_sha=${HEAD}&per_page=100`;
  /** What GitHub answers when it asks to wait (the secondary limit): a status, with the headers that the test gives. */
  const limit = (status, headers = {}) => new Response('{"message":"You have exceeded a secondary rate limit."}', { status, headers: { 'content-type': 'application/json', ...headers } });
  const through = async (answers, extra = {}) => {
    const server = await serve(github(extra));
    const t = trying(on('GET', LISTING_PATH, ...answers));
    return { server, t, got: await go({ server, fetch: t.fetch }) };
  };

  test('a 403 that asks for 2 seconds, and a 429 that does: the call waits 2000 milliseconds and goes on', async () => {
    for (const status of [403, 429]) {
      const { server, t, got } = await through([limit(status, { 'retry-after': '2' }), 'ok']);
      assert.equal(got.code, 0, got.stderr);
      assert.deepEqual(got.sleeps, [2000], String(status));
      assert.deepEqual(asked(server), [LISTING, PULL, REVIEWS, RUNS, RERUN], 'the 403 never reached the server');
      assert.equal(t.times('GET', LISTING_PATH), 2);
    }
  });

  test('the wait is what GitHub asks for, any number above 0 and up to 60: 1.5 seconds, half a second, and 60', async () => {
    for (const [value, wait] of [['1.5', 1500], ['0.5', 500], ['1', 1000], ['7', 7000], ['60', 60000], ['60.0', 60000], ['1e1', 10000]]) {
      const { got } = await through([limit(403, { 'retry-after': value }), 'ok']);
      assert.equal(got.code, 0, `${value}: ${got.stderr}`);
      assert.deepEqual(got.sleeps, [wait], value);
    }
  });

  test('a wait that is not a number above 0 and up to 60 is not made: 61, 60.001, 0, -1, -0.5, abc, nothing and Infinity are asked once', async () => {
    for (const value of ['61', '60.001', '3600', '0', '-1', '-0.5', 'abc', '', 'Infinity', 'NaN']) {
      for (const status of [403, 429]) {
        const { t, got } = await through([limit(status, { 'retry-after': value }), 'ok']);
        assert.equal(got.stderr, cannot(`GET ${LISTING_PATH} answered ${status}`), `${status} ${JSON.stringify(value)}`);
        assert.deepEqual(got.sleeps, [], `${status} ${JSON.stringify(value)}`);
        assert.equal(t.calls.length, 1, `${status} ${JSON.stringify(value)}`);
      }
    }
  });

  test('a 403 or a 429 with no retry-after is asked once, with no wait', async () => {
    for (const [status, headers] of [[403, {}], [429, {}], [403, { 'x-ratelimit-remaining': '4999' }], [403, { 'x-ratelimit-reset': '1800000000' }]]) {
      const { t, got } = await through([limit(status, headers), 'ok']);
      assert.equal(got.stderr, cannot(`GET ${LISTING_PATH} answered ${status}`), `${status} ${JSON.stringify(headers)}`);
      assert.deepEqual(got.sleeps, []);
      assert.equal(t.calls.length, 1);
    }
  });

  test('the primary limit used up (x-ratelimit-remaining: 0) is not waited for, however short the wait that GitHub names: the call ends at once', async () => {
    for (const status of [403, 429]) {
      const { t, got } = await through([limit(status, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1800000000', 'retry-after': '5' }), 'ok']);
      assert.equal(got.stderr, cannot(`GET ${LISTING_PATH} answered ${status}`), String(status));
      assert.deepEqual(got.sleeps, []);
      assert.equal(t.calls.length, 1);
    }
  });

  test('a remaining count that is not 0 does not stop the wait', async () => {
    for (const remaining of ['1', '4999', '10']) {
      const { got } = await through([limit(403, { 'x-ratelimit-remaining': remaining, 'retry-after': '3' }), 'ok']);
      assert.equal(got.code, 0, `${remaining}: ${got.stderr}`);
      assert.deepEqual(got.sleeps, [3000], remaining);
    }
  });

  test('only a 403 and a 429 are waited for: any other status with retry-after is asked once, and a 5xx waits as it always did', async () => {
    for (const status of [400, 401, 404, 410, 422, 499]) {
      const { t, got } = await through([limit(status, { 'retry-after': '3' }), 'ok']);
      assert.equal(got.stderr, cannot(`GET ${LISTING_PATH} answered ${status}`), String(status));
      assert.deepEqual(got.sleeps, [], String(status));
      assert.equal(t.calls.length, 1, String(status));
    }
    const { got } = await through([limit(503, { 'retry-after': '30' }), limit(502, { 'retry-after': '30', 'x-ratelimit-remaining': '0' }), 'ok']);
    assert.equal(got.code, 0, got.stderr);
    assert.deepEqual(got.sleeps, [1000, 2000], 'the wait after a 5xx is not the one that retry-after names, and a limit that is used up does not stop it');
  });

  test('the wait counts towards the limit of three attempts: three answers that ask to wait end the call with the status, after two waits', async () => {
    const { server, t, got } = await through([limit(403, { 'retry-after': '1' }), limit(429, { 'retry-after': '2' }), limit(403, { 'retry-after': '3' }), 'ok']);
    assert.equal(got.stderr, cannot(`GET ${LISTING_PATH} answered 403`));
    assert.deepEqual(got.sleeps, [1000, 2000]);
    assert.equal(t.calls.length, 3, 'three requests in all');
    assert.equal(server.requests.length, 0);
  });

  test('a wait, a reset and a 5xx share the one limit, and each waits as its own rule says', async () => {
    const mixed = [
      ['a 403 that asks to wait, a 503 and then a 200', [limit(403, { 'retry-after': '3' }), 503, 'ok'], [3000, 2000], null],
      ['a reset, a 429 that asks to wait and then a 200', ['reset', limit(429, { 'retry-after': '4' }), 'ok'], [1000, 4000], null],
      ['a 503, a reset and a 403 that asks to wait: the limit is reached', [503, 'reset', limit(403, { 'retry-after': '2' }), 'ok'], [1000, 2000], `GET ${LISTING_PATH} answered 403`],
      ['a 429 that asks to wait, a reset and a 503: the last answer is named', [limit(429, { 'retry-after': '2' }), 'reset', 503, 'ok'], [2000, 2000], `GET ${LISTING_PATH} answered 503`],
      ['a 403 that asks to wait and then a 403 that does not', [limit(403, { 'retry-after': '2' }), limit(403), 'ok'], [2000], `GET ${LISTING_PATH} answered 403`],
      ['a 403 that asks to wait and then one that says the limit is used up', [limit(403, { 'retry-after': '2' }), limit(403, { 'retry-after': '2', 'x-ratelimit-remaining': '0' }), 'ok'], [2000], `GET ${LISTING_PATH} answered 403`],
    ];
    for (const [name, answers, waits, message] of mixed) {
      const { got } = await through(answers);
      if (message === null) assert.equal(got.code, 0, `${name}: ${got.stderr}`);
      else assert.equal(got.stderr, cannot(message), name);
      assert.deepEqual(got.sleeps, waits, name);
    }
  });

  test('a 403 that asks to wait on the second page of a listing: that page is asked again and the first is not', async () => {
    const pages = (address, origin) => {
      if (address.pathname !== '/repos/o/r/pulls/1/reviews') return null;
      const page = Number(address.searchParams.get('page') ?? 1);
      return page === 1
        ? { body: [review(1, 2002, 'COMMENTED')], headers: { link: `<${origin}/repos/o/r/pulls/1/reviews?per_page=100&page=2>; rel="next"` } }
        : { body: [review(2, 1001, 'APPROVED')] };
    };
    const server = await serve(github({ extra: pages }));
    const t = trying(on('GET', REVIEWS_2, limit(403, { 'retry-after': '2' }), 'ok'));
    const got = await go({ server, fetch: t.fetch });
    assert.equal(got.code, 0, got.stderr);
    assert.deepEqual(got.sleeps, [2000]);
    assert.equal(t.times('GET', REVIEWS_2), 2);
    assert.equal(t.times('GET', '/repos/o/r/pulls/1/reviews?per_page=100'), 1);
  });

  test('the run that is waited for: a read that asks to wait is waited for with the same clock as the run', async () => {
    const server = await serve(github({ runs: [run(900, { status: 'in_progress', conclusion: null })], states: { 900: ['completed'] } }));
    const t = trying(on('GET', RUN_PATH, limit(429, { 'retry-after': '5' }), 'ok'));
    const got = await go({ server, fetch: t.fetch });
    assert.equal(got.code, 0, got.stderr);
    assert.deepEqual(got.sleeps, [10000, 5000]);
  });

  test('the answer that asks to wait is not read as JSON, and its body is let go', async () => {
    const seen = { cancelled: 0, read: 0 };
    const spy = (status) => ({ status, headers: new Headers({ 'retry-after': '2' }), body: { cancel: async () => { seen.cancelled += 1; } }, json: async () => { seen.read += 1; throw new SyntaxError('no'); } });
    const once = trying(on('GET', LISTING_PATH, spy(403), 'ok'));
    assert.equal((await go({ server: await serve(github()), fetch: once.fetch })).code, 0);
    assert.deepEqual(seen, { cancelled: 1, read: 0 });
    seen.cancelled = 0;
    const always = trying(on('GET', LISTING_PATH, spy(429), spy(429), spy(429), 'ok'));
    assert.equal((await go({ server: await serve(github()), fetch: always.fetch })).stderr, cannot(`GET ${LISTING_PATH} answered 429`));
    assert.equal(seen.read, 0, 'not read, not even the last one');
    assert.equal(seen.cancelled, 2, 'the two that are asked again are let go');
  });

  test('a write that GitHub answers with 429 or 403 and a retry-after is not made again: a second one could start a second run', async () => {
    for (const [status, headers] of [[429, { 'retry-after': '2' }], [403, { 'retry-after': '1' }], [429, { 'retry-after': '60' }], [403, { 'retry-after': '1.5', 'x-ratelimit-remaining': '12' }]]) {
      const server = await serve(github());
      const t = trying(on('POST', RERUN_PATH, limit(status, headers), limit(status, headers), limit(status, headers), 'ok'));
      const got = await go({ server, fetch: t.fetch });
      assert.equal(got.code, 2, `${status} ${JSON.stringify(headers)}`);
      assert.equal(got.stderr, cannot(`pull request 1: POST ${RERUN_PATH} answered ${status}`), `${status} ${JSON.stringify(headers)}`);
      assert.equal(t.times('POST', RERUN_PATH), 1, `${status} ${JSON.stringify(headers)}`);
      assert.deepEqual(got.sleeps, [], 'no wait: nothing is asked again');
      assert.equal(server.requests.filter(({ method }) => method === 'POST').length, 0);
    }
  });

  test('the reads before the request for the re-run wait as GitHub asks, and the re-run is requested once', async () => {
    const server = await serve(github());
    const t = trying((method, target, nth) => (nth === 1 && method === 'GET' && target === LISTING_PATH ? limit(429, { 'retry-after': '3' }) : nth === 1 && method === 'GET' && target === RUNS_PATH ? limit(403, { 'retry-after': '4' }) : undefined));
    const got = await go({ server, fetch: t.fetch });
    assert.equal(got.code, 0, got.stderr);
    assert.deepEqual(got.sleeps, [3000, 4000]);
    assert.equal(t.times('POST', RERUN_PATH), 1);
  });
});

// ---- the command line ------------------------------------------------------------------------------------------------------------------

describe('the command line', () => {
  const USAGE = 'Usage:\n  rerun.mjs --repo <owner/name> --head-sha <40 hexadecimal digits>\n';
  const usage = { code: 2, stdout: '', stderr: USAGE };

  test('wrong usage prints the usage and exits 2', async () => {
    const cases = [[], ['--repo'], ['--repo', 'o/r'], ['--head-sha', HEAD], ['--repo', 'o/r', '--head-sha'], ['--repo', 'o/r', '--head-sha', HEAD, '--head-sha', HEAD], ['--repo', 'o/r', '--repo', 'o/s', '--head-sha', HEAD],
      ['--repo', 'o/r', '--head-sha', HEAD, 'x'], ['--repo', 'o/r', '--sha', HEAD], ['--help'], ['--head-sha', HEAD, '--repo'], ['--repo', 'o/r', '--head-sha', HEAD, '--pr', '1']];
    for (const argv of cases) assert.deepEqual(await runCli(argv, { GITHUB_TOKEN: TOKEN }), usage, argv.join(' '));
  });

  test('the arguments may come in either order, and the token and the address come from the environment', async () => {
    const server = await serve(github());
    const got = await runCli(['--head-sha', HEAD, '--repo', 'o/r'], { GITHUB_TOKEN: TOKEN, GITHUB_API_URL: server.url }, { cwd: checkout(), sleep: async () => {} });
    assert.equal(got.code, 0);
    assert.equal(server.requests[0].headers.authorization, `Bearer ${TOKEN}`);
    assert.deepEqual(asked(server).slice(-1), [RERUN]);
  });

  test('an empty address in the environment is the default one; no token ends the call', async () => {
    assert.deepEqual(await runCli(['--repo', 'o/r', '--head-sha', HEAD], { GITHUB_API_URL: '' }, { cwd: checkout() }), { code: 2, stdout: '', stderr: cannot('no token') });
  });

  const exec = (args, { cwd, vars }) => new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], { cwd, env: { ...CLEAN, ...vars } });
    const out = [];
    const err = [];
    child.stdout.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => err.push(chunk));
    child.on('close', (code) => resolve({ code, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString() }));
  });

  test('as a program: the lines on the standard output, the failure on the error output, and the exit status', async () => {
    const server = await serve(github());
    const passed = await exec(['--repo', 'o/r', '--head-sha', HEAD], { cwd: checkout(), vars: { GITHUB_TOKEN: TOKEN, GITHUB_API_URL: server.url } });
    assert.equal(passed.code, 0);
    assert.equal(passed.stderr, '');
    const lines = passed.stdout.trimEnd().split('\n');
    assert.equal(lines.length, 9);
    assert.match(lines[0], new RegExp(`^\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\dZ re-run of the check for commit ${HEAD} in o/r$`));
    assert.match(lines.at(-1), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ re-run of run 900 for pull request 1 requested$/);
    assert.ok(!passed.stdout.includes(TOKEN));
    const failed = await exec(['--repo', 'o/r', '--head-sha', HEAD], { cwd: checkout(), vars: { GITHUB_TOKEN: TOKEN, GITHUB_API_URL: 'http://127.0.0.1:1' } });
    assert.equal(failed.code, 2);
    assert.equal(failed.stdout.split('\n').filter(Boolean).length, 2);
    assert.match(failed.stderr, /^Re-run of the check could not be made: GET \/repos\/o\/r\/commits\/[0-9a-f]{40}\/pulls\?per_page=100 failed: /);
    assert.ok(!`${failed.stdout}${failed.stderr}`.includes(TOKEN));
    assert.deepEqual(await exec([], { cwd: checkout(), vars: {} }), { code: 2, stdout: '', stderr: USAGE });
  });

  test('a wait is shown while it happens: the line is on the standard output a second before the program has finished', async () => {
    const server = await serve(github({ runs: [run(900, { status: 'in_progress', conclusion: null })], states: { 900: ['completed'] } }));
    const child = spawn(process.execPath, ['--input-type=module', '-e', `
      import { runCli } from ${JSON.stringify(path.join(root, 'rerun.mjs'))};
      const got = await runCli(['--repo', 'o/r', '--head-sha', '${HEAD}'], process.env, { cwd: process.argv[1], write: (line) => process.stdout.write(line), sleep: () => new Promise((resolve) => { setTimeout(resolve, 1500); }) });
      process.exitCode = got.code;
    `, checkout()], { env: { ...CLEAN, GITHUB_TOKEN: TOKEN, GITHUB_API_URL: server.url } });
    const arrived = new Map();
    let text = '';
    child.stdout.on('data', (chunk) => {
      text += chunk;
      for (const [name, pattern] of [['waiting', 'waiting 10 seconds'], ['done', 'for pull request 1 requested']]) if (!arrived.has(name) && text.includes(pattern)) arrived.set(name, Date.now());
    });
    const code = await new Promise((resolve) => { child.on('close', resolve); });
    assert.equal(code, 0);
    assert.ok(arrived.has('waiting') && arrived.has('done'), text);
    assert.ok(arrived.get('done') - arrived.get('waiting') >= 1000, 'the line about the wait came out when the wait began, not when the program ended');
  });

  test('the program is the same when it is reached through a link', async () => {
    const link = path.join(scratch, 'link.mjs');
    fs.symlinkSync(script, link);
    const got = spawnSync(process.execPath, [link], { env: CLEAN });
    assert.equal(got.status, 2);
    assert.equal(got.stderr.toString(), USAGE);
  });

  test('importing the file runs nothing', () => {
    const got = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(path.join(root, 'rerun.mjs'))})`], { env: CLEAN });
    assert.equal(got.status, 0);
    assert.equal(got.stdout.toString() + got.stderr.toString(), '');
  });

  test('CannotRun is exported', () => {
    assert.ok(new CannotRun('x') instanceof Error);
  });
});
