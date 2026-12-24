// The workflow `Records revert` (docs/revert.md, "The workflow `Records revert`"): what the page says about the file is stated here as tests. The file is read line by line,
// with no YAML library; `lint` returns what is wrong with a text, and the tests check both the real file and damaged copies of it, so that the rules cannot silently stop saying
// anything. The kit has one copy of this workflow, `templates/workflows/records-revert.yml`, which a repository that installs the kit gets at `.github/workflows/records-revert.yml`:
// the kit does not open revert pull requests on its own history, so it runs no copy of its own, and a test says there is none.
//
// The last part is the other half of the contract: the command lines of the file are what `revert.mjs` takes (they are read from the file and given to its `parseArgs`), and
// the variables that the file gives the program are the variables that the program reads.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, describe } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CODE_FILES, WORKFLOW_FILES } from '../record-keeper.mjs';
import { parseArgs, runCli } from '../revert.mjs';
import { buildManifest } from '../tools/build-release-manifest.mjs';
import { checkManifest } from '../updater.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const TEMPLATE = 'templates/workflows/records-revert.yml';
const INSTALLED = '.github/workflows/records-revert.yml';
const PROGRAM = '.github/record-keeper/revert.mjs';
const page = fs.readFileSync(path.join(root, 'docs/revert.md'), 'utf8');
const workflow = fs.readFileSync(path.join(root, TEMPLATE), 'utf8');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'record-keeper-revert-workflow-'));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const FILTERS = ['paths', 'paths-ignore', 'branches', 'branches-ignore', 'tags', 'tags-ignore'];
const FROM_THE_EVENT = ['pull_request', 'head.sha', 'head.ref', 'head_ref', 'refs/pull', 'merge_commit', 'github.sha', 'github.ref', 'github.event.comment', 'github.event.issue', 'github.actor', 'github.event.pull_request', 'github.event.inputs', 'github.head'];
const ALLOWED_GITHUB = ['event.repository.default_branch', 'token'];
const REF = '          ref: ${{ github.event.repository.default_branch }}';
const TOKEN_LINE = '          GITHUB_TOKEN: ${{ github.token }}';
const DRY_LINE = '          DRY_RUN: ${{ inputs.dry-run }}';
const SECRET_LINE = '          RECORD_KEEPER_TOKEN: ${{ secrets.RECORD_KEEPER_TOKEN }}';
const EXPRESSIONS = new Set([REF, TOKEN_LINE, DRY_LINE, SECRET_LINE]);
const IF_LINE = "        if: steps.plan.outputs.write == 'yes'";
const PLAN_RUN = ['if [ "$DRY_RUN" = "true" ]; then', 'node .github/record-keeper/revert.mjs plan --repo "$GITHUB_REPOSITORY" --dry-run', 'else', 'node .github/record-keeper/revert.mjs plan --repo "$GITHUB_REPOSITORY"', 'fi'];
const OPEN_RUN = ['node .github/record-keeper/revert.mjs open --repo "$GITHUB_REPOSITORY"'];
const NAMES_THE_CHECK = /records[ _-]?integrity/i;

