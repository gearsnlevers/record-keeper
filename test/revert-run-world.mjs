// The world of the tests of the revert writer (docs/revert.md, "The part that opens the pull request (slice 4)"): git histories made with `git fast-import` from the cases of
// test/fixtures/revert, a local server that plays GitHub, a bare repository as `origin`, a wrapper of git, and the checks that every run has to pass. It was moved out of
// revert-run.test.mjs as it was; the files revert-run.test.mjs and revert-write-fixtures.test.mjs use it. This file holds no test. Nothing here reaches the network, writes to
// the real repository or reads the real home; every repository and every wrapper of git is made in a folder of its own.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { audit, findAdoption, planReverts, readEvidence } from '../record-keeper.mjs';
import { BODY_LIMIT, CAP, runCli } from '../revert.mjs';

export const root = fileURLToPath(new URL('..', import.meta.url));
export const program = path.join(root, 'revert.mjs');
export const { cases } = JSON.parse(fs.readFileSync(path.join(root, 'test/fixtures/revert/cases.json'), 'utf8'));
export const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'record-keeper-revert-run-'));
export const servers = [];
export const asked = [];
after(() => {
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
  fs.rmSync(scratch, { recursive: true, force: true });
});

// A request that is not for this machine is a mistake of the test, or of the program.
export const guardedFetch = (url, init) => {
  const { hostname } = new URL(url);
  asked.push(String(url));
  if (hostname !== '127.0.0.1') throw new Error(`a test made a request to ${url}`);
  return globalThis.fetch(url, init);
};

// ---- git ---------------------------------------------------------------------------------------------------------------------------------

export const READ = 'ghs_ReadTokenForTheTests0123456789abcdef';
export const WRITE = 'ghp_WriteTokenForTheTests0123456789abcdef';
export const HEADER = Buffer.from(`x-access-token:${WRITE}`).toString('base64');
export const CLEAN = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_') && !name.startsWith('GITHUB_') && name !== 'RECORD_KEEPER_TOKEN'));
export const GIT_ENV = { ...CLEAN, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
export const IDENTITY = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
export const REAL_GIT = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
export const git = (cwd, args, input, env = {}) => {
  const result = spawnSync(REAL_GIT, args, { cwd, input, env: { ...GIT_ENV, ...IDENTITY, ...env }, maxBuffer: 1 << 28 });
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.toString('utf8').trim();
};
export const data = (text) => Buffer.concat([Buffer.from(`data ${Buffer.byteLength(text)}\n`), Buffer.from(text), Buffer.from('\n')]);
export const bytes = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));
export const BOT = 'github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com>';

/** A path as `git fast-import` reads it: as it is, or in quotes when it begins with a quote or holds a line feed. */
export function quoted(entryPath) {
  if (!entryPath.startsWith('"') && !entryPath.includes('\n')) return Buffer.from(entryPath);
  let out = '"';
  for (const byte of Buffer.from(entryPath)) {
    const c = String.fromCharCode(byte);
    out += c === '"' ? '\\"' : c === '\\' ? '\\\\' : c === '\n' ? '\\n' : c === '\t' ? '\\t' : byte >= 0x20 && byte < 0x7f ? c : `\\${byte.toString(8).padStart(3, '0')}`;
  }
  return Buffer.from(`${out}"`);
}

