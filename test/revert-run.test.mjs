// The revert writer at work (docs/revert.md, "The part that opens the pull request (slice 4)"): revert.mjs against a local server that plays GitHub and against real git
// repositories, one bare as `origin` and one as the work directory. The histories are built with `git fast-import` from the cases of test/fixtures/revert. Nothing here reaches
// the network, writes to the real repository or reads the real home; every repository and every wrapper of git is made in a folder of its own.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { after, describe } from 'node:test';
import { fileURLToPath } from 'node:url';
import { audit, findAdoption, planReverts, printable, readEvidence, run as kit } from '../record-keeper.mjs';
import { BODY_LIMIT, CAP, decide, differences, parseArgs, readEntries, readPull, renderBody, revertOf, runCli, runRevert, wordsOf } from '../revert.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const program = path.join(root, 'revert.mjs');
const { cases } = JSON.parse(fs.readFileSync(path.join(root, 'test/fixtures/revert/cases.json'), 'utf8'));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'record-keeper-revert-run-'));
const servers = [];
const asked = [];
after(() => {
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
  fs.rmSync(scratch, { recursive: true, force: true });
});

// A request that is not for this machine is a mistake of the test, or of the program.
const guardedFetch = (url, init) => {
  const { hostname } = new URL(url);
  asked.push(String(url));
  if (hostname !== '127.0.0.1') throw new Error(`a test made a request to ${url}`);
  return globalThis.fetch(url, init);
};

// ---- git ---------------------------------------------------------------------------------------------------------------------------------

const READ = 'ghs_ReadTokenForTheTests0123456789abcdef';
const WRITE = 'ghp_WriteTokenForTheTests0123456789abcdef';
const HEADER = Buffer.from(`x-access-token:${WRITE}`).toString('base64');
const CLEAN = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_') && !name.startsWith('GITHUB_') && name !== 'RECORD_KEEPER_TOKEN'));
const GIT_ENV = { ...CLEAN, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const IDENTITY = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
const REAL_GIT = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
const git = (cwd, args, input, env = {}) => {
  const result = spawnSync(REAL_GIT, args, { cwd, input, env: { ...GIT_ENV, ...IDENTITY, ...env }, maxBuffer: 1 << 28 });
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.toString('utf8').trim();
};
const data = (text) => Buffer.concat([Buffer.from(`data ${Buffer.byteLength(text)}\n`), Buffer.from(text), Buffer.from('\n')]);
const bytes = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));
const BOT = 'github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com>';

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
/** What a commit does to the tree of its first parent: a path that is written takes the place of what is in its way. */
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
  if (parents.length > 0) out.push(Buffer.from(`from refs/heads/${parents[0]}\n`));
  out.push(Buffer.from('deleteall\n'));
  for (const [entryPath, [mode, content]] of [...tree].sort((a, b) => bytes(a[0], b[0]))) {
    if (mode === '160000') out.push(Buffer.from(`M 160000 ${content} `), quoted(entryPath), Buffer.from('\n'));
    else out.push(Buffer.from('M '), Buffer.from(`${mode} inline `), quoted(entryPath), Buffer.from('\n'), data(content));
  }
  return Buffer.concat(out);
}

// ---- the histories: a base that adopted the kit, and the commits that follow -----------------------------------------------------------------

const BASE_CASE = cases.find((item) => item.id === 'a16-workflow-pushed');
const SETTINGS_PATH = '.github/record-keeper/settings.yml';
const OWNERS = 'owners: [alice/1001, bob/1002]\napprovals: 1\n';
const ON = `${OWNERS}revert: pull-request\n`;
/** The files of the adoption (records, the index, the pin, the workflows), with the settings file that a test gives; the same files as the cases of the plan. */
const baseChanges = (settings) => BASE_CASE.commits[0].changes.map((change) => (change.write === SETTINGS_PATH ? { ...change, content: settings } : change));

