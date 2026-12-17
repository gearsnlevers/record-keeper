// The setup check at work, the reads of GitHub (docs/setup-check.md): which requests the runner makes and in which order, what each answer becomes, and what each way for
// a read to fail becomes, against a local server that plays GitHub with the shapes of the real answers. The working tree is the one of a repository that is as it
// should be, so every finding here is made by what GitHub says. Nothing reaches the network.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { after, describe } from 'node:test';
import { runCli } from '../setup-check.mjs';
import {
  CHECK, COMMIT, EVENTS, FILES, INTEGRITY, NOW, REQUIRES, SECRET, TOKEN, actions, branchByProtection, branchByRuleset, check, cleanUp, commitOf, folder, guardedFetch, hoursAgo, installed, lastRunText, others, reads, releaseOf, requiring, ruleset, serve, tree, healthy, write, policyOf,
} from './setup-check-world.mjs';

after(cleanUp);

/** A world in which nothing is wrong, served, with its working tree. `change` may change the state before it is served. */
async function world(change) {
  const state = healthy();
  if (change) change(state);
  await serve(state);
  return { state, dir: tree() };
}
const ALL = ['settings', 'owners', 'owner-accounts', 'codeowners', 'check-required', 'check-strict', 'bypass', 'pin', 'manifest', 'managed-files', 'secret', 'audit-workflow', 'audit'];
const without = (...topics) => ALL.filter((topic) => !topics.includes(topic));

describe('what is asked of GitHub, and how', () => {
  test('a repository in which nothing is wrong: nine reads in this order, and no finding', async () => {
    const { state, dir } = await world();
    const got = await check(state, dir);
    assert.equal(got.stderr, '');
    assert.equal(got.code, 0);
    assert.deepEqual(got.found, []);
    assert.deepEqual(got.report.passed, ALL);
    assert.deepEqual(reads(state), [
      'GET /repos/example/repo',
      'GET /repos/example/repo/rules/branches/main?per_page=100',
      'GET /repos/example/repo/branches/main',
      'GET /repos/example/repo/rulesets/4101',
      'GET /user/1001',
      'GET /user/1002',
      'GET /repos/example/kit/releases?per_page=30',
      'GET /repos/example/kit/releases/assets/700',
      'GET /repos/example/repo/contents/last-run.json?ref=record-keeper%2Flog',
    ]);
  });

  test('every request is a GET with the token of the workflow, the version of the API and the name of the program, and no request writes', async () => {
    const { state, dir } = await world();
    await check(state, dir);
    assert.equal(state.requests.length, 9);
    for (const request of state.requests) {
      assert.equal(request.method, 'GET');
      assert.equal(request.authorization, `Bearer ${TOKEN}`, request.path);
      assert.equal(request.apiVersion, '2022-11-28');
      assert.equal(request.userAgent, 'record-keeper-setup-check');
      assert.equal(request.body, '');
    }
    const accept = Object.fromEntries(state.requests.map((request) => [request.path.replace(/^\/repos\/example\/(repo|kit)/, ''), request.accept]));
    assert.equal(accept['/contents/last-run.json'], 'application/vnd.github.raw+json');
    assert.equal(accept['/releases/assets/700'], 'application/octet-stream');
    assert.equal(accept['/rules/branches/main'], 'application/vnd.github+json');
  });

  test('the secret of the updater is never read, never sent and never printed, though it is in the environment', async () => {
    const { state, dir } = await world();
    const got = await check(state, dir, { env: { RECORD_KEEPER_TOKEN: SECRET }, json: false });
    assert.equal(got.code, 0);
    for (const request of state.requests) assert.ok(!JSON.stringify(request.headers).includes(SECRET) && !request.search.includes(SECRET) && !request.path.includes(SECRET));
    assert.ok(!got.stdout.includes(SECRET) && !got.stderr.includes(SECRET));
  });

  test('a run without a token asks all the same, with no authorization: the variable is empty, or is not there', async () => {
    for (const GITHUB_TOKEN of ['', undefined]) {
      const { state, dir } = await world();
      const got = await check(state, dir, { env: { GITHUB_TOKEN } });
      assert.equal(got.code, 0, got.stderr);
      assert.deepEqual(got.found, []);
      assert.equal(state.requests.length, 9);
      for (const request of state.requests) assert.equal(request.authorization, undefined);
    }
  });

  test('a default branch with a slash in its name is asked for by its parts', async () => {
    const { state, dir } = await world((s) => { s.branch = 'release/next'; s.branchBody = branchByRuleset('release/next'); });
    const got = await check(state, dir);
    assert.deepEqual(got.found, []);
    assert.ok(reads(state).includes('GET /repos/example/repo/rules/branches/release/next?per_page=100'));
    assert.ok(reads(state).includes('GET /repos/example/repo/branches/release/next'));
  });

  test('the names of a default branch that are asked for: every letter, digit and the dot, the underscore, the hyphen and the slash, up to 200 characters', async () => {
    for (const branch of ['A', 'z', '0', 'a.b', 'a_b', 'a-b', 'a/b', 'Release-1.0_x/Y9', 'x', 'x'.repeat(200), '.hidden', 'v1.0']) {
      const { state, dir } = await world((s) => { s.branch = branch; s.branchBody = branchByRuleset(branch); });
      const got = await check(state, dir);
      assert.deepEqual(got.found, [], branch.slice(0, 20));
      assert.ok(state.requests.some((request) => request.path === `/repos/example/repo/rules/branches/${branch}`), branch.slice(0, 20));
    }
    for (const branch of ['a:b', 'a b', 'a\\b', 'a\u00e9', 'a%2Fb', 'a+b', 'a@b', 'a~b']) {
      const { state, dir } = await world((s) => { s.branch = branch; });
      assert.deepEqual((await check(state, dir)).found.filter((line) => line.startsWith('not-checked repository')), ['not-checked repository: the answer about the repository is not what the check needs'], branch);
    }
  });

  test('a default branch that is not a name that the check will put into a request is a repository that was not read', async () => {
    for (const branch of ['a b', 'a?b', 'a#b', '-x', '--local', '../x', 'a/../x', 'a/./x', 'a//x', '/a', 'a/', '.', '..', 'a..b', 'x'.repeat(201), '']) {
      const { state, dir } = await world((s) => { s.branch = branch; });
      state.fault = (entry) => (entry.path === '/repos/example/repo' ? undefined : { status: 404 });
      const got = await check(state, dir);
      assert.ok(got.found.some((line) => /^not-checked repository: the answer about the repository is not what the check needs$/.test(line)), `${branch}: ${got.found}`);
      assert.equal(reads(state).length > 0 && state.requests.some((request) => /rules\/branches/.test(request.path)), false, branch);
    }
  });

  test('a repository that cannot be read leaves the rest of the check to what does not depend on it: the owners and the release', async () => {
    const { state, dir } = await world();
    state.fault = (entry) => (entry.path === '/repos/example/repo' ? { status: 404, body: { message: 'Not Found' } } : undefined);
    const got = await check(state, dir);
    assert.deepEqual(got.found, ['not-checked repository: GET /repos/example/repo answered 404: {"message":"Not Found"}']);
    assert.deepEqual(got.report.passed, without('check-required', 'check-strict', 'bypass', 'audit-workflow', 'audit'));
    assert.equal(state.requests.some((request) => /\/rules\/|last-run|commits/.test(request.path)), false);
    assert.ok(state.requests.some((request) => request.path === '/user/1001') && state.requests.some((request) => request.path === '/repos/example/kit/releases'));
  });
});