export const GITLINK = '0123456789012345678901234567890123456789';
/** What a commit does to the tree of its first parent: a path that is written takes the place of what is in its way. */
export function applyChanges(tree, changes) {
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

export function stream(label, tree, message, parents) {
  const out = [Buffer.from(`commit refs/heads/${label}\ncommitter T <t@example.com> 0 +0000\n`), data(message)];
  if (parents.length > 0) out.push(Buffer.from(`from refs/heads/${parents[0]}\n`));
  out.push(Buffer.from('deleteall\n'));
  for (const [entryPath, [mode, content]] of [...tree].sort((a, b) => bytes(a[0], b[0]))) {
    if (mode === '160000') out.push(Buffer.from(`M 160000 ${content} `), quoted(entryPath), Buffer.from('\n'));
    else out.push(Buffer.from('M '), Buffer.from(`${mode} inline `), quoted(entryPath), Buffer.from('\n'), data(content));
  }
  return Buffer.concat(out);
}

// ---- the histories: a base that adopted the kit, and the commits that follow -----------------------------------------------------------------

export const BASE_CASE = cases.find((item) => item.id === 'a16-workflow-pushed');
export const SETTINGS_PATH = '.github/record-keeper/settings.yml';
export const OWNERS = 'owners: [alice/1001, bob/1002]\napprovals: 1\n';
export const ON = `${OWNERS}revert: pull-request\n`;
/** The files of the adoption (records, the index, the pin, the workflows), with the settings file that a test gives; the same files as the cases of the plan. */
export const baseChanges = (settings) => BASE_CASE.commits[0].changes.map((change) => (change.write === SETTINGS_PATH ? { ...change, content: settings } : change));

let made = 0;
export const folder = (name) => {
  const dir = path.join(scratch, `${name}-${(made += 1)}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};
export const quiet = ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false'];

/**
 * A repository with the history that a test gives: the commit `c0` (the adoption, with `settings`) and then one commit for each list of changes of `commits` (`c1`, `c2`, ...).
 * `origin` of the work directory is a bare repository, and the remote has the branch main and nothing else. Returns { ids, remote, work, tip }.
 */
export function world({ commits = [], settings = ON, files = null } = {}) {
  const source = path.join(folder('source'), 'source.git');
  fs.mkdirSync(source);
  git(source, ['init', '-q', '--bare']);
  const trees = new Map();
  const ids = {};
  const labels = ['c0', ...commits.map((_, index) => `c${index + 1}`)];
  const list = [{ id: 'c0', parents: [], changes: files ?? baseChanges(settings) }, ...commits.map((changes, index) => ({ id: `c${index + 1}`, parents: [`c${index}`], changes }))];
  // a content that names an earlier commit of the history: @c1@ is its id, @c1:12@ its first 12 digits
  const fill = (text) => (typeof text === 'string' ? text.replace(/@(c[0-9]+)(?::(12))?@/g, (_, label, cut) => (ids[label] === undefined ? `@${label}@` : ids[label].slice(0, cut === undefined ? undefined : 12))) : text);
  for (const commit of list) {
    const changes = commit.changes.map((change) => ({ ...change, ...(change.content === undefined ? {} : { content: fill(change.content) }), ...(change.target === undefined ? {} : { target: fill(change.target) }) }));
    trees.set(commit.id, applyChanges(commit.parents.length > 0 ? trees.get(commit.parents[0]) : new Map(), changes));
    git(source, ['fast-import', '--quiet'], stream(commit.id, trees.get(commit.id), `commit ${commit.id}`, commit.parents));
    ids[commit.id] = git(source, ['rev-parse', commit.id]);
  }
  const tip = ids[labels.at(-1)];
  git(source, ['update-ref', 'refs/heads/main', tip]);
  git(source, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  for (const label of labels) git(source, ['update-ref', '-d', `refs/heads/${label}`]);
  const remote = path.join(folder('origin'), 'origin.git');
  git(scratch, ['clone', '-q', '--bare', source, remote]);
  const work = path.join(folder('work'), 'work');
  git(scratch, [...quiet, 'clone', '-q', remote, work]);
  return { ids, remote, work, tip, source };
}

/**
 * A case of the plan as a history for `world`: its first commit is the adoption (with the settings of the case and `revert: pull-request` after them), and its other commits follow
 * one another. Only the linear cases are used.
 */
export function fromCase(id) {
  const found = cases.find((item) => item.id === id);
  assert.ok(found, id);
  found.commits.forEach((commit, index) => assert.deepEqual(commit.parents, index === 0 ? [] : [found.commits[index - 1].id], `${id} is not linear`));
  const first = found.commits[0].changes;
  const files = first.some((change) => change.write === SETTINGS_PATH)
    ? first.map((change) => (change.write === SETTINGS_PATH ? { ...change, content: `${change.content}revert: pull-request\n` } : change))
    : [...first, { write: SETTINGS_PATH, content: ON }];
  return { files, commits: found.commits.slice(1).map((commit) => commit.changes) };
}

/** A stray file in the records folder: a commit that the plan offers a revert for (V-05, no act). */
export const stray = (name, content = 'x\n') => [{ write: `docs/decisions/${name}`, content }];
export const strays = (count) => Array.from({ length: count }, (_, index) => stray(`s${String(index + 1).padStart(2, '0')}.txt`));
/** A push that edits a workflow file: A-03 (workflow), with no pull request: the plan offers a revert with the act `workflow`. */
export const workflow = (text = '# edited\n') => [{ write: '.github/workflows/records-audit.yml', content: `name: Records audit\n${text}` }];

// ---- the server that plays GitHub ----------------------------------------------------------------------------------------------------------

export const OWNER = 'o';
export const REPO = 'o/r';
export const gitOf = (remote) => (...args) => git(remote, args);

/**
 * The state of the server: the pull requests, the account of the token and a log of every request. Refs are read from the bare repository of the world, so that what the program
 * pushed is what the server says. `fault(entry)` may answer a request with a status of its own; `after(entry)` runs after a request has been answered and may change the world.
 */
export async function github(w, { pageSize = 100, account = { id: 1001, login: 'alice' }, ignoreHead = false, defaultBranch = 'main' } = {}) {
  const state = {
    pulls: [], nextPull: 41, requests: [], account, defaultBranch, tipAt: null, fault: null, after: null, commitPulls: {}, pageSize, ignoreHead, refuse: null, createAnswer: null,
  };
  const remote = gitOf(w.remote);
  const refOf = (name) => {
    const found = spawnSync(REAL_GIT, ['-C', w.remote, 'rev-parse', '--verify', '--quiet', `refs/heads/${name}`], { encoding: 'utf8', env: GIT_ENV });
    return found.status === 0 ? found.stdout.trim() : null;
  };
  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      const url = new URL(request.url, `http://${request.headers.host}`);
      const text = Buffer.concat(chunks).toString('utf8');
      const entry = { method: request.method, path: url.pathname, search: url.search, query: url.searchParams, body: text === '' ? undefined : JSON.parse(text), authorization: request.headers.authorization, headers: request.headers };
      state.requests.push(entry);
      const send = (status, body, headers = {}) => {
        const raw = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
        response.writeHead(status, { 'content-type': 'application/json', 'content-length': String(raw.length), ...headers });
        response.end(raw);
      };
      const fault = state.fault?.(entry);
      if (fault?.hang) return;
      if (fault !== undefined && fault !== null) {
        send(fault.status, Object.hasOwn(fault, 'body') ? fault.body : { message: 'fault' }, Object.hasOwn(fault, 'headers') ? fault.headers : {});
        state.after?.(entry, true);
        return;
      }
      const answer = route(entry, `http://${request.headers.host}`);
      // the server shares the process with the program under test, and a test may pollute Object.prototype: the answers are read as own properties
      const has = (name) => answer !== undefined && Object.hasOwn(answer, name);
      send(has('status') ? answer.status : (answer === undefined ? 404 : 200), has('body') ? answer.body : { message: 'Not Found' }, has('headers') ? answer.headers : {});
      state.after?.(entry, false);
    });
  });
  let mainReads = 0;
  const route = (entry, origin) => {
    const { method, path: where } = entry;
    if (method === 'GET' && where === `/repos/${REPO}`) return { body: { default_branch: state.defaultBranch } };
    let found = /^\/repos\/o\/r\/git\/ref\/heads\/(.+)$/.exec(where);
    if (method === 'GET' && found) {
      const name = decodeURIComponent(found[1]);
      let sha = refOf(name);
      if (name === state.defaultBranch) {
        mainReads += 1;
        const moved = state.tipAt?.(mainReads);
        if (moved !== undefined) sha = moved;
      }
      return sha === null ? undefined : { body: { ref: `refs/heads/${name}`, object: { type: 'commit', sha } } };
    }
    if (method === 'GET' && where === '/user') return { body: state.account };
    if (method === 'GET' && where === `/repos/${REPO}/pulls`) {
      const wanted = entry.query.get('state') ?? 'open';
      const head = entry.query.get('head');
      let items = state.pulls.filter((pull) => (wanted === 'all' || pull.state === wanted) && (state.ignoreHead || head === null || `${pull.head.owner}:${pull.head.ref}` === head));
      items = items.map(({ head: h, ...rest }) => ({ ...rest, head: { ref: h.ref, sha: h.sha, repo: h.repo } }));
      const page = Number(entry.query.get('page') ?? 1);
      const size = state.pageSize;
      const next = page * size < items.length ? { link: `<${origin}${where}?${new URLSearchParams([...entry.query].filter(([key]) => key !== 'page')).toString()}&page=${page + 1}>; rel="next"` } : {};
      return { body: items.slice((page - 1) * size, page * size), headers: next };
    }
    if (method === 'POST' && where === `/repos/${REPO}/pulls`) {
      if (state.refuse !== null) return state.refuse(entry);
      const sha = refOf(entry.body.head);
      if (sha === null) return { status: 422, body: { message: 'Validation Failed', errors: [{ field: 'head', code: 'invalid' }] } };
      const pull = {
        number: state.nextPull++, state: 'open', merged_at: null, title: entry.body.title, body: entry.body.body, user: { id: state.account.id, login: state.account.login },
        head: { ref: entry.body.head, sha, repo: { full_name: REPO }, owner: OWNER }, base: { ref: entry.body.base }, draft: false, labels: [], assignees: [], requested_reviewers: [], maintainer_can_modify: entry.body.maintainer_can_modify,
      };
      state.pulls.push(pull);
      state.created?.(pull);
      return { status: 201, body: state.createAnswer ?? { number: pull.number, html_url: `https://example.invalid/pull/${pull.number}` } };
    }
    found = /^\/repos\/o\/r\/commits\/([0-9a-f]+)\/pulls$/.exec(where);
    if (method === 'GET' && found) return { body: state.commitPulls[found[1]] ?? [] };
    if (method === 'GET' && /^\/repos\/o\/r\/pulls\/\d+\/reviews$/.test(where)) return { body: [] };
    if (method === 'GET' && /^\/repos\/o\/r\/commits\/[0-9a-f]+\/check-runs$/.test(where)) return { body: { total_count: 0, check_runs: [] } };
    return undefined;
  };
  // A run that has much to build with git (the 51 commits of one case) blocks this process for seconds between two requests. The server of Node closes a connection that has been idle
  // for five seconds, and when this process wakes up it does so before it reads the next request that the client has already written on that connection: the client gets a reset, and
  // the program does what the page says for a read, and asks again after a wait. The reset is no business of the test, so the server never closes an idle connection by itself.
  server.keepAliveTimeout = 0;
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  state.url = `http://127.0.0.1:${server.address().port}`;
  state.remote = remote;
  state.refOf = refOf;
  return state;
}