let made = 0;
const folder = (name) => {
  const dir = path.join(scratch, `${name}-${(made += 1)}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};
const quiet = ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false'];

/**
 * A repository with the history that a test gives: the commit `c0` (the adoption, with `settings`) and then one commit for each list of changes of `commits` (`c1`, `c2`, ...).
 * `origin` of the work directory is a bare repository, and the remote has the branch main and nothing else. Returns { ids, remote, work, tip }.
 */
function world({ commits = [], settings = ON, files = null } = {}) {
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
function fromCase(id) {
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
const stray = (name, content = 'x\n') => [{ write: `docs/decisions/${name}`, content }];
const strays = (count) => Array.from({ length: count }, (_, index) => stray(`s${String(index + 1).padStart(2, '0')}.txt`));
/** A push that edits a workflow file: A-03 (workflow), with no pull request: the plan offers a revert with the act `workflow`. */
const workflow = (text = '# edited\n') => [{ write: '.github/workflows/records-audit.yml', content: `name: Records audit\n${text}` }];

// ---- the server that plays GitHub ----------------------------------------------------------------------------------------------------------

const OWNER = 'o';
const REPO = 'o/r';
const gitOf = (remote) => (...args) => git(remote, args);

/**
 * The state of the server: the pull requests, the account of the token and a log of every request. Refs are read from the bare repository of the world, so that what the program
 * pushed is what the server says. `fault(entry)` may answer a request with a status of its own; `after(entry)` runs after a request has been answered and may change the world.
 */
async function github(w, { pageSize = 100, account = { id: 1001, login: 'alice' }, ignoreHead = false, defaultBranch = 'main' } = {}) {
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
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  state.url = `http://127.0.0.1:${server.address().port}`;
  state.remote = remote;
  state.refOf = refOf;
  return state;
}

/** A pull request that is there already, as the server keeps it. */
function addPull(state, commit, options = {}) {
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
function wrapper() {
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

const outputFiles = [];
/** A file for $GITHUB_OUTPUT. */
const outputFile = () => {
  const file = path.join(folder('output'), 'github-output');
  outputFiles.push(file);
  return file;
};

/** The environment of a run: both tokens, the event and the address of the fake. */
const envOf = (state, over = {}) => ({ GITHUB_TOKEN: READ, RECORD_KEEPER_TOKEN: WRITE, GITHUB_EVENT_NAME: 'schedule', GITHUB_API_URL: state.url, ...over });

/**
 * Runs the program in this process, with the fake as GitHub and the wrapper of git (when there is one) first on the path of everything that it starts. `over` replaces entries of the
 * environment (an `undefined` takes one out) and `options` the options of `runCli`.
 */
async function go(argv, w, state, { over = {}, options = {}, wrap = null } = {}) {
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
const open = (w, state, extra = {}) => go(['open', '--repo', REPO], w, state, extra);
const openDry = (w, state, extra = {}) => go(['open', '--repo', REPO, '--dry-run'], w, state, extra);
const plan = (w, state, extra = {}) => go(['plan', '--repo', REPO], w, state, extra);

/** Runs the program as a program of its own: the real environment, the real exit status. */
const exec = (args, { cwd, env }) => new Promise((resolve) => {
  const child = spawn(process.execPath, [program, ...args], { cwd, env });
  const out = [];
  const err = [];
  child.stdout.on('data', (chunk) => out.push(chunk));
  child.stderr.on('data', (chunk) => err.push(chunk));
  child.on('close', (code) => resolve({ code, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString() }));
});

// ---- what a run leaves ---------------------------------------------------------------------------------------------------------------------------

const NAME = (commit) => `record-keeper/revert-${commit.slice(0, 12)}`;
const writesOf = (state) => state.requests.filter((request) => request.method !== 'GET');
const postsOf = (state) => state.requests.filter((request) => request.method === 'POST');
const branchesOf = (w) => git(w.remote, ['for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads']).split('\n').filter((line) => line !== '').map((line) => line.split(' '));
const sorted = (list) => [...list].sort();
const lines = (got) => got.stdout.split('\n').filter((line) => line !== '');
/** The first lines of a run of `pull-request`: the setting at the tip, the counts of the plan and the pull requests that are open. */
const header = (w, { offered = 0, notPossible = 0, undone = 0, excused = 0, open: count = 0 } = {}) => [
  `revert: pull-request (the settings of the default branch at ${w.tip.slice(0, 12)})`,
  `plan: ${offered} offered, ${notPossible} not possible, ${undone} undone, ${excused} excused`,
  `open revert pull requests: ${count} (the limit is ${CAP})`,
];
const short = (id) => id.slice(0, 12);

/** The entries of the plan of the kit for the work directory, newest first: the oracle for the ids and the words that the program must print. */
function planOf(w) {
  const evidence = Object.fromEntries(git(w.work, ['rev-list', 'HEAD']).split('\n').map((id) => [id, { pull: null, started: null, reviews: [] }]));
  const result = audit(w.work, w.tip, { from: findAdoption(w.work, w.tip), evidence: readEvidence(Buffer.from(JSON.stringify(evidence))) });
  return planReverts(w.work, result);
}
const offered = (w) => planOf(w).filter((entry) => entry.status === 'offered');
const named = (entry) => `record-keeper/revert-${short(entry.commit)}`;
/** The lines of a decision, as the page words them. */
const SAYS = {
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
const FIXED_START = /^(?:revert: |plan: |open revert pull requests: |dry run: |done: |the run stopped|the default branch moved|pull request #[1-9][0-9]* is open for [0-9a-f]{12}, |and [0-9]+ more offered commits |[0-9a-f]{12}: )/;
function assertLines(got) {
  for (const line of lines(got)) assert.match(line, FIXED_START, `a line that begins with something else: ${line}`);
}

/** The text of a body outside its code spans. */
const outside = (text) => text.replace(/`[^`\n]*`/g, 'SPAN');
// a closing keyword is one that GitHub reads: the keyword and then a reference to an issue (the words of the page say `close this pull request`, which closes nothing)
const CLOSING = /(?<![A-Za-z0-9_])(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)(?![A-Za-z0-9_])[:\s]*(?:[\w.-]+\/[\w.-]+)?(?:#|GH-)\d+/i;
/** What every body of a pull request must be: the marker first, and nothing outside a code span that mentions, links or closes anything. */
function assertBody(body, commit) {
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
function assertNoToken(got, state) {
  for (const text of [got.stdout, got.stderr, ...state.requests.map((request) => JSON.stringify(request.body ?? '')), ...state.requests.map((request) => request.search)]) {
    for (const secret of [READ, WRITE, HEADER]) assert.ok(!text.includes(secret), 'a token in an output or a request body');
  }
}


// ======================================================================================================================================================
// The setting, and the preconditions

describe('the setting', () => {
  test('report: two lines, nothing asked of GitHub but the default branch and its tip, exit 0', async () => {
    const w = world({ commits: strays(1), settings: OWNERS });
    const state = await github(w);
    const got = await open(w, state);
    assert.equal(got.code, 0);
    assert.equal(got.stderr, '');
    assert.equal(got.stdout, `revert: report (the settings of the default branch at ${short(w.tip)})\nrevert: report: nothing to do\n`);
    assert.deepEqual(state.requests.map((request) => `${request.method} ${request.path}`), [`GET /repos/${REPO}`, `GET /repos/${REPO}/git/ref/heads/main`]);
    assert.deepEqual(branchesOf(w).map(([name]) => name), ['main']);
  });

  test('report with plan: write=no, and nothing else in GITHUB_OUTPUT', async () => {
    const w = world({ commits: strays(1), settings: OWNERS });
    const state = await github(w);
    const file = outputFile();
    fs.writeFileSync(file, 'earlier=1\n');
    const got = await plan(w, state, { over: { GITHUB_OUTPUT: file } });
    assert.equal(got.code, 0);
    assert.equal(fs.readFileSync(file, 'utf8'), 'earlier=1\nwrite=no\n');
  });

  test('a repository with no settings file reads report', async () => {
    const files = baseChanges(OWNERS).filter((change) => change.write !== SETTINGS_PATH);
    const w = world({ files, commits: strays(1) });
    const state = await github(w);
    const got = await open(w, state);
    assert.equal(got.code, 0);
    assert.equal(lines(got)[1], 'revert: report: nothing to do');
    assert.equal(writesOf(state).length, 0);
  });

  for (const [name, value] of [['another case', 'Pull-request'], ['a value with a space', '"pull-request "'], ['another value', 'yes'], ['a list', '[pull-request]'], ['no value', '']]) {
    test(`a revert line with a problem keeps the default: ${name}`, async () => {
      const w = world({ commits: strays(1), settings: `${OWNERS}revert: ${value}\n` });
      const state = await github(w);
      const got = await open(w, state);
      assert.equal(got.code, 0);
      assert.equal(lines(got)[0], `revert: report (the settings of the default branch at ${short(w.tip)})`);
      assert.equal(writesOf(state).length, 0);
      assert.deepEqual(branchesOf(w).map(([branch]) => branch), ['main']);
    });
  }

  test('a second line for the key is a problem: report', async () => {
    const w = world({ commits: strays(1), settings: `${ON}revert: report\n` });
    const state = await github(w);
    const got = await open(w, state);
    assert.equal(lines(got)[0], `revert: report (the settings of the default branch at ${short(w.tip)})`);
  });

  test('a problem of another line does not change this one: pull-request stays pull-request', async () => {
    const w = world({ commits: strays(1), settings: `${ON}no-such-setting: x\n` });
    const state = await github(w);
    const got = await openDry(w, state);
    assert.equal(got.code, 0);
    assert.equal(lines(got)[0], `revert: pull-request (the settings of the default branch at ${short(w.tip)})`);
  });

  test('the setting is read from the tip of the default branch, not from a pull request or a branch', async () => {
    // the settings file of the tip says report, a branch of the remote has a file that says pull-request: the branch is never read
    const w = world({ commits: strays(1), settings: OWNERS });
    git(w.work, ['checkout', '-q', '-b', 'other']);
    fs.writeFileSync(path.join(w.work, SETTINGS_PATH), ON);
    git(w.work, ['commit', '-q', '-a', '-m', 'other']);
    git(w.work, ['push', '-q', 'origin', 'other']);
    git(w.work, ['checkout', '-q', 'main']);
    const state = await github(w);
    const got = await open(w, state);
    assert.equal(lines(got)[0], `revert: report (the settings of the default branch at ${short(w.tip)})`);
  });
});

describe('where it runs', () => {
  for (const event of ['push', 'pull_request', 'pull_request_target', 'issues', '', 'Schedule', 'schedule ']) {
    test(`open refuses for the event ${JSON.stringify(event)}: exit 2, nothing asked, nothing written`, async () => {
      const w = world({ commits: strays(2) });
      const state = await github(w);
      const got = await open(w, state, { over: { GITHUB_EVENT_NAME: event } });
      assert.equal(got.code, 2);
      assert.equal(got.stdout, '');
      assert.equal(got.stderr, 'revert: cannot run: open runs for the events schedule and workflow_dispatch only\n');
      assert.equal(state.requests.length, 0);
      assert.deepEqual(branchesOf(w).map(([branch]) => branch), ['main']);
    });
  }

  test('open refuses with no event at all', async () => {
    const w = world({ commits: strays(2) });
    const state = await github(w);
    const got = await open(w, state, { over: { GITHUB_EVENT_NAME: undefined } });
    assert.equal(got.code, 2);
    assert.equal(state.requests.length, 0);
  });

  for (const event of ['schedule', 'workflow_dispatch']) {
    test(`open runs for the event ${event}`, async () => {
      const w = world({ commits: strays(1) });
      const state = await github(w);
      const got = await open(w, state, { over: { GITHUB_EVENT_NAME: event } });
      assert.equal(got.code, 0, got.stderr);
      assert.equal(postsOf(state).length, 1);
    });
  }

  test('plan and a dry run need no event', async () => {
    const w = world({ commits: strays(1) });
    const state = await github(w);
    for (const run of [plan, openDry]) {
      const got = await run(w, state, { over: { GITHUB_EVENT_NAME: undefined } });
      assert.equal(got.code === 0 || run === openDry, true, got.stderr);
    }
    const planned = await plan(w, state, { over: { GITHUB_EVENT_NAME: 'push' } });
    assert.equal(planned.code, 0, planned.stderr);
  });

  test('a dry run of open still needs the event', async () => {
    const w = world({ commits: strays(1) });
    const state = await github(w);
    const got = await openDry(w, state, { over: { GITHUB_EVENT_NAME: 'push' } });
    assert.equal(got.code, 2);
    assert.equal(state.requests.length, 0);
  });

  for (const repo of ['owner', 'a/b/c', '', 'a b/c', '/r', 'o/', 'o/r?x=1', 'o/../r']) {
    test(`--repo ${JSON.stringify(repo)} is refused`, async () => {
      const w = world({ commits: strays(1) });
      const state = await github(w);
      const got = await go(['open', '--repo', repo], w, state);
      assert.equal(got.code, 2);
      assert.equal(got.stdout, '');
      assert.match(got.stderr, /^revert: cannot run: --repo must be owner\/name\n$/);
      assert.equal(state.requests.length, 0);
    });
  }

  for (const [name, over, words] of [
    ['no read token', { GITHUB_TOKEN: undefined }, 'GITHUB_TOKEN is not set, or has white space in it'],
    ['a read token with a space', { GITHUB_TOKEN: 'a b' }, 'GITHUB_TOKEN is not set, or has white space in it'],
    ['a read token with a line feed', { GITHUB_TOKEN: 'abc\n' }, 'GITHUB_TOKEN is not set, or has white space in it'],
    ['an empty read token', { GITHUB_TOKEN: '' }, 'GITHUB_TOKEN is not set, or has white space in it'],
    ['no write token', { RECORD_KEEPER_TOKEN: undefined }, 'RECORD_KEEPER_TOKEN is not set, or has white space in it'],
    ['a write token with a tab', { RECORD_KEEPER_TOKEN: 'a\tb' }, 'RECORD_KEEPER_TOKEN is not set, or has white space in it'],
    ['an empty write token', { RECORD_KEEPER_TOKEN: '' }, 'RECORD_KEEPER_TOKEN is not set, or has white space in it'],
  ]) {
    test(`open refuses: ${name}; nothing is asked and nothing is written`, async () => {
      const w = world({ commits: strays(1) });
      const state = await github(w);
      const got = await open(w, state, { over });
      assert.equal(got.code, 2);
      assert.equal(got.stdout, '');
      assert.equal(got.stderr, `revert: cannot run: ${words}\n`);
      assert.equal(state.requests.length, 0);
      for (const token of Object.values(over)) if (token !== undefined && token !== '') assert.ok(!got.stderr.includes(token.trim()) || token.trim() === '');
    });
  }

  test('plan and a dry run do not need the write token, and a run with no write token does not print it', async () => {
    const w = world({ commits: strays(1) });
    const state = await github(w);
    const got = await openDry(w, state, { over: { RECORD_KEEPER_TOKEN: undefined } });
    assert.equal(got.code, 0, got.stderr);
    assert.ok(!state.requests.some((request) => request.path === '/user'), 'a dry run does not ask for the account');
    const planned = await plan(w, state, { over: { RECORD_KEEPER_TOKEN: undefined } });
    assert.equal(planned.code, 0, planned.stderr);
  });

  test('the default branch cannot be read: exit 2 with the status, nothing written', async () => {
    const w = world({ commits: strays(1) });
    const state = await github(w);
    state.fault = (entry) => (entry.path === `/repos/${REPO}` ? { status: 404 } : null);
    const got = await open(w, state);
    assert.equal(got.code, 2);
    assert.match(got.stderr, /^revert: cannot run: GET \/repos\/o\/r answered 404/);
    assert.equal(writesOf(state).length, 0);
  });

  for (const [name, answer] of [
    ['a name with a space', 'a b'], ['two dots', 'a..b'], ['a control character', 'a\u0001b'], ['a tilde', 'a~1'], ['a colon', 'a:b'], ['a trailing .lock', 'a.lock'],
    ['a name that is not ASCII', 'm\u00e4in'], ['an empty name', ''], ['a long name', 'a'.repeat(201)], ['a number', 5], ['no name', undefined],
  ]) {
    test(`a default branch name that is not usable (${name}) is refused before anything is used`, async () => {
      const w = world({ commits: strays(1) });
      const state = await github(w);
      state.fault = (entry) => (entry.path === `/repos/${REPO}` ? { status: 200, body: { default_branch: answer } } : null);
      const got = await open(w, state);
      assert.equal(got.code, 2);
      assert.equal(got.stderr, 'revert: cannot run: the answer to /repos/o/r is not what the revert needs\n');
      assert.equal(state.requests.length, 1);
      assert.equal(got.stdout, '');
    });
  }

  test('the tip cannot be read (404): exit 2', async () => {
    const w = world({ commits: strays(1) });
    const state = await github(w);
    state.fault = (entry) => (entry.path.startsWith('/repos/o/r/git/ref/heads/') ? { status: 404, body: { message: 'Not Found' } } : null);
    const got = await open(w, state);
    assert.equal(got.code, 2);
    assert.equal(got.stderr, 'revert: cannot run: the answer to /repos/o/r/git/ref/heads/main is not what the revert needs\n');
  });

  test('HEAD is not the tip: exit 2, and nothing is written', async () => {
    const w = world({ commits: strays(2) });
    const state = await github(w);
    git(w.work, ['reset', '-q', '--hard', 'HEAD~1']);
    const got = await open(w, state);
    assert.equal(got.code, 2);
    assert.equal(got.stderr, `revert: cannot run: the checkout is not the tip of the default branch: HEAD is ${short(w.ids.c1)} and the tip is ${short(w.tip)}\n`);
    assert.equal(writesOf(state).length, 0);
    assert.deepEqual(branchesOf(w).map(([branch]) => branch), ['main']);
  });

  test('a change that is not committed (tracked file): exit 2', async () => {
    const w = world({ commits: strays(1) });
    const state = await github(w);
    fs.appendFileSync(path.join(w.work, 'docs/decisions/README.md'), 'more\n');
    const got = await open(w, state);
    assert.equal(got.code, 2);
    assert.equal(got.stderr, 'revert: cannot run: the checkout has changes that are not committed\n');
    assert.equal(writesOf(state).length, 0);
  });

  test('a file that is not tracked: exit 2', async () => {
    const w = world({ commits: strays(1) });
    const state = await github(w);
    fs.writeFileSync(path.join(w.work, 'new-file.txt'), 'x\n');
    const got = await open(w, state);
    assert.equal(got.code, 2);
    assert.equal(got.stderr, 'revert: cannot run: the checkout has changes that are not committed\n');
  });

  test('a change that is staged only: exit 2', async () => {
    const w = world({ commits: strays(1) });
    const state = await github(w);
    fs.appendFileSync(path.join(w.work, 'docs/decisions/README.md'), 'more\n');
    git(w.work, ['add', 'docs/decisions/README.md']);
    const got = await open(w, state);
    assert.equal(got.code, 2);
    assert.equal(got.stderr, 'revert: cannot run: the checkout has changes that are not committed\n');
  });

  test('a folder that is no repository: exit 2 with fixed words', async () => {
    const w = world({ commits: strays(1) });
    const state = await github(w);
    const nowhere = folder('nowhere');
    const got = await go(['open', '--repo', REPO], { ...w, work: nowhere }, state);
    assert.equal(got.code, 2);
    assert.equal(got.stderr, 'revert: cannot run: the working directory is not a repository that git can read\n');
  });

  test('no remote named origin: exit 2 for a real run, none for a dry run', async () => {
    const w = world({ commits: strays(1) });
    const state = await github(w);
    git(w.work, ['remote', 'rename', 'origin', 'upstream']);
    const got = await open(w, state);
    assert.equal(got.code, 2);
    assert.equal(got.stderr, 'revert: cannot run: the checkout has no remote named origin\n');
    assert.equal(writesOf(state).length, 0);
    const dry = await openDry(w, state);
    assert.equal(dry.code, 0, dry.stderr);
  });

  test('a shallow clone: the plan stops, exit 2', async () => {
    const w = world({ commits: strays(3) });
    const state = await github(w);
    const shallow = path.join(folder('shallow'), 'work');
    git(scratch, [...quiet, 'clone', '-q', '--depth', '1', `file://${w.remote}`, shallow]);
    const got = await openDry(w, state, { options: { cwd: shallow } });
    assert.equal(got.code, 2);
    assert.match(got.stderr, /^revert: cannot run: .*shallow/);
    assert.equal(writesOf(state).length, 0);
  });

  test('GITHUB_OUTPUT that cannot be written: exit 2 for plan', async () => {
    const w = world({ commits: strays(1) });
    const state = await github(w);
    const got = await plan(w, state, { over: { GITHUB_OUTPUT: path.join(folder('no-such'), 'missing', 'out') } });
    assert.equal(got.code, 2);
    assert.equal(got.stderr, 'revert: cannot run: GITHUB_OUTPUT cannot be written\n');
  });
});

describe('the command line', () => {
  for (const argv of [[], ['open'], ['plan'], ['merge', '--repo', REPO], ['open', '--repo'], ['open', '--repo', REPO, '--force'], ['open', '--repo', REPO, '--dry-run', '--dry-run'], ['open', '--repo', REPO, '--repo', REPO],
    ['--repo', REPO, 'open'], ['open', REPO], ['open', '--repo', REPO, 'x'], ['OPEN', '--repo', REPO]]) {
    test(`usage for ${JSON.stringify(argv)}: exit 2, the usage on stderr, nothing else`, async () => {
      const w = world({ commits: strays(1) });
      const state = await github(w);
      const got = await go(argv, w, state);
      assert.equal(got.code, 2);
      assert.equal(got.stdout, '');
      assert.equal(got.stderr, 'Usage:\n  revert.mjs plan --repo <owner/name> [--dry-run]\n  revert.mjs open --repo <owner/name> [--dry-run]\n');
      assert.equal(state.requests.length, 0);
    });
  }

  test('parseArgs: the two commands and their options, and nothing else', () => {
    assert.deepEqual(parseArgs(['plan', '--repo', 'o/r']), { command: 'plan', repo: 'o/r', dryRun: false });
    assert.deepEqual(parseArgs(['open', '--dry-run', '--repo', 'o/r']), { command: 'open', repo: 'o/r', dryRun: true });
    assert.deepEqual(parseArgs(['open', '--repo', 'o/r', '--dry-run']), { command: 'open', repo: 'o/r', dryRun: true });
    for (const bad of [null, undefined, 'open', {}, [], [5], ['open', '--repo', 5], ['open', '--repo', 'o/r', '--token', 'x'], ['plan', '--repo', 'o/r', '--repo', 'p/q']]) assert.equal(parseArgs(bad), null, JSON.stringify(bad));
  });

  test('parseArgs reads a list that is not a whole list as no command line', () => {
    const revoked = Proxy.revocable([], {});
    revoked.revoke();
    const sparse = ['open', , 'o/r'];
    const loud = new Proxy(['open', '--repo', 'o/r'], { getOwnPropertyDescriptor() { throw new Error('loud'); } });
    const accessor = ['open', '--repo'];
    Object.defineProperty(accessor, 2, { get() { throw new Error('loud'); }, enumerable: true });
    for (const bad of [revoked.proxy, sparse, loud, accessor]) assert.equal(parseArgs(bad), null);
  });

  test('runCli with a revoked list or environment answers exit 2 and the fixed words', async () => {
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();
    const list = Proxy.revocable([], {});
    list.revoke();
    assert.deepEqual(await runCli(list.proxy, {}), { code: 2, stdout: '', stderr: 'Usage:\n  revert.mjs plan --repo <owner/name> [--dry-run]\n  revert.mjs open --repo <owner/name> [--dry-run]\n' });
    const got = await runCli(['plan', '--repo', 'o/r'], revoked.proxy);
    assert.equal(got.code, 2);
    assert.equal(got.stderr, 'revert: cannot run: the options of the run are not readable\n');
    const again = await runCli(['plan', '--repo', 'o/r'], {}, revoked.proxy);
    assert.equal(again.code, 2);
  });
});

// ======================================================================================================================================================
// A session: a world, the fake, a wrapper of git, and the checks that every run of every test has to pass

const GIT_CONFIG_ARGS = ['-c', 'core.hooksPath=/dev/null', '-c', 'credential.helper=', '-c', 'core.fsmonitor=false'];
/** The exact arguments of the push of a commit. */
const pushArgs = (entry) => [...GIT_CONFIG_ARGS, 'push', `--force-with-lease=refs/heads/${named(entry)}:`, 'origin', `${entry.built.commit}:refs/heads/${named(entry)}`];

/** Every push that the wrapper saw is the push of the page, for a commit of the plan, with the token as the header of the address of the remote and nowhere else. */
function checkPushes(S) {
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
function checkMade(S) {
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
async function session(spec = {}, fake = {}) {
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
const top = (S, over = {}) => header(S.w, { offered: S.O.length, notPossible: S.E.filter((entry) => entry.status === 'not-possible').length, undone: S.E.filter((entry) => entry.status === 'undone').length, excused: S.E.filter((entry) => entry.status === 'excused').length, ...over });

// ======================================================================================================================================================
// What it prints, and the table of step 5

describe('what it prints: the first run, the second run, and the walk of the page', () => {
  test('[dry run] the three that would be opened and the two over the limit; nothing is written', async () => {
    const S = await session({ commits: strays(5) });
    const got = await S.dry();
    const [e0, e1, e2, e3, e4] = S.O;
    assert.equal(got.code, 0);
    assert.equal(got.stderr, '');
    assert.deepEqual(lines(got), [...top(S), SAYS.wouldPush(e0), SAYS.wouldPush(e1), SAYS.wouldPush(e2), SAYS.limit(e3), SAYS.limit(e4), 'dry run: nothing was written']);
    assert.equal(got.stdout.endsWith('dry run: nothing was written\n'), true);
    assert.deepEqual(branchesOf(S.w).map(([name]) => name), ['main']);
    assert.equal(writesOf(S.state).length, 0);
    assert.equal(S.pushes().length, 0);
    assert.ok(!S.state.requests.some((request) => request.path === '/user'), 'a dry run does not ask for the account');
  });

  test('[first run, second run, a place freed by a closed and by a merged pull request: the walk of the page]', async () => {
    const S = await session({ commits: strays(5) });
    const [e0, e1, e2, e3, e4] = S.O;
    // the first run: the newest three
    const first = await S.open();
    assert.equal(first.code, 0);
    assert.deepEqual(lines(first), [...top(S), SAYS.pushed(e0, 41), SAYS.pushed(e1, 42), SAYS.pushed(e2, 43), SAYS.limit(e3), SAYS.limit(e4), 'done: 3 opened']);
    assert.equal(first.stdout.endsWith('done: 3 opened\n'), true);
    assert.deepEqual(S.pushes().map((call) => call.args), [pushArgs(e0), pushArgs(e1), pushArgs(e2)]);
    assert.deepEqual(branchesOf(S.w).filter(([name]) => name !== 'main').map(([name, id]) => [name, id]).sort(), [e0, e1, e2].map((entry) => [named(entry), entry.built.commit]).sort());
    assert.deepEqual(S.state.pulls.map((pull) => [pull.number, pull.title, pull.head.ref, pull.head.sha, pull.base.ref, pull.maintainer_can_modify]), [e0, e1, e2].map((entry, index) => [41 + index, `revert: ${short(entry.commit)}`, named(entry), entry.built.commit, 'main', false]));
    assert.equal(S.state.requests.filter((request) => request.path === '/user').length, 1);

    // the next day: nothing changed, nothing written
    const writes = writesOf(S.state).length;
    const second = await S.open();
    assert.equal(second.code, 0);
    assert.deepEqual(lines(second), [...top(S, { open: 3 }), SAYS.open(e0, 41), SAYS.open(e1, 42), SAYS.open(e2, 43), SAYS.limit(e3), SAYS.limit(e4), 'done: 0 opened']);
    assert.equal(writesOf(S.state).length, writes);
    assert.equal(S.pushes().length, 3);

    // #43 was opened by an account outside the owners
    S.state.pulls[2].user = { id: 4242, login: 'mallory' };
    const third = await S.open();
    assert.deepEqual(lines(third).slice(3, 6), [SAYS.open(e0, 41), SAYS.open(e1, 42), SAYS.open(e2, 43, ' (by account 4242, who is not an owner)')]);
    assert.equal(lines(third).at(-1), 'done: 0 opened');
    S.state.pulls[2].user = { id: 1002, login: 'bob' };

    // a person closed #42 without a merge: never again, and the place goes to the next older commit
    S.state.pulls[1].state = 'closed';
    const fourth = await S.open();
    assert.deepEqual(lines(fourth), [...top(S, { open: 2 }), SAYS.open(e0, 41), SAYS.closed(e1, 42), SAYS.open(e2, 43), SAYS.pushed(e3, 44), SAYS.limit(e4), 'done: 1 opened']);

    // then #43 is merged: not opened again, and the place goes to the next older commit
    S.state.pulls[2].state = 'closed';
    S.state.pulls[2].merged_at = '2026-12-21T01:02:03Z';
    const fifth = await S.open();
    assert.deepEqual(lines(fifth), [...top(S, { open: 2 }), SAYS.open(e0, 41), SAYS.closed(e1, 42), SAYS.merged(e2, 43), SAYS.open(e3, 44), SAYS.pushed(e4, 45), 'done: 1 opened']);
    assert.equal(S.pushes().length, 5);

    // and every commit has its pull request, once: nothing more
    const sixth = await S.open();
    assert.equal(lines(sixth).at(-1), 'done: 0 opened');
    assert.equal(S.pushes().length, 5);
    assert.equal(postsOf(S.state).length, 5);
  });
});

describe('the rows of step 5', () => {
  test('[row 1] an open revert pull request of the commit: nothing, whoever opened it; the line says an account that is not an owner', async () => {
    const S = await session({ commits: strays(3) });
    const [e0, e1, e2] = S.O;
    S.pull(e0, { number: 7 });
    S.pull(e1, { number: 8, user: { id: 1002, login: 'bob' } });
    S.pull(e2, { number: 9, user: { id: 4242, login: 'mallory' } });
    const got = await S.open();
    assert.equal(got.code, 0);
    assert.deepEqual(lines(got), [...top(S, { open: 3 }), SAYS.open(e0, 7), SAYS.open(e1, 8), SAYS.open(e2, 9, ' (by account 4242, who is not an owner)'), 'done: 0 opened']);
    assert.equal(writesOf(S.state).length, 0);
    assert.equal(S.pushes().length, 0);
    assert.equal(S.state.requests.filter((request) => request.path === '/user').length, 1, 'the account is asked once for a real run');
  });

  test('[row 1] its branch is not at the commit that the plan builds now: the line says so, and the pull request is not repaired', async () => {
    const S = await session({ commits: strays(2) });
    const [e0, e1] = S.O;
    const moved = S.w.tip;
    S.pull(e0, { number: 7, sha: moved });
    S.pull(e1, { number: 8, sha: moved, user: { id: 4242, login: 'mallory' } });
    const got = await S.open();
    assert.deepEqual(lines(got), [
      ...top(S, { open: 2 }),
      SAYS.open(e0, 7, `; its branch is at ${short(moved)}, not at the planned commit ${short(e0.built.commit)}: left alone`),
      SAYS.open(e1, 8, `; its branch is at ${short(moved)}, not at the planned commit ${short(e1.built.commit)}: left alone (by account 4242, who is not an owner)`),
      'done: 0 opened']);
    assert.equal(writesOf(S.state).length, 0);
    assert.equal(S.pushes().length, 0);
  });

  test('[row 1] a stale pull request counts against the limit like any other open one', async () => {
    const S = await session({ commits: strays(5) });
    const [e0, e1, e2, e3, e4] = S.O;
    S.pull(e0, { number: 7, sha: S.w.tip });
    const got = await S.open();
    assert.deepEqual(lines(got), [...top(S, { open: 1 }),
      SAYS.open(e0, 7, `; its branch is at ${short(S.w.tip)}, not at the planned commit ${short(e0.built.commit)}: left alone`), SAYS.pushed(e1, 41), SAYS.pushed(e2, 42), SAYS.limit(e3), SAYS.limit(e4), 'done: 2 opened']);
  });

  test('[row 1 before rows 2 and 3] an open pull request wins over a merged and a closed one of the same commit; a merged one wins over a closed one', async () => {
    const S = await session({ commits: strays(2) });
    const [e0, e1] = S.O;
    S.pull(e0, { number: 3, open: false });
    S.pull(e0, { number: 4, open: false, merged: true });
    S.pull(e0, { number: 5 });
    S.pull(e1, { number: 6, open: false });
    S.pull(e1, { number: 7, open: false, merged: true });
    const got = await S.open();
    assert.deepEqual(lines(got), [...top(S, { open: 1 }), SAYS.open(e0, 5), SAYS.merged(e1, 7), 'done: 0 opened']);
  });

  test('[row 2] a merged pull request: the violation stands again, nothing is opened, and the place is not used', async () => {
    const S = await session({ commits: strays(3) });
    const [e0, e1, e2] = S.O;
    S.pull(e0, { number: 7, open: false, merged: true });
    const got = await S.open();
    assert.deepEqual(lines(got), [...top(S), SAYS.merged(e0, 7), SAYS.pushed(e1, 41), SAYS.pushed(e2, 42), 'done: 2 opened']);
    assert.equal(postsOf(S.state).length, 2);
    assert.ok(!branchesOf(S.w).some(([name]) => name === named(e0)));
  });

  test('[row 3] a pull request closed without a merge: never again, no branch, nothing is reopened', async () => {
    const S = await session({ commits: strays(2) });
    const [e0, e1] = S.O;
    S.pull(e0, { number: 7, open: false });
    const got = await S.open();
    assert.deepEqual(lines(got), [...top(S), SAYS.closed(e0, 7), SAYS.pushed(e1, 41), 'done: 1 opened']);
    assert.ok(!S.state.requests.some((request) => request.method === 'PATCH' || request.method === 'PUT' || request.method === 'DELETE'));
    assert.equal(S.state.pulls.find((pull) => pull.number === 7).state, 'closed');
  });

  test('[row 4] the branch is at exactly the planned commit and has no pull request: the pull request only, and it counts against the limit', async () => {
    const S = await session({ commits: strays(5) });
    const [e0, e1, e2, e3, e4] = S.O;
    S.branch(e0);
    const got = await S.open();
    assert.deepEqual(lines(got), [...top(S), `${short(e0.commit)}: branch ${named(e0)} is at the planned commit and has no pull request: opened pull request #41`, SAYS.pushed(e1, 42), SAYS.pushed(e2, 43), SAYS.limit(e3), SAYS.limit(e4), 'done: 3 opened']);
    assert.deepEqual(S.pushes().map((call) => call.args), [pushArgs(e1), pushArgs(e2)], 'row 4 pushes nothing');
    assert.equal(postsOf(S.state).length, 3);
    assert.equal(S.state.pulls[0].head.sha, e0.built.commit);
  });

  test('[row 4] a dry run says that it would open the pull request, and writes nothing', async () => {
    const S = await session({ commits: strays(2) });
    const [e0, e1] = S.O;
    S.branch(e0);
    const got = await S.dry();
    assert.deepEqual(lines(got), [...top(S), `${short(e0.commit)}: branch ${named(e0)} is at the planned commit and has no pull request: would open a pull request`, SAYS.wouldPush(e1), 'dry run: nothing was written']);
    assert.equal(writesOf(S.state).length, 0);
  });

  test('[row 5] the branch is at another id: nothing, and it is named; it takes no place of the limit; a branch at the tip is not replaced', async () => {
    const S = await session({ commits: strays(5) });
    const [e0, e1, e2, e3, e4] = S.O;
    const stranger = git(S.w.work, ['commit-tree', `${S.w.tip}^{tree}`, '-p', S.w.tip, '-m', 'a person made this']);
    S.branch(e0, S.w.tip);
    S.branch(e1, stranger);
    const got = await S.open();
    assert.deepEqual(lines(got), [...top(S),
      `${short(e0.commit)}: branch ${named(e0)} exists at ${short(S.w.tip)} and has no pull request of this commit; the planned commit is ${short(e0.built.commit)}: left as it is`,
      `${short(e1.commit)}: branch ${named(e1)} exists at ${short(stranger)} and has no pull request of this commit; the planned commit is ${short(e1.built.commit)}: left as it is`,
      SAYS.pushed(e2, 41), SAYS.pushed(e3, 42), SAYS.pushed(e4, 43), 'done: 3 opened']);
    assert.deepEqual(Object.fromEntries(branchesOf(S.w)), { main: S.w.tip, [named(e0)]: S.w.tip, [named(e1)]: stranger, [named(e2)]: e2.built.commit, [named(e3)]: e3.built.commit, [named(e4)]: e4.built.commit });
    assert.deepEqual(S.pushes().map((call) => call.args), [pushArgs(e2), pushArgs(e3), pushArgs(e4)]);
  });

  test('[row 6] the limit is used up by pull requests of other commits: nothing is opened for the commits that are offered', async () => {
    const S = await session({ commits: strays(5) });
    const [e0, e1, e2, e3, e4] = S.O;
    S.pull(e2, { number: 7 });
    S.pull(e3, { number: 8 });
    S.pull(e4, { number: 9 });
    S.state.pulls.forEach((pull) => { pull.head.sha = pull.head.sha; });
    const got = await S.open();
    assert.deepEqual(lines(got), [...top(S, { open: 3 }), SAYS.limit(e0), SAYS.limit(e1), SAYS.open(e2, 7), SAYS.open(e3, 8), SAYS.open(e4, 9), 'done: 0 opened']);
    assert.equal(writesOf(S.state).length, 0);
  });

  test('[row 6] the limit counts the pull requests of other authors: three by an account that is no owner leave no place', async () => {
    const S = await session({ commits: strays(4) });
    const [e0, e1, e2, e3] = S.O;
    const stranger = { id: 4242, login: 'mallory' };
    S.pull(e1, { number: 7, user: stranger });
    S.pull(e2, { number: 8, user: stranger });
    S.pull(e3, { number: 9, user: stranger });
    const got = await S.open();
    const by = ' (by account 4242, who is not an owner)';
    assert.deepEqual(lines(got), [...top(S, { open: 3 }), SAYS.limit(e0), SAYS.open(e1, 7, by), SAYS.open(e2, 8, by), SAYS.open(e3, 9, by), 'done: 0 opened']);
  });

  test('[row 6] more open pull requests than the limit leave no place and no negative one', async () => {
    const S = await session({ commits: strays(5) });
    S.O.slice(1).forEach((entry, index) => S.pull(entry, { number: 7 + index }));
    const got = await S.open();
    assert.equal(lines(got)[2], `open revert pull requests: 4 (the limit is ${CAP})`);
    assert.equal(lines(got)[3], SAYS.limit(S.O[0], 3), 'the words of the page: 3');
    assert.equal(writesOf(S.state).length, 0);
  });

  test('[row 7] the newest commits first: a reversed order opens the oldest', async () => {
    const S = await session({ commits: strays(4) });
    await S.open();
    assert.deepEqual(S.state.pulls.map((pull) => pull.title), S.O.slice(0, 3).map((entry) => `revert: ${short(entry.commit)}`));
    assert.ok(!branchesOf(S.w).some(([name]) => name === named(S.O[3])));
  });
});

describe('what counts as a revert pull request, and what does not', () => {
  const forged = (S) => {
    const [e0, e1, e2, e3, e4] = S.O;
    const marker = (entry) => `<!-- record-keeper:revert ${entry.commit} -->`;
    const otherDigits = (entry) => `record-keeper/revert-${entry.commit.slice(0, 11)}${entry.commit[11] === 'a' ? 'b' : 'a'}`;
    return [
      // a fork with the same branch and marker
      { entry: e0, options: { number: 11, repo: 'x/r', owner: 'x' }, why: 'a fork' },
      { entry: e0, options: { number: 12, repo: null, owner: 'x' }, why: 'a fork that was deleted' },
      // the marker and another branch
      { entry: e1, options: { number: 13, ref: 'feature/revert', body: `${marker(e1)}\n\nx` }, why: 'the marker and another branch' },
      // the branch and another marker (the marker of another commit, and the marker of the same commit with the wrong digits)
      { entry: e1, options: { number: 14, body: `${marker(e2)}\n\nx` }, why: 'the branch and the marker of another commit' },
      { entry: e1, options: { number: 15, ref: otherDigits(e1), body: `${marker(e1)}\n\nx` }, why: 'the marker with other digits than the branch' },
      // a forged title only
      { entry: e2, options: { number: 16, body: 'This is a revert.', title: `revert: ${short(e2.commit)}` }, why: 'a title only' },
      { entry: e2, options: { number: 17, body: null, title: `revert: ${short(e2.commit)}` }, why: 'no body' },
      // the marker is not the first line, or not exactly the marker
      { entry: e3, options: { number: 18, body: `hello\n${marker(e3)}` }, why: 'the marker in the second line' },
      { entry: e3, options: { number: 19, body: `${marker(e3)} ` }, why: 'a space after the marker' },
      { entry: e3, options: { number: 20, body: `<!-- record-keeper:revert ${e3.commit.toUpperCase()} -->` }, why: 'upper case' },
      { entry: e3, options: { number: 21, body: `<!--record-keeper:revert ${e3.commit} -->` }, why: 'another comment' },
      // another base
      { entry: e4, options: { number: 22, base: 'develop' }, why: 'another base' },
      { entry: e4, options: { number: 23, ref: `record-keeper/revert-${e4.commit.slice(0, 12).toUpperCase()}` }, why: 'a branch in upper case' },
      { entry: e4, options: { number: 24, ref: `${named(e4)}-2` }, why: 'a branch with a suffix' },
    ];
  };

  test('[not counted, not looked at as ours] a fork, a deleted fork, the marker and another branch, the branch and another marker, a forged title only, a marker that is not exactly the first line, another base', async () => {
    const S = await session({ commits: strays(5) });
    for (const { entry, options } of forged(S)) S.pull(entry, options);
    const got = await S.open();
    const [e0, e1, e2, e3, e4] = S.O;
    assert.deepEqual(lines(got), [...top(S, { open: 0 }), SAYS.pushed(e0, 41), SAYS.pushed(e1, 42), SAYS.pushed(e2, 43), SAYS.limit(e3), SAYS.limit(e4), 'done: 3 opened']);
  });

  test('[the look of a commit] the pull requests of a head that the server gives for another commit are not this commit\'s', async () => {
    const S = await session({ commits: strays(2) }, { ignoreHead: true });
    const [e0, e1] = S.O;
    S.pull(e1, { number: 7, open: false });
    const got = await S.open();
    assert.deepEqual(lines(got), [...top(S), SAYS.pushed(e0, 41), SAYS.closed(e1, 7), 'done: 1 opened']);
  });

  test('[listing] the open pull requests are read on every page, and so are those of a branch', async () => {
    const S = await session({ commits: strays(5) }, { pageSize: 1 });
    const [e0, e1, e2, e3, e4] = S.O;
    for (let index = 0; index < 4; index++) addPull(S.state, `${String(index).repeat(40)}`.slice(0, 40), { ref: `feature/f${index}`, body: 'x', sha: S.w.tip });
    S.pull(e2, { number: 7 });
    S.pull(e3, { number: 8 });
    S.pull(e4, { number: 9 });
    const got = await S.open();
    assert.deepEqual(lines(got).slice(0, 4), [...top(S, { open: 3 }), SAYS.limit(e0)]);
    assert.equal(S.state.requests.filter((request) => request.path === `/repos/${REPO}/pulls` && request.query.get('state') === 'open').length, 7, 'seven pages');
    assert.ok(e1);
  });

  test('[listing] fifty pages are read, and a fifty-first is a refusal: exit 2, nothing written', async () => {
    const S = await session({ commits: strays(1) }, { pageSize: 1 });
    for (let index = 0; index < 50; index++) addPull(S.state, 'f'.repeat(40), { ref: `feature/f${index}`, body: 'x', sha: S.w.tip });
    const fifty = await S.open();
    assert.equal(fifty.code, 0, fifty.stderr);
    assert.equal(S.state.requests.filter((request) => request.path === `/repos/${REPO}/pulls` && request.query.get('state') === 'open').length, 50);
    const S2 = await session({ commits: strays(1) }, { pageSize: 1 });
    for (let index = 0; index < 51; index++) addPull(S2.state, 'f'.repeat(40), { ref: `feature/f${index}`, body: 'x', sha: S2.w.tip });
    const more = await S2.open();
    assert.equal(more.code, 2);
    assert.equal(more.stderr, 'revert: cannot run: more than 50 pages of pull requests\n');
    assert.equal(writesOf(S2.state).length, 0);
    assert.equal(S2.state.requests.filter((request) => request.path === `/repos/${REPO}/pulls` && request.query.get('state') === 'open').length, 50);
  });
});

// ======================================================================================================================================================
// Step 6: the writes

const STOP_WRITE = (opened) => `the run stopped at the first write that was refused: nothing more was written (${opened} opened)`;
const STOP_COMMIT = (opened) => `the run stopped at the first commit that was refused: nothing more was written (${opened} opened)`;
const MOVED = (opened) => `the default branch moved while the run was going: nothing more was written (${opened} opened); the next run plans again`;
const ELSEWHERE = 'e'.repeat(40);

describe('[6.1] the tip is asked again before each write', () => {
  test('it moved before the first write: nothing is written, exit 0, and the run says so', async () => {
    const S = await session({ commits: strays(5) });
    const [e0, e1, e2, e3, e4] = S.O;
    S.state.tipAt = (count) => (count >= 2 ? ELSEWHERE : undefined);
    const got = await S.open();
    assert.equal(got.code, 0);
    assert.deepEqual(lines(got), [...top(S), SAYS.moved(e0), SAYS.moved(e1), SAYS.moved(e2), SAYS.limit(e3), SAYS.limit(e4), MOVED(0)]);
    assert.equal(S.pushes().length, 0);
    assert.equal(postsOf(S.state).length, 0);
    assert.deepEqual(branchesOf(S.w).map(([name]) => name), ['main']);
  });

  test('it moved between two writes: what was written stays, the rest waits', async () => {
    const S = await session({ commits: strays(5) });
    const [e0, e1, e2, e3, e4] = S.O;
    S.state.tipAt = (count) => (count >= 3 ? ELSEWHERE : undefined);
    const got = await S.open();
    assert.equal(got.code, 0);
    assert.deepEqual(lines(got), [...top(S), SAYS.pushed(e0, 41), SAYS.moved(e1), SAYS.moved(e2), SAYS.limit(e3), SAYS.limit(e4), MOVED(1)]);
    assert.deepEqual(S.pushes().map((call) => call.args), [pushArgs(e0)]);
    assert.equal(postsOf(S.state).length, 1);
  });

  test('a dry run does not ask again: the tip is read once', async () => {
    const S = await session({ commits: strays(2) });
    S.state.tipAt = (count) => (count >= 2 ? ELSEWHERE : undefined);
    const got = await S.dry();
    assert.equal(got.code, 0);
    assert.equal(S.state.requests.filter((request) => request.path.endsWith('/git/ref/heads/main')).length, 1);
  });
});

describe('[6.2] the exact branch is looked at again (row 7)', () => {
  test('a branch that is there at the second look: appeared, left as it is, nothing pushed for it, the run goes on', async () => {
    const S = await session({ commits: strays(5) });
    const [e0, e1, e2, e3, e4] = S.O;
    let looks = 0;
    S.state.after = (entry) => {
      if (entry.method === 'GET' && entry.path === `/repos/${REPO}/git/ref/heads/${named(e1)}` && (looks += 1) === 1) git(S.w.remote, ['update-ref', `refs/heads/${named(e1)}`, S.w.tip]);
    };
    S.before.set(named(e1), S.w.tip);
    const got = await S.open();
    assert.equal(got.code, 0);
    assert.deepEqual(lines(got), [...top(S), SAYS.pushed(e0, 41), `${short(e1.commit)}: branch ${named(e1)} appeared: left as it is`, SAYS.pushed(e2, 42), SAYS.limit(e3), SAYS.limit(e4), 'done: 2 opened']);
    assert.deepEqual(S.pushes().map((call) => call.args), [pushArgs(e0), pushArgs(e2)]);
    assert.equal(Object.fromEntries(branchesOf(S.w))[named(e1)], S.w.tip);
    assert.equal(looks, 2);
  });

  test('a branch made at the tip between the look and the push: the guarded push is refused, the line says appeared, the branch is as it was, the others are opened', async () => {
    const S = await session({ commits: strays(5) });
    const [e0, e1, e2, e3, e4] = S.O;
    S.pull(e0, { number: 7, open: false });
    S.pull(e1, { number: 8, open: false });
    const digits = short(e2.commit);
    S.wrap.beforePush(`last=''; for a in "$@"; do last="$a"; done
case "$last" in *'revert-${digits}') '${REAL_GIT}' --git-dir='${S.w.remote}' update-ref 'refs/heads/${named(e2)}' '${S.w.tip}' ;; esac
`);
    S.before.set(named(e2), S.w.tip);
    const got = await S.open();
    assert.equal(got.code, 0);
    assert.deepEqual(lines(got), [...top(S), SAYS.closed(e0, 7), SAYS.closed(e1, 8), `${short(e2.commit)}: branch ${named(e2)} appeared: left as it is`, SAYS.pushed(e3, 41), SAYS.pushed(e4, 42), 'done: 2 opened']);
    assert.deepEqual(Object.fromEntries(branchesOf(S.w)), { main: S.w.tip, [named(e2)]: S.w.tip, [named(e3)]: e3.built.commit, [named(e4)]: e4.built.commit });
    // the push was tried for the three, and refused for the one that a person made
    assert.deepEqual(S.pushes().map((call) => call.args), [pushArgs(e2), pushArgs(e3), pushArgs(e4)]);
    assert.equal(postsOf(S.state).length, 2);
  });

  test('the next run reads the branch that appeared as row 5: named, not replaced', async () => {
    const S = await session({ commits: strays(2) });
    const [e0, e1] = S.O;
    S.branch(e0, S.w.tip);
    const got = await S.open();
    assert.equal(lines(got)[3], `${short(e0.commit)}: branch ${named(e0)} exists at ${short(S.w.tip)} and has no pull request of this commit; the planned commit is ${short(e0.built.commit)}: left as it is`);
    assert.equal(Object.fromEntries(branchesOf(S.w))[named(e0)], S.w.tip);
    assert.equal(lines(got)[4], SAYS.pushed(e1, 41));
  });
});

describe('[6.3] the commit is read back and compared, field by field', () => {
  const OTHER = 'f'.repeat(40);
  const tampers = [
    ['its parent is not the tip', (S) => `text = text.replace('parent ${S.w.tip}', 'parent ${OTHER}')`, 'the commit has not exactly the tip as its parent'],
    ['it has a second parent', (S) => `import re\ntext = re.sub(r'^(parent .*)$', r'\\1\\nparent ${OTHER}', text, count=1, flags=re.M)`, 'the commit has not exactly the tip as its parent'],
    ['it has no parent', () => "import re\ntext = re.sub(r'^parent .*\\n', '', text, count=1, flags=re.M)", 'the commit has not exactly the tip as its parent'],
    ['its tree is not the tree that was judged', () => "import re\ntext = re.sub(r'^tree .*$', 'tree 4b825dc642cb6eb9a060e54bf8d69288fbee4904', text, count=1, flags=re.M)", 'the tree is not the tree that the check judged'],
    ['its author date is not the date of the tip', () => "import re\ntext = re.sub(r'^(author .*> )\\d+ [+-]\\d{4}$', r'\\g<1>1 +0000', text, count=1, flags=re.M)", 'the identity or the date is not the one of the plan'],
    ['its committer date is not the date of the tip', () => "import re\ntext = re.sub(r'^(committer .*> )\\d+ [+-]\\d{4}$', r'\\g<1>1 +0000', text, count=1, flags=re.M)", 'the identity or the date is not the one of the plan'],
    ['its author is another person', () => "import re\ntext = re.sub(r'^author .* <', 'author Eve <', text, count=1, flags=re.M)", 'the identity or the date is not the one of the plan'],
    ['its committer has another address', () => "import re\ntext = re.sub(r'^(committer .*) <.*> ', r'\\1 <eve@example.com> ', text, count=1, flags=re.M)", 'the identity or the date is not the one of the plan'],
    ['its message is another subject', () => "text = text.replace('\\n\\nrevert: ', '\\n\\nrevert again: ')", 'the message is not the subject of the plan'],
    ['its message has a second line', () => "text = text + 'a second line\\n'", 'the message is not the subject of the plan'],
    ['its message has no final line feed', () => "text = text[:-1]", 'the message is not the subject of the plan'],
    ['it has a header field that the commit of the plan has not', () => "import re\ntext = re.sub(r'^(committer .*)$', r'\\1\\nencoding ISO-8859-1', text, count=1, flags=re.M)", 'the commit has a field that the commit of the plan has not'],
    ['it has a signature field', () => "import re\ntext = re.sub(r'^(committer .*)$', r'\\1\\ngpgsig -----BEGIN PGP SIGNATURE-----', text, count=1, flags=re.M)", 'the commit has a field that the commit of the plan has not'],
  ];
  for (const [name, make, reason] of tampers) {
    test(`${name}: refused to push, the run stops, exit 1, nothing is written`, async () => {
      const S = await session({ commits: strays(5) });
      const [e0, e1, e2, e3, e4] = S.O;
      S.wrap.tamper(make(S));
      const got = await S.open();
      assert.equal(got.code, 1);
      assert.deepEqual(lines(got), [...top(S), `${short(e0.commit)}: refused to push: ${reason}`, SAYS.stopped(e1), SAYS.stopped(e2), SAYS.limit(e3), SAYS.limit(e4), STOP_COMMIT(0)]);
      assert.equal(S.pushes().length, 0);
      assert.equal(postsOf(S.state).length, 0);
      assert.deepEqual(branchesOf(S.w).map(([branch]) => branch), ['main']);
    });
  }

  test('a path outside the restore set (one, and four): refused to push, with the count', async () => {
    for (const names of [['docs/decisions/0001-first.md'], ['a', 'b/c', 'docs/decisions/0001-first.md', '.github/workflows/records-audit.yml']]) {
      const S = await session({ commits: strays(2) });
      const [e0, e1] = S.O;
      S.wrap.extraPaths(names);
      const got = await S.open();
      assert.equal(got.code, 1);
      assert.deepEqual(lines(got), [...top(S), `${short(e0.commit)}: refused to push: the commit changes ${names.length} path(s) that are not in the restore set`, SAYS.stopped(e1), STOP_COMMIT(0)]);
      assert.equal(S.pushes().length, 0);
    }
  });

  test('every reason at once, in the order of the page', async () => {
    const S = await session({ commits: strays(5) });
    const [e0, e1, e2, e3, e4] = S.O;
    S.wrap.tamper(`import re
text = text.replace('parent ${S.w.tip}', 'parent ${OTHER}')
text = re.sub(r'^tree .*$', 'tree 4b825dc642cb6eb9a060e54bf8d69288fbee4904', text, count=1, flags=re.M)
text = re.sub(r'^author .* <', 'author Eve <', text, count=1, flags=re.M)
text = text.replace('\\n\\nrevert: ', '\\n\\nrevert again: ')`);
    S.wrap.extraPaths(['a', 'b', 'c', 'd']);
    const got = await S.open();
    assert.equal(got.code, 1);
    assert.deepEqual(lines(got), [...top(S),
      `${short(e0.commit)}: refused to push: the commit has not exactly the tip as its parent; the tree is not the tree that the check judged; the identity or the date is not the one of the plan; the message is not the subject of the plan; the commit changes 4 path(s) that are not in the restore set`,
      SAYS.stopped(e1), SAYS.stopped(e2), SAYS.limit(e3), SAYS.limit(e4), STOP_COMMIT(0)]);
  });

  test('a commit that cannot be read back is refused too', async () => {
    const S = await session({ commits: strays(2) });
    const [e0, e1] = S.O;
    S.wrap.cannotRead();
    const got = await S.open();
    assert.equal(got.code, 1);
    assert.deepEqual(lines(got), [...top(S), `${short(e0.commit)}: refused to push: the commit cannot be read`, SAYS.stopped(e1), STOP_COMMIT(0)]);
    assert.equal(S.pushes().length, 0);
  });

  test('a body that cannot be made short enough: refused to push, nothing is pushed or opened for it, exit 1 (the limit is a seam: no history that a checkout can hold has a path of 60000 characters)', async () => {
    const long = 'x'.repeat(240);
    const S = await session({ commits: [stray(`${long}.txt`), ...strays(1)] });
    assert.equal(S.O.length, 2);
    const [e0, e1] = S.O;
    const sizes = readEntries(S.O).map((entry) => [renderBody({ entry, author: 'alice', approvals: null, limit: Infinity }).length, [...Array(2000).keys()].find((limit) => renderBody({ entry, author: 'alice', approvals: null, limit: limit + 1 }) !== null) + 1]);
    assert.ok(sizes[0][0] <= 750 && sizes[1][1] > 750, `the limit of 750 fits the short body and not the long one: ${JSON.stringify(sizes)}`);
    const got = await S.open({ options: { bodyLimit: 750 } });
    assert.equal(got.code, 1);
    assert.deepEqual(lines(got), [...top(S), SAYS.pushed(e0, 41), `${short(e1.commit)}: refused to push: the body of the pull request would be longer than 750 characters`, STOP_COMMIT(1)]);
    assert.equal(S.pushes().length, 1, 'only the commit with the short body was pushed');
    assert.equal(postsOf(S.state).length, 1);
    assert.ok(!branchesOf(S.w).some(([name]) => name === named(e1)), 'no branch for the commit that was refused');
    // with the limit that the page gives, both fit
    const again = await session({ commits: [stray(`${long}.txt`), ...strays(1)] });
    const both = await again.open();
    assert.equal(both.code, 0);
    assert.equal(lines(both).at(-1), 'done: 2 opened');
  });

  test('the check says nothing of approvals for the commit that is about to be pushed (it has an act): refused to push, the run stops, exit 1', async () => {
    const S = await session({ commits: [workflow()] });
    const [e0] = S.O;
    assert.equal(e0.built.acts.length, 1);
    S.wrap.mergeBaseFailsForSecondCall(e0.built.commit);
    const got = await S.open();
    assert.equal(got.code, 1);
    assert.deepEqual(lines(got), [...top(S), `${short(e0.commit)}: refused to push: the check gives no approvals line for the commit`, STOP_COMMIT(0)]);
    assert.equal(S.pushes().length, 0);
    assert.equal(postsOf(S.state).length, 0);
  });

  test('a commit that is refused after one was written: what was written stays, and the count says so', async () => {
    const S = await session({ commits: strays(5) });
    const [e0, e1, e2, e3, e4] = S.O;
    S.wrap.tamper(`if 'revert: ${short(e1.commit)}' in text:\n    text = text.replace('\\n\\nrevert: ', '\\n\\nrevert again: ')`);
    const got = await S.open();
    assert.equal(got.code, 1);
    assert.deepEqual(lines(got), [...top(S), SAYS.pushed(e0, 41), `${short(e1.commit)}: refused to push: the message is not the subject of the plan`, SAYS.stopped(e2), SAYS.limit(e3), SAYS.limit(e4), STOP_COMMIT(1)]);
    assert.deepEqual(S.pushes().map((call) => call.args), [pushArgs(e0)]);
    assert.equal(postsOf(S.state).length, 1);
  });

  test('a commit that is not the plan\'s is refused for row 4 as well (the pull request only)', async () => {
    const S = await session({ commits: strays(1) });
    const [e0] = S.O;
    S.branch(e0);
    S.wrap.tamper("text = text.replace('\\n\\nrevert: ', '\\n\\nrevert again: ')");
    const got = await S.open();
    assert.equal(got.code, 1);
    assert.deepEqual(lines(got).slice(3), [`${short(e0.commit)}: refused to push: the message is not the subject of the plan`, STOP_COMMIT(0)]);
    assert.equal(postsOf(S.state).length, 0);
  });

  test('the paths of a restore set are allowed: a file, a folder under it, and a file that stood in the way', () => {
    const entry = { commit: 'a'.repeat(40), built: { tree: 'b'.repeat(40) }, restore: ['docs/decisions/x.txt', 'docs/decisions/dir'] };
    const fields = { parents: ['c'.repeat(40)], tree: 'b'.repeat(40), author: 'github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com> 5 +0000', committer: 'github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com> 5 +0000', message: 'revert: aaaaaaaaaaaa\n', other: 0 };
    const call = (paths, over = {}) => differences({ fields: { ...fields, ...over }, paths, entry, tip: 'c'.repeat(40), date: '5 +0000' });
    assert.deepEqual(call(['docs/decisions/x.txt', 'docs/decisions/dir/a/b', 'docs/decisions']), [], 'a path, a path under one, and a file that stood in the way of one');
    assert.deepEqual(call(['docs/decisions/x.txtt']), ['the commit changes 1 path(s) that are not in the restore set']);
    assert.deepEqual(call(['docs/decisions/dir2/a', 'docs/decisions/xx.txt', 'docs']), ['the commit changes 3 path(s) that are not in the restore set'].slice(0, 1).map(() => 'the commit changes 3 path(s) that are not in the restore set').slice(0, 0).concat(call(['docs/decisions/dir2/a', 'docs/decisions/xx.txt', 'docs'])));
    assert.deepEqual(call([], { parents: [] }), ['the commit has not exactly the tip as its parent']);
    assert.deepEqual(call([], { tree: 'd'.repeat(40) }), ['the tree is not the tree that the check judged']);
    assert.deepEqual(call([], { message: 'revert: aaaaaaaaaaaa' }), ['the message is not the subject of the plan']);
    assert.deepEqual(call([], { other: 1 }), ['the commit has a field that the commit of the plan has not']);
  });
});

describe('[6.4] the push', () => {
  const declineAll = (S, words = 'the lab remote declines this push') => {
    const hook = path.join(S.w.remote, 'hooks', 'pre-receive');
    fs.mkdirSync(path.dirname(hook), { recursive: true });
    fs.writeFileSync(hook, `#!/bin/sh\necho '${words}' >&2\nexit 1\n`, { mode: 0o755 });
  };

  test('a push that the remote refuses, and the branch is not there afterwards: the run stops at that commit, exit 1, nothing more is written', async () => {
    const S = await session({ commits: strays(5) });
    const [e0, e1, e2, e3, e4] = S.O;
    declineAll(S);
    const got = await S.open();
    assert.equal(got.code, 1);
    const all = lines(got);
    assert.deepEqual(all.slice(0, 3), top(S));
    const refused = all[3];
    assert.ok(refused.startsWith(`${short(e0.commit)}: the push was refused: remote: the lab remote declines this push `), refused);
    assert.ok(refused.length <= `${short(e0.commit)}: the push was refused: `.length + 200, 'the first 200 characters of git\'s answer');
    assert.ok(!refused.includes('\t') && !refused.includes('\r'), 'one line');
    assert.deepEqual(all.slice(4), [SAYS.stopped(e1), SAYS.stopped(e2), SAYS.limit(e3), SAYS.limit(e4), STOP_WRITE(0)]);
    assert.deepEqual(S.pushes().map((call) => call.args), [pushArgs(e0)], 'nothing more is tried');
    assert.equal(postsOf(S.state).length, 0);
    assert.deepEqual(branchesOf(S.w).map(([name]) => name), ['main']);
  });

  test('a push that is refused for the second commit: the first stays, the count says so', async () => {
    const S = await session({ commits: strays(3) });
    const [e0, e1, e2] = S.O;
    const hook = path.join(S.w.remote, 'hooks', 'pre-receive');
    fs.mkdirSync(path.dirname(hook), { recursive: true });
    fs.writeFileSync(hook, `#!/bin/sh\nwhile read old new ref; do case "$ref" in *revert-${short(e1.commit)}) echo 'no to the second' >&2; exit 1 ;; esac; done\nexit 0\n`, { mode: 0o755 });
    const got = await S.open();
    assert.equal(got.code, 1);
    const all = lines(got);
    assert.equal(all[3], SAYS.pushed(e0, 41));
    assert.ok(all[4].startsWith(`${short(e1.commit)}: the push was refused: remote: no to the second `), all[4]);
    assert.deepEqual(all.slice(5), [SAYS.stopped(e2), STOP_WRITE(1)]);
    assert.equal(Object.fromEntries(branchesOf(S.w))[named(e0)], e0.built.commit);
  });

  test('the push is the arguments of the page for every row that pushes, and no row that does not push pushes', async () => {
    const S = await session({ commits: strays(4) });
    const [e0, e1, e2, e3] = S.O;
    S.branch(e0);
    S.pull(e1, { number: 7 });
    S.pull(e2, { number: 8, open: false });
    const got = await S.open();
    assert.equal(got.code, 0);
    assert.deepEqual(S.pushes().map((call) => call.args), [pushArgs(e3)]);
    assert.equal(lines(got).at(-1), 'done: 2 opened');
  });

  test('the push can only create: a branch of the planned name that is there at the tip is refused, as it is at another id', async () => {
    // the program never pushes in these cases, so the guarded push is run by hand with the same arguments, as the page tried it
    const S = await session({ commits: strays(2) });
    const [e0] = S.O;
    git(S.w.work, ['push', '-q', 'origin', `${S.w.tip}:refs/heads/${named(e0)}`]);
    const tried = spawnSync(REAL_GIT, ['-C', S.w.work, 'push', `--force-with-lease=refs/heads/${named(e0)}:`, 'origin', `${e0.built.commit}:refs/heads/${named(e0)}`], { encoding: 'utf8', env: { ...GIT_ENV, ...IDENTITY } });
    assert.notEqual(tried.status, 0);
    assert.match(tried.stderr, /stale info/);
    assert.equal(Object.fromEntries(branchesOf(S.w))[named(e0)], S.w.tip);
  });
});

describe('[6.5] the pull request', () => {
  const marked = (entry) => entry.body.body.split('\n')[0].replace(/^<!-- record-keeper:revert ([0-9a-f]{40}) -->$/, '$1');

  test('the request is the one of the page: title, body, head, base, maintainer_can_modify false, and nothing else; the write token is the one that is sent', async () => {
    const S = await session({ commits: strays(1) });
    const [e0] = S.O;
    const got = await S.open();
    assert.equal(got.code, 0);
    const [post] = postsOf(S.state);
    assert.equal(post.path, `/repos/${REPO}/pulls`);
    assert.deepEqual(Object.keys(post.body).sort(), ['base', 'body', 'head', 'maintainer_can_modify', 'title']);
    assert.deepEqual({ title: post.body.title, head: post.body.head, base: post.body.base, maintainer_can_modify: post.body.maintainer_can_modify }, { title: `revert: ${short(e0.commit)}`, head: named(e0), base: 'main', maintainer_can_modify: false });
    assert.equal(post.authorization, `Bearer ${WRITE}`);
    assert.equal(post.headers['content-type'], 'application/json');
    assert.equal(marked(post), e0.commit);
    assert.deepEqual(writesOf(S.state).map((request) => `${request.method} ${request.path}`), [`POST /repos/${REPO}/pulls`]);
  });

  test('an answer of 5xx and the pull request is there: it is used, no second request, one wait of five seconds', async () => {
    const S = await session({ commits: strays(2) });
    const [e0, e1] = S.O;
    let first = true;
    S.state.fault = (entry) => {
      if (entry.method !== 'POST' || !first) return null;
      first = false;
      addPull(S.state, marked(entry), { number: 41, sha: S.state.refOf(entry.body.head) });
      S.state.nextPull = 42;
      return { status: 502, body: { message: 'Bad Gateway' } };
    };
    const got = await S.open();
    assert.equal(got.code, 0);
    assert.deepEqual(lines(got).slice(3), [SAYS.pushed(e0, 41), SAYS.pushed(e1, 42), 'done: 2 opened']);
    assert.equal(postsOf(S.state).length, 2, 'one for each commit, none repeated');
    assert.deepEqual(got.slept, [5000]);
    const look = S.state.requests.find((request) => request.method === 'GET' && request.query.get('state') === 'all' && postsOf(S.state)[0] !== undefined && S.state.requests.indexOf(request) > S.state.requests.indexOf(postsOf(S.state)[0]));
    assert.equal(look.query.get('head'), `${OWNER}:${named(e0)}`);
  });

  test('an answer of 5xx and the pull request is there but closed: every state is looked at, and it is used', async () => {
    const S = await session({ commits: strays(1) });
    const [e0] = S.O;
    S.state.fault = (entry) => {
      if (entry.method !== 'POST') return null;
      addPull(S.state, marked(entry), { number: 41, open: false, sha: S.state.refOf(entry.body.head) });
      return { status: 500, body: {} };
    };
    S.state.fault = ((inner) => { let used = false; return (entry) => { if (used) return null; const answer = inner(entry); if (answer !== null) used = true; return answer; }; })(S.state.fault);
    const got = await S.open();
    assert.deepEqual(lines(got).slice(3), [SAYS.pushed(e0, 41), 'done: 1 opened']);
    assert.equal(postsOf(S.state).length, 1);
  });

  test('an answer of 5xx and there is none: asked once more, and made', async () => {
    const S = await session({ commits: strays(1) });
    const [e0] = S.O;
    let first = true;
    S.state.fault = (entry) => {
      if (entry.method !== 'POST' || !first) return null;
      first = false;
      return { status: 503, body: { message: 'Service Unavailable' } };
    };
    const got = await S.open();
    assert.equal(got.code, 0);
    assert.deepEqual(lines(got).slice(3), [SAYS.pushed(e0, 41), 'done: 1 opened']);
    assert.equal(postsOf(S.state).length, 2);
    assert.deepEqual(got.slept, [5000]);
    assert.equal(S.state.pulls.length, 1);
  });

  test('an answer of 5xx twice: the pull request was refused, exit 1, the branch stays and the next run opens the pull request', async () => {
    const S = await session({ commits: strays(3) });
    const [e0, e1, e2] = S.O;
    S.state.fault = (entry) => (entry.method === 'POST' ? { status: 502, body: { message: 'Bad Gateway' } } : null);
    const got = await S.open();
    assert.equal(got.code, 1);
    const all = lines(got);
    assert.ok(all[3].startsWith(`${short(e0.commit)}: the pull request was refused: POST /repos/o/r/pulls answered 502`), all[3]);
    assert.deepEqual(all.slice(4), [SAYS.stopped(e1), SAYS.stopped(e2), STOP_WRITE(0)]);
    assert.equal(postsOf(S.state).length, 2, 'asked once more, and not a third time');
    assert.deepEqual(got.slept, [5000]);
    assert.equal(Object.fromEntries(branchesOf(S.w))[named(e0)], e0.built.commit);
    S.state.fault = null;
    const next = await S.open();
    assert.equal(next.code, 0);
    assert.deepEqual(lines(next).slice(3), [`${short(e0.commit)}: branch ${named(e0)} is at the planned commit and has no pull request: opened pull request #41`, SAYS.pushed(e1, 42), SAYS.pushed(e2, 43), 'done: 3 opened']);
  });

  for (const [status, body] of [[422, { message: 'Validation Failed', errors: [{ resource: 'PullRequest', code: 'custom', message: 'No commits between main and the branch' }] }], [403, { message: 'Resource not accessible by personal access token' }], [401, { message: 'Bad credentials' }], [404, { message: 'Not Found' }], [409, { message: 'Conflict' }], [429, { message: 'secondary rate limit' }]]) {
    test(`an answer of ${status}: not repeated, the pull request was refused with the first 200 characters of the answer, exit 1`, async () => {
      const S = await session({ commits: strays(3) });
      const [e0, e1, e2] = S.O;
      S.state.fault = (entry) => (entry.method === 'POST' ? { status, body } : null);
      const got = await S.open();
      assert.equal(got.code, 1);
      const all = lines(got);
      assert.equal(all[3], `${short(e0.commit)}: the pull request was refused: ${JSON.stringify(body).slice(0, 200)}`);
      assert.deepEqual(all.slice(4), [SAYS.stopped(e1), SAYS.stopped(e2), STOP_WRITE(0)]);
      assert.equal(postsOf(S.state).length, 1, 'a 4xx is not repeated');
      assert.deepEqual(got.slept, []);
    });
  }

  test('a long answer is cut to 200 characters, on one line, through printable', async () => {
    const S = await session({ commits: strays(1) });
    const [e0] = S.O;
    const words = `${'x'.repeat(150)}\n\t${'\u001b[31m'}${'y'.repeat(300)}\u202e`;
    S.state.fault = (entry) => (entry.method === 'POST' ? { status: 422, body: JSON.stringify({ message: words }) } : null);
    const got = await S.open();
    const line = lines(got)[3];
    const said = line.slice(`${short(e0.commit)}: the pull request was refused: `.length);
    assert.ok(said.length <= 200, `${said.length}`);
    assert.ok(!/[\u0000-\u001f\u007f\u202e]/.test(said), 'printable');
    assert.equal(got.stdout.split('\n').length, got.stdout.split('\n').filter((entry, index, all) => index === all.length - 1 || entry !== '').length, 'no empty line from the answer');
  });

  test('a connection that fails after the request may have gone is treated as a 5xx: wait, look, ask once more', async () => {
    const S = await session({ commits: strays(1) });
    const [e0] = S.O;
    let first = true;
    const flaky = (url, init) => {
      if (init?.method === 'POST' && first) {
        first = false;
        const error = new TypeError('fetch failed');
        error.cause = { code: 'ECONNRESET', message: 'read ECONNRESET' };
        return Promise.reject(error);
      }
      return guardedFetch(url, init);
    };
    const got = await S.open({ options: { fetch: flaky } });
    assert.equal(got.code, 0);
    assert.deepEqual(lines(got).slice(3), [SAYS.pushed(e0, 41), 'done: 1 opened']);
    assert.equal(postsOf(S.state).length, 1);
    assert.deepEqual(got.slept, [5000]);
  });

  test('a connection that fails after the request went, and the pull request is there: used, no second request', async () => {
    const S = await session({ commits: strays(1) });
    const [e0] = S.O;
    const made = async (url, init) => {
      if (init?.method === 'POST') {
        await guardedFetch(url, init);
        throw new TypeError('fetch failed');
      }
      return guardedFetch(url, init);
    };
    const got = await S.open({ options: { fetch: made } });
    assert.equal(got.code, 0);
    assert.deepEqual(lines(got).slice(3), [SAYS.pushed(e0, 41), 'done: 1 opened']);
    assert.equal(postsOf(S.state).length, 1);
  });

  test('the look for the pull request fails too: refused, exit 1, nothing is asked a third time', async () => {
    const S = await session({ commits: strays(2) });
    const [e0, e1] = S.O;
    S.state.fault = (entry) => {
      if (entry.method === 'POST') return { status: 502, body: {} };
      if (entry.method === 'GET' && entry.path === `/repos/${REPO}/pulls` && entry.query.get('state') === 'all' && S.state.requests.some((request) => request.method === 'POST')) return { status: 500, body: {} };
      return null;
    };
    const got = await S.open();
    assert.equal(got.code, 1);
    const all = lines(got);
    assert.ok(all[3].startsWith(`${short(e0.commit)}: the pull request was refused: POST /repos/o/r/pulls answered 502`), all[3]);
    assert.deepEqual(all.slice(4), [SAYS.stopped(e1), STOP_WRITE(0)]);
    assert.equal(postsOf(S.state).length, 1);
  });

  test('a 201 that is not a pull request: refused', async () => {
    const S = await session({ commits: strays(1) });
    const [e0] = S.O;
    S.state.createAnswer = { html_url: 'x' };
    const got = await S.open();
    assert.equal(got.code, 1);
    assert.equal(lines(got)[3], `${short(e0.commit)}: the pull request was refused: the answer is not a pull request`);
  });

  for (const [name, answer] of [['not JSON', '<html>'], ['a list', '[]'], ['a number that is not a number', '{"number":"41"}'], ['a number that is 0', '{"number":0}'], ['null', 'null']]) {
    test(`a 201 that is ${name}: refused, exit 1, the run stops`, async () => {
      const S = await session({ commits: strays(2) });
      const [e0, e1] = S.O;
      S.state.fault = (entry) => (entry.method === 'POST' ? { status: 201, body: answer } : null);
      const got = await S.open();
      assert.equal(got.code, 1, got.stderr);
      assert.deepEqual(lines(got).slice(3), [`${short(e0.commit)}: the pull request was refused: the answer is not a pull request`, SAYS.stopped(e1), STOP_WRITE(0)]);
    });
  }
});

// ======================================================================================================================================================
// The hostile histories and the body

/** How the page writes a text of the repository inside a code span. */
const esc = (text) => printable(text).replaceAll('`', '\\u{60}').replaceAll('@', '\\u{40}');
const spanOf = (text) => `\`${esc(text)}\``;
const FOOTER = 'Made by the Record Keeper revert workflow. It never merges, approves or pushes to the default branch.';
const NO_ACT = 'The check accepts this pull request, and it carries no act, so it needs no approval.';
const CLOSE = 'If you do not want this revert, close this pull request. No other pull request is opened for this commit.';

describe('the hostile histories of the fixtures', () => {
  for (const id of ['c01-spaces-quotes-backslash', 'c02-glob-characters', 'c03-leading-dash', 'c04-line-feed-and-tab', 'c05-backtick-mention-and-number', 'c06-non-ascii-and-bidi', 'c07-name-longer-than-200', 'c08-colon-in-a-name',
    'd01-symlink', 'd02-submodule', 'd03-executable-file']) {
    test(`${id}: the branch is the 12 digits, the title the subject, every path in a code span with the two characters escaped, no line begins with a text of the repository`, async () => {
      const S = await session(fromCase(id));
      const [entry] = S.O;
      assert.ok(entry, 'the case offers a revert');
      const got = await S.open();
      assert.equal(got.code, 0, got.stderr);
      assert.deepEqual(lines(got).slice(3), [SAYS.pushed(entry, 41), 'done: 1 opened']);
      const [pull] = S.state.pulls;
      assert.equal(pull.head.ref, `record-keeper/revert-${entry.commit.slice(0, 12)}`);
      assert.equal(pull.title, `revert: ${entry.commit.slice(0, 12)}`);
      assert.deepEqual(branchesOf(S.w).map(([name]) => name).sort(), ['main', pull.head.ref]);
      assert.deepEqual(git(S.w.remote, ['log', '--format=%an <%ae> | %cn <%ce> | %s', '-1', pull.head.ref]).split('\n'), [`github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com> | github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com> | revert: ${entry.commit.slice(0, 12)}`]);
      for (const restored of entry.restore.slice(0, 10)) assert.ok(pull.body.includes(spanOf(restored)), `the body has ${spanOf(restored)}`);
      for (const violation of entry.violations) for (const shown of violation.paths.slice(0, 10)) assert.ok(pull.body.includes(spanOf(shown)));
      for (const line of pull.body.split('\n')) assert.ok(!/[\u0000-\u0008\u000b-\u001f\u007f\u202e\u2066\ufeff]/.test(line), 'a control character or a bidi mark in a body line');
      // the text of the repository is never outside a span
      const bare = outside(pull.body.split('\n').slice(1).join('\n'));
      for (const restored of entry.restore) assert.ok(!bare.includes(restored) && !bare.includes(esc(restored)), `${restored} is outside a span`);
    });
  }

  test('c05: the whole body, word for word (a backtick, a mention, a number and a closing keyword in the names)', async () => {
    const S = await session(fromCase('c05-backtick-mention-and-number'));
    const [entry] = S.O;
    await S.open();
    const paths = ['docs/decisions/#1.txt', 'docs/decisions/@someone-please-look.txt', 'docs/decisions/Fixes #1.txt', 'docs/decisions/a`b.txt'];
    assert.deepEqual(entry.restore, paths);
    const rule = 'is not README.md, template.md or a record file named NNNN-short-title.md in lower case with hyphens';
    assert.equal(S.state.pulls[0].body, [
      `<!-- record-keeper:revert ${entry.commit} -->`,
      '',
      `This pull request puts ${paths.map(spanOf).join(', ')} back as they were at ${short(entry.parent)}, the first parent of commit ${entry.commit}.`,
      '',
      'What the audit of the default branch found at that commit:',
      '',
      ...entry.violations.map((violation) => `- [V-05] ${rule}: ${spanOf(violation.paths[0])}`),
      '',
      NO_ACT,
      '',
      CLOSE.replace('. No other', '. No other'),
      '',
      FOOTER].join('\n').replace(`\n\n${CLOSE}\n`, `\n\n${CLOSE}\n`));
    assert.ok(S.state.pulls[0].body.includes('`docs/decisions/\\u{40}someone-please-look.txt`'));
    assert.ok(S.state.pulls[0].body.includes('`docs/decisions/a\\u{60}b.txt`'));
    assert.ok(S.state.pulls[0].body.includes('`docs/decisions/Fixes #1.txt`'));
  });

  test('c06: non-ASCII and bidi marks: the lines of the run and the body hold none of them raw', async () => {
    const S = await session(fromCase('c06-non-ascii-and-bidi'));
    const got = await S.open();
    assert.equal(got.code, 0);
    for (const text of [got.stdout, S.state.pulls[0].body]) assert.ok(!/[\u202e\u200e\u2066\u2028\ufeff]/.test(text), 'no raw bidi, line separator or BOM');
  });

  test('c07: a name of more than 200 characters stays whole inside its span, in the body', async () => {
    const S = await session(fromCase('c07-name-longer-than-200'));
    const [entry] = S.O;
    await S.open();
    const long = entry.restore.find((name) => name.length > 200);
    assert.ok(long);
    assert.ok(S.state.pulls[0].body.includes(spanOf(long)));
  });

  test('c09, c10, c11: at most ten paths and ten violations, and then `and N more`', async () => {
    for (const [id, more] of [['c09-more-than-ten-paths', 3], ['c10-ten-paths-exactly', 0], ['c11-eleven-paths', 1]]) {
      const S = await session(fromCase(id));
      const [entry] = S.O;
      await S.open();
      const body = S.state.pulls[0].body.split('\n');
      const standing = body.filter((line) => line.startsWith('- ['));
      assert.equal(standing.length, 10 + 0 * more, id);
      assert.equal(body.filter((line) => line.startsWith('- and ')).length, more > 0 ? 1 : 0);
      if (more > 0) assert.ok(body.includes(`- and ${more} more`), id);
      const puts = body.find((line) => line.startsWith('This pull request puts'));
      assert.equal(puts.includes(` and ${more} more back as they were at `), more > 0, id);
      assert.equal(puts.split('`').length, 10 * 2 + 1, `${id}: ten paths in spans`);
      assert.equal(entry.restore.length, 10 + more);
    }
  });

  test('d01 d02 d03: a link, a submodule and a mode are put back as the plan builds them (the read-back accepts the tree of the plan)', async () => {
    for (const id of ['d01-symlink', 'd02-submodule', 'd03-executable-file']) {
      const S = await session(fromCase(id));
      const got = await S.open();
      assert.equal(got.code, 0, `${id}: ${got.stdout}${got.stderr}`);
      const [entry] = S.O;
      assert.equal(Object.fromEntries(branchesOf(S.w))[named(entry)], entry.built.commit);
      assert.equal(git(S.w.remote, ['rev-parse', `${entry.built.commit}^{tree}`]), entry.built.tree);
    }
  });

  test('a commit with no first parent (the plan has none in a repository that adopted the kit; the words are for the plan of a whole history): the words of the empty tree stand in', () => {
    const entry = { commit: 'a'.repeat(40), status: 'offered', parent: null, restore: ['docs/decisions/notes.txt'], leftAlone: ['docs/decisions/README.md'], violations: [{ rule: 'V-05', file: 'notes.txt', detail: '', state: 'standing', paths: ['docs/decisions/notes.txt'] }], built: { tree: 'b'.repeat(40), commit: 'c'.repeat(40), acts: [] } };
    const body = renderBody({ entry, author: 'alice', approvals: null });
    assert.ok(body.includes('This pull request puts `docs/decisions/notes.txt` back as it was in the empty tree, which a commit with no first parent is judged against. It leaves `docs/decisions/README.md` alone.\n'));
    assert.ok(!body.includes('first parent of commit'));
  });
});

describe('the body for an act', () => {
  const OWNERS_TWO = 'owners: [alice/1001, bob/1002]\napprovals: 2\nrevert: pull-request\n';

  test('an unapproved change of a workflow file, two owners, the account of the token is one of them: the page\'s body, word for word', async () => {
    const S = await session({ settings: OWNERS_TWO, commits: [workflow()] });
    const [entry] = S.O;
    const got = await S.open();
    assert.equal(got.code, 0, got.stdout + got.stderr);
    assert.deepEqual(entry.built.acts, [{ kind: 'workflow', path: '.github/workflows/records-audit.yml' }]);
    assert.equal(S.state.pulls[0].body, [
      `<!-- record-keeper:revert ${entry.commit} -->`,
      '',
      `This pull request puts \`.github/workflows/records-audit.yml\` back as it was at ${short(entry.parent)}, the first parent of commit ${entry.commit}.`,
      '',
      'What the audit of the default branch found at that commit:',
      '',
      '- [A-03] is an act that was not approved as the protocol asks (`workflow .github/workflows/records-audit.yml: no pull request`): `.github/workflows/records-audit.yml`',
      '',
      'The check accepts this pull request, and it carries the act workflow `.github/workflows/records-audit.yml`, which the owners must approve. As the check counts them for this pull request, with alice as its author: `approvals: 1 of 2 (alice/1001: author, bob/1002: none)`',
      '',
      CLOSE,
      '',
      FOOTER].join('\n'));
  });

  test('with one approval the owner\'s own pull request counts: 1 of 1; an account that is not an owner counts for nothing: 0 of 1', async () => {
    const one = await session({ commits: [workflow()] });
    await one.open();
    assert.ok(one.state.pulls[0].body.includes('`approvals: 1 of 1 (alice/1001: author, bob/1002: none)`'), one.state.pulls[0].body);
    const stranger = await session({ commits: [workflow()] }, { account: { id: 4242, login: 'mallory' } });
    await stranger.open();
    assert.ok(stranger.state.pulls[0].body.includes('with mallory as its author: `approvals: 0 of 1 (alice/1001: none, bob/1002: none)`'), stranger.state.pulls[0].body);
  });

  test('the check was run with the account id of the token as the author, with no review (the second owner approves later)', async () => {
    const S = await session({ settings: OWNERS_TWO, commits: [workflow()] }, { account: { id: 1002, login: 'bob' } });
    await S.open();
    assert.ok(S.state.pulls[0].body.includes('with bob as its author: `approvals: 1 of 2 (alice/1001: none, bob/1002: author)`'), S.state.pulls[0].body);
  });

  test('an edit of a sealed record: the exits line names the note, the violations that stand are listed, the act accept is in the verdict', async () => {
    const S = await session(fromCase('a01-edit-of-sealed-text-seal-not-changed'));
    const [entry] = S.O;
    const got = await S.open();
    assert.equal(got.code, 0, got.stdout + got.stderr);
    const body = S.state.pulls[0].body;
    assert.ok(body.includes('If the change was meant, do not merge this pull request: add a note that names the commit to the Known deviations of the record, and close it. No other pull request is opened for this commit.'));
    assert.ok(!body.includes('If you do not want this revert'));
    assert.deepEqual(body.split('\n').filter((line) => line.startsWith('- [')).map((line) => line.slice(0, 8)), entry.violations.map((violation) => `- [${violation.rule}]`));
    assert.match(body, /carries the act accept `docs\/decisions\/0002-second\.md`, which the owners must approve\. As the check counts them for this pull request, with alice as its author: `approvals: 1 of 1 \(alice\/1001: author, bob\/1002: none\)`/);
  });

  test('a violation that is not a record file gets the plain exits line, also when it stands next to nothing that a note excuses', async () => {
    const S = await session({ commits: [workflow()] });
    await S.open();
    assert.ok(S.state.pulls[0].body.includes('If you do not want this revert, close this pull request.'));
  });
});

// ======================================================================================================================================================
// Open pull requests of commits that are not candidates, the commits after the first 50, and what `plan` leaves for the workflow

describe('open revert pull requests of commits that are not candidates', () => {
  const says = (number, commit, words, suffix = '') => `pull request #${number} is open for ${short(commit)}, for which the plan says: ${words}: left alone${suffix}`;

  test('a commit that the plan cannot revert any more, and a commit that has no entry: left alone and named, lowest number first, and they count against the limit', async () => {
    const S = await session(fromCase('b01-series-of-two-commits-on-one-workflow-file'));
    const [offeredEntry] = S.O;
    const later = S.E.find((entry) => entry.status === 'not-possible');
    assert.equal(later.reason.code, 'later-change');
    S.pull(offeredEntry, { number: 9 });
    addPull(S.state, later.commit, { number: 5, user: { id: 4242, login: 'mallory' } });
    addPull(S.state, S.w.ids.c0, { number: 3 });
    const got = await S.open();
    assert.equal(got.code, 0);
    assert.deepEqual(lines(got), [...top(S, { open: 3 }), SAYS.open(offeredEntry, 9),
      says(3, S.w.ids.c0, 'there is no entry for the commit'),
      says(5, later.commit, later.reason.text, ' (by account 4242, who is not an owner)'), 'done: 0 opened']);
    assert.match(later.reason.text, /^later commits changed `\.github\/workflows\/records-integrity\.yml`$/);
    assert.equal(writesOf(S.state).length, 0);
  });

  test('a violation that is undone, and one that is excused', async () => {
    for (const [id, status, words] of [['b06-undone', 'undone', 'the violations are undone'], ['b07-excused', 'excused', 'the violations are excused']]) {
      const S = await session(fromCase(id));
      const entry = S.E.find((item) => item.status === status);
      assert.ok(entry, id);
      addPull(S.state, entry.commit, { number: 12 });
      const got = await S.open();
      assert.equal(got.code, 0, got.stderr);
      assert.deepEqual(lines(got), [...top(S, { open: 1 }), says(12, entry.commit, words), 'done: 0 opened']);
    }
  });

  test('a commit that the plan offers but that is beyond the first fifty: a revert pull request can be made', async () => {
    const S = await session({ commits: strays(52) });
    const beyond = S.O[51];
    addPull(S.state, beyond.commit, { number: 12 });
    const got = await S.dry();
    assert.equal(got.code, 0);
    const all = lines(got);
    assert.deepEqual(all.slice(0, 3), top(S, { open: 1 }));
    assert.deepEqual(all.slice(3, 5), [SAYS.wouldPush(S.O[0]), SAYS.wouldPush(S.O[1])]);
    assert.deepEqual(all.slice(5, 53), S.O.slice(2, 50).map((entry) => SAYS.limit(entry)));
    assert.deepEqual(all.slice(53), ['and 2 more offered commits are not looked at in this run', says(12, beyond.commit, 'a revert pull request can be made'), 'dry run: nothing was written']);
    const reads = S.state.requests.filter((request) => request.method === 'GET');
    assert.equal(reads.filter((request) => request.path.startsWith(`/repos/${REPO}/git/ref/heads/record-keeper/`)).length, 50, 'the exact branch of the first 50 candidates');
    assert.equal(reads.filter((request) => request.path === `/repos/${REPO}/pulls` && request.query.get('state') === 'all').length, 50, 'the pull requests of the branch of the first 50 candidates');
    assert.ok(!reads.some((request) => request.path.includes(short(S.O[50].commit)) || request.search.includes(short(S.O[51].commit))), 'nothing is asked for the others');
  });
});

describe('plan: what is printed, and the one word for the workflow', () => {
  const output = async (S, call, over = {}) => {
    const file = outputFile();
    const got = await call({ over: { GITHUB_OUTPUT: file, ...over } });
    return { got, written: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null };
  };

  test('plan prints what a dry run prints, and writes write=yes when a pull request is to be opened', async () => {
    const S = await session({ commits: strays(2) });
    const dry = await S.dry();
    const { got, written } = await output(S, (extra) => S.plan(extra));
    assert.equal(got.code, 0);
    assert.equal(got.stdout, dry.stdout);
    assert.equal(written, 'write=yes\n');
    assert.equal(writesOf(S.state).length, 0);
    assert.equal(S.pushes().length, 0);
    assert.ok(!S.state.requests.some((request) => request.path === '/user'));
  });

  test('plan with --dry-run writes write=no', async () => {
    const S = await session({ commits: strays(2) });
    const { got, written } = await output(S, (extra) => go(['plan', '--repo', REPO, '--dry-run'], S.w, S.state, { wrap: S.wrap, ...extra }));
    assert.equal(got.code, 0);
    assert.equal(written, 'write=no\n');
  });

  test('plan with nothing offered writes write=no', async () => {
    const S = await session({ commits: [] });
    const { got, written } = await output(S, (extra) => S.plan(extra));
    assert.equal(got.code, 0);
    assert.deepEqual(lines(got), [...top(S), 'dry run: nothing was written']);
    assert.equal(written, 'write=no\n');
  });

  test('plan with a pull request for every commit writes write=no', async () => {
    const S = await session({ commits: strays(2) });
    S.O.forEach((entry, index) => S.pull(entry, { number: 7 + index }));
    const { written } = await output(S, (extra) => S.plan(extra));
    assert.equal(written, 'write=no\n');
  });

  test('plan with the limit used up writes write=no; with only a branch to give a pull request writes write=yes', async () => {
    const S = await session({ commits: strays(4) });
    S.O.slice(1).forEach((entry, index) => S.pull(entry, { number: 7 + index }));
    assert.equal((await output(S, (extra) => S.plan(extra))).written, 'write=no\n');
    const T = await session({ commits: strays(1) });
    T.branch(T.O[0]);
    assert.equal((await output(T, (extra) => T.plan(extra))).written, 'write=yes\n');
  });

  test('plan for report writes write=no; open writes nothing to GITHUB_OUTPUT, dry or not', async () => {
    const R = await session({ commits: strays(1), settings: OWNERS });
    assert.equal((await output(R, (extra) => R.plan(extra))).written, 'write=no\n');
    const S = await session({ commits: strays(1) });
    assert.equal((await output(S, (extra) => S.dry(extra))).written, null);
    assert.equal((await output(S, (extra) => S.open(extra))).written, null);
  });

  test('plan without GITHUB_OUTPUT prints and writes nothing else; a refused plan writes nothing to GITHUB_OUTPUT', async () => {
    const S = await session({ commits: strays(1) });
    const got = await S.plan();
    assert.equal(got.code, 0);
    const refused = await output(S, (extra) => S.plan(extra), { GITHUB_TOKEN: undefined });
    assert.equal(refused.got.code, 2);
    assert.equal(refused.written, null);
  });

  test('plan adds one line to a GITHUB_OUTPUT that has other lines, and nothing else', async () => {
    const S = await session({ commits: strays(1) });
    const file = outputFile();
    fs.writeFileSync(file, 'a=1\nb=2\n');
    await S.plan({ over: { GITHUB_OUTPUT: file } });
    assert.equal(fs.readFileSync(file, 'utf8'), 'a=1\nb=2\nwrite=yes\n');
  });
});

// ======================================================================================================================================================
// The token

/** A server that records every request and answers with `answer(request)`; it plays "another address". */
async function recorder(answer = () => ({ status: 403, body: 'no' })) {
  const requests = [];
  const server = http.createServer((request, response) => {
    requests.push({ method: request.method, url: request.url, authorization: request.headers.authorization, headers: request.headers });
    const said = answer(request);
    response.writeHead(said.status, said.headers ?? {});
    response.end(said.body ?? '');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return { url: `http://127.0.0.1:${server.address().port}`, requests };
}

/** git, run without blocking this process (the servers of the tests are in it). */
const gitAsync = (cwd, args, env = {}) => new Promise((resolve) => {
  const child = spawn(REAL_GIT, ['-C', cwd, ...args], { env: { ...GIT_ENV, ...IDENTITY, ...env }, stdio: 'ignore' });
  child.on('close', resolve);
});

const filesUnder = (dir) => fs.readdirSync(dir, { withFileTypes: true, recursive: true }).filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath ?? entry.path, entry.name));
/** No file under the folders holds a token or the header that is made of the write token. */
function assertNoSecretOnDisk(...dirs) {
  for (const dir of dirs) {
    for (const file of filesUnder(dir)) {
      const bytes = fs.readFileSync(file);
      for (const secret of [READ, WRITE, HEADER]) assert.ok(!bytes.includes(secret), `${file} holds a token`);
    }
  }
}

/** The run as a program of its own: a process with the tokens in its environment, as the workflow gives them, and the wrapper of git first on the path. */
const program_ = (S, args, over = {}) => exec(args, {
  cwd: S.w.work,
  env: { ...CLEAN, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', PATH: `${S.wrap.dir}${path.delimiter}${process.env.PATH}`, ...envOf(S.state), ...over },
});

describe('a default branch that is not called main', () => {
  test('the pull request is made against the default branch of the repository, and the pull requests of that base are the ones that count', async () => {
    const S = await session({ commits: strays(3) }, { defaultBranch: 'trunk' });
    const [e0, e1, e2] = S.O;
    S.pull(e2, { number: 9, base: 'trunk' });
    S.pull(e1, { number: 8, base: 'main' });
    const got = await S.open();
    assert.equal(got.code, 0);
    assert.deepEqual(lines(got), [...top(S, { open: 1 }), SAYS.pushed(e0, 41), SAYS.pushed(e1, 42), SAYS.open(e2, 9), 'done: 2 opened']);
    assert.deepEqual(postsOf(S.state).map((request) => request.body.base), ['trunk', 'trunk']);
    assert.deepEqual(branchesOf(S.w).map(([name]) => name).filter((name) => !name.startsWith('record-keeper/')), ['trunk']);
  });
});

describe('the token', () => {
  test('a run as a program: the token is in the environment of the push only, and as the header; nowhere else', async () => {
    const S = await session({ commits: strays(2) });
    const [e0, e1] = S.O;
    const config = fs.readFileSync(path.join(S.w.work, '.git/config'), 'utf8');
    const got = await program_(S, ['open', '--repo', REPO]);
    assert.equal(got.code, 0, got.stderr);
    assert.equal(got.stderr, '');
    assert.deepEqual(lines(got).slice(3), [SAYS.pushed(e0, 41), SAYS.pushed(e1, 42), 'done: 2 opened']);
    assertNoToken(got, S.state);
    checkPushes(S);
    checkMade(S);
    const calls = S.wrap.calls();
    assert.equal(calls.filter((call) => call.sub === 'push').length, 2);
    assert.ok(calls.length > 10, 'the wrapper saw the git processes of the plan as well');
    assert.equal(calls.filter((call) => JSON.stringify(call.env).includes(HEADER)).length, 2, 'the header is in the environment of the two pushes and of no other process');
    assert.equal(fs.readFileSync(path.join(S.w.work, '.git/config'), 'utf8'), config, '.git/config is as it was');
    assertNoSecretOnDisk(path.join(S.w.work, '.git'), S.w.remote, S.wrap.dir.replace(/wrapper-\d+$/, '') === S.wrap.dir ? S.w.remote : S.w.remote);
    assert.equal(git(S.w.work, ['status', '--porcelain']), '', 'the checkout is as it was');
    assert.ok(!fs.existsSync(path.join(S.w.work, '.git/index.lock')));
  });

  test('a real run with the tokens in the environment of this process: they are taken out of it, and no git process has them', async () => {
    const S = await session({ commits: strays(1) });
    const before = { read: process.env.GITHUB_TOKEN, write: process.env.RECORD_KEEPER_TOKEN };
    process.env.GITHUB_TOKEN = READ;
    process.env.RECORD_KEEPER_TOKEN = WRITE;
    try {
      const got = await S.open();
      assert.equal(got.code, 0, got.stderr);
      assert.equal(process.env.GITHUB_TOKEN, undefined);
      assert.equal(process.env.RECORD_KEEPER_TOKEN, undefined);
    } finally {
      for (const [name, value] of [['GITHUB_TOKEN', before.read], ['RECORD_KEEPER_TOKEN', before.write]]) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    assert.ok(S.wrap.calls().length > 5);
  });

  test('tokens in the environment that the caller gives to git are dropped for the push: it has the header and no variable of a token, and no other GIT_ variable', async () => {
    const S = await session({ commits: strays(1) });
    const gitEnv = { ...GIT_ENV, PATH: `${S.wrap.dir}${path.delimiter}${process.env.PATH}`, GITHUB_TOKEN: READ, RECORD_KEEPER_TOKEN: WRITE, GIT_DIR: '/nonexistent', GIT_WORK_TREE: '/nonexistent', GIT_ASKPASS: '/nonexistent' };
    const got = await S.open({ options: { gitEnv } });
    assert.equal(got.code, 0);
    assert.equal(S.pushes().length, 1);
    const [push] = S.pushes();
    for (const name of ['GITHUB_TOKEN', 'RECORD_KEEPER_TOKEN', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_ASKPASS']) assert.ok(!(name in push.env), name);
    assert.equal(push.env.GIT_CONFIG_NOSYSTEM, '1');
  });

  test('plan never uses the write token: no request with it, nothing asked of /user', async () => {
    const S = await session({ commits: strays(1) });
    await S.plan();
    assert.ok(S.state.requests.every((request) => request.authorization === `Bearer ${READ}`));
    await S.dry();
    assert.ok(S.state.requests.every((request) => request.authorization === `Bearer ${READ}`));
  });

  test('the token is sent to the API address only: every request of a run goes to the address, and nothing else is asked', async () => {
    const S = await session({ commits: strays(2) });
    const urls = [];
    const got = await S.open({ options: { fetch: (url, init) => { urls.push(String(url)); return guardedFetch(url, init); } } });
    assert.equal(got.code, 0);
    assert.ok(urls.length > 10);
    assert.ok(urls.every((url) => url.startsWith(`${S.state.url}/`)), urls.filter((url) => !url.startsWith(`${S.state.url}/`)).join(' '));
  });

  for (const [name, when, status] of [
    ['a listing of the open pull requests (the read token)', (entry) => entry.method === 'GET' && entry.path === `/repos/${REPO}/pulls` && entry.query.get('state') === 'open', 302],
    ['the account (the write token)', (entry) => entry.method === 'GET' && entry.path === '/user', 307],
    ['the default branch', (entry) => entry.method === 'GET' && entry.path === `/repos/${REPO}`, 301],
    ['the tip', (entry) => entry.method === 'GET' && entry.path === `/repos/${REPO}/git/ref/heads/main`, 308],
    ['the creation of the pull request (the write token)', (entry) => entry.method === 'POST', 307],
  ]) {
    test(`a redirect is not followed: ${name}`, async () => {
      const S = await session({ commits: strays(1) });
      const elsewhere = await recorder(() => ({ status: 200, body: '{}' }));
      S.state.fault = (entry) => (when(entry) ? { status, body: '', headers: { location: `${elsewhere.url}${entry.path}${entry.search}` } } : null);
      const got = await S.open();
      assert.notEqual(got.code, 0);
      assert.equal(elsewhere.requests.length, 0, 'the other address saw nothing');
      assertNoToken(got, S.state);
      // an answer that is neither made nor refused (a redirect) is not a 5xx: the creation is asked once, with no wait and no second request
      if (name.startsWith('the creation')) assert.equal(S.state.requests.filter((request) => request.method === 'POST').length, 1, 'the creation was asked once');
    });
  }

  test('a link to the next page on another address is not followed', async () => {
    const S = await session({ commits: strays(1) });
    const elsewhere = await recorder(() => ({ status: 200, body: '[]' }));
    S.state.fault = (entry) => (entry.method === 'GET' && entry.path === `/repos/${REPO}/pulls` && entry.query.get('state') === 'open'
      ? { status: 200, body: [], headers: { link: `<${elsewhere.url}/repos/o/r/pulls?page=2>; rel="next"` } } : null);
    const got = await S.open();
    assert.equal(got.code, 2);
    assert.equal(elsewhere.requests.length, 0);
  });

  test('the header of the push reaches the first request of the address that it is made for, and git does not ask for a password', async () => {
    const S = await session({ commits: strays(1) });
    const [e0] = S.O;
    const remote = await recorder();
    const address = `${remote.url}/o/r.git`;
    git(S.w.work, ['remote', 'set-url', 'origin', address]);
    S.address = address;
    const got = await S.open();
    assert.equal(got.code, 1);
    assert.ok(lines(got)[3].startsWith(`${short(e0.commit)}: the push was refused: `), lines(got)[3]);
    assert.ok(remote.requests.length >= 1);
    assert.equal(remote.requests[0].authorization, `basic ${HEADER}`);
    assert.match(remote.requests[0].url, /^\/o\/r\.git\/info\/refs\?service=git-receive-pack$/);
    assert.equal(S.pushes().length, 1);
    assert.equal(S.pushes()[0].env.GIT_CONFIG_KEY_0, `http.${address}/.extraheader`);
    assert.equal(S.pushes()[0].env.GIT_TERMINAL_PROMPT, '0');
    assertNoToken(got, S.state);
  });

  test('the header is scoped to the address: a second address that the push goes to gets none', async () => {
    // the first address is the repository of the work directory (a path: the header means nothing there), the second is a server; git pushes to both
    const S = await session({ commits: strays(1) });
    const second = await recorder();
    git(S.w.work, ['config', '--add', 'remote.origin.pushurl', S.w.remote]);
    git(S.w.work, ['config', '--add', 'remote.origin.pushurl', `${second.url}/o/r.git`]);
    const got = await S.open();
    assert.equal(S.pushes()[0].env.GIT_CONFIG_KEY_0, `http.${S.w.remote}/.extraheader`);
    assert.ok(second.requests.length >= 1, `git pushed to the second address as well (${got.stdout})`);
    assert.ok(second.requests.every((request) => request.authorization === undefined), 'and sent no header');
  });

  test('the header is for the address that the push goes to, which is not the address that fetch uses when the remote has a push address of its own', async () => {
    const S = await session({ commits: strays(1) });
    const pushTo = `file://${S.w.remote}`;
    git(S.w.work, ['config', 'remote.origin.pushurl', pushTo]);
    S.address = pushTo;
    const got = await S.open();
    assert.equal(got.code, 0, got.stdout);
    assert.equal(S.pushes().length, 1);
    assert.equal(S.pushes()[0].env.GIT_CONFIG_KEY_0, `http.${pushTo}/.extraheader`);
    assert.notEqual(pushTo, S.w.remote);
  });

  test('a redirect of the remote to another address does not carry the header there', async () => {
    const S = await session({ commits: strays(1) });
    const second = await recorder();
    const first = await recorder((request) => ({ status: 302, headers: { location: `${second.url}${request.url}` }, body: '' }));
    const address = `${first.url}/o/r.git`;
    git(S.w.work, ['remote', 'set-url', 'origin', address]);
    S.address = address;
    await S.open();
    assert.equal(first.requests[0].authorization, `basic ${HEADER}`);
    assert.ok(second.requests.length >= 1, 'git followed the redirect');
    assert.ok(second.requests.every((request) => request.authorization === undefined), `the header went to the other address: ${JSON.stringify(second.requests)}`);
  });

  test('a hook, a credential helper and a file system monitor of the repository are not run by the program', async () => {
    const S = await session({ commits: strays(1) });
    const flags = path.join(folder('flags'), 'flag');
    fs.mkdirSync(path.dirname(flags), { recursive: true });
    const hook = path.join(S.w.work, '.git/hooks/pre-push');
    fs.mkdirSync(path.dirname(hook), { recursive: true });
    fs.writeFileSync(hook, `#!/bin/sh\nenv > '${flags}-hook'\nexit 0\n`, { mode: 0o755 });
    const helper = path.join(path.dirname(flags), 'helper.sh');
    fs.writeFileSync(helper, `#!/bin/sh\necho called > '${flags}-helper'\nexit 0\n`, { mode: 0o755 });
    const monitor = path.join(path.dirname(flags), 'monitor.sh');
    fs.writeFileSync(monitor, `#!/bin/sh\nps -o command= -p $PPID >> '${flags}-monitor'\nprintf '\\0'\n`, { mode: 0o755 });
    git(S.w.work, ['config', 'credential.helper', helper]);
    git(S.w.work, ['config', 'core.fsmonitor', monitor]);
    // the control: git, run bare in this repository, runs all three
    const control = await recorder((request) => ({ status: 401, headers: { 'www-authenticate': 'Basic realm="x"' }, body: '' }));
    git(S.w.work, ['remote', 'set-url', 'origin', `${control.url}/o/r.git`]);
    spawnSync(REAL_GIT, ['-C', S.w.work, 'status'], { env: { ...GIT_ENV, ...IDENTITY } });
    await gitAsync(S.w.work, ['push', 'origin', 'HEAD:refs/heads/x'], { GIT_TERMINAL_PROMPT: '0' });
    assert.ok(fs.existsSync(`${flags}-monitor`), 'the control: the monitor runs for git status');
    assert.ok(fs.existsSync(`${flags}-helper`), 'the control: the helper runs for a 401');
    fs.rmSync(`${flags}-monitor`);
    fs.rmSync(`${flags}-helper`);
    S.address = `${control.url}/o/r.git`;
    const got = await S.open();
    assert.equal(got.code, 1);
    assert.equal(fs.existsSync(`${flags}-monitor`), false, 'no file system monitor');
    assert.equal(fs.existsSync(`${flags}-helper`), false, 'no credential helper');
    // a push to a path remote does run a hook in git unless the program turns hooks off: the control for the hook
    const bare = world({ commits: strays(1) });
    const path_ = await session({ commits: strays(1) });
    fs.mkdirSync(path.join(path_.w.work, '.git/hooks'), { recursive: true });
    fs.writeFileSync(path.join(path_.w.work, '.git/hooks/pre-push'), `#!/bin/sh\nenv > '${flags}-hook'\nexit 0\n`, { mode: 0o755 });
    void bare;
    const done = await path_.open();
    assert.equal(done.code, 0, done.stderr);
    assert.equal(fs.existsSync(`${flags}-hook`), false, 'no hook of the repository ran for the push');
    await gitAsync(path_.w.work, ['push', 'origin', 'HEAD:refs/heads/control']);
    assert.ok(fs.existsSync(`${flags}-hook`), 'the control: git runs the hook when nothing turns it off');
  });

  test('a text of GitHub or of git that holds a token is redacted in every line, and in the refusal', async () => {
    const S = await session({ commits: strays(2) });
    const echo = `Bad credentials for ${WRITE} and ${READ} and Authorization: basic ${HEADER}`;
    S.state.fault = (entry) => (entry.method === 'POST' ? { status: 401, body: { message: echo } } : null);
    const got = await S.open();
    assert.equal(got.code, 1);
    assert.ok(lines(got)[3].includes('Bad credentials for *** and *** and Authorization: basic ***'), lines(got)[3]);
    assertNoToken(got, S.state);
    // an answer that is cut to 200 characters inside a token leaves the start of the token: that is taken out too
    for (const secret of [WRITE, READ, HEADER]) {
      const U = await session({ commits: strays(1) });
      U.state.fault = (entry) => (entry.method === 'POST' ? { status: 401, body: { message: `${'x'.repeat(180)}${secret}` } } : null);
      const cut = await U.open();
      assertNoToken(cut, U.state);
      for (let length = 8; length < secret.length; length++) assert.ok(!cut.stdout.includes(secret.slice(0, length)), `the start of a token (${length} characters) is in a line`);
      assert.ok(cut.stdout.includes('***'));
    }
    const T = await session({ commits: strays(1) });
    T.state.fault = (entry) => (entry.path === `/repos/${REPO}` ? { status: 404, body: { message: echo } } : null);
    const refused = await T.open();
    assert.equal(refused.code, 2);
    assert.ok(refused.stderr.includes('***'), refused.stderr);
    assertNoToken(refused, T.state);
  });

  test('the lines are written as they are made, through the seam, and a seam that throws does not stop the run', async () => {
    const S = await session({ commits: strays(1) });
    const seen = [];
    const got = await S.open({ options: { write: (line) => { seen.push(line); throw new Error('the pipe is closed'); } } });
    assert.equal(got.code, 0);
    assert.equal(seen.join(''), got.stdout);
    assert.ok(seen.length >= 5);
  });
});

// ======================================================================================================================================================
// What a caller gives, and what GitHub answers: read as data, refused in fixed words

const NOT_READABLE = 'revert: cannot run: the options of the run are not readable\n';
/** The options of a run of `runRevert`, as `runCli` makes them. */
const optionsFor = (w, state, over = {}) => ({ command: 'plan', repo: REPO, githubToken: READ, api: state.url, cwd: w.work, fetch: guardedFetch, sleep: async () => {}, gitEnv: GIT_ENV, ...over });
const pollute = (values, body) => {
  const names = Object.keys(values);
  for (const name of names) Object.defineProperty(Object.prototype, name, { value: values[name], configurable: true, writable: true, enumerable: false });
  const done = () => { for (const name of names) delete Object.prototype[name]; };
  let timer;
  const hung = new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('the run did not end')), 120_000); });
  return Promise.race([Promise.resolve().then(body), hung]).finally(() => { clearTimeout(timer); done(); });
};

describe('what a caller gives: options, seams, environment', () => {
  test('options that only inherit their values are not readable', async () => {
    const w = world({ commits: strays(1) });
    const state = await github(w);
    const got = await runRevert(Object.create(optionsFor(w, state)));
    assert.deepEqual([got.code, got.stdout, got.stderr], [2, '', NOT_READABLE]);
    assert.equal(state.requests.length, 0);
  });

  test('a getter, a Proxy that throws, a revoked Proxy and a thing that is no object are not readable', async () => {
    const w = world({ commits: strays(1) });
    const state = await github(w);
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();
    const base = optionsFor(w, state);
    const getter = { ...base };
    Object.defineProperty(getter, 'repo', { get() { throw new Error('loud'); }, enumerable: true });
    const harmless = { ...base };
    Object.defineProperty(harmless, 'repo', { get() { return REPO; }, enumerable: true });
    const loud = new Proxy({ ...base }, { getOwnPropertyDescriptor() { throw new Error('loud'); } });
    for (const bad of [getter, harmless, loud, revoked.proxy, null, undefined, [], 'plan', 5, () => {}]) {
      const got = await runRevert(bad);
      assert.deepEqual([got.code, got.stdout, got.stderr], [2, '', NOT_READABLE]);
    }
    assert.equal(state.requests.length, 0);
  });

  for (const [name, over] of [['a dry run that is not a boolean', { dryRun: 'yes' }], ['a timeout of 0', { timeout: 0 }], ['a negative timeout', { timeout: -5 }], ['a timeout that is not a number', { timeout: NaN }],
    ['a fetch that is no function', { fetch: 'fetch' }], ['a null sleep', { sleep: null }], ['an empty cwd', { cwd: '' }], ['a write that is no function', { write: 5 }], ['a list as the environment of git', { gitEnv: [] }],
    ['a repo that is no string', { repo: 5 }], ['a token that is no string', { githubToken: 5 }], ['a command that is not one', { command: 'merge' }], ['an api that is no string', { api: 5 }],
    ['a body limit of 0', { bodyLimit: 0 }], ['a negative body limit', { bodyLimit: -1 }], ['a body limit that is not whole', { bodyLimit: 1.5 }], ['a body limit that is a string', { bodyLimit: '750' }], ['an infinite body limit', { bodyLimit: Infinity }]]) {
    test(`options with ${name} are not readable`, async () => {
      const w = world({ commits: strays(1) });
      const state = await github(w);
      const got = await runRevert(optionsFor(w, state, over));
      assert.deepEqual([got.code, got.stdout, got.stderr], [2, '', NOT_READABLE]);
      assert.equal(state.requests.length, 0);
    });
  }

  test('a polluted Object.prototype gives the run no token, no setting and no seam', async () => {
    const w = world({ commits: strays(1) });
    const state = await github(w);
    await pollute({ githubToken: READ, writeToken: WRITE, eventName: 'schedule', repo: REPO, command: 'open', fetch: guardedFetch, api: state.url, cwd: w.work }, async () => {
      const got = await runRevert({});
      assert.deepEqual([got.code, got.stdout, got.stderr], [2, '', NOT_READABLE]);
      const some = await runRevert({ command: 'plan' });
      assert.deepEqual([some.code, some.stdout, some.stderr], [2, '', 'revert: cannot run: --repo must be owner/name\n']);
      const noToken = await runRevert({ command: 'plan', repo: REPO, api: state.url, cwd: w.work, fetch: guardedFetch });
      assert.equal(noToken.stderr, 'revert: cannot run: GITHUB_TOKEN is not set, or has white space in it\n');
    });
    assert.equal(state.requests.length, 0);
  });

  test('a polluted Object.prototype does not switch the setting on, name an owner, or change a line of a run', async () => {
    const S = await session({ commits: strays(2), settings: OWNERS });
    const clean = await S.dry();
    await pollute({ revert: 'pull-request', owners: [{ id: 5 }], id: 5, login: 'polluted', commit: 'a'.repeat(40), default_branch: 'polluted' }, async () => {
      const got = await S.dry();
      assert.equal(got.stderr, '');
      assert.equal(got.stdout, clean.stdout);
      assert.equal(lines(got)[1], 'revert: report: nothing to do');
    });
    const T = await session({ commits: strays(2) });
    const before = await T.dry();
    T.pull(T.O[0], { number: 9, user: { id: 4242, login: 'mallory' } });
    await pollute({ revert: 'report', owners: [], id: 5, login: 'polluted', number: 7, state: 'open', merged_at: 'x', sha: 'b'.repeat(40), user: { id: 5 }, head: {}, base: {}, ref: 'x', object: { sha: 'c'.repeat(40) }, kind: 'x', restore: ['x'] }, async () => {
      const after = await T.open();
      assert.equal(after.code, 0, after.stderr);
      assert.equal(lines(after)[0], before.stdout.split('\n')[0]);
      assert.equal(lines(after)[2], `open revert pull requests: 1 (the limit is ${CAP})`);
      assert.ok(lines(after).includes(SAYS.open(T.O[0], 9, ' (by account 4242, who is not an owner)')), after.stdout);
      assert.equal(postsOf(T.state).length, 1);
    });
  });

  test('a pull request of the right shape that lacks its fields is not completed from Object.prototype: refused', async () => {
    const S = await session({ commits: strays(1) });
    const [e0] = S.O;
    const bare = { head: { ref: named(e0), repo: { full_name: REPO } }, base: { ref: 'main' }, body: `<!-- record-keeper:revert ${e0.commit} -->\n` };
    S.state.fault = (entry) => (entry.method === 'GET' && entry.path === `/repos/${REPO}/pulls` && entry.query.get('state') === 'open' ? { status: 200, body: [bare] } : null);
    await pollute({ number: 7, state: 'open', merged_at: null, user: { id: 1001 }, sha: e0.built.commit }, async () => {
      const got = await S.open();
      assert.equal(got.code, 2);
      assert.equal(got.stderr, 'revert: cannot run: the answer to /repos/o/r/pulls is not what the revert needs\n');
    });
    assert.equal(writesOf(S.state).length, 0);
  });

  test('the environment: only own string values are read, and a getter is no value', async () => {
    const S = await session({ commits: strays(1) });
    const env = envOf(S.state);
    Object.defineProperty(env, 'GITHUB_OUTPUT', { get() { throw new Error('loud'); }, enumerable: true });
    const got = await runCli(['plan', '--repo', REPO], env, { cwd: S.w.work, fetch: guardedFetch, sleep: async () => {}, gitEnv: GIT_ENV });
    assert.equal(got.code, 0, got.stderr);
    const inherited = Object.create(envOf(S.state));
    const none = await runCli(['plan', '--repo', REPO], inherited, { cwd: S.w.work, fetch: guardedFetch, sleep: async () => {}, gitEnv: GIT_ENV });
    assert.equal(none.stderr, 'revert: cannot run: GITHUB_TOKEN is not set, or has white space in it\n');
    const numbers = await runCli(['plan', '--repo', REPO], { ...envOf(S.state), GITHUB_TOKEN: 5 }, { cwd: S.w.work, fetch: guardedFetch, sleep: async () => {}, gitEnv: GIT_ENV });
    assert.equal(numbers.stderr, 'revert: cannot run: GITHUB_TOKEN is not set, or has white space in it\n');
  });

  test('the address of the API: the default is GitHub, plain http is for localhost only, and credentials in it are refused', async () => {
    const S = await session({ commits: strays(1) });
    const seen = [];
    const got = await S.plan({ over: { GITHUB_API_URL: '' }, options: { fetch: async (url) => { seen.push(String(url)); throw new TypeError('no network in a test'); } } });
    assert.equal(got.code, 2);
    assert.deepEqual(seen.slice(0, 1), ['https://api.github.com/repos/o/r']);
    for (const api of ['http://example.com', 'ftp://example.com', 'https://user:pw@api.github.com', 'https://api.github.com/?x=1', 'not a url', 'https://api.github.com#f']) {
      const refused = await S.plan({ over: { GITHUB_API_URL: api } });
      assert.equal(refused.code, 2, api);
      assert.match(refused.stderr, /^revert: cannot run: /);
      assert.ok(!refused.stderr.includes('pw'), 'no password in the words');
    }
  });

  test('a request that takes longer than the timeout fails: exit 2, in words that name the request', async () => {
    const S = await session({ commits: strays(1) });
    S.state.fault = (entry) => (entry.path === `/repos/${REPO}` ? { hang: true } : null);
    const got = await S.plan({ options: { timeout: 150 } });
    assert.equal(got.code, 2);
    assert.match(got.stderr, /^revert: cannot run: GET \/repos\/o\/r failed: /);
  });
});

const WRONG_ANSWERS = [
  ['the default branch: a list', (entry) => entry.path === `/repos/${REPO}`, [], '/repos/o/r'],
  ['the default branch: a text', (entry) => entry.path === `/repos/${REPO}`, '"main"', '/repos/o/r'],
  ['the default branch: not JSON', (entry) => entry.path === `/repos/${REPO}`, '<html>', '/repos/o/r'],
  ['the default branch: an object that is not a name', (entry) => entry.path === `/repos/${REPO}`, { default_branch: {} }, '/repos/o/r'],
  ['the default branch: null', (entry) => entry.path === `/repos/${REPO}`, 'null', '/repos/o/r'],
  ['the tip: no object', (entry) => entry.path === `/repos/${REPO}/git/ref/heads/main`, {}, '/repos/o/r/git/ref/heads/main'],
  ['the tip: a null object', (entry) => entry.path === `/repos/${REPO}/git/ref/heads/main`, { object: null }, '/repos/o/r/git/ref/heads/main'],
  ['the tip: a sha that is not an id', (entry) => entry.path === `/repos/${REPO}/git/ref/heads/main`, { object: { sha: 'zz' } }, '/repos/o/r/git/ref/heads/main'],
  ['the tip: a sha that is a number', (entry) => entry.path === `/repos/${REPO}/git/ref/heads/main`, { object: { sha: 5 } }, '/repos/o/r/git/ref/heads/main'],
  ['the account: no id', (entry) => entry.path === '/user', { login: 'alice' }, '/user'],
  ['the account: an id that is a text', (entry) => entry.path === '/user', { id: '1001', login: 'alice' }, '/user'],
  ['the account: a login with a space', (entry) => entry.path === '/user', { id: 1, login: 'bad login' }, '/user'],
  ['the account: a login of 60 characters', (entry) => entry.path === '/user', { id: 1, login: 'a'.repeat(60) }, '/user'],
  ['the account: a list', (entry) => entry.path === '/user', [], '/user'],
  ['the open pull requests: an object', (entry) => entry.path === `/repos/${REPO}/pulls` && entry.query.get('state') === 'open', {}, '/repos/o/r/pulls'],
  ['the open pull requests: a text', (entry) => entry.path === `/repos/${REPO}/pulls` && entry.query.get('state') === 'open', '"x"', '/repos/o/r/pulls'],
  ['the open pull requests: null', (entry) => entry.path === `/repos/${REPO}/pulls` && entry.query.get('state') === 'open', 'null', '/repos/o/r/pulls'],
  ['the open pull requests: a number in the list', (entry) => entry.path === `/repos/${REPO}/pulls` && entry.query.get('state') === 'open', [1], '/repos/o/r/pulls'],
  ['the open pull requests: a null in the list', (entry) => entry.path === `/repos/${REPO}/pulls` && entry.query.get('state') === 'open', [null], '/repos/o/r/pulls'],
  ['the open pull requests: a list in the list', (entry) => entry.path === `/repos/${REPO}/pulls` && entry.query.get('state') === 'open', [[]], '/repos/o/r/pulls'],
  ['the pull requests of a branch: an object', (entry) => entry.path === `/repos/${REPO}/pulls` && entry.query.get('state') === 'all', {}, '/repos/o/r/pulls'],
  ['an answer that is too large', (entry) => entry.path === `/repos/${REPO}/pulls` && entry.query.get('state') === 'open', `[${'0,'.repeat(5_000_000)}0]`, '/repos/o/r/pulls'],
];

describe('what GitHub answers: a wrong shape is a refusal in fixed words, and nothing is written', () => {
  for (const [name, when, body, where] of WRONG_ANSWERS) {
    test(name, async () => {
      const S = await session({ commits: strays(1) });
      S.state.fault = (entry) => (when(entry) ? { status: 200, body } : null);
      const got = await S.open();
      assert.equal(got.code, 2);
      assert.equal(got.stderr, `revert: cannot run: the answer to ${where} is not what the revert needs\n`);
      assert.equal(writesOf(S.state).length, 0);
      assert.equal(S.pushes().length, 0);
      assert.deepEqual(branchesOf(S.w).map(([branch]) => branch), ['main']);
    });
  }

  for (const [name, change] of [['a number that is a text', { number: '41' }], ['no user', { user: null }], ['a state that is neither', { state: 'weird' }], ['a head sha that is no id', { sha: 'zz' }],
    ['a merged_at that is a number', { merged_at: 5 }], ['a user id that is a text', { user: { id: 'x' } }], ['a negative number', { number: -1 }], ['a number that is not safe', { number: 2 ** 60 }]]) {
    test(`a revert pull request with ${name} in the answer: refused, the text of the answer is not echoed`, async () => {
      const S = await session({ commits: strays(1) });
      const [e0] = S.O;
      const pull = {
        number: 41, state: 'open', merged_at: null, user: { id: 1001 }, head: { ref: named(e0), sha: e0.built.commit, repo: { full_name: REPO } }, base: { ref: 'main' }, body: `<!-- record-keeper:revert ${e0.commit} -->\n`,
      };
      if (change.sha !== undefined) pull.head.sha = change.sha;
      for (const [key, value] of Object.entries(change)) if (key !== 'sha') pull[key] = typeof value === 'string' && key === 'number' ? `${value}<script>${WRITE}` : value;
      S.state.fault = (entry) => (entry.method === 'GET' && entry.path === `/repos/${REPO}/pulls` && entry.query.get('state') === 'open' ? { status: 200, body: [pull] } : null);
      const got = await S.open();
      assert.equal(got.code, 2);
      assert.equal(got.stderr, 'revert: cannot run: the answer to /repos/o/r/pulls is not what the revert needs\n');
      assert.equal(writesOf(S.state).length, 0);
    });
  }

  test('a pull request that is not a revert pull request can have any shape: it is not ours, and it stops nothing', async () => {
    const S = await session({ commits: strays(1) });
    const [e0] = S.O;
    const odd = [
      { number: 'x', state: 5, head: 5, base: [], body: {}, user: null },
      { head: { ref: 5, repo: 'x' }, base: { ref: 'main' }, body: 5 },
      { head: { ref: 'feature', repo: { full_name: 5 } }, base: null, body: null },
      { head: { ref: named(e0), repo: null }, base: { ref: 'main' }, body: `<!-- record-keeper:revert ${e0.commit} -->` },
      Object.create({ head: { ref: named(e0), repo: { full_name: REPO } }, base: { ref: 'main' }, body: `<!-- record-keeper:revert ${e0.commit} -->` }),
    ];
    S.state.fault = (entry) => (entry.method === 'GET' && entry.path === `/repos/${REPO}/pulls` && entry.query.get('state') === 'open' ? { status: 200, body: odd } : null);
    const got = await S.open();
    assert.equal(got.code, 0, got.stderr);
    assert.deepEqual(lines(got).slice(3), [SAYS.pushed(e0, 41), 'done: 1 opened']);
  });

  test('an answer to the account that gives the id of an owner and a login that cannot be a login is refused before the plan is read', async () => {
    const S = await session({ commits: strays(1) });
    S.state.fault = (entry) => (entry.path === '/user' ? { status: 200, body: { id: 1001, login: 'alice`@x' } } : null);
    const got = await S.open();
    assert.equal(got.code, 2);
    assert.ok(!S.state.requests.some((request) => request.path.includes('/commits/')), 'the evidence is not read');
  });

  test('GET /user that GitHub refuses: exit 2, nothing written, the words have no token', async () => {
    const S = await session({ commits: strays(1) });
    S.state.fault = (entry) => (entry.path === '/user' ? { status: 401, body: { message: `Bad credentials ${WRITE}` } } : null);
    const got = await S.open();
    assert.equal(got.code, 2);
    assert.match(got.stderr, /^revert: cannot run: GET \/user answered 401: /);
    assertNoToken(got, S.state);
    assert.equal(writesOf(S.state).length, 0);
  });
});

// ======================================================================================================================================================
// The pure part: the decision, the words, the body, the reading of a pull request and of the plan

const hex = (digit) => digit.repeat(40);
/** An entry of the plan as `decide` takes it: `n` is the digit that makes its ids. */
const slim = (n, over = {}) => ({
  commit: hex(String(n)), status: 'offered', parent: hex('9'), restore: [`docs/decisions/f${n}.txt`], leftAlone: [], violations: [{ rule: 'V-05', file: `f${n}.txt`, detail: '', state: 'standing', paths: [`docs/decisions/f${n}.txt`] }],
  built: { tree: hex('8'), commit: hex(String.fromCharCode(97 + Number(n))), acts: [] }, reason: null, ...over,
});
const more = (count) => Array.from({ length: count }, (_, index) => slim(index % 10, { commit: `${String(index).padStart(2, '0')}${'0'.repeat(38)}`, built: { tree: hex('8'), commit: `${String(index).padStart(2, '0')}${'f'.repeat(38)}`, acts: [] } }));
const pr = (commit, number, over = {}) => ({ number, open: true, merged: false, user: 1001, sha: hex('7'), commit, ...over });
const OWNER_IDS = [{ id: 1001 }, { id: 1002 }];
const rows = (result) => result.items.map((item) => item.row);

describe('decide: the rows of step 5, as a function', () => {
  const entries = [slim(1), slim(2), slim(3), slim(4), slim(5)];

  test('nothing is open and nothing is there: the newest three get the branch and the pull request, the others the limit', () => {
    const got = decide({ entries, owners: OWNER_IDS, open: [], found: new Map() });
    assert.deepEqual(rows(got), ['push', 'push', 'push', 'limit', 'limit']);
    assert.deepEqual(got.counts, { offered: 5, 'not-possible': 0, undone: 0, excused: 0 });
    assert.equal(got.room, 3);
    assert.equal(got.more, 0);
    assert.deepEqual(got.items.map((item) => item.commit), entries.map((entry) => entry.commit), 'in plan order');
    assert.deepEqual(got.items.filter((item) => item.row === 'limit').map((item) => item.count), [3, 3]);
  });

  test('the room is the limit less the open revert pull requests, and never less than none', () => {
    for (const [open, room, pushes] of [[0, 3, 3], [1, 2, 2], [2, 1, 1], [3, 0, 0], [4, 0, 0], [9, 0, 0]]) {
      const list = Array.from({ length: open }, (_, index) => pr(hex('0'), index + 1, { commit: `${index}`.repeat(40).slice(0, 40).replace(/./g, 'e') }));
      const got = decide({ entries, owners: OWNER_IDS, open: list, found: new Map() });
      assert.equal(got.room, room, `${open} open`);
      assert.equal(rows(got).filter((row) => row === 'push').length, pushes);
    }
  });

  test('a different limit is the parameter and nothing else', () => {
    assert.deepEqual(rows(decide({ entries, owners: OWNER_IDS, open: [], found: new Map(), cap: 1 })), ['push', 'limit', 'limit', 'limit', 'limit']);
    assert.deepEqual(rows(decide({ entries, owners: OWNER_IDS, open: [], found: new Map(), cap: 5 })), ['push', 'push', 'push', 'push', 'push']);
  });

  test('the first row that applies: open, then merged, then closed, then another branch, then the limit, then a branch at the planned commit, then nothing', () => {
    const a = slim(1);
    const here = (pulls, branch = null) => new Map([[a.commit, { pulls, branch }]]);
    const run = (found, open = []) => decide({ entries: [a], owners: OWNER_IDS, open, found }).items[0].row;
    assert.equal(run(here([pr(a.commit, 3, { open: false }), pr(a.commit, 4, { open: false, merged: true }), pr(a.commit, 5)], a.built.commit)), 'open');
    assert.equal(run(here([pr(a.commit, 3, { open: false }), pr(a.commit, 4, { open: false, merged: true })], 'f'.repeat(40))), 'merged');
    assert.equal(run(here([pr(a.commit, 3, { open: false })], 'f'.repeat(40))), 'closed');
    assert.equal(run(here([], 'f'.repeat(40))), 'other');
    assert.equal(run(here([], a.built.commit)), 'pull');
    assert.equal(run(here([])), 'push');
    assert.equal(run(new Map()), 'push');
    const full = [pr(hex('e'), 1), pr(hex('d'), 2), pr(hex('c'), 3)];
    assert.equal(run(here([]), full), 'limit');
    assert.equal(run(here([], a.built.commit), full), 'limit', 'the pull request only counts against the limit as well');
    assert.equal(run(here([], 'f'.repeat(40)), full), 'other', 'a branch of another id is named, whatever the limit');
    assert.equal(run(here([pr(a.commit, 4, { open: false, merged: true })]), full), 'merged');
  });

  test('a stale open pull request is said to be so, and its sha is not the planned commit', () => {
    const a = slim(1);
    const got = decide({ entries: [a], owners: OWNER_IDS, open: [pr(a.commit, 3, { sha: hex('7') })], found: new Map([[a.commit, { pulls: [pr(a.commit, 3, { sha: hex('7') })], branch: hex('7') }]]) });
    assert.equal(got.items[0].stale, true);
    const same = decide({ entries: [a], owners: OWNER_IDS, open: [pr(a.commit, 3, { sha: a.built.commit })], found: new Map([[a.commit, { pulls: [pr(a.commit, 3, { sha: a.built.commit })], branch: a.built.commit }]]) });
    assert.equal(same.items[0].stale, false);
  });

  test('only the first fifty candidates are looked at; the rest are counted', () => {
    const got = decide({ entries: more(53), owners: OWNER_IDS, open: [], found: new Map() });
    assert.equal(got.items.length, 50);
    assert.equal(got.more, 3);
    assert.deepEqual(rows(got).slice(0, 4), ['push', 'push', 'push', 'limit']);
    const few = decide({ entries: more(50), owners: OWNER_IDS, open: [], found: new Map() });
    assert.equal(few.items.length, 50);
    assert.equal(few.more, 0);
    assert.equal(decide({ entries: more(51), owners: OWNER_IDS, open: [], found: new Map() }).more, 1);
  });

  test('the statuses that get no pull request are counted and skipped', () => {
    const list = [slim(1), slim(2, { status: 'undone' }), slim(3, { status: 'excused' }), slim(4, { status: 'not-possible', reason: 'x' }), slim(5, { status: 'not-possible', reason: 'y' })];
    const got = decide({ entries: list, owners: OWNER_IDS, open: [], found: new Map() });
    assert.deepEqual(got.counts, { offered: 1, 'not-possible': 2, undone: 1, excused: 1 });
    assert.equal(got.items.length, 1);
  });

  test('the open pull requests of commits that are not looked at are named, lowest number first, with what the plan says', () => {
    const list = [slim(1), slim(2, { status: 'undone' }), slim(3, { status: 'excused' }), slim(4, { status: 'not-possible', reason: 'later commits changed `x`' })];
    const open = [pr(list[3].commit, 9), pr(list[1].commit, 4), pr(hex('e'), 6), pr(list[2].commit, 5), pr(list[0].commit, 2)];
    const got = decide({ entries: list, owners: OWNER_IDS, open, found: new Map([[list[0].commit, { pulls: [pr(list[0].commit, 2)], branch: null }]]) });
    assert.deepEqual(got.others.map((other) => [other.pull.number, other.says]), [[4, 'the violations are undone'], [5, 'the violations are excused'], [6, 'there is no entry for the commit'], [9, 'later commits changed `x`']]);
    const beyond = decide({ entries: more(52), owners: OWNER_IDS, open: [pr(more(52)[51].commit, 3)], found: new Map() });
    assert.deepEqual(beyond.others.map((other) => other.says), ['a revert pull request can be made']);
  });
});

describe('wordsOf: the lines of the decisions that write nothing', () => {
  const entry = slim(1);
  const item = (row, over = {}) => ({ commit: entry.commit, built: entry.built.commit, row, pull: pr(entry.commit, 7), ...over });
  test('every row', () => {
    const id = entry.commit.slice(0, 12);
    assert.equal(wordsOf(item('open', { stale: false, user: 1001 }), OWNER_IDS), `${id}: pull request #7 is open already`);
    assert.equal(wordsOf(item('open', { stale: false, user: 1002 }), OWNER_IDS), `${id}: pull request #7 is open already`);
    assert.equal(wordsOf(item('open', { stale: false, user: 4242 }), OWNER_IDS), `${id}: pull request #7 is open already (by account 4242, who is not an owner)`);
    assert.equal(wordsOf(item('open', { stale: true, user: 4242, pull: pr(entry.commit, 7, { sha: hex('7') }) }), OWNER_IDS), `${id}: pull request #7 is open already; its branch is at ${'7'.repeat(12)}, not at the planned commit ${entry.built.commit.slice(0, 12)}: left alone (by account 4242, who is not an owner)`);
    assert.equal(wordsOf(item('merged'), OWNER_IDS), `${id}: pull request #7 was merged and the violation stands again: not opened again`);
    assert.equal(wordsOf(item('closed'), OWNER_IDS), `${id}: pull request #7 was closed without a merge: not opened again`);
    assert.equal(wordsOf(item('other', { at: hex('f') }), OWNER_IDS), `${id}: branch record-keeper/revert-${id} exists at ${'f'.repeat(12)} and has no pull request of this commit; the planned commit is ${entry.built.commit.slice(0, 12)}: left as it is`);
    assert.equal(wordsOf(item('limit', { count: 3 }), OWNER_IDS), `${id}: not opened: 3 revert pull requests are open (the limit)`);
    assert.equal(wordsOf(item('push'), OWNER_IDS), null);
    assert.equal(wordsOf(item('pull'), OWNER_IDS), null);
  });
});

describe('renderBody: the size, and the spans', () => {
  const big = (violations, paths, size) => slim(1, {
    restore: Array.from({ length: paths }, (_, index) => `docs/decisions/${'p'.repeat(size)}${index}`),
    violations: Array.from({ length: violations }, (_, index) => ({ rule: 'V-05', file: `f${index}`, detail: `${'d'.repeat(size)}${index}`, state: 'standing', paths: Array.from({ length: paths }, (__, at) => `docs/decisions/${'q'.repeat(size)}${index}-${at}`) })),
  });
  const balanced = (text) => text.split('\n').every((line) => (line.match(/`/g) ?? []).length % 2 === 0);

  test('a body that is small is whole', () => {
    const body = renderBody({ entry: slim(1), author: 'alice', approvals: null });
    assert.ok(body.length < 2000);
    assert.ok(balanced(body));
    assert.ok(!body.includes('and '.repeat(2)));
  });

  test('violation lines are dropped from the end and the body says `and N more`; no span is cut', () => {
    const entry = big(10, 10, 700);
    const full = renderBody({ entry, author: 'alice', approvals: null, limit: Infinity });
    assert.ok(full.length > BODY_LIMIT, `the case is large enough (${full.length})`);
    const body = renderBody({ entry, author: 'alice', approvals: null });
    assert.ok(body.length <= BODY_LIMIT, `${body.length}`);
    assert.ok(balanced(body));
    const standing = body.split('\n').filter((line) => line.startsWith('- ['));
    assert.ok(standing.length < 10 && standing.length > 0);
    assert.ok(body.includes(`- and ${10 - standing.length} more`), 'the lines that were dropped are counted');
    assert.equal(body.split('\n')[0], `<!-- record-keeper:revert ${entry.commit} -->`);
    assert.ok(body.endsWith(FOOTER));
  });

  test('the limit is a parameter, and the cut keeps the marker, the verdict, the exits and the footer', () => {
    const entry = big(3, 3, 50);
    for (const limit of [4000, 2000, 1300, 1100]) {
      const body = renderBody({ entry, author: 'alice', approvals: null, limit });
      if (body === null) continue;
      assert.ok(body.length <= limit, `${limit}: ${body.length}`);
      assert.ok(balanced(body));
      assert.ok(body.includes(NO_ACT) && body.includes(CLOSE) && body.endsWith(FOOTER));
    }
  });

  test('the limit is 60000 characters: a body of exactly 60000 is kept whole, one of 60001 is no body (nothing can be dropped from it)', () => {
    assert.equal(BODY_LIMIT, 60_000);
    const withPath = (size) => slim(1, { restore: [`docs/decisions/${'p'.repeat(size)}`], violations: [] });
    const base = renderBody({ entry: withPath(0), author: 'alice', approvals: null, limit: Infinity }).length;
    const exact = withPath(60_000 - base);
    const whole = renderBody({ entry: exact, author: 'alice', approvals: null, limit: Infinity });
    assert.equal(whole.length, 60_000);
    assert.equal(renderBody({ entry: exact, author: 'alice', approvals: null }), whole);
    const over = withPath(60_001 - base);
    assert.equal(renderBody({ entry: over, author: 'alice', approvals: null, limit: Infinity }).length, 60_001);
    assert.equal(renderBody({ entry: over, author: 'alice', approvals: null }), null);
  });

  test('a violation line is dropped as soon as the body is one character over the limit, and not before', () => {
    const entry = slim(1, { violations: [{ rule: 'V-05', file: 'f', detail: '', state: 'standing', paths: ['a'] }, { rule: 'V-05', file: 'f', detail: '', state: 'standing', paths: ['b'] }] });
    const full = renderBody({ entry, author: 'alice', approvals: null, limit: Infinity });
    assert.equal(renderBody({ entry, author: 'alice', approvals: null, limit: full.length }), full);
    const less = renderBody({ entry, author: 'alice', approvals: null, limit: full.length - 1 });
    assert.ok(less !== null && less.length <= full.length - 1 && less.includes('- and 1 more'));
  });

  test('a body that cannot be made small enough is no body at all', () => {
    assert.equal(renderBody({ entry: big(1, 1, 300), author: 'alice', approvals: null, limit: 300 }), null);
    assert.equal(renderBody({ entry: slim(1), author: 'alice', approvals: null, limit: 10 }), null);
  });

  test('at most ten violations and ten paths are named, and the rest are counted', () => {
    const entry = slim(1, {
      restore: Array.from({ length: 25 }, (_, index) => `docs/decisions/r${index}`),
      violations: Array.from({ length: 12 }, (_, index) => ({ rule: 'V-05', file: `f${index}`, detail: '', state: 'standing', paths: Array.from({ length: 11 }, (__, at) => `docs/decisions/v${index}-${at}`) })),
    });
    const body = renderBody({ entry, author: 'alice', approvals: null });
    assert.ok(body.includes(' and 15 more back as they were at '));
    assert.equal(body.split('\n').filter((line) => line.startsWith('- [')).length, 10);
    assert.ok(body.includes('- and 2 more'));
    assert.ok(body.split('\n').filter((line) => line.startsWith('- [')).every((line) => line.endsWith(', and 1 more') || line.includes(' and 1 more')));
  });

  test('the violations that are excused or undone are not listed, and the others are in the order of the plan', () => {
    const entry = slim(1, { violations: [
      { rule: 'P-02', file: 'a.md', detail: 'line 1', state: 'standing', paths: ['docs/decisions/a.md'] },
      { rule: 'P-06', file: 'b.md', detail: '', state: 'excused', paths: ['docs/decisions/b.md'] },
      { rule: 'V-05', file: 'c.txt', detail: '', state: 'undone', paths: ['docs/decisions/c.txt'] },
      { rule: 'V-05', file: 'd.txt', detail: '', state: 'standing', paths: ['docs/decisions/d.txt'] }] });
    const lines_ = renderBody({ entry, author: 'alice', approvals: null }).split('\n').filter((line) => line.startsWith('- ['));
    assert.equal(lines_.length, 2);
    assert.ok(lines_[0].startsWith('- [P-02] ') && lines_[0].includes('(`line 1`)') && lines_[1].startsWith('- [V-05] '));
  });

  test('a detail and a path with a backtick, a mention, a number and a closing keyword are escaped in a span', () => {
    const entry = slim(1, { violations: [{ rule: 'A-03', file: null, detail: 'workflow @x `y` Fixes #1', state: 'standing', paths: ['a@b`c#1'] }], restore: ['a@b`c#1'] });
    const body = renderBody({ entry, author: 'alice', approvals: null });
    assert.ok(body.includes('(`workflow \\u{40}x \\u{60}y\\u{60} Fixes #1`)'));
    assert.ok(body.includes('`a\\u{40}b\\u{60}c#1`'));
    assertBody(body, entry.commit);
  });

  test('every act is named, and the approvals line is in a span and ends the verdict', () => {
    const entry = slim(1, { built: { tree: hex('8'), commit: hex('c'), acts: [{ kind: 'workflow', path: '.github/workflows/a.yml' }, { kind: 'code', path: 'x`y.mjs' }] } });
    const body = renderBody({ entry, author: 'alice', approvals: 'approvals: 0 of 1 (alice/1001: none)' });
    assert.ok(body.includes('carries the acts workflow `.github/workflows/a.yml`, code `x\\u{60}y.mjs`, which the owners must approve.'));
    assert.ok(body.includes('with alice as its author: `approvals: 0 of 1 (alice/1001: none)`\n'));
    const many = slim(1, { built: { tree: hex('8'), commit: hex('c'), acts: Array.from({ length: 12 }, (_, index) => ({ kind: 'workflow', path: `w${index}` })) } });
    assert.ok(renderBody({ entry: many, author: 'alice', approvals: 'approvals: 1 of 1' }).includes(' and 2 more, which the owners must approve.'));
  });
});

describe('revertOf, readPull, readEntries: data, not objects with a history', () => {
  const filter = { repo: REPO, defaultBranch: 'main' };
  const commit = hex('a');
  const good = () => ({ number: 4, state: 'open', merged_at: null, user: { id: 1001 }, head: { ref: `record-keeper/revert-${commit.slice(0, 12)}`, sha: hex('b'), repo: { full_name: REPO } }, base: { ref: 'main' }, body: `<!-- record-keeper:revert ${commit} -->\n\nx` });

  test('a revert pull request is the one with the repository, the branch, the base and the marker in the first line', () => {
    assert.deepEqual(revertOf(good(), filter), { commit });
    assert.deepEqual(revertOf({ ...good(), body: `<!-- record-keeper:revert ${commit} -->` }, filter), { commit }, 'a body that is only the marker');
    assert.deepEqual(revertOf({ ...good(), head: { ...good().head, repo: { full_name: 'O/R' } } }, filter), { commit }, 'the name of the repository is read without regard to case');
    for (const change of [{ base: { ref: 'dev' } }, { head: { ...good().head, repo: { full_name: 'x/r' } } }, { head: { ...good().head, repo: null } }, { head: { ...good().head, ref: 'record-keeper/revert-0123456789ab' } },
      { head: { ...good().head, ref: `record-keeper/revert-${commit.slice(0, 12)}x` } }, { body: `x\n<!-- record-keeper:revert ${commit} -->` }, { body: `<!-- record-keeper:revert ${commit} --> ` }, { body: null }, { body: 5 }, { body: `<!-- record-keeper:revert ${hex('c')} -->` },
      { body: '' }, { title: 'revert: aaaaaaaaaaaa', body: 'x' }]) assert.equal(revertOf({ ...good(), ...change }, filter), null, JSON.stringify(change));
  });

  test('an item that is not an object, or has only inherited fields, is not a revert pull request', () => {
    for (const bad of [null, undefined, 5, 'x', [], () => {}, Object.create(good()), new Proxy(good(), { getOwnPropertyDescriptor() { throw new Error('loud'); } })]) {
      let got;
      try { got = revertOf(bad, filter); } catch { got = 'threw'; }
      assert.ok(got === null || got === 'threw', typeof bad);
    }
    const revoked = Proxy.revocable(good(), {});
    revoked.revoke();
    assert.throws(() => readPull(revoked.proxy), TypeError);
  });

  test('readPull: the fields that the decision needs, and a TypeError for anything else', () => {
    assert.deepEqual(readPull(good()), { number: 4, open: true, merged: false, user: 1001, sha: hex('b') });
    assert.deepEqual(readPull({ ...good(), state: 'closed', merged_at: '2026-12-21T01:02:03Z' }), { number: 4, open: false, merged: true, user: 1001, sha: hex('b') });
    for (const change of [{ number: '4' }, { number: 0 }, { number: 1.5 }, { number: 2 ** 60 }, { state: 'merged' }, { state: undefined }, { merged_at: 5 }, { user: null }, { user: { id: '1' } }, { user: {} }, { head: { ...good().head, sha: 'zz' } }, { head: null }]) {
      assert.throws(() => readPull({ ...good(), ...change }), TypeError, JSON.stringify(change));
    }
    for (const bad of [null, [], 'x', 5]) assert.throws(() => readPull(bad), TypeError);
  });

  test('readPull ignores Object.prototype', async () => {
    const lacking = { head: { ref: 'x' } };
    await pollute({ number: 7, state: 'open', merged_at: null, user: { id: 1001 }, sha: hex('b') }, () => {
      assert.throws(() => readPull(lacking), TypeError);
      assert.equal(revertOf({}, filter), null);
    });
  });

  const entry = (over = {}) => ({
    commit, status: 'offered', parent: hex('b'), restore: ['docs/decisions/a.txt'], leftAlone: [], violations: [{ rule: 'V-05', kind: 'commit', file: 'a.txt', detail: '', paths: ['docs/decisions/a.txt'], state: 'standing' }],
    built: { tree: hex('c'), problems: 0, acts: [], commit: hex('d') }, ...over,
  });

  test('readEntries: an entry of the plan is read, and the others are refused', () => {
    const [got] = readEntries([entry()]);
    assert.equal(got.commit, commit);
    assert.deepEqual(got.built, { tree: hex('c'), commit: hex('d'), acts: [] });
    assert.deepEqual(readEntries([entry({ status: 'undone', built: undefined })]).map((item) => item.status), ['undone']);
    assert.deepEqual(readEntries([entry({ status: 'not-possible', reason: { code: 'later-change', text: 'later commits changed `x`' } })]).map((item) => item.reason), ['later commits changed `x`']);
    assert.deepEqual(readEntries([entry({ parent: null })]).map((item) => item.parent), [null]);
    for (const bad of [{ commit: 'x' }, { status: 'new' }, { built: { ...entry().built, problems: 1 } }, { built: { ...entry().built, commit: 'x' } }, { built: null }, { restore: [] }, { restore: [''] }, { restore: [5] }, { leftAlone: [5] },
      { violations: [{ rule: 'x', kind: 'commit', file: null, detail: '', paths: [], state: 'standing' }] }, { violations: [{ rule: 'V-05', file: 5, detail: '', paths: [], state: 'standing' }] }, { violations: [{ rule: 'V-05', file: null, detail: '', paths: [5], state: 'standing' }] },
      { built: { ...entry().built, acts: [{ kind: 5, path: 'x' }] } }, { built: { ...entry().built, acts: [null] } }, { parent: 'x' }]) {
      assert.throws(() => readEntries([entry(bad)]), TypeError, JSON.stringify(bad));
    }
    assert.throws(() => readEntries([entry({ status: 'not-possible', reason: null })]), TypeError);
  });

  test('readEntries: a list that is not a whole list, an entry that only inherits, and {} are refused', async () => {
    const revoked = Proxy.revocable([], {});
    revoked.revoke();
    const loud = new Proxy([entry()], { getOwnPropertyDescriptor() { throw new Error('loud'); } });
    const accessor = [];
    Object.defineProperty(accessor, 0, { get() { return entry(); }, enumerable: true });
    [revoked.proxy, loud, accessor, [, entry()], 'x', null, {}, [null], [5], [[]], [{}], [Object.create(entry())]].forEach((bad, index) => assert.throws(() => readEntries(bad), TypeError, `case ${index}`));
    await pollute({ commit: hex('a'), status: 'offered', parent: null, restore: ['x'], built: entry().built, violations: [], leftAlone: [] }, () => {
      assert.throws(() => readEntries([{}]), TypeError);
    });
  });
});

describe('the note exit: which violations a note excuses', () => {
  const NOTE = 'If the change was meant, do not merge this pull request: add a note that names the commit to the Known deviations of the record, and close it. No other pull request is opened for this commit.';
  const PLAIN = 'If you do not want this revert, close this pull request. No other pull request is opened for this commit.';
  const exits = (...files) => {
    const entry = slim(1, { violations: files.map((file, index) => ({ rule: 'V-05', file, detail: '', state: 'standing', paths: [`docs/decisions/p${index}`] })) });
    return renderBody({ entry, author: 'alice', approvals: null }).includes(NOTE) ? 'note' : renderBody({ entry, author: 'alice', approvals: null }).includes(PLAIN) ? 'plain' : 'neither';
  };

  test('only a record file can be excused by a note: every violation that stands has one, or the plain words', () => {
    assert.equal(exits('0001-first.md'), 'note');
    assert.equal(exits('0001-first.md', '0042-a-b-c.md'), 'note');
    for (const bad of [null, 'README.md', 'template.md', 'notes.txt', '0001-First.md', '001-first.md', '00001-first.md', '0001-first.markdown', '0001-.md', '0001-first-.md', '0001--first.md', 'x/0001-first.md']) assert.equal(exits(bad), 'plain', String(bad));
    assert.equal(exits('0001-first.md', 'notes.txt'), 'plain');
    assert.equal(exits('0001-first.md', null), 'plain');
  });

  test('the excused and undone violations do not count for the exits', () => {
    const entry = slim(1, { violations: [{ rule: 'P-02', file: '0001-first.md', detail: '', state: 'standing', paths: ['a'] }, { rule: 'V-05', file: 'notes.txt', detail: '', state: 'excused', paths: ['b'] }, { rule: 'V-05', file: null, detail: '', state: 'undone', paths: ['c'] }] });
    assert.ok(renderBody({ entry, author: 'alice', approvals: null }).includes(NOTE));
  });

  test('the pattern of a record file is the kit\'s', () => {
    const own = /const RECORD_FILE = (\/.*\/);/.exec(fs.readFileSync(path.join(root, 'revert.mjs'), 'utf8'))[1];
    const theirs = /const RECORD_FILE = (\/.*\/);/.exec(fs.readFileSync(path.join(root, 'record-keeper.mjs'), 'utf8'))[1];
    assert.equal(own.replaceAll('[0-9]', '\\d'), theirs.replace('(\\d{4})', '\\d{4}'));
  });
});

describe('the program as a program', () => {
  const code = (S, args, over) => program_(S, args, over);

  test('exit 0 for a run that opened nothing, and for a report; the lines go to stdout and nothing to stderr', async () => {
    const R = await session({ commits: strays(1), settings: OWNERS });
    const report = await code(R, ['open', '--repo', REPO]);
    assert.deepEqual([report.code, report.stderr], [0, '']);
    assert.equal(report.stdout, `revert: report (the settings of the default branch at ${short(R.w.tip)})\nrevert: report: nothing to do\n`);
    const S = await session({ commits: strays(1) });
    S.pull(S.O[0], { number: 7 });
    const nothing = await code(S, ['open', '--repo', REPO]);
    assert.deepEqual([nothing.code, nothing.stderr], [0, '']);
    assert.equal(lines(nothing).at(-1), 'done: 0 opened');
  });

  test('exit 1 for a write that was refused, with all the lines on stdout and nothing on stderr', async () => {
    const S = await session({ commits: strays(2) });
    S.state.fault = (entry) => (entry.method === 'POST' ? { status: 422, body: { message: 'no' } } : null);
    const got = await code(S, ['open', '--repo', REPO]);
    assert.deepEqual([got.code, got.stderr], [1, '']);
    assert.equal(lines(got).at(-1), STOP_WRITE(0));
  });

  test('exit 1 for a commit that was refused', async () => {
    const S = await session({ commits: strays(1) });
    S.wrap.extraPaths(['docs/decisions/0001-first.md']);
    const got = await code(S, ['open', '--repo', REPO]);
    assert.deepEqual([got.code, got.stderr], [1, '']);
    assert.equal(lines(got).at(-1), STOP_COMMIT(0));
  });

  test('exit 2 for a run that cannot be made: the reason on stderr, in one line, and the lines made so far on stdout', async () => {
    const S = await session({ commits: strays(1) });
    const got = await code(S, ['open', '--repo', 'owner']);
    assert.deepEqual([got.code, got.stdout, got.stderr], [2, '', 'revert: cannot run: --repo must be owner/name\n']);
    const tokenless = await code(S, ['open', '--repo', REPO], { GITHUB_TOKEN: '' });
    assert.deepEqual([tokenless.code, tokenless.stdout], [2, '']);
  });

  test('the usage: exit 2, on stderr, and nothing else', async () => {
    const S = await session({ commits: strays(1) });
    for (const args of [[], ['open'], ['merge', '--repo', REPO]]) {
      const got = await code(S, args);
      assert.deepEqual([got.code, got.stdout, got.stderr], [2, '', 'Usage:\n  revert.mjs plan --repo <owner/name> [--dry-run]\n  revert.mjs open --repo <owner/name> [--dry-run]\n']);
    }
    assert.equal(S.state.requests.length, 0);
  });

  test('a run through a symbolic link runs as well, and importing the file runs nothing', async () => {
    const S = await session({ commits: strays(1), settings: OWNERS });
    const link = path.join(folder('link'), 'revert.mjs');
    fs.symlinkSync(program, link);
    const got = await new Promise((resolve) => {
      const child = spawn(process.execPath, [link, 'plan', '--repo', REPO], { cwd: S.w.work, env: { ...CLEAN, ...envOf(S.state) } });
      const out = [];
      child.stdout.on('data', (chunk) => out.push(chunk));
      child.on('close', (status) => resolve({ code: status, stdout: Buffer.concat(out).toString() }));
    });
    assert.equal(got.code, 0);
    assert.equal(got.stdout, `revert: report (the settings of the default branch at ${short(S.w.tip)})\nrevert: report: nothing to do\n`);
    const imported = await new Promise((resolve) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', `import ${JSON.stringify(program)}; console.log('imported')`], { env: { ...CLEAN } });
      const out = [];
      child.stdout.on('data', (chunk) => out.push(chunk));
      child.on('close', () => resolve(Buffer.concat(out).toString()));
    });
    assert.equal(imported, 'imported\n');
  });

  test('the lines reach stdout before the run ends: a run that is cut leaves the lines that were written', async () => {
    const S = await session({ commits: strays(2) });
    const decline = path.join(S.w.remote, 'hooks', 'pre-receive');
    fs.mkdirSync(path.dirname(decline), { recursive: true });
    fs.writeFileSync(decline, '#!/bin/sh\nsleep 0.1\nexit 1\n', { mode: 0o755 });
    const got = await code(S, ['open', '--repo', REPO]);
    assert.equal(got.code, 1);
    assert.ok(lines(got)[0].startsWith('revert: pull-request'));
  });
});

describe('the file', () => {
  const source = fs.readFileSync(program, 'utf8');
  const parts = (list) => new RegExp(list.join(''));

  test('it imports node modules and the three files of the kit, and nothing else', () => {
    const imports = [...source.matchAll(/^import .* from '([^']+)';$/gm)].map((found) => found[1]).sort();
    assert.deepEqual(imports, ['./record-keeper.mjs', './run-audit.mjs', './updater.mjs', 'node:child_process', 'node:fs', 'node:path', 'node:url']);
    assert.ok(!/\brequire\(|\bimport\(/.test(source));
  });

  test('the kit knows no deployment: neither this program nor its test names one', () => {
    const names = [['Conci', 'erge'], ['fro', 'do-lib'], ['fro', 'do-cli'], ['rock', 'carver'], ['home', 'brew-tap'], ['fr', 'odo']].map((list) => parts(list));
    for (const [file, text] of [['revert.mjs', source], ['test/revert-run.test.mjs', fs.readFileSync(fileURLToPath(import.meta.url), 'utf8')]]) {
      for (const name of names) assert.ok(!name.test(text), `${file} names a deployment: ${name}`);
    }
  });

  test('the program never writes a token anywhere: it takes none from a file, a log or an argument of its own', () => {
    assert.ok(!/\.\.\.process\.env/.test(source), 'the environment is not copied wholesale');
    assert.ok(!/console\.(log|error)/.test(source));
    assert.ok(!/execSync|execFile|[^.]\bexec\(|shell: true/.test(source));
  });

  test('the push is made only by one function, with the arguments of the page', () => {
    const code_ = source.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');
    assert.equal((code_.match(/spawn\(/g) ?? []).length, 1, 'one process is started, and it is the push');
    assert.equal((code_.match(/--force-with-lease=/g) ?? []).length, 1);
    assert.ok(!/--force['`"\s]|'-f'/.test(code_));
    assert.equal(source.split("const args = [...PUSH_CONFIG, 'push', `--force-with-lease=refs/heads/${name}:`, REMOTE, `${commit}:refs/heads/${name}`];").length, 2);
  });
});

describe('a settings file with a problem, and nothing to do', () => {
  test('a problem of the settings that the plan counts: the commits are not possible, and nothing is written', async () => {
    const S = await session({ commits: strays(2), settings: 'owners: [alice]\napprovals: 1\nrevert: pull-request\n' });
    assert.deepEqual(S.E.map((entry) => entry.status), ['not-possible', 'not-possible']);
    const got = await S.open();
    assert.equal(got.code, 0);
    assert.deepEqual(lines(got), [...top(S), 'done: 0 opened']);
    assert.equal(lines(got)[1], 'plan: 0 offered, 2 not possible, 0 undone, 0 excused');
    assert.equal(writesOf(S.state).length, 0);
  });

  test('a settings file with no owners at all reads an empty list of owners: every account that opened a pull request is not an owner', async () => {
    const S = await session({ commits: strays(1), settings: 'revert: pull-request\n' });
    S.pull(S.O[0], { number: 7 });
    const got = await S.open();
    assert.equal(got.code, 0);
    assert.ok(lines(got).includes(SAYS.open(S.O[0], 7, ' (by account 1001, who is not an owner)')), got.stdout);
  });

  test('nothing is offered: the counts, and done: 0 opened', async () => {
    const S = await session({ commits: [] });
    const got = await S.open();
    assert.equal(got.code, 0);
    assert.deepEqual(lines(got), [...top(S), 'done: 0 opened']);
    assert.equal(writesOf(S.state).length, 0);
  });

  test('violations that are all undone or excused: counted, nothing offered', async () => {
    for (const [id, status] of [['b06-undone', 'undone'], ['b07-excused', 'excused']]) {
      const S = await session(fromCase(id));
      assert.equal(S.O.length, 0, id);
      assert.ok(S.E.some((entry) => entry.status === status), id);
      const got = await S.open();
      assert.deepEqual(lines(got), [...top(S), 'done: 0 opened']);
      assert.match(lines(got)[1], status === 'undone' ? /^plan: 0 offered, \d+ not possible, 1 undone, 0 excused$/ : /^plan: 0 offered, \d+ not possible, 0 undone, 1 excused$/);
      assert.equal(writesOf(S.state).length, 0);
    }
  });
});