describe('the failures of a read: every one is a notice that says what was not looked at, and no run is made to fail by one', () => {
  // [what is wrong, the route it is wrong at, the topic that says it]
  const routes = [
    ['the repository', (e) => e.path === '/repos/example/repo', 'repository'],
    ['the rules', (e) => e.path.includes('/rules/branches/'), 'rules'],
    ['an account', (e) => e.path === '/user/1002', 'accounts'],
    ['the list of releases', (e) => e.path === '/repos/example/kit/releases', 'release'],
    ['the manifest', (e) => e.path.includes('/releases/assets/'), 'release'],
    ['the record of the audit', (e) => e.path.endsWith('/last-run.json'), 'audit'],
    ['the ruleset', (e) => /\/rulesets\/\d+$/.test(e.path), 'bypass'],
  ];
  const failures = [
    ['answers 403', { status: 403, body: { message: 'Resource not accessible by integration' } }, /answered 403: .*Resource not accessible by integration/],
    ['answers 401', { status: 401, body: { message: 'Bad credentials' } }, /answered 401/],
    ['answers 500, three times', { status: 500, body: { message: 'Server Error' } }, /answered 500/],
    ['answers 429 with no time to wait', { status: 429, body: { message: 'slow down' } }, /answered 429/],
    ['sends the client somewhere else', { status: 302, body: '', headers: { location: 'http://127.0.0.1:9/elsewhere' } }, /answered 302/],
  ];
  for (const [what, matches, topic] of routes) {
    for (const [how, fault, pattern] of failures) {
      // The manifest may be sent on; that is a case of its own.
      if (what === 'the manifest' && fault.status === 302) continue;
      test(`${what} ${how}`, async () => {
        const { state, dir } = await world();
        state.fault = (entry) => (matches(entry) ? fault : undefined);
        const got = await check(state, dir);
        assert.equal(got.code, 0, got.stderr);
        const said = got.report.findings.filter((finding) => finding.code === 'not-checked' && finding.detail.startsWith(`${topic}: `));
        assert.equal(said.length, 1, got.found.join(' | '));
        assert.match(said[0].detail, pattern);
        assert.deepEqual(got.report.findings.filter((finding) => finding.severity !== 'notice'), [], 'a failed read is no warning and no error');
        for (const request of state.requests) assert.ok(request.method === 'GET');
        assert.ok(!got.asked.some((url) => !url.startsWith(state.url)), 'a redirect is never followed');
      });
    }
  }

  test('a failed read of the rules does not make the run fail, and it makes no pass', async () => {
    const { state, dir } = await world();
    state.fault = (entry) => (entry.path.includes('/rules/') ? { status: 403 } : undefined);
    const got = await check(state, dir);
    assert.equal(got.code, 0);
    assert.deepEqual(got.report.passed, without('check-required', 'check-strict', 'bypass'));
    assert.equal(state.requests.filter((request) => /\/rulesets\//.test(request.path)).length, 0, 'the bypass list is asked for through the rules');
  });

  test('a server error that goes away: three attempts are made, with a wait before each other one, and a read that works the second time is a read', async () => {
    const { state, dir } = await world();
    let failures = 0;
    state.fault = (entry) => (entry.path === '/user/1001' && failures++ < 2 ? { status: 502 } : undefined);
    const waits = [];
    const got = await check(state, dir, { sleep: async (ms) => { waits.push(ms); } });
    assert.deepEqual(got.found, []);
    assert.deepEqual(waits, [1000, 2000]);
    assert.equal(state.requests.filter((request) => request.path === '/user/1001').length, 3);
  });

  test('a limit that GitHub asks to wait for is waited for, up to a minute, and a limit that is used up is not', async () => {
    const { state, dir } = await world();
    let asked = 0;
    state.fault = (entry) => (entry.path === '/user/1001' && asked++ < 1 ? { status: 403, headers: { 'retry-after': '3' } } : undefined);
    const waits = [];
    assert.deepEqual((await check(state, dir, { sleep: async (ms) => { waits.push(ms); } })).found, []);
    assert.deepEqual(waits, [3000]);
    const again = await world();
    again.state.fault = (entry) => (entry.path === '/user/1001' ? { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(NOW / 1000) + 600) } } : undefined);
    const used = await check(again.state, again.dir);
    assert.deepEqual(used.found, ['not-checked accounts: alice/1001: GET /user/1001 answered 403: the rate limit is used up and resets at 2026-11-18T12:10:00.000Z; run again later, with a token']);
    assert.equal(again.state.requests.filter((request) => request.path === '/user/1001').length, 1);
    const slow = await world();
    slow.state.fault = (entry) => (entry.path === '/user/1001' ? { status: 429, headers: { 'retry-after': '61' } } : undefined);
    assert.equal((await check(slow.state, slow.dir)).found.length, 1);
    assert.equal(slow.state.requests.filter((request) => request.path === '/user/1001').length, 1, 'a wait of more than a minute is no wait');
  });

  test('an answer that is too large, and an answer that is not JSON, is a read that failed', async () => {
    const { state, dir } = await world();
    state.fault = (entry) => (entry.path.includes('/rules/') ? { status: 200, body: Buffer.alloc(1024 * 1024 + 1, 0x20) } : entry.path === '/user/1001' ? { status: 200, body: 'not json' } : undefined);
    const got = await check(state, dir);
    assert.deepEqual(got.found.map((line) => line.replace(/\d+/g, 'N')), [
      'not-checked accounts: alice/N: the answer to /user/N is not JSON',
      'not-checked rules: the answer to /repos/example/repo/rules/branches/main?per_page=N is larger than the check takes',
    ].sort((a, b) => got.found.findIndex((line) => line.replace(/\d+/g, 'N') === a) - got.found.findIndex((line) => line.replace(/\d+/g, 'N') === b)));
  });

  test('an answer of exactly 1 MiB is read, and one byte more is a read that failed', async () => {
    const padded = (size) => Buffer.concat([Buffer.from('[]'), Buffer.alloc(size - 2, 0x20)]);
    const exact = await world();
    exact.state.fault = (entry) => (entry.path.includes('/rules/') ? { status: 200, body: padded(1024 * 1024) } : undefined);
    assert.deepEqual((await check(exact.state, exact.dir)).found.filter((line) => line.startsWith('check-not-required')), ['check-not-required main']);
    const over = await world();
    over.state.fault = (entry) => (entry.path.includes('/rules/') ? { status: 200, body: padded(1024 * 1024 + 1) } : undefined);
    assert.match((await check(over.state, over.dir)).found.find((line) => line.startsWith('not-checked rules')), /is larger than the check takes$/);
  });

  test('an answer that arrives in pieces with no length is read as it is', async () => {
    const { state, dir } = await world((s) => { s.chunked = true; });
    assert.deepEqual((await check(state, dir)).found, []);
  });

  test('a connection that is refused is a failed read for every read, and nothing makes the run fail', async () => {
    const { state, dir } = await world();
    const got = await check(state, dir, { fetch: () => { throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }); } });
    assert.equal(got.code, 0, got.stderr);
    assert.deepEqual(got.report.findings.filter((finding) => finding.severity !== 'notice'), []);
    assert.ok(got.found.some((line) => line.startsWith('not-checked repository: GET /repos/example/repo failed: ECONNREFUSED')), got.found.join(' | '));
    assert.ok(got.found.some((line) => line.startsWith('not-checked accounts: ')));
    assert.ok(got.found.some((line) => line.startsWith('not-checked release: ')));
  });

  test('a read that takes too long is a failed read', async () => {
    const { state, dir } = await world();
    const got = await check(state, dir, { timeout: 50, fetch: (url, init) => (url.endsWith('/user/1001') ? new Promise((resolve, reject) => { init.signal.addEventListener('abort', () => reject(init.signal.reason)); }) : globalThis.fetch(url, init)), sleep: async () => {} });
    assert.ok(got.found.some((line) => /^not-checked accounts: alice\/1001: GET \/user\/1001 failed: /.test(line)), got.found.join(' | '));
  });
});

describe('the rules that apply to the default branch', () => {
  test('no rule at all, only rules of other kinds, and rules that require other checks: the check is not required, and the run fails', async () => {
    for (const rules of [[], others(4101), [...others(4101), requiring(4101, { checks: ['Test gate'] })], [...others(4101), requiring(4101, { checks: ['records integrity', 'Records integrity '] })]]) {
      const { state, dir } = await world((s) => { s.rules = rules; });
      const got = await check(state, dir);
      assert.equal(got.code, 1, JSON.stringify(rules));
      assert.deepEqual(got.found.filter((line) => line.startsWith('check-not-required')), ['check-not-required main']);
      assert.deepEqual(got.report.passed, without('check-required', 'check-strict', 'bypass'));
    }
  });

  test('a rule that requires the check but not up to date: a warning, and no failure', async () => {
    const { state, dir } = await world((s) => { s.rules = [...others(4101), requiring(4101, { strict: false })]; });
    const got = await check(state, dir);
    assert.equal(got.code, 0);
    assert.deepEqual(got.found, ['check-not-strict main']);
    assert.deepEqual(got.report.passed, without('check-strict'));
  });

  test('the shape of a check that is tied to an application, an unknown kind of rule, and a rule that is not strict beside one that is', async () => {
    const { state, dir } = await world((s) => {
      const tied = requiring(4101, { strict: false });
      tied.parameters.required_status_checks = [{ context: CHECK, integration_id: 15368 }];
      s.rules = [{ type: 'a_new_kind', parameters: { x: 1 }, ruleset_source_type: 'Repository', ruleset_source: 'example/repo', ruleset_id: 4101 }, tied, requiring(4101, { strict: true })];
    });
    const got = await check(state, dir);
    assert.deepEqual(got.found, []);
    assert.equal(state.requests.filter((request) => request.path.startsWith('/repos/example/repo/rulesets/')).length, 1, 'one ruleset is read once');
  });

  test('rules of two rulesets, as an organisation may add them: both are read for their bypass list, in the order of their numbers', async () => {
    const { state, dir } = await world((s) => {
      s.rules = [...others(4200), requiring(4200, { strict: false }), requiring(4101, { strict: true })];
      s.rulesets.set(4200, ruleset(4200, { name: 'organisation rules', actors: [{ actor_id: 1, actor_type: 'OrganizationAdmin', bypass_mode: 'always' }] }));
    });
    const got = await check(state, dir);
    assert.deepEqual(got.found, ['bypass-always organisation rules: OrganizationAdmin 1, mode always']);
    assert.deepEqual(reads(state).filter((line) => /rulesets/.test(line)), ['GET /repos/example/repo/rulesets/4101', 'GET /repos/example/repo/rulesets/4200']);
  });

  test('a ruleset that requires other checks only is not read for its bypass list', async () => {
    const { state, dir } = await world((s) => { s.rules = [...others(4101), requiring(4101), requiring(4200, { checks: ['Test gate'] })]; });
    assert.deepEqual((await check(state, dir)).found, []);
    assert.deepEqual(reads(state).filter((line) => /rulesets/.test(line)), ['GET /repos/example/repo/rulesets/4101']);
  });

  test('a list that comes in pages is read to its end, with a link that stays on the API', async () => {
    const { state, dir } = await world((s) => { s.rules = [...others(4101), requiring(4101)]; s.pageSize = 1; });
    const got = await check(state, dir);
    assert.deepEqual(got.found, []);
    assert.deepEqual(reads(state).filter((line) => /rules\/branches/.test(line)), [
      'GET /repos/example/repo/rules/branches/main?per_page=100',
      'GET /repos/example/repo/rules/branches/main?per_page=100&page=2',
      'GET /repos/example/repo/rules/branches/main?per_page=100&page=3',
      'GET /repos/example/repo/rules/branches/main?per_page=100&page=4',
    ]);
  });

  test('more than five pages of rules, or a link that leaves the API, or one that goes back: the rules were not read', async () => {
    const many = await world((s) => { s.rules = Array.from({ length: 8 }, (_, id) => requiring(4101 + id, { checks: ['Test gate'] })); s.pageSize = 1; });
    assert.ok((await check(many.state, many.dir)).found.includes('not-checked rules: more than 5 pages of rules'));
    assert.equal(many.state.requests.filter((request) => /rules\/branches/.test(request.path)).length, 5);
    for (const link of ['<http://127.0.0.1:9/x?page=2>; rel="next"', '<http://127.0.0.1:1/repos/example/repo/rules/branches/main>; rel="next"']) {
      const out = await world();
      out.state.fault = (entry) => (entry.path.includes('/rules/') ? { status: 200, body: [], headers: { link } } : undefined);
      assert.deepEqual((await check(out.state, out.dir)).found.filter((line) => line.startsWith('not-checked rules')), ['not-checked rules: the link to the next page is not the API']);
    }
    const loop = await world();
    loop.state.fault = (entry) => (entry.path.includes('/rules/') ? { status: 200, body: [], headers: { link: `<${loop.state.url}/repos/example/repo/rules/branches/main?per_page=100>; rel="next"` } } : undefined);
    assert.deepEqual((await check(loop.state, loop.dir)).found.filter((line) => line.startsWith('not-checked rules')), ['not-checked rules: the link to the next page goes back to a page that was read']);
  });

  test('an answer that is not what the check needs is a read that failed: not a list, an entry that is not an object, a rule that has no checks or no ruleset', async () => {
    const bad = [
      { what: 'an object', body: { message: 'x' } },
      { what: 'an entry that is a text', body: ['x'] },
      { what: 'an entry with no type', body: [{ ruleset_id: 1 }] },
      { what: 'a rule with no parameters', body: [{ type: 'required_status_checks', ruleset_id: 1 }] },
      { what: 'a rule with checks that are not a list', body: [{ type: 'required_status_checks', ruleset_id: 1, parameters: { required_status_checks: 'x' } }] },
      { what: 'a check with no context', body: [{ type: 'required_status_checks', ruleset_id: 1, parameters: { required_status_checks: [{ app: 1 }] } }] },
      { what: 'a rule with no ruleset', body: [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: CHECK }] } }] },
      { what: 'a ruleset that is not a number', body: [{ type: 'required_status_checks', ruleset_id: '1', parameters: { required_status_checks: [{ context: CHECK }] } }] },
      { what: 'a ruleset that is 0', body: [{ type: 'required_status_checks', ruleset_id: 0, parameters: { required_status_checks: [{ context: CHECK }] } }] },
    ];
    for (const { what, body } of bad) {
      const { state, dir } = await world();
      state.fault = (entry) => (entry.path.includes('/rules/') ? { status: 200, body } : undefined);
      const got = await check(state, dir);
      assert.deepEqual(got.found.filter((line) => line.startsWith('not-checked rules')), ['not-checked rules: the answer about the rules is not what the check needs'], what);
      assert.equal(got.code, 0, what);
    }
  });
});