/** A pull request that is there already, as the server keeps it. */
export function addPull(state, commit, options = {}) {
  const { number, open = true, merged = false, user = { id: 1001, login: 'alice' }, sha = null, ref, repo = REPO, owner = OWNER, base = 'main', title } = options;
  const { body = `<!-- record-keeper:revert ${commit} -->\n\nbody` } = options;
  const branch = ref ?? `record-keeper/revert-${commit.slice(0, 12)}`;
  const pull = {
    number: number ?? state.nextPull++, state: open ? 'open' : 'closed', merged_at: merged ? '2026-12-21T01:02:03Z' : null, title: title ?? `revert: ${commit.slice(0, 12)}`,
    body, user, head: { ref: branch, sha: sha ?? state.refOf(branch) ?? '1'.repeat(40), repo: repo === null ? null : { full_name: repo }, owner }, base: { ref: base },
  };
  state.pulls.push(pull);
  return pull;
}

// ---- a wrapper of git that is first on the path ------------------------------------------------------------------------------------------------

/**
 * A folder with a program called `git` that records every call (the arguments, NUL separated, and the environment) and then runs the real git. `before-push` is a script that runs
 * before a push, and `tamper` changes what `cat-file commit` and `diff-tree` say about the commit that the plan built (the commit of the bot): the tests use them to make the world
 * do what a test needs between two steps of the program.
 */