const indentOf = (line) => line.length - line.trimStart().length;
/** The lines that are not comments or blank, without the comment at the end of a line. */
const codeOf = (text) => text.split('\n').filter((line) => line.trim() !== '' && !line.trimStart().startsWith('#')).map((line) => line.replace(/\s+#.*$/, ''));
/** The lines below a key at an indent, as far as the lines are indented deeper than it. */
const under = (key, indent, within) => {
  const at = within.findIndex((line) => line === `${' '.repeat(indent)}${key}:` || line.startsWith(`${' '.repeat(indent)}${key}: `));
  if (at < 0) return [];
  const block = [];
  for (let i = at + 1; i < within.length && indentOf(within[i]) > indent; i++) block.push(within[i]);
  return block;
};
/** The steps of the job: the lines of each, from its `- ` at the indent of six to the line before the next. */
function stepsOf(code) {
  const lines = under('steps', 4, code);
  const steps = [];
  for (const line of lines) {
    if (indentOf(line) === 6 && line.trim().startsWith('- ')) steps.push([line]);
    else if (steps.length > 0) steps.at(-1).push(line);
  }
  return steps;
}
/** The command lines of a step: the line of `run:` itself, or the lines of the block under `run: |`. */
function runOf(step) {
  const at = step.findIndex((line) => /^\s*(- )?run:/.test(line));
  if (at < 0) return null;
  const rest = step[at].replace(/^\s*(- )?run:\s*/, '');
  if (rest !== '|') return [rest];
  const block = [];
  for (let i = at + 1; i < step.length && indentOf(step[i]) > indentOf(step[at]); i++) block.push(step[i].trim());
  return block;
}
const keysUnder = (key, indent, step) => under(key, indent, step).filter((line) => indentOf(line) === indent + 2).map((line) => line.trim().split(':')[0]);

/** What is wrong with the text of the workflow file, by the rules of docs/revert.md. Empty when nothing is. */
function lint(text) {
  const code = codeOf(text);
  const found = [];
  if (code[0] !== 'name: Records revert') found.push('workflow name');
  const on = under('on', 0, code);
  const events = on.filter((line) => indentOf(line) === 2).map((line) => line.trim().split(':')[0]);
  if (JSON.stringify(events) !== JSON.stringify(['schedule', 'workflow_dispatch'])) found.push(`triggers: ${events.join(',') || 'none'}`);
  if (JSON.stringify(under('schedule', 2, on).map((line) => line.trim())) !== JSON.stringify(["- cron: '23 4 * * *'"])) found.push('schedule');
  const inputs = under('inputs', 4, on);
  const names = inputs.filter((line) => indentOf(line) === 6).map((line) => line.trim());
  if (JSON.stringify(names) !== JSON.stringify(['dry-run:'])) found.push('inputs');
  const dry = inputs.filter((line) => indentOf(line) === 8).map((line) => line.trim());
  if (!dry.includes('type: boolean') || !dry.includes('default: false') || dry.some((line) => line === 'required: true')) found.push('the input dry-run');
  if (JSON.stringify(under('permissions', 0, code)) !== JSON.stringify(['  contents: read']) || code.filter((line) => /^\s*permissions:/.test(line)).length !== 2) found.push('permissions are not contents: read at the top, and the job, once');
  if (JSON.stringify(under('concurrency', 0, code).map((line) => line.trim())) !== JSON.stringify(['group: records-revert', 'cancel-in-progress: false'])) found.push('concurrency');
  const job = under('jobs', 0, code);
  const jobs = job.filter((line) => indentOf(line) === 2).map((line) => line.trim().replace(/:$/, ''));
  if (jobs.length !== 1) found.push(`jobs: ${jobs.length}`);
  if (!job.includes('    name: Records revert')) found.push('job name');
  if (!job.includes('    timeout-minutes: 15')) found.push('timeout');
  if (!job.includes('    runs-on: ubuntu-latest')) found.push('runner');
  if (JSON.stringify(under('permissions', 4, job).map((line) => line.trim()).sort()) !== JSON.stringify(['checks: read', 'contents: read', 'pull-requests: read'])) found.push('permissions of the job');
  if (code.some((line) => /^\s*env:/.test(line) && indentOf(line) < 8)) found.push('environment outside a step');
  for (const line of code) {
    const key = line.trim().replace(/^- /, '').split(':')[0];
    if (FILTERS.includes(key)) found.push(`filter: ${key}`);
    if (key === 'if' && indentOf(line) === 4) found.push('condition: if on the job');
    else if (key === 'if' && line !== IF_LINE) found.push(`condition: if: ${line.trim()}`);
    if (key === 'continue-on-error') found.push('continue-on-error');
    if (key === 'uses' && !/^uses: [\w.-]+\/[\w.-]+@[0-9a-f]{40}$/.test(line.trim().replace(/^- /, ''))) found.push(`not pinned: ${line.trim()}`);
  }
  // the version of every pinned action is said, in a comment, so that a person can tell what the commit is
  for (const line of text.split('\n').filter((l) => l.includes('uses:') && !l.trimStart().startsWith('#'))) if (!/@[0-9a-f]{40} # v\d+\.\d+\.\d+$/.test(line)) found.push(`no version in a comment: ${line.trim()}`);
  const uses = under('steps', 4, code).filter((line) => line.trim().startsWith('- uses:')).map((line) => line.trim().replace(/@.*$/, ''));
  if (JSON.stringify(uses) !== JSON.stringify(['- uses: actions/checkout', '- uses: actions/setup-node'])) found.push(`actions: ${uses.join(',')}`);

  // the four steps, in order
  const steps = stepsOf(code);
  if (steps.length !== 4) found.push(`steps: ${steps.length}`);
  const [checkout, node, plan, open] = steps;
  if (checkout === undefined || !checkout[0].startsWith('      - uses: actions/checkout@')) found.push('step 1 is not the checkout');
  else {
    const withs = under('with', 8, checkout).map((line) => line.trim());
    if (!withs.includes('ref: ${{ github.event.repository.default_branch }}')) found.push('checkout of something else than the default branch');
    if (!withs.includes('fetch-depth: 0')) found.push('the checkout is shallow: the audit needs the whole history');
    if (!withs.includes('persist-credentials: false')) found.push('the checkout keeps the credentials');
    if (withs.length !== 3) found.push(`another input of the checkout: ${withs.filter((line) => !/^(ref: |fetch-depth: 0$|persist-credentials: false$)/.test(line)).join(', ')}`);
  }
  if (node === undefined || !node[0].startsWith('      - uses: actions/setup-node@') || !node.map((line) => line.trim()).includes("node-version: '24'") || node.length !== 3) found.push('node 24');
  if (plan === undefined || !plan.map((line) => line.trim()).includes('id: plan')) found.push('step 3 has no id plan');
  else {
    if (JSON.stringify(keysUnder('env', 8, plan)) !== JSON.stringify(['GITHUB_TOKEN', 'DRY_RUN']) || !plan.includes(TOKEN_LINE) || !plan.includes(DRY_LINE)) found.push(`environment of step 3: ${keysUnder('env', 8, plan).join(',')}`);
    if (plan.some((line) => /^\s*(- )?if:/.test(line))) found.push('condition: if on step 3');
    if (JSON.stringify(runOf(plan)) !== JSON.stringify(PLAN_RUN)) found.push('step 3 does not call the program as the page says');
  }
  if (open === undefined) found.push('no step 4');
  else {
    if (!open.includes(IF_LINE)) found.push('step 4 has not the condition of the page');
    if (JSON.stringify(keysUnder('env', 8, open)) !== JSON.stringify(['GITHUB_TOKEN', 'RECORD_KEEPER_TOKEN']) || !open.includes(TOKEN_LINE) || !open.includes(SECRET_LINE)) found.push(`environment of step 4: ${keysUnder('env', 8, open).join(',')}`);
    if (JSON.stringify(runOf(open)) !== JSON.stringify(OPEN_RUN)) found.push('step 4 does not call the program as the page says');
  }
  if (plan !== undefined && open !== undefined && !open.join('\n').includes(`steps.${/^\s*id: (\S+)$/m.exec(plan.join('\n'))?.[1] ?? '?'}.outputs.write`)) found.push('the condition of step 4 is not about the output of step 3');

  // the secret: one place in the whole file (a comment included), and it is step 4
  const secretLines = text.split('\n').filter((line) => line.includes('secrets.'));
  if (secretLines.length !== 1 || secretLines[0] !== SECRET_LINE) found.push(`secrets: ${secretLines.length}`);
  for (const [at, step] of steps.entries()) if (at !== 3 && (step.some((line) => line.includes('secrets.')) || step.some((line) => line.includes('RECORD_KEEPER_TOKEN')))) found.push(`the secret in step ${at + 1}`);
  // the name of the secret too: one line in the whole file, a comment included, and it is the line of step 4
  const named = text.split('\n').filter((line) => line.includes('RECORD_KEEPER_TOKEN'));
  if (named.length !== 1 || named[0] !== SECRET_LINE || (open !== undefined && !open.includes(named[0]))) found.push('the name of the secret is outside step 4');
  if (code.some((line) => /secrets\.(?!RECORD_KEEPER_TOKEN\b)/.test(line))) found.push('another secret');
  if (code.filter((line) => line.includes('github.token')).length !== 2) found.push('github.token');
  if (/secrets\./.test(text.split('\n').slice(0, text.split('\n').findIndex((l) => l === 'jobs:')).filter((line) => !line.trimStart().startsWith('#')).join('\n'))) found.push('a secret above the job');

  // what reaches the shell: through the environment only
  for (const line of code.filter((l) => l.includes('${{'))) if (!EXPRESSIONS.has(line)) found.push(`an expression: ${line.trim()}`);
  for (const step of steps) for (const line of runOf(step) ?? []) if (line.includes('${{')) found.push('expression in run');
  const runs = code.filter((line) => /^\s*(- )?run:/.test(line));
  if (runs.length !== 2) found.push(`run steps: ${runs.length}`);
  for (const line of code) for (const word of FROM_THE_EVENT) if (line.includes(word)) found.push(`from the event: ${word}`);
  for (const line of code) for (const [, name] of line.matchAll(/\bgithub\.([A-Za-z_.]+)/g)) if (!ALLOWED_GITHUB.includes(name)) found.push(`from the event: ${name}`);
  // P-15 of the code that does not list the file yet: neither the text nor the name of the file may name the check
  if (NAMES_THE_CHECK.test(text)) found.push('it names the pull request check, which the check of a change refuses in a new workflow');
  return found;
}

describe('the workflow file of the revert writer', () => {
  test('follows every rule of the page', () => {
    assert.deepEqual(lint(workflow), []);
  });

  test('is named Records revert, in the file and in the job', () => {
    assert.match(workflow, /^name: Records revert$/m);
    assert.match(workflow, /^ {4}name: Records revert$/m);
  });

  test('has exactly the two triggers of the page, at the minute of the page, and the one input of a manual run', () => {
    assert.match(workflow, /^on:\n {2}schedule:\n {4}- cron: '23 4 \* \* \*'\n {2}workflow_dispatch:\n {4}inputs:\n {6}dry-run:\n {8}description: '[^'\n]+'\n {8}type: boolean\n {8}default: false\n\npermissions:\n/m);
    assert.deepEqual(codeOf(workflow).filter((line) => /^ {2}[a-z_]+:$/.test(line) && under('on', 0, codeOf(workflow)).includes(line)), ['  schedule:', '  workflow_dispatch:']);
    const [minute, hour] = /- cron: '(\d+) (\d+) \* \* \*'/.exec(workflow).slice(1);
    assert.equal(`${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`, '04:23');
    for (const other of ['17 3', '41 5', '37 7']) assert.notEqual(`${minute} ${hour}`, other, 'not the minute of the audit, the updater or the setup check');
  });

  test('has no trigger that a pull request, a push, a comment or another workflow can pull', () => {
    const code = codeOf(workflow).join('\n');
    for (const trigger of ['pull_request', 'pull_request_target', 'pull_request_review', 'push', 'workflow_run', 'issue_comment', 'issues', 'repository_dispatch', 'workflow_call', 'create', 'release']) assert.ok(!new RegExp(`^ {2}${trigger}:`, 'm').test(code), trigger);
    assert.ok(!/pull_request/.test(code));
    assert.ok(!/^ {2}push:/m.test(code));
  });

  test('reads with the permissions of the page: contents at the top, and the job reads the pull requests and the runs of the check; no write anywhere', () => {
    assert.match(workflow, /^permissions:\n {2}contents: read\n\n/m);
    assert.match(workflow, /^ {4}permissions:\n {6}checks: read\n {6}contents: read\n {6}pull-requests: read\n {4}steps:\n/m);
    assert.doesNotMatch(codeOf(workflow).join('\n'), /: write|write-all/);
  });

  test('runs one at a time and never cancels a run that has started', () => {
    assert.match(workflow, /^concurrency:\n {2}group: records-revert\n {2}cancel-in-progress: false\n/m);
    assert.doesNotMatch(workflow, /cancel-in-progress: true/);
  });

  test('has one job, with no `if:`, a timeout of 15 minutes, and the one condition of the file on step 4', () => {
    const code = codeOf(workflow);
    assert.deepEqual(under('jobs', 0, code).filter((line) => indentOf(line) === 2), ['  revert:']);
    assert.ok(!code.some((line) => indentOf(line) === 4 && /^\s*if:/.test(line)), 'no if on the job');
    assert.deepEqual(code.filter((line) => /^\s*(- )?if:/.test(line)), [IF_LINE]);
    assert.ok(code.includes('    timeout-minutes: 15'));
    assert.ok(!code.some((line) => /continue-on-error/.test(line)));
  });

  test('has four steps in the order of the page: the checkout of the default branch, Node.js 24, plan, open', () => {
    const steps = stepsOf(codeOf(workflow));
    assert.equal(steps.length, 4);
    assert.ok(steps[0][0].startsWith('      - uses: actions/checkout@'));
    assert.ok(steps[1][0].startsWith('      - uses: actions/setup-node@'));
    assert.deepEqual(steps[2].slice(0, 2), ['      - name: Plan the reverts', '        id: plan']);
    assert.equal(steps[3][0], '      - name: Open the revert pull requests');
    assert.deepEqual(steps[3].slice(1, 2), [IF_LINE]);
  });

  test('checks out the default branch, the whole history of it, and keeps no credentials', () => {
    assert.match(workflow, /uses: actions\/checkout@[0-9a-f]{40} # v\d+\.\d+\.\d+\n {8}with:\n {10}ref: \$\{\{ github\.event\.repository\.default_branch \}\}\n {10}fetch-depth: 0\n {10}persist-credentials: false\n\n/);
    assert.doesNotMatch(codeOf(workflow).join('\n'), /pull\/|refs\/pull|\.head\.|merge_commit|^\s*token:|^\s*repository:/m);
  });

  test('gives the secret to step 4 and to no other place of the file: not a step before it, not the job, not the top, not a comment', () => {
    assert.equal((workflow.match(/secrets\./g) ?? []).length, 1, 'one use of the secrets context in the whole text');
    const lines = workflow.split('\n');
    const at = lines.findIndex((line) => line.includes('secrets.'));
    const open = lines.findIndex((line) => line === '      - name: Open the revert pull requests');
    assert.ok(open > 0 && at > open, 'the secret comes after the start of step 4');
    assert.ok(lines.slice(at + 1).every((line) => !line.startsWith('      - ')), 'and no step follows it');
    assert.deepEqual(lines.filter((line) => line.includes('RECORD_KEEPER_TOKEN')), [SECRET_LINE], 'the name of the secret is on one line of the file, a comment included, and it is the line of step 4');
    assert.ok(!/node [^\n]*RECORD_KEEPER_TOKEN/.test(workflow), 'never on a command line');
    assert.deepEqual(codeOf(workflow).filter((line) => line.includes('RECORD_KEEPER_TOKEN')), [SECRET_LINE], 'the one line of step 4 that has the key and the expression');
  });

  test('the read token is given to both program steps, the plan has no secret, and a run that opens nothing never has one', () => {
    const [, , plan, open] = stepsOf(codeOf(workflow));
    assert.ok(plan.includes(TOKEN_LINE) && open.includes(TOKEN_LINE));
    assert.ok(!plan.some((line) => line.includes('RECORD_KEEPER_TOKEN') || line.includes('secrets')));
    assert.ok(open.includes(IF_LINE), 'step 4 is skipped unless step 3 says write=yes');
  });

  test('passes nothing from the event to a command: the inputs reach the shell through the environment, and the only value from outside is DRY_RUN', () => {
    const code = codeOf(workflow);
    assert.deepEqual(code.filter((line) => line.includes('${{')).sort(), [REF, TOKEN_LINE, TOKEN_LINE, DRY_LINE, SECRET_LINE].sort());
    for (const step of stepsOf(code)) for (const line of runOf(step) ?? []) assert.ok(!line.includes('${{'), line);
    assert.deepEqual([...code.join('\n').matchAll(/\bgithub\.[A-Za-z_.]+/g)].map((m) => m[0]).sort(), ['github.event.repository.default_branch', 'github.token', 'github.token']);
  });

  test('pins every action to a commit, with the version in a comment, at the commits that the other workflows of the kit use', () => {
    assert.ok(!/uses: \S+@(?![0-9a-f]{40}\b)/.test(workflow));
    const used = (text) => [...text.matchAll(/uses: (\S+@[0-9a-f]{40}) # (v\d+\.\d+\.\d+)/g)].map((m) => `${m[1]} ${m[2]}`).sort();
    assert.equal(used(workflow).length, 2);
    for (const other of ['.github/workflows/test.yml', '.github/workflows/records-integrity.yml', '.github/workflows/records-audit.yml', 'templates/workflows/records-audit.yml', 'templates/workflows/records-rerun.yml', 'templates/workflows/records-updater.yml', 'templates/workflows/records-setup-check.yml']) {
      const text = fs.readFileSync(path.join(root, other), 'utf8');
      for (const action of used(workflow)) assert.ok(used(text).includes(action), `${other}: ${action}`);
    }
  });

  test('does not name the pull request check, in its text or in its name: the first update that brings it is judged by the code that does not list it yet (P-15)', () => {
    assert.doesNotMatch(workflow, NAMES_THE_CHECK);
    assert.doesNotMatch(path.basename(TEMPLATE), NAMES_THE_CHECK);
    assert.doesNotMatch(INSTALLED, NAMES_THE_CHECK);
    for (const name of ['Records integrity', 'records-integrity.yml', 'RECORDS_INTEGRITY', 'records integrity']) assert.match(name, NAMES_THE_CHECK, 'the pattern is the one of P-15');
    assert.ok(WORKFLOW_FILES.includes(INSTALLED), 'the check guards it once the release is installed');
  });

  test('is the file that install.json installs at the place of the workflow that the guard lists, as it is, and is built into the manifest of a release', () => {
    const install = JSON.parse(fs.readFileSync(path.join(root, 'install.json'), 'utf8'));
    assert.deepEqual(install.files.find((entry) => entry.source === TEMPLATE), { source: TEMPLATE, path: INSTALLED, kind: 'managed' });
    assert.deepEqual(install.files.find((entry) => entry.source === 'revert.mjs'), { source: 'revert.mjs', path: PROGRAM, kind: 'managed' });
    const manifest = buildManifest({ root, version: '9.9.9', tag: 'v9.9.9', commit: 'a'.repeat(40) });
    const sha = (relative) => createHash('sha256').update(fs.readFileSync(path.join(root, relative))).digest('hex');
    for (const [source, destination] of [[TEMPLATE, INSTALLED], ['revert.mjs', PROGRAM]]) {
      const entry = manifest.files.find((file) => file.path === destination);
      assert.deepEqual(entry, { kind: 'managed', path: destination, sha256: sha(source), size: fs.statSync(path.join(root, source)).size, source }, `a repository gets ${source} byte for byte at ${destination}`);
    }
    assert.doesNotThrow(() => checkManifest(JSON.parse(JSON.stringify(manifest)), { tag: 'v9.9.9', commit: 'a'.repeat(40) }), 'the updater takes the manifest with the two paths, as the page says: no change to it');
    assert.deepEqual(manifest.requires.secrets, ['RECORD_KEEPER_TOKEN']);
    assert.ok(CODE_FILES.includes(PROGRAM));
  });

  test('the kit has no copy of this workflow that it runs itself, and no workflow of its own that runs the program', () => {
    assert.ok(!fs.existsSync(path.join(root, INSTALLED)), 'the kit does not open revert pull requests on its own history');
    assert.ok(!fs.existsSync(path.join(root, '.github/workflows/records-revert.yaml')));
    // A workflow RUNS the program when a command starts node with it, or is named as the workflow is. The filter on the paths of the setup check names the program
    // (`- 'revert.mjs'`) so that a change to it starts that check, and runs nothing.
    const RUNS = /\bnode\b[^\n]*\brevert\.mjs|name: Records revert/;
    assert.match('        run: node .github/record-keeper/revert.mjs --repo "$GITHUB_REPOSITORY"', RUNS);
    assert.match('        run: node revert.mjs', RUNS);
    assert.match('name: Records revert', RUNS);
    assert.doesNotMatch("      - 'revert.mjs'", RUNS);
    for (const name of fs.readdirSync(path.join(root, '.github/workflows'))) {
      const text = fs.readFileSync(path.join(root, '.github/workflows', name), 'utf8');
      assert.doesNotMatch(name, /revert/i, name);
      assert.doesNotMatch(text, RUNS, name);
    }
    assert.ok(fs.existsSync(path.join(root, 'revert.mjs')), 'the program is in the kit: it is tested and shipped');
  });

  test('says what the page says: the name, the time, the input, the permissions, the secret and the steps', () => {
    for (const word of ['`Records revert`', '`RECORD_KEEPER_TOKEN`', '`workflow_dispatch`', '`dry-run`', '`23 4 * * *`', '`pull-requests: read`', '`checks: read`', '`records-revert`', '`timeout-minutes: 15`', '`fetch-depth: 0`', '`persist-credentials: false`']) assert.ok(page.includes(word), word);
  });
});

describe('the rules of the page, tried on damaged copies of the workflow of the revert writer', () => {
  // A damage that does not apply (the file is not what the case was written for) is a case that fails, and not a suite that cannot be made.
  const damage = (from, to) => (workflow.includes(from) ? workflow.replace(from, to) : undefined);
  const OPEN = '      - name: Open the revert pull requests\n';
  const cases = [
    ['a trigger on pull requests', damage('\non:\n', '\non:\n  pull_request:\n'), /triggers: pull_request/],
    ['a trigger on pull_request_target', damage('\non:\n', '\non:\n  pull_request_target:\n'), /triggers: pull_request_target/],
    ['a trigger on a push', damage('  workflow_dispatch:', '  push:\n    branches: [main]\n  workflow_dispatch:'), /triggers: /],
    ['a trigger on a finished workflow', damage('  workflow_dispatch:', '  workflow_run:\n  workflow_dispatch:'), /triggers: /],
    ['a trigger on a comment', damage('  workflow_dispatch:', '  issue_comment:\n  workflow_dispatch:'), /triggers: /],
    ['a trigger on a call', damage('  workflow_dispatch:', '  workflow_call:\n  workflow_dispatch:'), /triggers: /],
    ['no schedule', damage("  schedule:\n    - cron: '23 4 * * *'\n", ''), /triggers: /],
    ['no manual trigger', damage('  workflow_dispatch:', '  workflow_call:'), /triggers: /],
    ['the minute of the audit', damage("'23 4 * * *'", "'17 3 * * *'"), /schedule/],
    ['another time', damage("'23 4 * * *'", "'23 5 * * *'"), /schedule/],
    ['a second time', damage("    - cron: '23 4 * * *'\n", "    - cron: '23 4 * * *'\n    - cron: '0 * * * *'\n"), /schedule/],
    ['a filter on a trigger', damage("    - cron: '23 4 * * *'\n", "    - cron: '23 4 * * *'\n  push:\n    paths: [x]\n"), /triggers|filter: paths/],
    ['no input dry-run', damage("    inputs:\n      dry-run:\n        description: 'Say what would be opened, and open nothing'\n        type: boolean\n        default: false\n", ''), /inputs|the input dry-run/],
    ['a dry run that is not a boolean', damage('        type: boolean', '        type: string'), /the input dry-run/],
    ['a dry run that is on by default', damage('        default: false', '        default: true'), /the input dry-run/],
    ['a dry run that is required', damage('        default: false', '        default: false\n        required: true'), /the input dry-run/],
    ['a second input', damage('        default: false', '        default: false\n      target:\n        type: string'), /inputs/],
    ['write permission for contents', damage('permissions:\n  contents: read', 'permissions:\n  contents: write'), /permissions are not/],
    ['no permissions at the top', damage('permissions:\n  contents: read\n\n', ''), /permissions are not/],
    ['permissions at the top that write everything', damage('permissions:\n  contents: read', 'permissions: write-all'), /permissions are not/],
    ['write permission for pull requests in the job', damage('      pull-requests: read\n', '      pull-requests: write\n'), /permissions of the job/],
    ['one more permission for the job', damage('      pull-requests: read\n', '      pull-requests: read\n      issues: write\n'), /permissions of the job/],
    ['no permission to read the runs of the check', damage('      checks: read\n', ''), /permissions of the job/],
    ['no permission to read the pull requests', damage('      pull-requests: read\n', ''), /permissions of the job/],
    ['no permission to read the contents', damage('      contents: read\n', ''), /permissions of the job/],
    ['permissions on a step', damage('      - name: Plan the reverts\n', '      - name: Plan the reverts\n        permissions: write-all\n'), /permissions are not/],
    ['a run that is cancelled', damage('cancel-in-progress: false', 'cancel-in-progress: true'), /concurrency/],
    ['another group', damage('group: records-revert', 'group: ${{ github.ref }}'), /concurrency|an expression/],
    ['the group of the updater', damage('group: records-revert', 'group: records-updater'), /concurrency/],
    ['no concurrency', damage('concurrency:\n  group: records-revert\n  cancel-in-progress: false\n\n', ''), /concurrency/],
    ['a second job', `${workflow}  other:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo\n`, /jobs: 2/],
    ['another name of the job', damage('    name: Records revert', '    name: Revert'), /job name/],
    ['another name of the workflow', damage('name: Records revert\n\n#', 'name: Revert\n\n#'), /workflow name/],
    ['no timeout', damage('    timeout-minutes: 15\n', ''), /timeout/],
    ['another timeout', damage('timeout-minutes: 15', 'timeout-minutes: 60'), /timeout/],
    ['another runner', damage('ubuntu-latest', 'self-hosted'), /runner/],
    ['a condition on the job', damage('    runs-on:', "    if: github.actor != 'bot'\n    runs-on:"), /condition: if on the job/],
    ['a condition that skips the job on a fork', damage('    runs-on:', '    if: github.repository == github.event.repository.full_name\n    runs-on:'), /condition: if on the job|from the event/],
    ['a condition on step 3', damage('      - name: Plan the reverts\n', "      - name: Plan the reverts\n        if: github.event_name == 'schedule'\n"), /condition: if/],
    ['a condition on the checkout', damage('      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n', "      - if: always()\n        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n"), /condition: if/],
    ['step 4 without its condition', damage(`${IF_LINE}\n`, ''), /step 4 has not the condition/],
    ['step 4 with another condition', damage(IF_LINE, '        if: always()'), /condition: if|step 4 has not the condition/],
    ['step 4 that runs whatever step 3 said', damage(IF_LINE, "        if: steps.plan.outputs.write != 'no'"), /condition: if|step 4 has not the condition/],
    ['step 4 that asks for another output', damage("steps.plan.outputs.write == 'yes'", "steps.plan.outputs.open == 'yes'"), /condition: if|step 4 has not the condition/],
    ['continue-on-error', damage('    runs-on:', '    continue-on-error: true\n    runs-on:'), /continue-on-error/],
    ['an action by tag', damage('actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1', 'actions/checkout@v7'), /not pinned/],
    ['an action by a short commit', damage('actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1', 'actions/setup-node@949feb2'), /not pinned/],
    ['an action by a branch', damage('actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1', 'actions/setup-node@main'), /not pinned/],
    ['a commit without its version', damage('3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1', '3d3c42e5aac5ba805825da76410c181273ba90b1'), /no version in a comment/],
    ['a version that is not one', damage('# v7.1.0', '# latest'), /no version in a comment/],
    ['a third action', damage(OPEN, `      - uses: actions/cache@0000000000000000000000000000000000000000 # v1.0.0\n\n${OPEN}`), /actions: |steps: 5/],
    ['no checkout', damage(/ {6}- uses: actions\/checkout[^\n]*\n {8}with:\n {10}ref:[^\n]*\n {10}fetch-depth: 0\n {10}persist-credentials: false\n\n/.exec(workflow)?.[0] ?? '\u0000', ''), /no checkout|actions: |steps: 3|step 1 is not the checkout/],
    ['a checkout of something else than the default branch', damage('ref: ${{ github.event.repository.default_branch }}', 'ref: main'), /checkout of something else/],
    ['a checkout of the head of a pull request', damage('ref: ${{ github.event.repository.default_branch }}', 'ref: ${{ github.event.pull_request.head.sha }}'), /checkout of something else|from the event/],
    ['a checkout with no ref', damage(`${REF}\n`, ''), /checkout of something else/],
    ['a checkout that keeps the credentials', damage('          persist-credentials: false\n', ''), /the checkout keeps the credentials/],
    ['a checkout that says persist-credentials true', damage('persist-credentials: false', 'persist-credentials: true'), /the checkout keeps the credentials/],
    ['a checkout of the whole history missing', damage('          fetch-depth: 0\n', ''), /the checkout is shallow/],
    ['a checkout of one commit', damage('fetch-depth: 0', 'fetch-depth: 1'), /the checkout is shallow/],
    ['a checkout with the token of the secret', damage('          persist-credentials: false\n', '          persist-credentials: false\n          token: ${{ secrets.RECORD_KEEPER_TOKEN }}\n'), /another input of the checkout|secrets: 2|the secret in step 1|an expression/],
    ['a checkout of another repository', damage('          persist-credentials: false\n', '          persist-credentials: false\n          repository: other/repo\n'), /another input of the checkout/],
    ['another Node.js', damage("node-version: '24'", "node-version: '20'"), /node 24/],
    ['a cache for Node.js', damage("          node-version: '24'\n", "          node-version: '24'\n          cache: npm\n"), /node 24/],
    ['no id on step 3', damage('        id: plan\n', ''), /step 3 has no id plan/],
    ['another id on step 3', damage('        id: plan\n', '        id: decide\n'), /step 3 has no id plan|the condition of step 4 is not about the output/],
    ['the secret in step 3', damage('          DRY_RUN: ${{ inputs.dry-run }}\n', `          DRY_RUN: \${{ inputs.dry-run }}\n${SECRET_LINE}\n`), /the secret in step 3|secrets: 2|environment of step 3|the name of the secret/],
    ['the secret at job level', damage('    timeout-minutes: 15\n', `    timeout-minutes: 15\n    env:\n${SECRET_LINE}\n`), /environment outside a step|secrets: 2|the name of the secret|an expression/],
    ['the secret at the top of the file', damage('\npermissions:\n', `\nenv:\n  T: \${{ secrets.RECORD_KEEPER_TOKEN }}\n\npermissions:\n`), /a secret above the job|secrets: 2|environment outside a step|an expression/],
    ['the secret in a comment', damage('# It runs from', '# secrets.RECORD_KEEPER_TOKEN is the secret.\n# It runs from'), /secrets: 2/],
    ['the name of the secret in a comment', damage('# It runs from', '# The secret is RECORD_KEEPER_TOKEN.\n# It runs from'), /the name of the secret is outside step 4/],
    ['no secret in step 4', damage(`${SECRET_LINE}\n`, ''), /secrets: 0|environment of step 4/],
    ['the secret of step 4 under another name', damage('RECORD_KEEPER_TOKEN: ${{ secrets.RECORD_KEEPER_TOKEN }}', 'GH_TOKEN: ${{ secrets.RECORD_KEEPER_TOKEN }}'), /environment of step 4|secrets: |the name of the secret/],
    ['another secret in step 4', damage('RECORD_KEEPER_TOKEN: ${{ secrets.RECORD_KEEPER_TOKEN }}', 'RECORD_KEEPER_TOKEN: ${{ secrets.OTHER_TOKEN }}'), /another secret|secrets: |an expression/],
    ['the token of the workflow in place of the secret', damage('RECORD_KEEPER_TOKEN: ${{ secrets.RECORD_KEEPER_TOKEN }}', 'RECORD_KEEPER_TOKEN: ${{ github.token }}'), /secrets: 0|github\.token|an expression/],
    ['no read token for step 4', damage(`${TOKEN_LINE}\n          RECORD_KEEPER_TOKEN`, '          RECORD_KEEPER_TOKEN'), /environment of step 4|github\.token/],
    ['no read token for step 3', damage(`${TOKEN_LINE}\n${DRY_LINE}`, DRY_LINE), /environment of step 3|github\.token/],
    ['a secret on the command line', damage('revert.mjs open --repo "$GITHUB_REPOSITORY"', 'revert.mjs open --repo "$GITHUB_REPOSITORY" --token ${{ secrets.RECORD_KEEPER_TOKEN }}'), /expression in run|secrets: 2|step 4 does not call|an expression/],
    ['the actor in the environment', damage(DRY_LINE, '          DRY_RUN: ${{ github.actor }}'), /from the event|an expression/],
    ['the title of a pull request in the environment', damage(DRY_LINE, '          DRY_RUN: ${{ github.event.pull_request.title }}'), /from the event|an expression/],
    ['the input of the event in the environment', damage(DRY_LINE, '          DRY_RUN: ${{ github.event.inputs.dry-run }}'), /from the event|an expression/],
    ['an expression in the command of step 3', damage('plan --repo "$GITHUB_REPOSITORY" --dry-run', 'plan --repo "$GITHUB_REPOSITORY" --dry-run ${{ inputs.dry-run }}'), /expression in run|an expression|step 3 does not call/],
    ['an expression in the shell test of step 3', damage('if [ "$DRY_RUN" = "true" ]', 'if [ "${{ inputs.dry-run }}" = "true" ]'), /expression in run|an expression|step 3 does not call/],
    ['the repository from the event in a command', damage('plan --repo "$GITHUB_REPOSITORY"\n          fi', 'plan --repo ${{ github.repository }}\n          fi'), /expression in run|an expression|from the event|step 3 does not call/],
    ['an expression in the command of step 4', damage('open --repo "$GITHUB_REPOSITORY"', 'open --repo "${{ github.repository }}"'), /expression in run|an expression|from the event|step 4 does not call/],
    ['a second command in step 4', damage('open --repo "$GITHUB_REPOSITORY"', 'open --repo "$GITHUB_REPOSITORY"\n      - run: echo done'), /run steps: 3|steps: 5/],
    ['another program', damage('node .github/record-keeper/revert.mjs open', 'node revert.mjs open'), /step 4 does not call/],
    ['the program of the pull request', damage('node .github/record-keeper/revert.mjs open', 'node ./pr/revert.mjs open'), /step 4 does not call/],
    ['step 3 that opens', damage('revert.mjs plan --repo "$GITHUB_REPOSITORY" --dry-run', 'revert.mjs open --repo "$GITHUB_REPOSITORY" --dry-run'), /step 3 does not call/],
    ['step 4 that plans', damage('revert.mjs open --repo', 'revert.mjs plan --repo'), /step 4 does not call/],
    ['a dry run that is not passed on', damage(' --dry-run\n', '\n'), /step 3 does not call/],
    ['a flag that is not the page\'s', damage('revert.mjs open --repo "$GITHUB_REPOSITORY"', 'revert.mjs open --repo "$GITHUB_REPOSITORY" --force'), /step 4 does not call/],
    ['the repository not quoted', damage('open --repo "$GITHUB_REPOSITORY"', 'open --repo $GITHUB_REPOSITORY'), /step 4 does not call/],
    ['an environment of step 3 with another variable', damage(DRY_LINE, `${DRY_LINE}\n          GH_TOKEN: x`), /environment of step 3/],
    ['an environment of step 4 with another variable', damage(SECRET_LINE, `${SECRET_LINE}\n          GITHUB_API_URL: http://example.com`), /environment of step 4/],
    ['the file naming the check', damage('# It runs from', '# It is not Records integrity.\n# It runs from'), /names the pull request check/],
    ['the file naming the workflow file of the check', damage('# It runs from', '# See records-integrity.yml.\n# It runs from'), /names the pull request check/],
    ['the check named with an underscore, in capitals', damage('# It runs from', '# RECORDS_INTEGRITY\n# It runs from'), /names the pull request check/],
  ];
  for (const [name, text, expected] of cases) {
    test(`${name} is found`, () => {
      assert.notEqual(text, undefined, 'the damage does not apply to the file: the file is not what this case was written for');
      assert.notEqual(text, workflow);
      const found = lint(text);
      assert.ok(found.length > 0, 'nothing found');
      assert.ok(found.some((message) => expected.test(message)), found.join(' | '));
    });
  }

  test('a comment does not count as a line of the file (but a secret in a comment is still the secret in the file)', () => {
    assert.deepEqual(lint(`# if: x\n# paths: y\n# github.actor\n${workflow}`), []);
    assert.deepEqual(lint(workflow.replace('    runs-on:', '    # if: always()\n    runs-on:')), []);
    assert.deepEqual(lint(workflow.replace('\npermissions:\n', '\n# permissions:\n#   contents: write\npermissions:\n')), []);
  });

  test('every rule that the lint has is shown to say something by at least one damaged copy', () => {
    const said = new Set(cases.filter(([, text]) => text !== undefined).flatMap(([, text]) => lint(text)).map((message) => message.replace(/:.*$/, '')));
    for (const rule of ['triggers', 'schedule', 'inputs', 'the input dry-run', 'permissions are not contents', 'permissions of the job', 'concurrency', 'jobs', 'job name', 'workflow name', 'timeout', 'runner', 'condition', 'continue-on-error', 'not pinned',
      'no version in a comment', 'actions', 'steps', 'step 1 is not the checkout', 'checkout of something else than the default branch', 'the checkout is shallow', 'the checkout keeps the credentials', 'another input of the checkout', 'node 24',
      'step 3 has no id plan', 'environment of step 3', 'step 3 does not call the program as the page says', 'step 4 has not the condition of the page', 'environment of step 4', 'step 4 does not call the program as the page says',
      'the condition of step 4 is not about the output of step 3', 'secrets', 'the secret in step 3', 'the name of the secret is outside step 4', 'another secret', 'github.token', 'a secret above the job', 'environment outside a step', 'an expression',
      'expression in run', 'run steps', 'from the event', 'it names the pull request check']) {
      assert.ok([...said].some((message) => message.startsWith(rule)), `no damaged copy shows the rule: ${rule}`);
    }
  });
});

// ---- the program and the workflow fit -------------------------------------------------------------------------------------------------------------------

/** The command lines of the file that run the program, as the shell would see them with the variable of the runner replaced: `{ words, text }`. */
function commandsOf(text) {
  const out = [];
  for (const step of stepsOf(codeOf(text))) {
    for (const line of runOf(step) ?? []) {
      const found = /^node (\S+) (.*)$/.exec(line);
      if (found === null) continue;
      out.push({ path: found[1], words: found[2].replaceAll('"$GITHUB_REPOSITORY"', 'owner/name').split(/\s+/), text: line });
    }
  }
  return out;
}

describe('the program and the workflow fit', () => {
  test('every command line of the file is a command line that revert.mjs reads, and they are the three that the page names', () => {
    const commands = commandsOf(workflow);
    assert.equal(commands.length, 3);
    for (const { path: program, words, text } of commands) {
      assert.equal(program, PROGRAM, text);
      assert.ok(!words.some((word) => word.includes('$') || word.includes('"')), `no shell variable is left in ${text}`);
    }
    const parsed = commands.map(({ words }) => parseArgs(words));
    assert.ok(parsed.every((item) => item !== null), JSON.stringify(parsed));
    assert.deepEqual(parsed, [{ command: 'plan', repo: 'owner/name', dryRun: true }, { command: 'plan', repo: 'owner/name', dryRun: false }, { command: 'open', repo: 'owner/name', dryRun: false }]);
  });

  test('the program is the file that install.json puts at that path, and the damaged command lines are the ones that parseArgs refuses', () => {
    const install = JSON.parse(fs.readFileSync(path.join(root, 'install.json'), 'utf8'));
    assert.equal(install.files.find((entry) => entry.path === commandsOf(workflow)[0].path)?.source, 'revert.mjs');
    for (const words of [['plan'], ['open', '--repo'], ['plan', '--repo', 'owner/name', '--force'], ['merge', '--repo', 'owner/name'], ['open', '--repo', 'owner/name', '--dry-run', '--dry-run'], ['--repo', 'owner/name'], ['open', '--repo', 'a', '--repo', 'b']]) assert.equal(parseArgs(words), null, words.join(' '));
  });

  test('the variables that the file gives the program are the variables that the program reads, and the program has the others from the runner', () => {
    const source = fs.readFileSync(path.join(root, 'revert.mjs'), 'utf8');
    const read = [...source.matchAll(/read\('([A-Z_]+)'\)/g)].map((m) => m[1]).sort();
    assert.deepEqual(read, ['GITHUB_API_URL', 'GITHUB_EVENT_NAME', 'GITHUB_OUTPUT', 'GITHUB_TOKEN', 'RECORD_KEEPER_TOKEN']);
    const RUNNER = ['GITHUB_API_URL', 'GITHUB_EVENT_NAME', 'GITHUB_OUTPUT'];
    const [, , plan, open] = stepsOf(codeOf(workflow));
    const given = (step) => keysUnder('env', 8, step);
    assert.deepEqual(given(plan), ['GITHUB_TOKEN', 'DRY_RUN']);
    assert.deepEqual(given(open), ['GITHUB_TOKEN', 'RECORD_KEEPER_TOKEN']);
    for (const name of [...given(plan), ...given(open)].filter((item) => item !== 'DRY_RUN')) assert.ok(read.includes(name), `${name} is read by the program`);
    for (const name of read.filter((item) => !RUNNER.includes(item))) assert.ok([...given(plan), ...given(open)].includes(name), `${name} is given by the file`);
    for (const name of RUNNER) assert.ok(!workflow.includes(`${name}:`), `${name} is the runner's own: the file does not set it`);
    assert.ok(!given(plan).includes('RECORD_KEEPER_TOKEN'), 'step 3 reads and has no secret');
    assert.ok(source.includes("own(env, name)"), 'the program reads the variables from the environment it is given');
    // the one value of the shell, DRY_RUN, is the input of the page, and it is the flag of the program
    assert.ok(workflow.includes('if [ "$DRY_RUN" = "true" ]; then'));
  });

  test('the output of step 3 is the output that the program writes: the word, and the value that step 4 waits for', () => {
    const source = fs.readFileSync(path.join(root, 'revert.mjs'), 'utf8');
    assert.ok(source.includes('fs.appendFileSync(outputFile, `write=${word}\\n`)'), 'one line, write=<word>');
    assert.deepEqual([...source.matchAll(/output\(([^)]*)\)/g)].map((m) => m[1]).sort(), ["!dryRun && wants.length > 0 ? 'yes' : 'no'", "'no'"].sort());
    assert.ok(workflow.includes("if: steps.plan.outputs.write == 'yes'"));
    assert.ok(workflow.includes('id: plan'));
  });

  test('a run of the program with the variables of step 3 and the setting at report says that it has nothing to do, writes write=no, and the condition of step 4 is then false', async () => {
    const dir = path.join(scratch, 'repository');
    fs.mkdirSync(path.join(dir, '.github/record-keeper'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.github/record-keeper/settings.yml'), 'owners: [alice/1001]\napprovals: 1\n');
    fs.writeFileSync(path.join(dir, 'README.md'), '# a repository\n');
    const env = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com', PATH: process.env.PATH };
    const git = (...args) => {
      const done = spawnSync('git', args, { cwd: dir, env, encoding: 'utf8' });
      assert.equal(done.status, 0, `git ${args.join(' ')}: ${done.stderr}`);
      return done.stdout.trim();
    };
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-q', '-m', 'Start');
    const tip = git('rev-parse', 'HEAD');
    const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const asked = [];
    const fetch = async (url, init) => {
      const { pathname } = new URL(url);
      asked.push(`${init?.method ?? 'GET'} ${pathname} ${init?.headers?.authorization ?? init?.headers?.Authorization ?? ''}`.trim());
      if (pathname === '/repos/owner/name') return answer({ default_branch: 'main' });
      if (pathname === '/repos/owner/name/git/ref/heads/main') return answer({ object: { sha: tip } });
      return answer({ message: 'Not Found' }, 404);
    };
    const [command] = commandsOf(workflow).filter((item) => item.words[0] === 'plan' && !item.words.includes('--dry-run'));
    const output = path.join(scratch, 'github-output');
    fs.writeFileSync(output, '');
    const variables = { GITHUB_TOKEN: 'ghs_ReadTokenOfTheWorkflowForTheTests0123', GITHUB_EVENT_NAME: 'schedule', GITHUB_OUTPUT: output, GITHUB_API_URL: 'http://127.0.0.1:9' };
    const got = await runCli(command.words, variables, { cwd: dir, fetch, sleep: async () => {}, write: () => {} });
    assert.deepEqual([got.code, got.stderr], [0, '']);
    assert.match(got.stdout, /^revert: report \(the settings of the default branch at [0-9a-f]{12}\)\nrevert: report: nothing to do\n$/);
    assert.equal(fs.readFileSync(output, 'utf8'), 'write=no\n');
    assert.equal(asked.length, 2, 'it asks GitHub for the default branch and its tip, and for nothing else');
    assert.ok(asked.every((line) => line.endsWith('Bearer ghs_ReadTokenOfTheWorkflowForTheTests0123') || line.endsWith('token ghs_ReadTokenOfTheWorkflowForTheTests0123')), asked.join('|'));
    // step 4 starts when the output says yes, and does not when it says no or nothing at all
    const condition = /if: steps\.(\w+)\.outputs\.(\w+) == '(\w+)'/.exec(workflow);
    const outputs = Object.fromEntries(fs.readFileSync(output, 'utf8').trim().split('\n').map((line) => line.split('=')));
    assert.deepEqual([condition[1], Object.hasOwn(outputs, condition[2]), outputs[condition[2]] === condition[3]], ['plan', true, false]);
    assert.equal({ write: 'yes' }[condition[2]] === condition[3], true, 'and it would start for write=yes');
  });
});