describe('the pull request that installs the kit: the check that is not required yet is a notice there, and an error everywhere else', () => {
  const PIN_READ = 'GET /repos/example/repo/contents/.github/record-keeper.yml?ref=main';
  const PIN = installed()['.github/record-keeper.yml'];
  const PULL = { GITHUB_EVENT_NAME: 'pull_request', GITHUB_BASE_REF: 'main' };
  /** A repository whose rules do not require the check yet, and a run: `env` is the environment of the event, `change` changes the world, `files` the working tree. */
  async function run(env, { change, files, argv } = {}) {
    const { state, dir } = await world((s) => { s.rules = []; if (change) change(s); });
    const got = await check(state, files ? tree({ ...installed(), ...files }) : dir, { env, ...(argv ? { argv } : {}) });
    return { state, got, finding: got.report?.findings.find((item) => item.code === 'check-not-required'), pinReads: reads(state).filter((line) => line === PIN_READ) };
  }

  test('the base has no pin and the head has one: a notice that says it is expected, the status 0, and one read of the pin of the base', async () => {
    const { state, got, finding, pinReads } = await run(PULL);
    assert.equal(finding.severity, 'notice');
    assert.equal(finding.detail, 'main');
    assert.match(finding.text, /^the check "Records integrity" is not required on the default branch \(main\), and that is expected on the pull request of a first adoption: this pull request installs the kit, and the ruleset that requires the check is set after it is merged, because a required check that the base branch cannot run would hold the pull request for ever\. After the merge, /);
    assert.equal(got.code, 0);
    assert.equal(got.stderr, '');
    assert.deepEqual(got.found, ['check-not-required main']);
    assert.deepEqual(got.report.passed, without('check-required', 'check-strict', 'bypass', 'secret'));
    assert.deepEqual(pinReads, [PIN_READ]);
    const request = state.requests.find((item) => item.path.endsWith('/record-keeper.yml'));
    assert.equal(request.method, 'GET');
    assert.equal(request.accept, 'application/vnd.github.raw+json');
    assert.equal(request.authorization, `Bearer ${TOKEN}`);
    assert.equal(request.userAgent, 'record-keeper-setup-check');
    assert.equal(state.requests.length, reads(state).length, 'every request is a read');
  });

  test('in Actions it is a notice annotation and no error: the line, the count and the summary say so', async () => {
    const { state, dir } = await world((s) => { s.rules = []; });
    const summary = path.join(folder('summary'), 'summary.md');
    const got = await runCli(['--repo', state.repo, '--root', dir], actions(state, { ...PULL, GITHUB_STEP_SUMMARY: summary }), { fetch: guardedFetch([]), sleep: async () => {}, now: () => NOW });
    assert.equal(got.code, 0);
    const lines = got.stdout.split('\n').filter((line) => line.startsWith('::'));
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^::notice title=check-not-required::the check "Records integrity" is not required on the default branch \(main\), and that is expected on the pull request of a first adoption: /);
    assert.match(got.stdout, /setup check: 0 errors, 0 warnings, 1 notice\n$/);
    const text = fs.readFileSync(summary, 'utf8');
    assert.match(text, /\| notice \| `check-not-required` \| the check "Records integrity" is not required/);
    assert.match(text, /\*\*0 errors, 0 warnings, 1 notice\*\*/);
  });

  test('the base has a pin: the kit is installed there, and a check that is not required is the error', async () => {
    const { got, finding, pinReads } = await run(PULL, { change: (s) => s.pinAt.set('main', PIN) });
    assert.equal(finding.severity, 'error');
    assert.match(finding.text, /^the check "Records integrity" is not required on the default branch \(main\): no rule that applies to it requires the check, so a pull request can be merged without it\./);
    assert.equal(got.code, 1);
    assert.deepEqual(pinReads, [PIN_READ]);
  });

  test('a pin of the base that is any file at all is a pin: the base is not the base of a first adoption', async () => {
    for (const text of ['', 'nonsense\n', `${'#'.repeat(70 * 1024)}\n`]) {
      const { got, finding } = await run(PULL, { change: (s) => s.pinAt.set('main', text) });
      assert.equal(finding.severity, 'error', JSON.stringify(text.slice(0, 10)));
      assert.equal(got.code, 1);
    }
  });

  test('the read of the base fails, with a refusal, a limit, a gone resource or an error of the server: the error, and no failure of the run', async () => {
    for (const fault of [{ status: 401 }, { status: 403 }, { status: 429 }, { status: 500 }, { status: 502 }, { status: 410 }]) {
      const { got, finding, pinReads } = await run(PULL, { change: (s) => { s.fault = (entry) => (entry.path.endsWith('/record-keeper.yml') ? fault : undefined); } });
      assert.equal(finding.severity, 'error', JSON.stringify(fault));
      assert.equal(got.code, 1, JSON.stringify(fault));
      assert.equal(got.stderr, '');
      assert.ok(pinReads.length >= 1, JSON.stringify(fault));
    }
  });

  test('a run on a schedule, a manual run and a run with no event are never the pull request of a first adoption, and do not read the base', async () => {
    for (const event of ['schedule', 'workflow_dispatch', 'push', undefined]) {
      const { got, finding, pinReads } = await run({ GITHUB_EVENT_NAME: event, GITHUB_BASE_REF: 'main' });
      assert.equal(finding.severity, 'error', String(event));
      assert.equal(got.code, 1, String(event));
      assert.deepEqual(pinReads, [], String(event));
    }
  });

  test('a pull request whose head has no pin does not install the kit: the error, and the base is not read', async () => {
    const { got, finding, pinReads } = await run(PULL, { files: { '.github/record-keeper.yml': null } });
    assert.equal(finding.severity, 'error');
    assert.equal(got.code, 1);
    assert.ok(got.found.includes('pin-missing'));
    assert.deepEqual(pinReads, []);
  });

  test('a pull request into a branch that is not the default branch is not the first adoption of this repository: the error, and the base is not read', async () => {
    for (const base of ['release/next', 'develop']) {
      const { got, finding, pinReads, state } = await run({ ...PULL, GITHUB_BASE_REF: base });
      assert.equal(finding.severity, 'error', base);
      assert.equal(got.code, 1);
      assert.deepEqual(pinReads, []);
      assert.ok(!state.requests.some((request) => request.path.endsWith('/record-keeper.yml')), base);
    }
  });

  test('a base that is not a name that the check puts into a request is not read, and the finding is the error', async () => {
    for (const base of ['', ' ', 'a b', '../x', 'a/../b', '/a', 'a?x=1', 'a#b', '--local', 'main\nmain', undefined]) {
      const { got, finding, state } = await run({ ...PULL, GITHUB_BASE_REF: base });
      assert.equal(finding.severity, 'error', JSON.stringify(base));
      assert.equal(got.code, 1);
      assert.ok(!state.requests.some((request) => request.path.endsWith('/record-keeper.yml')), JSON.stringify(base));
    }
  });

  test('the pin of the base is asked for only when it changes the answer: a pull request that finds the check required reads no pin, and neither does one that cannot read the rules', async () => {
    const required = await world();
    const got = await check(required.state, required.dir, { env: PULL });
    assert.deepEqual(got.found, []);
    assert.ok(!reads(required.state).includes(PIN_READ));
    const unread = await world((s) => { s.fault = (entry) => (entry.path.includes('/rules/') ? { status: 403 } : undefined); });
    const refused = await check(unread.state, unread.dir, { env: PULL });
    assert.ok(refused.found.some((line) => line.startsWith('not-checked rules')));
    assert.ok(!reads(unread.state).includes(PIN_READ));
    const protectedBranch = await world((s) => { s.rules = []; s.branchBody = branchByProtection(); });
    assert.deepEqual((await check(protectedBranch.state, protectedBranch.dir, { env: PULL })).found, ['not-checked strict: the check is required by branch protection, and not by a ruleset']);
    assert.ok(!reads(protectedBranch.state).includes(PIN_READ));
    const unreadable = await world((s) => { s.rules = []; s.fault = (entry) => (entry.path.endsWith('/branches/main') ? { status: 403 } : undefined); });
    const notChecked = await check(unreadable.state, unreadable.dir, { env: PULL });
    assert.deepEqual(notChecked.found.filter((line) => line.startsWith('check-not-required')), []);
    assert.ok(!reads(unreadable.state).includes(PIN_READ));
  });

  test('with --local nothing that GitHub holds is read, the base included', async () => {
    const { state, dir } = await world((s) => { s.rules = []; });
    const got = await check(state, dir, { argv: ['--local'], env: PULL });
    assert.equal(got.code, 0);
    assert.deepEqual(state.requests, []);
    assert.ok(!got.found.some((line) => line.startsWith('check-not-required')));
  });

  test('the secret of the updater is not sent in the read of the base either, and the token goes to the API only', async () => {
    const { state } = await run(PULL);
    assert.ok(state.requests.every((request) => request.authorization === `Bearer ${TOKEN}`));
    assert.ok(state.requests.every((request) => !JSON.stringify(request).includes(SECRET)));
  });
});