export function wrapper() {
  const dir = folder('wrapper');
  const log = path.join(dir, 'calls.log');
  fs.writeFileSync(log, '');
  const script = `#!/bin/sh
LOG='${log}'
{
  printf 'CALL\\n'
  printf 'ARGS'
  for a in "$@"; do printf '\\0%s' "$a"; done
  printf '\\n'
  env | sed 's/^/ENV /'
} >> "$LOG"
sub=''
skip=0
for a in "$@"; do
  if [ "$skip" = 1 ]; then skip=0; continue; fi
  case "$a" in
    -C|-c) skip=1 ;;
    -*) ;;
    *) sub="$a"; break ;;
  esac
done
if [ "$sub" = push ] && [ -f '${dir}/before-push' ]; then . '${dir}/before-push'; fi
if [ "$sub" = merge-base ] && [ -f '${dir}/merge-base-for' ] && case " $* " in *"$(cat '${dir}/merge-base-for')"*) true ;; *) false ;; esac; then
  n=$(cat '${dir}/merge-base-count' 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > '${dir}/merge-base-count'
  if [ "$n" -gt 1 ]; then exit 1; fi
fi
if [ "$sub" = cat-file ] && [ -f '${dir}/tamper.py' ] && case " $* " in *' cat-file commit '*) true ;; *) false ;; esac; then
  out=$('${REAL_GIT}' "$@"; echo "status=$?")
  status=\${out##*status=}
  out=\${out%status=*}
  case "$out" in
    *'committer github-actions[bot]'*)
      if [ -f '${dir}/cannot-read' ]; then exit 128; fi
      out=$(printf '%s' "$out" | python3 -I '${dir}/tamper.py'; printf x); out=\${out%x} ;;
  esac
  printf '%s' "$out"
  exit "$status"
fi
if [ "$sub" = diff-tree ] && [ -f '${dir}/extra-paths' ]; then
  '${REAL_GIT}' "$@"
  status=$?
  case " $* " in *' --name-only '*) while IFS= read -r name; do printf '%s\\0' "$name"; done < '${dir}/extra-paths' ;; esac
  exit "$status"
fi
exec '${REAL_GIT}' "$@"
`;
  fs.writeFileSync(path.join(dir, 'git'), script, { mode: 0o755 });
  const calls = () => fs.readFileSync(log, 'utf8').split('CALL\n').filter((block) => block !== '').map((block) => {
    const lines = block.split('\n');
    const args = lines[0].slice('ARGS'.length).split('\0').slice(1);
    const env = Object.fromEntries(lines.slice(1).filter((line) => line.startsWith('ENV ')).map((line) => line.slice(4)).filter((line) => line.includes('=')).map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
    return { args, env, sub: args.find((arg, index) => !arg.startsWith('-') && !['-C', '-c'].includes(args[index - 1])) };
  });
  return {
    dir,
    calls,
    pushes: () => calls().filter((call) => call.sub === 'push'),
    beforePush: (text) => fs.writeFileSync(path.join(dir, 'before-push'), text),
    /** A python program that reads the text of the commit of the bot (as `git cat-file commit` prints it) and writes what the wrapper says instead. */
    tamper: (python) => fs.writeFileSync(path.join(dir, 'tamper.py'), `import sys\ntext = sys.stdin.read()\n${python}\nsys.stdout.write(text)\n`),
    cannotRead: () => { fs.writeFileSync(path.join(dir, 'tamper.py'), 'pass\n'); fs.writeFileSync(path.join(dir, 'cannot-read'), ''); },
    extraPaths: (names) => fs.writeFileSync(path.join(dir, 'extra-paths'), `${names.join('\n')}\n`),
    /** `git merge-base` answers 1 (not an ancestor) for a commit from its second call on: the plan asks once, the check of the commit that is about to be pushed asks again. */
    mergeBaseFailsForSecondCall: (commit) => fs.writeFileSync(path.join(dir, 'merge-base-for'), commit),
  };
}

// ---- running the program -----------------------------------------------------------------------------------------------------------------------

export const outputFiles = [];
/** A file for $GITHUB_OUTPUT. */
export const outputFile = () => {
  const file = path.join(folder('output'), 'github-output');
  outputFiles.push(file);
  return file;
};

/** The environment of a run: both tokens, the event and the address of the fake. */
export const envOf = (state, over = {}) => ({ GITHUB_TOKEN: READ, RECORD_KEEPER_TOKEN: WRITE, GITHUB_EVENT_NAME: 'schedule', GITHUB_API_URL: state.url, ...over });

/**
 * Runs the program in this process, with the fake as GitHub and the wrapper of git (when there is one) first on the path of everything that it starts. `over` replaces entries of the
 * environment (an `undefined` takes one out) and `options` the options of `runCli`.
 */
export async function go(argv, w, state, { over = {}, options = {}, wrap = null } = {}) {
  const env = Object.fromEntries(Object.entries(envOf(state, over)).filter(([, value]) => value !== undefined));
  const before = process.env.PATH;
  const slept = [];
  if (wrap !== null) process.env.PATH = `${wrap.dir}${path.delimiter}${before}`;
  try {
    const got = await runCli(argv, env, { cwd: w.work, fetch: guardedFetch, sleep: async (ms) => { slept.push(ms); }, gitEnv: wrap === null ? GIT_ENV : { ...GIT_ENV, PATH: process.env.PATH }, ...options });
    return { ...got, slept };
  } finally {
    process.env.PATH = before;
  }
}
export const open = (w, state, extra = {}) => go(['open', '--repo', REPO], w, state, extra);
export const openDry = (w, state, extra = {}) => go(['open', '--repo', REPO, '--dry-run'], w, state, extra);
export const plan = (w, state, extra = {}) => go(['plan', '--repo', REPO], w, state, extra);

/** Runs the program as a program of its own: the real environment, the real exit status. */
export const exec = (args, { cwd, env }) => new Promise((resolve) => {
  const child = spawn(process.execPath, [program, ...args], { cwd, env });
  const out = [];
  const err = [];
  child.stdout.on('data', (chunk) => out.push(chunk));
  child.stderr.on('data', (chunk) => err.push(chunk));
  child.on('close', (code) => resolve({ code, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString() }));
});

// ---- what a run leaves ---------------------------------------------------------------------------------------------------------------------------

export const NAME = (commit) => `record-keeper/revert-${commit.slice(0, 12)}`;
export const writesOf = (state) => state.requests.filter((request) => request.method !== 'GET');
export const postsOf = (state) => state.requests.filter((request) => request.method === 'POST');
export const branchesOf = (w) => git(w.remote, ['for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads']).split('\n').filter((line) => line !== '').map((line) => line.split(' '));
export const sorted = (list) => [...list].sort();
export const lines = (got) => got.stdout.split('\n').filter((line) => line !== '');
/** The first lines of a run of `pull-request`: the setting at the tip, the counts of the plan and the pull requests that are open. */
export const header = (w, { offered = 0, notPossible = 0, undone = 0, excused = 0, open: count = 0 } = {}) => [
  `revert: pull-request (the settings of the default branch at ${w.tip.slice(0, 12)})`,
  `plan: ${offered} offered, ${notPossible} not possible, ${undone} undone, ${excused} excused`,
  `open revert pull requests: ${count} (the limit is ${CAP})`,
];
export const short = (id) => id.slice(0, 12);

/** The entries of the plan of the kit for the work directory, newest first: the oracle for the ids and the words that the program must print. */
export function planOf(w) {
  const evidence = Object.fromEntries(git(w.work, ['rev-list', 'HEAD']).split('\n').map((id) => [id, { pull: null, started: null, reviews: [] }]));
  const result = audit(w.work, w.tip, { from: findAdoption(w.work, w.tip), evidence: readEvidence(Buffer.from(JSON.stringify(evidence))) });
  return planReverts(w.work, result);
}
export const offered = (w) => planOf(w).filter((entry) => entry.status === 'offered');
export const named = (entry) => `record-keeper/revert-${short(entry.commit)}`;
/** The lines of a decision, as the page words them. */
export const SAYS = {
  wouldPush: (entry) => `${short(entry.commit)}: would push ${named(entry)} (${short(entry.built.commit)}) and open a pull request`,
  pushed: (entry, number) => `${short(entry.commit)}: pushed ${named(entry)} (${short(entry.built.commit)}) and opened pull request #${number}`,
  limit: (entry, count = CAP) => `${short(entry.commit)}: not opened: ${count} revert pull requests are open (the limit)`,
  open: (entry, number, suffix = '') => `${short(entry.commit)}: pull request #${number} is open already${suffix}`,
  merged: (entry, number) => `${short(entry.commit)}: pull request #${number} was merged and the violation stands again: not opened again`,
  closed: (entry, number) => `${short(entry.commit)}: pull request #${number} was closed without a merge: not opened again`,
  stopped: (entry) => `${short(entry.commit)}: not written: the run stopped`,
  moved: (entry) => `${short(entry.commit)}: not written: the default branch moved`,
};

/** Every line begins with a fixed word or the 12 digits of a commit, never with text of the repository. */
export const FIXED_START = /^(?:revert: |plan: |open revert pull requests: |dry run: |done: |the run stopped|the default branch moved|pull request #[1-9][0-9]* is open for [0-9a-f]{12}, |and [0-9]+ more offered commits |[0-9a-f]{12}: )/;
export function assertLines(got) {
  for (const line of lines(got)) assert.match(line, FIXED_START, `a line that begins with something else: ${line}`);
}

/** The text of a body outside its code spans. */
export const outside = (text) => text.replace(/`[^`\n]*`/g, 'SPAN');
// a closing keyword is one that GitHub reads: the keyword and then a reference to an issue (the words of the page say `close this pull request`, which closes nothing)
export const CLOSING = /(?<![A-Za-z0-9_])(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)(?![A-Za-z0-9_])[:\s]*(?:[\w.-]+\/[\w.-]+)?(?:#|GH-)\d+/i;
/** What every body of a pull request must be: the marker first, and nothing outside a code span that mentions, links or closes anything. */
export function assertBody(body, commit) {
  assert.equal(body.split('\n')[0], `<!-- record-keeper:revert ${commit} -->`);
  assert.equal(body.split('\n')[1], '');
  const rest = outside(body.split('\n').slice(1).join('\n'));
  assert.ok(!rest.includes('@'), 'an @ outside a code span');
  assert.ok(!rest.includes('`'), 'a backtick outside a code span');
  assert.ok(!/#[0-9]/.test(rest), 'a number sign and a digit outside a code span');
  assert.ok(!CLOSING.test(rest), 'a closing keyword outside a code span');
  assert.ok(!/https?:\/\//.test(rest), 'a link');
  for (const found of body.match(/`[^`\n]*`/g) ?? []) assert.ok(!found.slice(1, -1).includes('@') && !found.slice(1, -1).includes('`'), `an unescaped character in ${found}`);
}

/** No output of the run, and no request, holds either token (or the header that is made of the write token). */
export function assertNoToken(got, state) {
  for (const text of [got.stdout, got.stderr, ...state.requests.map((request) => JSON.stringify(request.body ?? '')), ...state.requests.map((request) => request.search)]) {
    for (const secret of [READ, WRITE, HEADER]) assert.ok(!text.includes(secret), 'a token in an output or a request body');
  }
}


// ======================================================================================================================================================

// ======================================================================================================================================================
// A session: a world, the fake, a wrapper of git, and the checks that every run of every test has to pass

export const GIT_CONFIG_ARGS = ['-c', 'core.hooksPath=/dev/null', '-c', 'credential.helper=', '-c', 'core.fsmonitor=false'];
/** The exact arguments of the push of a commit. */
export const pushArgs = (entry) => [...GIT_CONFIG_ARGS, 'push', `--force-with-lease=refs/heads/${named(entry)}:`, 'origin', `${entry.built.commit}:refs/heads/${named(entry)}`];

/** Every push that the wrapper saw is the push of the page, for a commit of the plan, with the token as the header of the address of the remote and nowhere else. */
export function checkPushes(S) {
  const entries = new Map(S.E.map((entry) => [named(entry), entry]));
  for (const call of S.wrap.calls()) {
    const text = JSON.stringify(call.args) + JSON.stringify(call.env);
    for (const secret of [READ, WRITE]) assert.ok(!text.includes(secret), `a git process has a token: git ${call.args.join(' ')}`);
    if (call.sub !== 'push') {
      assert.ok(!text.includes(HEADER), `a git process that is no push has the header: git ${call.args.join(' ')}`);
      for (const key of Object.keys(call.env)) assert.ok(!['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0'].includes(key), `${key} in git ${call.args.join(' ')}`);
      continue;
    }
    const name = /^--force-with-lease=refs\/heads\/(record-keeper\/revert-[0-9a-f]{12}):$/.exec(call.args[GIT_CONFIG_ARGS.length + 1])?.[1];
    assert.ok(name !== undefined && entries.has(name), `a push for a branch that is not a revert branch of the plan: ${call.args.join(' ')}`);
    assert.deepEqual(call.args, pushArgs(entries.get(name)));
    assert.equal(call.env.GIT_CONFIG_COUNT, '1');
    assert.equal(call.env.GIT_CONFIG_KEY_0, `http.${S.address ?? S.w.remote}/.extraheader`);
    assert.equal(call.env.GIT_CONFIG_VALUE_0, `Authorization: basic ${HEADER}`);
    assert.equal(call.env.GIT_TERMINAL_PROMPT, '0');
    assert.deepEqual(Object.keys(call.env).filter((key) => key.startsWith('GIT_') && !['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0', 'GIT_TERMINAL_PROMPT', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM'].includes(key)), []);
    assert.ok(!('GITHUB_TOKEN' in call.env) && !('RECORD_KEEPER_TOKEN' in call.env));
  }
}

/** What the program made through the API is what the page says, whatever the test is about. */
export function checkMade(S) {
  for (const request of postsOf(S.state)) {
    assert.deepEqual(Object.keys(request.body).sort(), ['base', 'body', 'head', 'maintainer_can_modify', 'title']);
    assert.equal(request.body.maintainer_can_modify, false);
    assert.equal(request.body.base, S.state.defaultBranch);
    const marker = /^<!-- record-keeper:revert ([0-9a-f]{40}) -->$/.exec(request.body.body.split('\n')[0]);
    assert.ok(marker, 'the first line of a body is the marker');
    assert.equal(request.body.head, `record-keeper/revert-${marker[1].slice(0, 12)}`);
    assert.equal(request.body.title, `revert: ${marker[1].slice(0, 12)}`);
    assertBody(request.body.body, marker[1]);
    assert.ok(request.body.body.length <= BODY_LIMIT);
    assert.equal(request.authorization, `Bearer ${WRITE}`);
  }
  for (const request of S.state.requests) {
    if (request.method === 'GET' && request.path === '/user') assert.equal(request.authorization, `Bearer ${WRITE}`);
    else if (request.method === 'GET') assert.equal(request.authorization, `Bearer ${READ}`);
  }
  // nothing but a branch of the pattern is ever made on the remote, and no branch is ever moved: the branches that were there are there at the same ids
  for (const [name, id] of branchesOf(S.w)) {
    if (name === S.state.defaultBranch) assert.equal(id, S.w.tip);
    else if (S.before.has(name)) assert.equal(id, S.before.get(name), `${name} was moved`);
    else assert.match(name, /^record-keeper\/revert-[0-9a-f]{12}$/);
  }
}

/** A session. `spec` is for `world`, `fake` for `github`. */
export async function session(spec = {}, fake = {}) {
  const w = world(spec);
  if (fake.defaultBranch !== undefined && fake.defaultBranch !== 'main') {
    // the default branch of the repository is another name: the remote and the work directory have it
    git(w.remote, ['branch', '-m', 'main', fake.defaultBranch]);
    git(w.work, ['branch', '-m', 'main', fake.defaultBranch]);
    git(w.work, ['fetch', '-q', 'origin']);
  }
  const state = await github(w, fake);
  const wrap = wrapper();
  const E = planOf(w);
  const S = { w, state, wrap, E, O: E.filter((entry) => entry.status === 'offered'), before: new Map(branchesOf(w)), runs: 0 };
  const runIt = async (call, extra) => {
    const got = await call(w, state, { wrap, ...extra });
    S.runs += 1;
    assertLines(got);
    assertNoToken(got, state);
    checkPushes(S);
    checkMade(S);
    return got;
  };
  S.open = (extra) => runIt(open, extra);
  S.dry = (extra) => runIt(openDry, extra);
  S.plan = (extra) => runIt(plan, extra);
  S.pushes = () => wrap.pushes();
  /** The plan entry for the commit with this label, as the world made it. */
  S.at = (label) => S.E.find((entry) => entry.commit === w.ids[label]);
  /** An open (or other) pull request for an entry, with its branch at the planned commit unless `sha` says otherwise. */
  S.pull = (entry, options = {}) => addPull(state, entry.commit, { sha: entry.built.commit, ...options });
  /** A branch of the remote at an id; the commit of the plan is sent from the work directory. */
  S.branch = (entry, at) => {
    const target = at ?? entry.built.commit;
    git(w.work, ['push', '-q', 'origin', `${target}:refs/heads/${named(entry)}`]);
    S.before.set(named(entry), target);
  };
  return S;
}

/** The three first lines of a run, for the plan of the session. */
export const top = (S, over = {}) => header(S.w, { offered: S.O.length, notPossible: S.E.filter((entry) => entry.status === 'not-possible').length, undone: S.E.filter((entry) => entry.status === 'undone').length, excused: S.E.filter((entry) => entry.status === 'excused').length, ...over });