describe('branch protection, the older way to require a check', () => {
  const noRuleset = (extra) => (s) => { s.rules = others(4101); Object.assign(s, extra); };

  test('it requires the check and no ruleset does: required, and whether it must be up to date is not known', async () => {
    const { state, dir } = await world(noRuleset({ branchBody: branchByProtection() }));
    const got = await check(state, dir);
    assert.equal(got.code, 0);
    assert.deepEqual(got.found, ['not-checked strict: the check is required by branch protection, and not by a ruleset']);
    assert.deepEqual(got.report.passed, without('check-strict', 'bypass'));
    assert.equal(state.requests.filter((request) => /rulesets/.test(request.path)).length, 0);
  });

  test('it names the check only in `contexts`, or only in `checks`', async () => {
    for (const body of [{ ...branchByProtection(), protection: { enabled: true, required_status_checks: { enforcement_level: 'everyone', contexts: [CHECK], checks: [] } } }, { ...branchByProtection(), protection: { enabled: true, required_status_checks: { enforcement_level: 'everyone', contexts: [], checks: [{ app_id: 1, context: CHECK }] } } }]) {
      const { state, dir } = await world(noRuleset({ branchBody: body }));
      assert.deepEqual((await check(state, dir)).report.passed.includes('check-required'), true);
    }
  });

  test('it requires nothing, requires another check, or is off: the check is not required', async () => {
    for (const branchBody of [branchByRuleset(), branchByProtection('main', ['Test gate']), branchByProtection('main', [CHECK], 'off'), { ...branchByProtection(), protection: { enabled: false, required_status_checks: { enforcement_level: 'everyone', contexts: [CHECK], checks: [] } } }]) {
      const { state, dir } = await world(noRuleset({ branchBody }));
      const got = await check(state, dir);
      assert.equal(got.code, 1, JSON.stringify(branchBody.protection));
      assert.deepEqual(got.found, ['check-not-required main']);
    }
  });

  test('it cannot be read, or is not what the check needs, and no ruleset requires the check: a notice, and the run stays green', async () => {
    const unread = await world(noRuleset({}));
    unread.state.fault = (entry) => (entry.path === '/repos/example/repo/branches/main' ? { status: 403 } : undefined);
    const refused = await check(unread.state, unread.dir);
    assert.equal(refused.code, 0, refused.stderr);
    assert.match(refused.found.join('|'), /^not-checked branch protection: GET \/repos\/example\/repo\/branches\/main answered 403: /);
    assert.equal(refused.found.length, 1);
    assert.deepEqual(refused.report.passed, without('check-required', 'check-strict', 'bypass'));
    assert.deepEqual(refused.report.findings.filter((finding) => finding.severity === 'error'), []);
    for (const branchBody of [{ name: 'main' }, { protection: 'x' }, { protection: { enabled: 'yes' } }, { protection: { enabled: true } }, { protection: { enabled: true, required_status_checks: { enforcement_level: 'off', contexts: 'x', checks: [] } } }]) {
      const { state, dir } = await world(noRuleset({ branchBody }));
      const got = await check(state, dir);
      assert.equal(got.code, 0, JSON.stringify(branchBody));
      assert.deepEqual(got.found, ['not-checked branch protection: the answer about branch protection is not what the check needs']);
    }
    for (const status of [401, 404, 500]) {
      const { state, dir } = await world(noRuleset({}));
      state.fault = (entry) => (entry.path === '/repos/example/repo/branches/main' ? { status } : undefined);
      const got = await check(state, dir);
      assert.equal(got.code, 0, String(status));
      assert.match(got.found[0], new RegExp(`^not-checked branch protection: GET /repos/example/repo/branches/main answered ${status}`));
    }
  });

  test('it is read and requires nothing, and no ruleset requires the check: the error, and the run fails', async () => {
    const { state, dir } = await world(noRuleset({}));
    const got = await check(state, dir);
    assert.equal(got.code, 1);
    assert.deepEqual(got.found, ['check-not-required main']);
  });

  test('a ruleset that requires the check is enough, whatever the answer about branch protection is', async () => {
    const { state, dir } = await world((s) => { s.branchBody = 'not an object'; });
    state.fault = (entry) => (entry.path === '/repos/example/repo/branches/main' ? { status: 500 } : undefined);
    assert.deepEqual((await check(state, dir)).found, []);
  });
});

describe('who may bypass a ruleset', () => {
  const actors = (...list) => (s) => { s.rulesets.set(4101, ruleset(4101, { actors: list })); };
  const actor = (type, id, mode) => ({ actor_id: id, actor_type: type, bypass_mode: mode });

  test('an actor in the mode always, and one in another mode that is not the mode of a pull request: a warning for each, and no failure', async () => {
    const { state, dir } = await world(actors(actor('RepositoryRole', 5, 'always'), actor('Team', 9, 'exempt'), actor('RepositoryRole', 4, 'pull_request'), actor('DeployKey', null, 'always')));
    const got = await check(state, dir);
    assert.equal(got.code, 0);
    assert.deepEqual(got.found, [
      'bypass-always main protection: RepositoryRole 5, mode always',
      'bypass-always main protection: Team 9, mode exempt',
      'bypass-always main protection: DeployKey without an ID, mode always',
    ]);
    assert.deepEqual(got.report.passed, without('bypass'));
  });

  test('no actor may bypass at all', async () => {
    const { state, dir } = await world(actors());
    assert.deepEqual((await check(state, dir)).found, []);
  });

  test('a token that is shown no list: the field is not there, nothing is said of it but in the report, and that is not a pass', async () => {
    const { state, dir } = await world((s) => { s.rulesets.set(4101, ruleset(4101, { actors: undefined })); });
    const got = await check(state, dir);
    assert.deepEqual(got.found, []);
    assert.equal(got.code, 0);
    assert.deepEqual(got.report.passed, without('bypass'));
    assert.deepEqual(got.report.notLookedAt.map(({ topic, why }) => ({ topic, why })), [{ topic: 'bypass', why: 'ruleset 4101: the token cannot see the bypass list' }]);
    assert.match(got.report.notLookedAt[0].text, /^not looked at: who may bypass the ruleset \(ruleset 4101: the token cannot see the bypass list\)\. The token of a workflow is not shown the bypass list/);
  });

  test('a ruleset that could not be read is not the same as one that was read without its list: the first is a notice, the second is not', async () => {
    const { state, dir } = await world((s) => {
      s.rules = [...others(4101), requiring(4101), requiring(4200)];
      s.rulesets.set(4101, ruleset(4101, { actors: undefined }));
    });
    const got = await check(state, dir);
    assert.deepEqual(got.found, ['not-checked bypass: ruleset 4200: GET /repos/example/repo/rulesets/4200 answered 404: {"message":"Not Found","documentation_url":"https://docs.github.com/rest","status":"404"}']);
    assert.deepEqual(got.report.notLookedAt.map(({ topic, why }) => ({ topic, why })), [{ topic: 'bypass', why: 'ruleset 4101: the token cannot see the bypass list' }]);
  });

  test('a ruleset that is not there, or is not what the check needs', async () => {
    const gone = await world((s) => { s.rulesets.delete(4101); });
    assert.match((await check(gone.state, gone.dir)).found[0], /^not-checked bypass: ruleset 4101: GET \/repos\/example\/repo\/rulesets\/4101 answered 404/);
    for (const body of [{ id: 4101 }, { name: 'x', bypass_actors: 'x' }, { name: 'x', bypass_actors: [{ actor_type: 'Team', bypass_mode: 'always', actor_id: '5' }] }, { name: 'x', bypass_actors: [{ actor_type: 'Team', actor_id: 5 }] }, { name: 'x', bypass_actors: ['x'] }, { name: 'x', bypass_actors: [{ actor_type: 'Team', bypass_mode: 'always', actor_id: 0 }] }]) {
      const { state, dir } = await world((s) => { s.rulesets.set(4101, body); });
      assert.deepEqual((await check(state, dir)).found, ['not-checked bypass: ruleset 4101: the answer about the ruleset 4101 is not what the check needs'], JSON.stringify(body));
    }
  });

  test('the name of a ruleset is cut to eighty characters', async () => {
    const { state, dir } = await world(actors(actor('Team', 9, 'always')));
    state.rulesets.get(4101).name = 'n'.repeat(120);
    assert.deepEqual((await check(state, dir)).found, [`bypass-always ${'n'.repeat(80)}: Team 9, mode always`]);
  });

  test('at most ten rulesets are read, and the others are said not to have been', async () => {
    const { state, dir } = await world((s) => {
      s.rules = [];
      for (let id = 5001; id <= 5012; id++) {
        s.rules.push(requiring(id));
        s.rulesets.set(id, ruleset(id));
      }
    });
    const got = await check(state, dir);
    assert.equal(state.requests.filter((request) => /rulesets\//.test(request.path)).length, 10);
    assert.deepEqual(got.found, ['not-checked bypass: ruleset 5011: not read; ruleset 5012: not read']);
  });

  test('a ruleset of an organisation, as the rules name it, is read from the repository', async () => {
    const { state, dir } = await world((s) => { s.rules = [...others(4101), { ...requiring(4101), ruleset_source_type: 'Organization', ruleset_source: 'example' }]; });
    assert.deepEqual((await check(state, dir)).found, []);
    assert.ok(reads(state).includes('GET /repos/example/repo/rulesets/4101'));
  });
});

describe('the accounts of the owners', () => {
  test('a login that is another one, an ID that no account has, and a login that differs in its capitals only', async () => {
    const { state, dir } = await world((s) => { s.users = new Map([[1001, 'carol'], [1002, 'BOB']]); });
    assert.deepEqual((await check(state, dir)).found, ['owner-mismatch alice/1001: GitHub says carol']);
    const gone = await world((s) => { s.users.delete(1002); });
    assert.deepEqual((await check(gone.state, gone.dir)).found, ['owner-mismatch bob/1002: no account has this ID']);
  });

  test('an application has a login with [bot] in it, and is not the owner whose ID it has', async () => {
    const { state, dir } = await world((s) => { s.users.set(1002, 'github-actions[bot]'); });
    assert.deepEqual((await check(state, dir)).found, ['owner-mismatch bob/1002: GitHub says github-actions[bot]']);
  });

  test('an answer that is not what the check needs: a login that is not a login, no login, and the account of another ID', async () => {
    for (const body of [{ login: 'a b', id: 1001 }, { login: 'x\ny', id: 1001 }, { id: 1001 }, { login: 7, id: 1001 }, { login: 'alice', id: 1002 }, { login: 'alice' }, ['alice'], { login: 'a'.repeat(40), id: 1001 }, { login: '-alice', id: 1001 }]) {
      const { state, dir } = await world();
      state.fault = (entry) => (entry.path === '/user/1001' ? { status: 200, body } : undefined);
      assert.deepEqual((await check(state, dir)).found, ['not-checked accounts: alice/1001: the answer about the account 1001 is not what the check needs'], JSON.stringify(body));
    }
  });

  test('a login of one character, of thirty-nine, one that starts with a digit and one with capitals and a hyphen is a login; of forty, with an underscore or a bracket that is not [bot] is not', async () => {
    const accepted = ['a', 'a'.repeat(39), '1abc', 'A1-b', '9'];
    for (const login of accepted) {
      const { state, dir } = await world((s) => { s.users = new Map([[1001, login]]); });
      write(dir, '.github/record-keeper/settings.yml', `owners: ["${login}/1001"]\napprovals: 1\n`);
      assert.deepEqual((await check(state, dir)).found, [], login.slice(0, 12));
    }
    for (const login of ['a'.repeat(40), '-a', '_a', 'a_b', 'a b', 'a[bot', 'a[bot]x', '[bot]', '', 'a.b', 'a\nb']) {
      const { state, dir } = await world((s) => { s.users = new Map([[1001, login]]); });
      write(dir, '.github/record-keeper/settings.yml', 'owners: [alice/1001]\napprovals: 1\n');
      assert.deepEqual((await check(state, dir)).found, ['not-checked accounts: alice/1001: the answer about the account 1001 is not what the check needs'], login.slice(0, 12));
    }
  });

  test('an account that is not there is not there even when the answer says nothing that is JSON', async () => {
    for (const body of ['', 'Not Found', '<html>no</html>']) {
      const { state, dir } = await world();
      state.fault = (entry) => (entry.path === '/user/1002' ? { status: 404, body } : undefined);
      assert.deepEqual((await check(state, dir)).found, ['owner-mismatch bob/1002: no account has this ID'], JSON.stringify(body));
    }
  });

  test('the route that an error names is cut to a hundred and twenty characters', async () => {
    const repo = `${'a'.repeat(60)}/${'b'.repeat(60)}`;
    const { state, dir } = await world((s) => { s.repo = repo; });
    state.fault = (entry) => (entry.path.includes('/rules/') ? { status: 200, body: 'not json' } : undefined);
    const got = await check(state, dir, { argv: ['--repo', repo] });
    const said = got.report.findings.find((finding) => finding.detail.startsWith('rules: ')).detail;
    assert.equal(said, `rules: the answer to /repos/${repo}/rules/branches/main?per_page=100 is not JSON`.replace(/^(rules: the answer to )(.*)( is not JSON)$/, (_, a, route, c) => `${a}${route.slice(0, 120)}${c}`));
    assert.equal(said.length, 'rules: the answer to '.length + 120 + ' is not JSON'.length);
  });

  test('more owners than thirty: thirty are asked about, and the others are said not to have been', async () => {
    const { state, dir } = await world((s) => { for (let id = 3000; id < 3033; id++) s.users.set(id, `o${id}`); });
    const owners = Array.from({ length: 33 }, (_, i) => `o${3000 + i}/${3000 + i}`);
    write(dir, '.github/record-keeper/settings.yml', `owners: [${owners.join(', ')}]\napprovals: 2\n`);
    const got = await check(state, dir);
    assert.equal(state.requests.filter((request) => request.path.startsWith('/user/')).length, 30);
    assert.deepEqual(got.found, ['not-checked accounts: 3 more owners']);
  });

  test('no owner, or no settings: nobody is asked about', async () => {
    const { state, dir } = await world();
    write(dir, '.github/record-keeper/settings.yml', 'approvals: 1\n');
    await check(state, dir);
    assert.equal(state.requests.some((request) => request.path.startsWith('/user/')), false);
  });
});

describe('the pinned release', () => {
  test('the manifest is sent on once, to the same server, without the token', async () => {
    const { state, dir } = await world((s) => { s.redirect = true; });
    const got = await check(state, dir);
    assert.deepEqual(got.found, []);
    const blob = state.requests.find((request) => request.path.startsWith('/blob/'));
    assert.ok(blob);
    assert.equal(blob.authorization, undefined);
  });

  test('a manifest that is sent to another host is not followed', async () => {
    const { state, dir } = await world((s) => { s.redirect = 'http://127.0.0.1:9/x'; });
    const got = await check(state, dir);
    assert.deepEqual(got.found, ['not-checked release: the download of the manifest was sent to a place that the updater does not follow: http://127.0.0.1:9/x']);
    assert.ok(!got.asked.some((url) => url.includes(':9/')));
  });

  test('the pinned release is not in the list, is a draft, or its tag is there twice', async () => {
    const lacking = await world((s) => { s.releases = [releaseOf('v1.1.0', FILES, { assetId: 701 })]; });
    assert.deepEqual((await check(lacking.state, lacking.dir)).found, ['manifest-unreadable v1.0.0 is not in the list of releases of example/kit']);
    const draft = await world((s) => { s.releases[0].entry.draft = true; });
    assert.deepEqual((await check(draft.state, draft.dir)).found, ['manifest-unreadable v1.0.0 is not in the list of releases of example/kit']);
    const twice = await world((s) => { s.releases.push(releaseOf('v1.0.0', FILES, { assetId: 701 })); });
    assert.deepEqual((await check(twice.state, twice.dir)).found, ['manifest-unreadable v1.0.0: release-duplicate']);
  });

  test('the pinned release has no manifest asset', async () => {
    const { state, dir } = await world((s) => { s.releases[0].entry.assets = []; });
    assert.deepEqual((await check(state, dir)).found, ['manifest-unreadable v1.0.0 has no release-manifest.json']);
  });

  test('a manifest that the rules of the updater refuse: the refusal is the detail', async () => {
    const refused = [
      ['manifest-tag', { mutate: (m) => { m.tag = 'v9.9.9'; } }],
      ['manifest-commit-moved', { commit: 'b2'.repeat(20), mutate: (m) => { m.commit = 'b2'.repeat(20); } }],
      ['manifest-path', { mutate: (m) => { m.files[0].path = '.github/workflows/evil.yml'; } }],
      ['manifest-schema', { mutate: (m) => { m.schema = 2; } }],
      ['manifest-requires', { mutate: (m) => { m.requires = { secrets: 'x' }; } }],
    ];
    for (const [code, options] of refused) {
      const { state, dir } = await world((s) => { s.releases = [releaseOf('v1.0.0', FILES, options)]; });
      const got = await check(state, dir);
      assert.deepEqual(got.found.filter((line) => line.startsWith('manifest-unreadable')), [`manifest-unreadable v1.0.0: ${code}`], code);
      assert.equal(got.code, 0);
    }
    const notJson = await world((s) => { s.releases[0].text = '{'; });
    assert.deepEqual((await check(notJson.state, notJson.dir)).found, ['manifest-unreadable v1.0.0: manifest-json']);
    const large = await world((s) => { s.releases[0].text = ' '.repeat(1024 * 1024 + 1); });
    assert.deepEqual((await check(large.state, large.dir)).found, ['manifest-unreadable v1.0.0: manifest-large']);
  });

  test('a list of releases in pages: the pinned one is on the third', async () => {
    const { state, dir } = await world((s) => { s.releases = [releaseOf('v1.3.0', FILES, { assetId: 703 }), releaseOf('v1.2.0', FILES, { assetId: 702 }), releaseOf('v1.1.0', FILES, { assetId: 701 }), releaseOf('v1.0.0', FILES, { assetId: 700 })]; s.pageSize = 2; });
    assert.deepEqual((await check(state, dir)).found, []);
    assert.equal(reads(state).filter((line) => /\/releases\?/.test(line)).length, 2);
  });

  test('the release says that up to date is not wanted: a rule that is not strict is fine, and the page that says so is the release\'s', async () => {
    const requires = { ...REQUIRES, rulesets: [{ branch: 'default', checks: [CHECK], 'up-to-date': false }] };
    const { state, dir } = await world((s) => { s.releases = [releaseOf('v1.0.0', FILES, { requires })]; s.rules = [...others(4101), requiring(4101, { strict: false })]; });
    const got = await check(state, dir);
    assert.deepEqual(got.found, []);
    assert.deepEqual(got.report.passed, without('check-strict'));
  });

  test('a release that names no ruleset for the default branch, or none at all: up to date is wanted', async () => {
    for (const rulesets of [[], [{ branch: 'release', checks: [CHECK], 'up-to-date': false }]]) {
      const { state, dir } = await world((s) => { s.releases = [releaseOf('v1.0.0', FILES, { requires: { ...REQUIRES, rulesets } })]; s.rules = [...others(4101), requiring(4101, { strict: false })]; });
      assert.deepEqual((await check(state, dir)).found, ['check-not-strict main']);
    }
  });

  test('a release that does not list the secret: it is not asked for', async () => {
    const { state, dir } = await world((s) => { s.releases = [releaseOf('v1.0.0', FILES, { requires: { ...REQUIRES, secrets: [] } })]; });
    const got = await check(state, dir, { env: { HAS_RECORD_KEEPER_TOKEN: 'false' } });
    assert.deepEqual(got.found, []);
  });

  test('no pin, no read of a release', async () => {
    const { state, dir } = await world();
    const files = installed();
    delete files['.github/record-keeper.yml'];
    const bare = tree(files);
    const got = await check(state, bare);
    assert.deepEqual(got.found, ['pin-missing']);
    assert.equal(state.requests.some((request) => request.path.includes('/example/kit/')), false);
    void dir;
  });
});

describe('the record of the last run of the audit', () => {
  const text = (body) => (s) => { s.lastRun = body; };

  test('it is asked for raw, on the log branch, and what it says is what the audit wrote', async () => {
    const { state, dir } = await world();
    await check(state, dir);
    const request = state.requests.find((item) => item.path.endsWith('/last-run.json'));
    assert.equal(request.accept, 'application/vnd.github.raw+json');
    assert.equal(request.query.get('ref'), 'record-keeper/log');
    assert.equal(request.raw, '/repos/example/repo/contents/last-run.json');
  });

  test('a record that is 48 hours old is alive, and one that is a second older is dead, and the run fails', async () => {
    const alive = await world(text(lastRunText(hoursAgo(48))));
    assert.deepEqual((await check(alive.state, alive.dir)).found, []);
    const dead = await world(text(lastRunText(new Date(NOW - 48 * 3600 * 1000 - 1000).toISOString().replace('.000Z', 'Z'))));
    const got = await check(dead.state, dead.dir);
    assert.equal(got.code, 1);
    assert.deepEqual(got.found, ['audit-dead the last run was at 2026-11-16T11:59:59Z, more than two days ago']);
    assert.deepEqual(got.report.passed, without('audit'));
  });

  test('a record of exactly 64 KiB is read, and one byte more is not', async () => {
    const padded = (size) => `${lastRunText(hoursAgo(1)).trimEnd()}${' '.repeat(size - lastRunText(hoursAgo(1)).trimEnd().length)}`;
    const exact = await world(text(padded(64 * 1024)));
    assert.deepEqual((await check(exact.state, exact.dir)).found, []);
    const over = await world(text(padded(64 * 1024 + 1)));
    assert.deepEqual((await check(over.state, over.dir)).found, ['audit-record-unreadable larger than 64 KiB']);
  });

  test('bytes that are not UTF-8 inside a string of the record are not a record, though they would be read as a character that stands for them', async () => {
    const { state, dir } = await world();
    state.lastRun = Buffer.concat([Buffer.from(`{"at":"${hoursAgo(1)}","head":"`), Buffer.from([0xff, 0xfe]), Buffer.from('"}\n')]);
    assert.deepEqual((await check(state, dir)).found, ['audit-record-unreadable not JSON in UTF-8']);
  });

  test('what else the record says is not read: more keys, fewer keys, a line that does not end', async () => {
    for (const body of [lastRunText(hoursAgo(1), { more: [1, 2], head: null }), `{"at":"${hoursAgo(1)}"}`, `{"at":"${hoursAgo(1)}"}\n\n`, JSON.stringify({ at: hoursAgo(1) }, null, 2)]) {
      const { state, dir } = await world(text(body));
      assert.deepEqual((await check(state, dir)).found, [], body);
    }
  });

  test('a record that is not a record: not JSON, not an object, no time, a time that is not a time', async () => {
    const bad = [
      ['', 'not JSON in UTF-8'], ['{', 'not JSON in UTF-8'], ['nope\n', 'not JSON in UTF-8'], [`\ufeff${lastRunText(hoursAgo(1))}`, 'not JSON in UTF-8'],
      ['[]', 'not an object with an at'], ['null', 'not an object with an at'], ['"2026-11-18T09:00:00Z"', 'not an object with an at'], ['{"head":"x"}', 'not an object with an at'],
      [`{"at":${NOW}}`, 'at is not a UTC time'], ['{"at":null}', 'at is not a UTC time'], ['{"at":"2026-11-18T09:00:00+00:00"}', 'at is not a UTC time'], ['{"at":"2026-02-30T09:00:00Z"}', 'at is not a UTC time'], ['{"at":["2026-11-18T09:00:00Z"]}', 'at is not a UTC time'],
      [`{"at":"${'x'.repeat(70 * 1024)}"}`, 'larger than 64 KiB'],
    ];
    for (const [body, why] of bad) {
      const { state, dir } = await world(text(body));
      const got = await check(state, dir);
      assert.deepEqual(got.found, [`audit-record-unreadable ${why}`], JSON.stringify(body.slice(0, 40)));
      assert.equal(got.code, 0);
      assert.deepEqual(got.report.passed, without('audit'));
    }
  });

  test('bytes that are not UTF-8 are not a record', async () => {
    const { state, dir } = await world();
    state.lastRun = Buffer.from([0x7b, 0x22, 0x61, 0x74, 0x22, 0x3a, 0xff, 0x7d]);
    assert.deepEqual((await check(state, dir)).found, ['audit-record-unreadable not JSON in UTF-8']);
  });

  test('a time in the future is a warning, and five minutes ahead is only the clock of another runner', async () => {
    const ahead = (ms) => new Date(NOW + ms).toISOString().replace('.000Z', 'Z');
    const near = await world(text(lastRunText(ahead(5 * 60 * 1000))));
    assert.deepEqual((await check(near.state, near.dir)).found, []);
    const far = await world(text(lastRunText(ahead(5 * 60 * 1000 + 1000))));
    assert.deepEqual((await check(far.state, far.dir)).found, ['audit-record-future 2026-11-18T12:05:01Z']);
  });

  test('no record, and the audit workflow has been on the default branch for three days: the audit is dead, and the history is read for its age', async () => {
    const { state, dir } = await world((s) => { s.lastRun = null; s.commits = [commitOf(hoursAgo(60)), commitOf(hoursAgo(72))]; });
    const got = await check(state, dir);
    assert.equal(got.code, 1);
    assert.deepEqual(got.found, [`audit-dead there is no record of a run, and the audit workflow has been in the repository since ${hoursAgo(72)}`]);
    assert.deepEqual(reads(state).slice(-2), [
      'GET /repos/example/repo/contents/last-run.json?ref=record-keeper%2Flog',
      'GET /repos/example/repo/commits?sha=main&path=.github%2Fworkflows%2Frecords-audit.yml&per_page=100&page=1',
    ]);
  });

  test('no record, and a workflow that is a day old: a notice, and the run does not fail', async () => {
    const { state, dir } = await world((s) => { s.lastRun = null; s.commits = [commitOf(hoursAgo(24))]; });
    const got = await check(state, dir);
    assert.equal(got.code, 0);
    assert.deepEqual(got.found, [`audit-not-yet there is no record of a run yet, and the audit workflow is on the default branch since ${hoursAgo(24)}`]);
    assert.equal(got.report.findings[0].severity, 'notice');
  });

  test('no record, and no commit of the default branch touches the workflow', async () => {
    const { state, dir } = await world((s) => { s.lastRun = null; s.commits = []; });
    assert.deepEqual((await check(state, dir)).found, ['audit-not-yet there is no record of a run, and the audit workflow is not on the default branch yet']);
  });

  test('the oldest commit is the last of the last page: two hundred and fifty commits, and exactly one hundred', async () => {
    const many = await world((s) => { s.lastRun = null; s.commits = Array.from({ length: 250 }, (_, i) => commitOf(new Date(NOW - (i + 1) * 3600 * 1000).toISOString().replace('.000Z', 'Z'))); });
    const got = await check(many.state, many.dir);
    assert.deepEqual(got.found, ['audit-dead there is no record of a run, and the audit workflow has been in the repository since 2026-11-08T02:00:00Z']);
    assert.deepEqual(reads(many.state).filter((line) => /commits/.test(line)).map((line) => line.slice(-6)), ['page=1', 'page=2', 'page=3']);
    const exact = await world((s) => { s.lastRun = null; s.commits = Array.from({ length: 100 }, (_, i) => commitOf(new Date(NOW - (i + 1) * 3600 * 1000).toISOString().replace('.000Z', 'Z'))); });
    const again = await check(exact.state, exact.dir);
    assert.deepEqual(again.found, ['audit-dead there is no record of a run, and the audit workflow has been in the repository since 2026-11-14T08:00:00Z']);
    assert.equal(reads(exact.state).filter((line) => /commits/.test(line)).length, 2);
  });

  test('more than five hundred commits touch the workflow: the age is not known', async () => {
    const { state, dir } = await world((s) => { s.lastRun = null; s.commits = Array.from({ length: 700 }, () => commitOf(hoursAgo(100))); });
    const got = await check(state, dir);
    assert.deepEqual(got.found, ['not-checked age: more than 500 commits touch .github/workflows/records-audit.yml']);
    assert.equal(reads(state).filter((line) => /commits/.test(line)).length, 5);
  });

  test('a history that is not what the check needs, and one that cannot be read', async () => {
    for (const commits of [[{ sha: 'x' }], [{ commit: { committer: {} } }], [{ commit: { committer: { date: 5 } } }]]) {
      const { state, dir } = await world((s) => { s.lastRun = null; s.commits = commits; });
      assert.deepEqual((await check(state, dir)).found, ['not-checked age: the answer about the history of the audit workflow is not what the check needs']);
    }
    const objectBody = await world((s) => { s.lastRun = null; });
    objectBody.state.fault = (entry) => (entry.path.endsWith('/commits') ? { status: 200, body: { message: 'x' } } : undefined);
    assert.deepEqual((await check(objectBody.state, objectBody.dir)).found, ['not-checked age: the answer about the history of the audit workflow is not what the check needs']);
    const failed = await world((s) => { s.lastRun = null; });
    failed.state.fault = (entry) => (entry.path.endsWith('/commits') ? { status: 403 } : undefined);
    assert.match((await check(failed.state, failed.dir)).found[0], /^not-checked age: GET \/repos\/example\/repo\/commits\?.* answered 403/);
  });

  test('a date that is not a time is no age', async () => {
    const { state, dir } = await world((s) => { s.lastRun = null; s.commits = [commitOf('yesterday')]; });
    assert.deepEqual((await check(state, dir)).found, ['not-checked age: the date of the first commit is not a UTC time']);
  });

  test('the history is asked for only when there is no record and the audit workflow is a file', async () => {
    const withRecord = await world();
    await check(withRecord.state, withRecord.dir);
    assert.equal(withRecord.state.requests.some((request) => request.path.endsWith('/commits')), false);
    const noWorkflow = await world((s) => { s.lastRun = null; });
    const files = installed();
    delete files['.github/workflows/records-audit.yml'];
    const got = await check(noWorkflow.state, tree(files));
    assert.equal(noWorkflow.state.requests.some((request) => request.path.endsWith('/commits')), false);
    assert.ok(got.found.includes('audit-workflow-missing'));
    assert.equal(got.code, 0);
  });

  test('a record that cannot be read now, and a record that is not there because the log branch is not', async () => {
    const failed = await world();
    failed.state.fault = (entry) => (entry.path.endsWith('/last-run.json') ? { status: 500 } : undefined);
    assert.equal((await check(failed.state, failed.dir)).found.length, 1);
    assert.equal(failed.state.requests.some((request) => request.path.endsWith('/commits')), false, 'a read that failed is not a record that is not there');
    const noBranch = await world((s) => { s.lastRun = null; s.commits = [commitOf(hoursAgo(1))]; });
    assert.equal((await check(noBranch.state, noBranch.dir)).found[0].startsWith('audit-not-yet'), true);
  });
});

const root = new URL('..', import.meta.url).pathname;
/** The working tree of an installation whose integrity workflow is the real one: it starts on pull_request_target. */
const withIntegrity = (extra = {}) => tree({ ...installed(), [INTEGRITY]: fs.readFileSync(path.join(root, 'templates/workflows/records-integrity.yml'), 'utf8'), ...extra });
const POLICIES = 'GET /repos/example/repo/actions/policies?has_parents=true&per_page=100';

describe('the Actions policies of a public repository whose integrity workflow starts on pull_request_target', () => {
  /** A world with the policies that the test gives, and a tree with the real integrity workflow. */
  async function policed(policies, change) {
    const state = healthy();
    state.policies = policies;
    if (change) change(state);
    await serve(state);
    return { state, dir: withIntegrity() };
  }
  const asked = (state) => state.requests.filter((request) => request.path.endsWith('/actions/policies') || request.path.includes('/actions/policies/'));

  test('one request for the list, after the rules and before the owners, with the version of the API that has the policies and no other request with it', async () => {
    const { state, dir } = await policed([policyOf(21201, { include: [INTEGRITY, '.github/workflows/records-setup-check.yml'] })]);
    const got = await check(state, dir);
    assert.equal(got.code, 0);
    assert.deepEqual(got.found, []);
    assert.deepEqual(got.report.passed, ['settings', 'owners', 'owner-accounts', 'codeowners', 'check-required', 'check-strict', 'bypass', 'actions-policy', 'pin', 'manifest', 'managed-files', 'secret', 'audit-workflow', 'audit']);
    assert.deepEqual(reads(state).slice(0, 6), [
      'GET /repos/example/repo',
      'GET /repos/example/repo/rules/branches/main?per_page=100',
      'GET /repos/example/repo/branches/main',
      'GET /repos/example/repo/rulesets/4101',
      `${POLICIES}`,
      'GET /user/1001',
    ]);
    const policy = asked(state);
    assert.equal(policy.length, 1, 'the policies are not read one by one');
    assert.equal(policy[0].apiVersion, '2026-03-10');
    assert.equal(policy[0].authorization, `Bearer ${TOKEN}`);
    assert.equal(policy[0].accept, 'application/vnd.github+json');
    assert.equal(policy[0].userAgent, 'record-keeper-setup-check');
    for (const request of state.requests.filter((item) => item !== policy[0])) assert.equal(request.apiVersion, '2022-11-28', request.path);
  });

  test('the list has no conditions and no rules, and the check does not need them: a policy for another workflow is still an active policy', async () => {
    const { state, dir } = await policed([policyOf(7, { include: ['.github/workflows/other.yml'], events: ['push'] })]);
    const got = await check(state, dir);
    assert.deepEqual(got.found, []);
    assert.ok(got.report.passed.includes('actions-policy'));
    assert.ok(!JSON.stringify(state.requests).includes('policies/7'));
  });

  test('no policy at all: the finding, a warning that does not fail the run, with the annotation of Actions', async () => {
    const { state, dir } = await policed([]);
    const got = await check(state, dir);
    assert.equal(got.code, 0);
    assert.deepEqual(got.found, [`pull-request-target-blocked ${INTEGRITY}`]);
    assert.equal(got.report.findings[0].severity, 'warning');
    assert.ok(!got.report.passed.includes('actions-policy'));
    const plain = await check(state, dir, { json: false });
    assert.match(plain.stdout, /^::warning title=pull-request-target-blocked::GitHub blocks the event pull_request_target in a public repository that has no active Actions policy, and this repository has none, so \.github\/workflows\/records-integrity\.yml cannot start\. /m);
    assert.match(plain.stdout, /setup check: 0 errors, 1 warning, 0 notices\n$/);
  });

  test('only disabled policies: the same finding; a policy in evaluate mode: nothing is said, and it is looked at', async () => {
    const disabled = await policed([policyOf(7, { enforcement: 'disabled' }), policyOf(9, { enforcement: 'disabled' })]);
    assert.deepEqual((await check(disabled.state, disabled.dir)).found, [`pull-request-target-blocked ${INTEGRITY}`]);
    const evaluating = await policed([policyOf(7, { enforcement: 'evaluate' })]);
    const got = await check(evaluating.state, evaluating.dir);
    assert.deepEqual(got.found, []);
    assert.deepEqual(got.report.notLookedAt.map((item) => [item.topic, item.why]), [['actions policy', 'policy 7 is in evaluate mode']]);
    assert.ok(!got.report.passed.includes('actions-policy'));
  });

  test('a repository that is not public is not asked, and neither is one that does not say, and neither is a repository with no such workflow', async () => {
    for (const change of [(s) => { s.private = true; }, (s) => { s.private = true; s.visibility = 'internal'; }, (s) => { s.private = true; s.visibility = 'private'; }, (s) => { s.visibility = 'private'; }, (s) => { delete s.private; }]) {
      const { state, dir } = await policed([], change);
      const got = await check(state, dir);
      assert.deepEqual(asked(state), []);
      assert.ok(!got.found.some((line) => line.startsWith('pull-request-target-blocked')), got.found.join('|'));
      assert.ok(!got.report.passed.includes('actions-policy'));
      assert.deepEqual(got.report.notLookedAt, []);
    }
    const open = await policed([], (s) => { s.visibility = 'public'; });
    assert.deepEqual((await check(open.state, open.dir)).found, [`pull-request-target-blocked ${INTEGRITY}`]);
    const none = healthy();
    none.policies = [];
    await serve(none);
    const got = await check(none, tree());
    assert.deepEqual(asked(none), []);
    assert.deepEqual(got.found, []);
  });

  test('a repository that could not be read, and --local: nothing is asked about the policies', async () => {
    const { state, dir } = await policed([]);
    state.fault = (entry) => (entry.path === '/repos/example/repo' ? { status: 502 } : undefined);
    const failed = await check(state, dir);
    assert.deepEqual(asked(state), []);
    assert.ok(failed.found.some((line) => line.startsWith('not-checked repository')));
    const local = await policed([]);
    await check(local.state, local.dir, { argv: ['--local'] });
    assert.deepEqual(local.state.requests, []);
  });

  for (const status of [401, 403, 404, 422]) {
    test(`a ${status} for the list is a refusal: not looked at, no notice, no finding, no pass, and the run is silent in Actions`, async () => {
      const { state, dir } = await policed([policyOf(7)], (s) => { s.fault = (entry) => (entry.path.endsWith('/actions/policies') ? { status, body: { message: 'Resource not accessible by integration' } } : undefined); });
      const got = await check(state, dir);
      assert.equal(got.code, 0, got.stderr);
      assert.deepEqual(got.found, []);
      assert.deepEqual(got.report.notLookedAt.map((item) => item.topic), ['actions policy']);
      assert.equal(got.report.notLookedAt[0].why, `${POLICIES} answered ${status}`);
      assert.ok(!got.report.passed.includes('actions-policy'));
      assert.equal(asked(state).length, 1, 'a refusal is not repeated');
      const quiet = await check(state, dir, { json: false });
      assert.equal(quiet.stdout, 'setup check: 0 errors, 0 warnings, 0 notices\n');
    });
  }

  test('the headers of the limit of requests make a 403 a failure and nothing else one: a 404 or a 401 that carries them is still a refusal', async () => {
    for (const status of [401, 404, 422]) {
      const { state, dir } = await policed([policyOf(7)], (s) => { s.fault = (entry) => (entry.path.endsWith('/actions/policies') ? { status, body: { message: 'x' }, headers: { 'x-ratelimit-remaining': '0', 'retry-after': '30' } } : undefined); });
      const got = await check(state, dir);
      assert.deepEqual(got.found, [], String(status));
      assert.deepEqual(got.report.notLookedAt.map((item) => item.topic), ['actions policy']);
    }
  });

  test('a repository that has no such endpoint is the same as a refusal', async () => {
    const { state, dir } = await policed(null);
    const got = await check(state, dir);
    assert.deepEqual(got.found, []);
    assert.deepEqual(got.report.notLookedAt.map((item) => item.topic), ['actions policy']);
  });

  for (const [what, fault, pattern] of [
    ['a 500, three times', { status: 500, body: { message: 'Server Error' } }, /answered 500/],
    ['a 400, which is what a version of the API that does not exist gets', { status: 400, body: { message: 'Not supported' } }, /answered 400/],
    ['a 429', { status: 429, body: { message: 'slow down' } }, /answered 429/],
    ['a 302', { status: 302, body: '', headers: { location: 'http://127.0.0.1:9/elsewhere' } }, /answered 302/],
    ['a 403 that says the limit is used up', { status: 403, body: { message: 'rate limit' }, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1795003300' } }, /answered 403: the rate limit is used up/],
    ['a 403 that asks to wait', { status: 403, body: { message: 'secondary rate limit' }, headers: { 'retry-after': '30' } }, /answered 403: GitHub asks to wait/],
    ['an answer that is not JSON', { status: 200, body: 'not json' }, /is not JSON/],
  ]) {
    test(`${what} is a failure and not a refusal: a notice that says so, no finding and no pass`, async () => {
      const { state, dir } = await policed([policyOf(7)], (s) => { s.fault = (entry) => (entry.path.endsWith('/actions/policies') ? fault : undefined); });
      const got = await check(state, dir);
      assert.equal(got.code, 0);
      const notices = got.report.findings.filter((finding) => finding.code === 'not-checked' && finding.detail.startsWith('actions policy: '));
      assert.equal(notices.length, 1, got.found.join(' | '));
      assert.match(notices[0].detail, pattern);
      assert.deepEqual(got.report.findings.filter((finding) => finding.severity !== 'notice'), []);
      assert.deepEqual(got.report.notLookedAt, []);
      assert.ok(!got.report.passed.includes('actions-policy'));
      assert.ok(!got.asked.some((url) => !url.startsWith(state.url)), 'a redirect is never followed');
    });
  }

  test('a server error that goes away is repeated like every other read', async () => {
    const { state, dir } = await policed([policyOf(7)]);
    let failures = 0;
    state.fault = (entry) => (entry.path.endsWith('/actions/policies') && failures++ < 2 ? { status: 502 } : undefined);
    const got = await check(state, dir);
    assert.deepEqual(got.found, []);
    assert.equal(asked(state).length, 3);
    assert.ok(got.report.passed.includes('actions-policy'));
  });

  test('an answer that is not what the check needs is a failure: a notice', async () => {
    for (const body of [[], { policies: {} }, { total_count: 1 }, { policies: [null] }, { policies: [{ id: 0, enforcement: 'active' }] }, { policies: [{ id: '7', enforcement: 'active' }] }, { policies: [{ id: 7, enforcement: 'paused' }] }, { policies: [{ id: 7 }] }, null]) {
      const { state, dir } = await policed([policyOf(7)], (s) => { s.fault = (entry) => (entry.path.endsWith('/actions/policies') ? { status: 200, body } : undefined); });
      const got = await check(state, dir);
      assert.deepEqual(got.found, ['not-checked actions policy: the answer about the Actions policies is not what the check needs'], JSON.stringify(body));
    }
  });

  test('the list is read page after page, and one policy that is active is enough wherever it stands', async () => {
    const many = [...Array.from({ length: 4 }, (_, n) => policyOf(100 + n, { enforcement: 'disabled' })), policyOf(300)];
    const { state, dir } = await policed(many, (s) => { s.pageSize = 2; });
    const got = await check(state, dir);
    assert.deepEqual(got.found, []);
    assert.equal(asked(state).length, 3);
    assert.ok(got.report.passed.includes('actions-policy'));
    const none = await policed(many.map((policy) => ({ ...policy, enforcement: 'disabled' })), (s) => { s.pageSize = 2; });
    assert.deepEqual((await check(none.state, none.dir)).found, [`pull-request-target-blocked ${INTEGRITY}`]);
    assert.equal(asked(none.state).length, 3);
  });

  test('more than five pages of policies are a failure: a notice', async () => {
    const many = Array.from({ length: 12 }, (_, n) => policyOf(100 + n, { enforcement: 'disabled' }));
    const { state, dir } = await policed(many, (s) => { s.pageSize = 2; });
    const got = await check(state, dir);
    assert.deepEqual(got.found, ['not-checked actions policy: more than 5 pages of Actions policies']);
  });

  // a list that never ends is stopped by the timeout of the test: a program that follows it for ever fails the test and does not hang it
  test('a list that points back to a page that was read is a failure, and so is a long name of a repository in a message that is cut', { timeout: 20000 }, async () => {
    const { state, dir } = await policed([policyOf(7)]);
    state.fault = (entry) => (entry.path.endsWith('/actions/policies') ? { status: 200, body: { policies: [{ id: 7, enforcement: 'disabled' }] }, headers: { link: `<${state.url}${entry.raw}${entry.search}>; rel="next"` } } : undefined);
    const got = await check(state, dir);
    assert.deepEqual(got.found, ['not-checked actions policy: the link to the next page goes back to a page that was read']);
    assert.equal(asked(state).length, 1);
    // a second page that points back to itself
    const second = await policed([policyOf(7)]);
    second.state.fault = (entry) => (entry.path.endsWith('/actions/policies')
      ? { status: 200, body: { policies: [{ id: 7, enforcement: 'disabled' }] }, headers: { link: `<${second.state.url}${entry.raw}?has_parents=true&per_page=100&page=2>; rel="next"` } } : undefined);
    assert.deepEqual((await check(second.state, second.dir)).found, ['not-checked actions policy: the link to the next page goes back to a page that was read']);
    assert.equal(asked(second.state).length, 2);
    // the name of the repository may be 201 characters, and a message says no more than 120 of the address
    const long = `${'a'.repeat(100)}/${'b'.repeat(100)}`;
    const other = healthy();
    other.repo = long;
    other.source = 'example/kit';
    other.rules = [...others(4101, long), requiring(4101, { repo: long })];
    other.rulesets = new Map([[4101, ruleset(4101, { repo: long })]]);
    other.policies = [];
    other.fault = (entry) => (entry.path.endsWith('/actions/policies') ? { status: 403 } : undefined);
    await serve(other);
    const refused = await check(other, withIntegrity(), { argv: ['--repo', long] });
    const route = `/repos/${long}/actions/policies?has_parents=true&per_page=100`;
    assert.ok(route.length > 120);
    assert.deepEqual(refused.report.notLookedAt.map((item) => item.why), [`GET ${route.slice(0, 120)} answered 403`]);
  });

  test('the token goes only to the API, and the secret of the updater is never sent', async () => {
    const { state, dir } = await policed([policyOf(7)]);
    const got = await check(state, dir, { env: { RECORD_KEEPER_TOKEN: SECRET }, json: false });
    assert.equal(got.code, 0);
    for (const request of state.requests) assert.ok(!JSON.stringify(request.headers).includes(SECRET));
    assert.ok(got.asked.every((url) => url.startsWith(state.url)));
  });

  test('a pull request is told the finding too, and the events of a workflow are not asked about', async () => {
    const { state, dir } = await policed([]);
    const got = await check(state, dir, { env: { GITHUB_EVENT_NAME: 'pull_request', GITHUB_BASE_REF: 'main' } });
    assert.deepEqual(got.found, [`pull-request-target-blocked ${INTEGRITY}`]);
    assert.equal(EVENTS.length, 36);
  });
});

void COMMIT;
