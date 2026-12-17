// The workflows `Records review signal` and `Records re-run` (docs/rerun.md): what the page says about the two files is stated here as tests. The files are read line by
// line, with no YAML library; `lintSignal` and `lintRerun` return what is wrong with a text, and the tests check both real files and damaged copies of them, so that the
// rules cannot silently stop saying anything.
//
// The rules are tried on the files of the kit, which runs the program at the root, and on the versions that a repository gets when it installs the kit, which run it in
// `.github/record-keeper/` (docs/install.md). The second are the first with the path of the program and the link to the page changed, and nothing else (test/install.test.mjs).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { describe } from 'node:test';
import { fileURLToPath } from 'node:url';
import { WORKFLOW_FILES } from '../record-keeper.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const FILTERS = ['branches', 'branches-ignore', 'paths', 'paths-ignore', 'tags', 'tags-ignore'];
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
/** What both files must be, whatever they do. */
function common(code, found) {
  const on = under('on', 0, code);
  const jobs = under('jobs', 0, code).filter((line) => indentOf(line) === 2).map((line) => line.trim().replace(/:$/, ''));
  if (jobs.length !== 1) found.push(`jobs: ${jobs.length}`);
  if (!code.includes('    runs-on: ubuntu-latest')) found.push('runner');
  if (!code.some((line) => /^ {4}timeout-minutes: [1-9][0-9]*$/.test(line))) found.push('timeout');
  if (code.filter((line) => /^permissions:/.test(line)).length !== 1 || !code.includes('permissions: {}')) found.push('permissions at the top are not {}, once');
  for (const line of code) {
    const key = line.trim().replace(/^- /, '').split(':')[0];
    if (FILTERS.includes(key)) found.push(`filter: ${key}`);
    if (key === 'if') found.push('condition: if');
    if (key === 'continue-on-error') found.push('continue-on-error');
    if (key === 'secrets' || /\bsecrets\./.test(line)) found.push('a secret');
    if (key === 'uses' && !/^uses: [\w.-]+\/[\w.-]+@[0-9a-f]{40}$/.test(line.trim().replace(/^- /, ''))) found.push(`not pinned: ${line.trim()}`);
  }
  return { on, jobs };
}

/** What is wrong with the text of the workflow that signals a review, by the rules of docs/rerun.md. Empty when nothing is. */
function lintSignal(text) {
  const code = codeOf(text);
  const found = [];
  const { on, jobs } = common(code, found);
  const events = on.filter((line) => indentOf(line) === 2).map((line) => line.trim().split(':')[0]);
  if (JSON.stringify(events) !== JSON.stringify(['pull_request_review'])) found.push(`triggers: ${events.join(',') || 'none'}`);
  if (JSON.stringify(on.filter((line) => indentOf(line) > 2).map((line) => line.trim())) !== JSON.stringify(['types: [submitted, dismissed]'])) found.push('types of the review');
  if (!jobs.includes('signal')) found.push('job signal');
  if (code.some((line) => /^\s*permissions:/.test(line) && line !== 'permissions: {}')) found.push('permissions on the job');
  if (code.some((line) => line.includes('${{'))) found.push('an expression');
  if (code.some((line) => /^\s*(- )?(uses|env|with):/.test(line))) found.push('an action, an environment or an input');
  const runs = code.filter((line) => /^\s*(- )?run:/.test(line));
  if (runs.length !== 1 || !/^ {8}run: echo "[^"$`\\]*"$/.test(runs[0])) found.push('the one step does not print a line');
  if (code.filter((line) => /^ {6}- /.test(line)).length !== 1) found.push('steps');
  if (!/decides nothing/.test(text) || !/edits or deletes it can only switch the automatic re-run off/.test(text)) found.push('the comment at the top does not say that it decides nothing');
  return found;
}

/** What is wrong with the text of the workflow that re-runs the check and runs `program`, by the rules of docs/rerun.md. Empty when nothing is. */
function lintRerun(text, program) {
  const code = codeOf(text);
  const found = [];
  const { on, jobs } = common(code, found);
  const events = on.filter((line) => indentOf(line) === 2).map((line) => line.trim().split(':')[0]);
  if (JSON.stringify(events) !== JSON.stringify(['workflow_run'])) found.push(`triggers: ${events.join(',') || 'none'}`);
  if (JSON.stringify(on.filter((line) => indentOf(line) > 2).map((line) => line.trim())) !== JSON.stringify(["workflows: ['Records review signal']", 'types: [completed]'])) found.push('what it waits for');
  if (!jobs.includes('rerun')) found.push('job rerun');
  if (JSON.stringify(under('concurrency', 0, code).map((line) => line.trim())) !== JSON.stringify(['group: records-rerun-${{ github.event.workflow_run.head_sha }}', 'cancel-in-progress: false'])) found.push('concurrency');
  const job = under('jobs', 0, code);
  if (JSON.stringify(under('permissions', 4, job).map((line) => line.trim())) !== JSON.stringify(['actions: write', 'contents: read', 'pull-requests: read'])) found.push('permissions of the job');
  if (code.filter((line) => /^\s*permissions:/.test(line)).length !== 2) found.push('permissions: two places only');
  const steps = under('steps', 4, code);
  const uses = steps.filter((line) => line.trim().startsWith('- uses:')).map((line) => line.trim().replace(/@.*$/, ''));
  if (JSON.stringify(uses) !== JSON.stringify(['- uses: actions/checkout', '- uses: actions/setup-node'])) found.push(`actions: ${uses.join(',')}`);
  for (const line of text.split('\n').filter((l) => l.includes('uses:') && !l.trimStart().startsWith('#'))) if (!/@[0-9a-f]{40} # v\d+\.\d+\.\d+$/.test(line)) found.push(`no version in a comment: ${line.trim()}`);
  const checkout = code.findIndex((line) => line.includes('uses: actions/checkout@'));
  if (checkout < 0) found.push('no checkout');
  else {
    const withs = [];
    for (let i = checkout + 1; i < code.length && !code[i].trim().startsWith('- '); i++) withs.push(code[i].trim());
    if (JSON.stringify(withs) !== JSON.stringify(['with:', 'ref: ${{ github.event.repository.default_branch }}', 'persist-credentials: false'])) found.push('the checkout is not of the default branch alone, without the credentials');
  }
  const node = code.findIndex((line) => line.includes('uses: actions/setup-node@'));
  if (node < 0 || code[node + 1].trim() !== 'with:' || code[node + 2].trim() !== "node-version: '24'") found.push('node 24');
  // The one value of the event that is used is the commit, and it reaches the group and the environment, not a command.
  const expressions = code.filter((line) => line.includes('${{'));
  const allowed = new Set([
    '  group: records-rerun-${{ github.event.workflow_run.head_sha }}',
    '          ref: ${{ github.event.repository.default_branch }}',
    '          GITHUB_TOKEN: ${{ github.token }}',
    '          HEAD_SHA: ${{ github.event.workflow_run.head_sha }}',
  ]);
  for (const line of expressions) if (!allowed.has(line)) found.push(`an expression: ${line.trim()}`);
  for (const line of code) for (const [, name] of line.matchAll(/\bgithub\.([A-Za-z_.]+)/g)) if (!['event.workflow_run.head_sha', 'event.repository.default_branch', 'token'].includes(name)) found.push(`from the event: ${name}`);
  if (code.some((line) => /head_branch|head_commit|display_title|pull_requests|head_repository|head_ref|actor/.test(line))) found.push('from the event: a value that a pull request author controls');
  const runs = code.filter((line) => /^\s*(- )?run:/.test(line));
  if (runs.length !== 1) found.push(`run steps: ${runs.length}`);
  if (code.some((line) => /^\s*run:/.test(line) && line.includes('${{'))) found.push('expression in run');
  if (!code.includes(`        run: node ${program} --repo "$GITHUB_REPOSITORY" --head-sha "$HEAD_SHA"`)) found.push('run does not call the program as the page says');
  const envs = under('env', 8, code).map((line) => line.trim().split(':')[0]);
  if (JSON.stringify(envs) !== JSON.stringify(['GITHUB_TOKEN', 'HEAD_SHA'])) found.push(`environment: ${envs.join(',')}`);
  if (code.filter((line) => line.includes('github.token')).length !== 1) found.push('github.token');
  if (code.some((line) => /^\s*(token|repository|fetch-depth|path|submodules):/.test(line))) found.push('another input of an action');
  if (!/the integrity workflow/.test(text)) found.push('it does not say which workflow it runs again');
  if (/records[ _-]?integrity/i.test(text)) found.push('it names the pull request check, which the check of a change refuses in a new workflow');
  return found;
}

const SIGNAL = [
  { name: 'the kit', path: '.github/workflows/records-review-signal.yml' },
  { name: 'a repository that installs the kit', path: 'templates/workflows/records-review-signal.yml' },
];
const RERUN = [
  { name: 'the kit', path: '.github/workflows/records-rerun.yml', program: 'rerun.mjs' },
  { name: 'a repository that installs the kit', path: 'templates/workflows/records-rerun.yml', program: '.github/record-keeper/rerun.mjs' },
];

for (const variant of SIGNAL) {
  const workflow = fs.readFileSync(path.join(root, variant.path), 'utf8');

  describe(`the workflow that signals a review, of ${variant.name}`, () => {
    test('follows every rule of the page', () => {
      assert.deepEqual(lintSignal(workflow), []);
    });

    test('is named Records review signal, which is the name that the re-run waits for', () => {
      assert.match(workflow, /^name: Records review signal$/m);
      assert.match(fs.readFileSync(path.join(root, RERUN[0].path), 'utf8'), /^ {4}workflows: \['Records review signal'\]$/m);
    });

    test('is a workflow of the kit that the check guards, and the kit runs a copy of it', () => {
      assert.ok(WORKFLOW_FILES.includes('.github/workflows/records-review-signal.yml'));
      assert.ok(fs.existsSync(path.join(root, '.github/workflows/records-review-signal.yml')));
    });

    test('reacts to the two things that change what a review says, and to nothing else: it is submitted or it is dismissed', () => {
      assert.match(workflow, /^on:\n {2}pull_request_review:\n {4}types: \[submitted, dismissed\]\n\npermissions: \{\}\n/m);
    });

    test('runs nothing of the pull request, takes nothing from the event, and has no permission, no secret and no checkout', () => {
      const code = codeOf(workflow).join('\n');
      assert.doesNotMatch(code, /\$\{\{|github\.|secrets|uses:|checkout|env:|GITHUB_TOKEN/);
    });

    test('does not name the pull request check: the one workflow that does is the check itself, and the one that runs it again', () => {
      assert.doesNotMatch(workflow, /records[ _-]?integrity/i);
    });
  });

  describe(`the rules of the page, tried on damaged copies of the workflow that signals a review, of ${variant.name}`, () => {
    const damage = (from, to) => {
      assert.ok(workflow.includes(from), from);
      return workflow.replace(from, to);
    };
    const cases = [
      ['a trigger on pull_request_target', damage('  pull_request_review:', '  pull_request_target:\n  pull_request_review:'), /triggers: /],
      ['a trigger on a push', damage('  pull_request_review:', '  push:\n  pull_request_review:'), /triggers: /],
      ['a trigger on the pull request', damage('  pull_request_review:', '  pull_request:\n  pull_request_review:'), /triggers: /],
      ['a trigger on a comment of a review', damage('  pull_request_review:', '  pull_request_review_comment:\n  pull_request_review:'), /triggers: /],
      ['no trigger on the review', damage('  pull_request_review:\n    types: [submitted, dismissed]\n', '  workflow_dispatch:\n'), /triggers: /],
      ['a review that is edited', damage('[submitted, dismissed]', '[submitted, edited, dismissed]'), /types of the review/],
      ['only the submitted reviews', damage('[submitted, dismissed]', '[submitted]'), /types of the review/],
      ['no types', damage('    types: [submitted, dismissed]\n', ''), /types of the review/],
      ['a filter of the branches', damage('    types:', '    branches: [main]\n    types:'), /filter: branches|types of the review/],
      ['a filter of the paths', damage('    types:', '    paths: [docs/**]\n    types:'), /filter: paths|types of the review/],
      ['no permissions at the top', damage('permissions: {}\n\n', ''), /permissions at the top/],
      ['permissions at the top that read', damage('permissions: {}', 'permissions:\n  contents: read'), /permissions at the top/],
      ['permissions at the top that write', damage('permissions: {}', 'permissions: write-all'), /permissions at the top/],
      ['permissions on the job', damage('    timeout-minutes: 2\n', '    timeout-minutes: 2\n    permissions:\n      contents: read\n'), /permissions on the job|permissions at the top/],
      ['a second job', `${workflow}  other:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo x\n`, /jobs: 2/],
      ['another name of the job', damage('  signal:\n', '  decide:\n'), /job signal/],
      ['no timeout', damage('    timeout-minutes: 2\n', ''), /timeout/],
      ['another runner', damage('ubuntu-latest', 'self-hosted'), /runner/],
      ['a condition on the job', damage('    runs-on:', "    if: github.event.review.state == 'approved'\n    runs-on:"), /condition: if/],
      ['a condition on the step', damage('      - name: A review', '      - if: always()\n        name: A review'), /condition: if/],
      ['continue-on-error', damage('    runs-on:', '    continue-on-error: true\n    runs-on:'), /continue-on-error/],
      ['a checkout', damage('    steps:\n', '    steps:\n      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n'), /an action|steps/],
      ['an action by tag', damage('    steps:\n', '    steps:\n      - uses: actions/checkout@v7\n'), /not pinned|an action/],
      ['a secret', damage('        run: echo', '        env:\n          T: ${{ secrets.RECORD_KEEPER_TOKEN }}\n        run: echo'), /a secret|an expression|an action/],
      ['the title of the review in the command', damage('echo "A review was submitted or dismissed; Records re-run decides what follows."', 'echo "${{ github.event.review.body }}"'), /an expression|does not print/],
      ['a program that is run', damage('echo "A review was submitted or dismissed; Records re-run decides what follows."', 'node rerun.mjs'), /does not print/],
      ['a second command', damage('        run: echo', '        run: echo one\n      - run: echo'), /steps|does not print/],
      ['a text with a variable', damage('Records re-run decides what follows.', '$HOME'), /does not print/],
      ['the comment that says that it decides nothing is gone', damage('it decides nothing', 'it is clever'), /comment at the top/],
      ['the comment about the edit of the file is gone', damage('can only switch the automatic re-run off', 'is the owners\' business'), /comment at the top/],
    ];
    for (const [name, text, expected] of cases) {
      test(`${name} is found`, () => {
        assert.notEqual(text, workflow);
        const found = lintSignal(text);
        assert.ok(found.length > 0, 'nothing found');
        assert.ok(found.some((message) => expected.test(message)), found.join(' | '));
      });
    }

    test('a comment does not count as a line of the file', () => {
      assert.deepEqual(lintSignal(`# if: x\n# uses: y\n# secrets.OTHER\n${workflow}`), []);
      assert.deepEqual(lintSignal(workflow.replace('    runs-on:', '    # if: always()\n    runs-on:')), []);
    });

    test('every rule that the lint has is shown to say something by at least one damaged copy', () => {
      const said = new Set(cases.flatMap(([, text]) => lintSignal(text)).map((message) => message.replace(/:.*$/, '')));
      for (const rule of ['triggers', 'types of the review', 'filter', 'permissions at the top are not {}, once', 'permissions on the job', 'jobs', 'job signal', 'timeout', 'runner', 'condition', 'continue-on-error', 'an action, an environment or an input',
        'not pinned', 'a secret', 'an expression', 'the one step does not print a line', 'steps', 'the comment at the top does not say that it decides nothing']) {
        assert.ok([...said].some((message) => message.startsWith(rule)), `no damaged copy shows the rule: ${rule}`);
      }
    });
  });
}

for (const variant of RERUN) {
  const workflow = fs.readFileSync(path.join(root, variant.path), 'utf8');

  describe(`the workflow that runs the check again, of ${variant.name}`, () => {
    test('follows every rule of the page', () => {
      assert.deepEqual(lintRerun(workflow, variant.program), []);
    });

    test('is named Records re-run, and waits for Records review signal, which GitHub takes from the default branch for this event', () => {
      assert.match(workflow, /^name: Records re-run$/m);
      assert.match(workflow, /^on:\n {2}workflow_run:\n {4}workflows: \['Records review signal'\]\n {4}types: \[completed\]\n/m);
    });

    test('is a workflow of the kit that the check guards, and the program that it runs is in the install set', () => {
      const install = JSON.parse(fs.readFileSync(path.join(root, 'install.json'), 'utf8'));
      const source = variant.program.includes('/') ? install.files.find((entry) => entry.path === variant.program)?.source : variant.program;
      assert.equal(source, 'rerun.mjs');
      assert.ok(fs.existsSync(path.join(root, source)));
      assert.ok(WORKFLOW_FILES.includes('.github/workflows/records-rerun.yml'));
      assert.ok(fs.existsSync(path.join(root, '.github/workflows/records-rerun.yml')), 'the kit runs a copy of its own');
      if (variant.program.includes('/')) assert.deepEqual(install.files.find((entry) => entry.path === '.github/workflows/records-rerun.yml'), { source: variant.path, path: '.github/workflows/records-rerun.yml', kind: 'managed' });
    });

    test('uses the same actions at the same commits as the workflow of the check', () => {
      const used = (text) => [...text.matchAll(/uses: (\S+)/g)].map((m) => m[1]).sort();
      const check = fs.readFileSync(path.join(root, 'templates/workflows/records-integrity.yml'), 'utf8');
      for (const action of used(workflow)) assert.ok(used(check).includes(action), action);
      assert.equal(used(workflow).length, 2);
    });

    test('takes the one value of the event that it needs, the commit of the review, and hands it over in the environment: no other value of the event reaches the shell or the program', () => {
      const code = codeOf(workflow).join('\n');
      assert.deepEqual([...code.matchAll(/github\.event\.[A-Za-z_.]+/g)].map((m) => m[0]).sort(), ['github.event.repository.default_branch', 'github.event.workflow_run.head_sha', 'github.event.workflow_run.head_sha']);
      assert.doesNotMatch(code, /head_branch|display_title|head_commit|pull_requests|head_repository|github\.head_ref|github\.actor|\$\{\{[^}]*(title|body|label|name)[^}]*\}\}/i);
      assert.equal(code.split('\n').filter((line) => /^\s*run:/.test(line) && line.includes('${{')).length, 0);
    });

    test('checks out the default branch only, never the head of a pull request, and keeps no credentials', () => {
      assert.match(workflow, /uses: actions\/checkout@[0-9a-f]{40} # v\d+\.\d+\.\d+\n {8}with:\n {10}ref: \$\{\{ github\.event\.repository\.default_branch \}\}\n {10}persist-credentials: false\n/);
      assert.doesNotMatch(codeOf(workflow).join('\n'), /pull\/|refs\/pull|\.head\.|merge_commit/);
    });

    test('asks for write permission to the runs of the workflows for the one job, and for nothing else of the repository', () => {
      assert.match(workflow, /^permissions: \{\}$/m);
      assert.match(workflow, /^ {4}permissions:\n {6}actions: write\n {6}contents: read\n {6}pull-requests: read\n {4}steps:\n/m);
      assert.equal((codeOf(workflow).join('\n').match(/write/g) ?? []).length, 1);
    });

    // The check of a change runs the code of the default branch, which does not list a new workflow of the kit yet, so it refuses a new workflow whose text names the check (P-15):
    // the text says "the integrity workflow", and the program holds the name of the file.
    test('says which workflow it runs again without naming the check, and is among the workflows of the kit', () => {
      assert.match(workflow, /the integrity workflow/);
      assert.doesNotMatch(workflow, /records[ _-]?integrity/i);
      assert.ok(WORKFLOW_FILES.includes('.github/workflows/records-rerun.yml'));
    });
  });

  describe(`the rules of the page, tried on damaged copies of the workflow that runs the check again, of ${variant.name}`, () => {
    const damage = (from, to) => {
      assert.ok(workflow.includes(from), from);
      return workflow.replace(from, to);
    };
    const run = `node ${variant.program} --repo "$GITHUB_REPOSITORY" --head-sha "$HEAD_SHA"`;
    const cases = [
      ['a trigger on pull_request_target', damage('\non:\n', '\non:\n  pull_request_target:\n'), /triggers: |from the event: /],
      ['a trigger on the review itself', damage('\non:\n', '\non:\n  pull_request_review:\n'), /triggers: /],
      ['a second trigger', damage('permissions: {}\n\nconcurrency', 'permissions: {}\n\nconcurrency').replace('    types: [completed]\n', '    types: [completed]\n  workflow_dispatch:\n'), /triggers: /],
      ['another workflow waited for', damage("['Records review signal']", "['Records integrity']"), /what it waits for/],
      ['two workflows waited for', damage("['Records review signal']", "['Records review signal', 'Test']"), /what it waits for/],
      ['a run that is requested', damage('[completed]', '[requested]'), /what it waits for/],
      ['a filter of the branches', damage('    types: [completed]', '    types: [completed]\n    branches: [main]'), /filter: branches|what it waits for/],
      ['no permissions at the top', damage('permissions: {}\n\n', ''), /permissions at the top|permissions: two places/],
      ['permissions at the top that read', damage('permissions: {}', 'permissions:\n  contents: read'), /permissions at the top|permissions: two places/],
      ['more permission for the job', damage('      pull-requests: read\n', '      pull-requests: write\n'), /permissions of the job/],
      ['one more permission for the job', damage('      pull-requests: read\n', '      pull-requests: read\n      issues: write\n'), /permissions of the job/],
      ['one permission less', damage('      contents: read\n', ''), /permissions of the job/],
      ['no write to the actions', damage('      actions: write\n', '      actions: read\n'), /permissions of the job/],
      ['no concurrency', damage('concurrency:\n  group: records-rerun-${{ github.event.workflow_run.head_sha }}\n  cancel-in-progress: false\n\n', ''), /concurrency/],
      ['a run that is cancelled by the next one', damage('cancel-in-progress: false', 'cancel-in-progress: true'), /concurrency/],
      ['one group for every commit', damage('group: records-rerun-${{ github.event.workflow_run.head_sha }}', 'group: records-rerun'), /concurrency/],
      ['a group made of the branch of the run', damage('group: records-rerun-${{ github.event.workflow_run.head_sha }}', 'group: records-rerun-${{ github.event.workflow_run.head_branch }}'), /concurrency|an expression|from the event/],
      ['a second job', `${workflow}  other:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo x\n`, /jobs: 2/],
      ['another name of the job', damage('  rerun:\n', '  go:\n'), /job rerun/],
      ['no timeout', damage('    timeout-minutes: 10\n', ''), /timeout/],
      ['another runner', damage('ubuntu-latest', 'self-hosted'), /runner/],
      ['a condition on the job', damage('    runs-on:', "    if: github.event.workflow_run.conclusion == 'success'\n    runs-on:"), /condition: if|from the event/],
      ['a condition on a step', damage('      - name: Ask for the re-run', '      - if: always()\n        name: Ask for the re-run'), /condition: if/],
      ['continue-on-error', damage('    runs-on:', '    continue-on-error: true\n    runs-on:'), /continue-on-error/],
      ['an action by tag', damage('actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1', 'actions/checkout@v7'), /not pinned/],
      ['an action by a branch', damage('actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1', 'actions/setup-node@main'), /not pinned/],
      ['a commit without its version', damage('3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1', '3d3c42e5aac5ba805825da76410c181273ba90b1'), /no version in a comment/],
      ['a third action', damage('      - name: Ask for the re-run', '      - uses: actions/cache@0000000000000000000000000000000000000000 # v1.0.0\n\n      - name: Ask for the re-run'), /actions: /],
      ['no checkout', damage(/ {6}- uses: actions\/checkout[^\n]*\n {8}with:\n {10}ref:[^\n]*\n {10}persist-credentials: false\n\n/.exec(workflow)[0], ''), /no checkout|actions: /],
      ['a checkout that keeps the credentials', damage('          persist-credentials: false\n', ''), /the checkout is not of the default branch alone/],
      ['a checkout of the head of a pull request', damage('ref: ${{ github.event.repository.default_branch }}', 'ref: ${{ github.event.workflow_run.head_sha }}'), /the checkout is not of the default branch alone|an expression/],
      ['a checkout of the branch of the run', damage('ref: ${{ github.event.repository.default_branch }}', 'ref: ${{ github.event.workflow_run.head_branch }}'), /the checkout is not of the default branch alone|an expression|from the event/],
      ['a checkout without a ref', damage('          ref: ${{ github.event.repository.default_branch }}\n', ''), /the checkout is not of the default branch alone/],
      ['a checkout of another repository', damage('          persist-credentials: false\n', '          persist-credentials: false\n          repository: other/repo\n'), /the checkout is not of the default branch alone|another input/],
      ['a checkout with a token', damage('          persist-credentials: false\n', '          persist-credentials: false\n          token: ${{ secrets.RECORD_KEEPER_TOKEN }}\n'), /the checkout is not of the default branch alone|a secret|another input/],
      ['another Node.js', damage("node-version: '24'", "node-version: '20'"), /node 24/],
      ['the title of a pull request in the environment', damage('GITHUB_TOKEN: ${{ github.token }}', 'GITHUB_TOKEN: ${{ github.token }}\n          TITLE: ${{ github.event.workflow_run.display_title }}'), /from the event|an expression|environment/],
      ['the branch of the run in the environment', damage('GITHUB_TOKEN: ${{ github.token }}', 'GITHUB_TOKEN: ${{ github.token }}\n          BRANCH: ${{ github.event.workflow_run.head_branch }}'), /from the event|an expression|environment/],
      ['the pull requests of the payload in the environment', damage('GITHUB_TOKEN: ${{ github.token }}', 'GITHUB_TOKEN: ${{ github.token }}\n          PULLS: ${{ toJSON(github.event.workflow_run.pull_requests) }}'), /from the event|an expression|environment/],
      ['the actor in the environment', damage('GITHUB_TOKEN: ${{ github.token }}', 'GITHUB_TOKEN: ${{ github.token }}\n          WHO: ${{ github.actor }}'), /from the event|an expression|environment/],
      ['the repository of the head in the environment', damage('GITHUB_TOKEN: ${{ github.token }}', 'GITHUB_TOKEN: ${{ github.token }}\n          FROM: ${{ github.event.workflow_run.head_repository.full_name }}'), /from the event|an expression|environment/],
      ['the commit in the command', damage(run, `node ${variant.program} --repo "$GITHUB_REPOSITORY" --head-sha \${{ github.event.workflow_run.head_sha }}`), /expression in run|does not call|an expression/],
      ['the repository from the event in the command', damage(run, `node ${variant.program} --repo \${{ github.repository }} --head-sha "$HEAD_SHA"`), /expression in run|does not call|from the event|an expression/],
      ['a secret', damage('GITHUB_TOKEN: ${{ github.token }}', 'GITHUB_TOKEN: ${{ secrets.RECORD_KEEPER_TOKEN }}'), /a secret|an expression|github\.token/],
      ['the token of the workflow twice', damage('HEAD_SHA: ${{ github.event.workflow_run.head_sha }}', 'HEAD_SHA: ${{ github.event.workflow_run.head_sha }}\n          GH_TOKEN: ${{ github.token }}'), /github\.token|an expression|environment/],
      ['a second command', damage(run, `${run}\n      - run: echo done`), /run steps: 2/],
      ['another program', damage(`node ${variant.program}`, 'node updater.mjs'), /does not call/],
      ['a program of the pull request', damage(`node ${variant.program}`, 'node ./pr/rerun.mjs'), /does not call/],
      ['a flag that is not the page\'s', damage(run, `${run} --force`), /does not call/],
      ['the commit not quoted', damage('"$HEAD_SHA"', '$HEAD_SHA'), /does not call/],
      ['the repository not quoted', damage('"$GITHUB_REPOSITORY"', '$GITHUB_REPOSITORY'), /does not call/],
      ['an environment with another variable', damage('          GITHUB_TOKEN: ${{ github.token }}', '          GITHUB_TOKEN: ${{ github.token }}\n          GH_TOKEN: x'), /environment/],
      ['an environment without the commit', damage('          HEAD_SHA: ${{ github.event.workflow_run.head_sha }}\n', ''), /environment|does not call/],
      ['no mention of the workflow that is run again', workflow.replaceAll('the integrity workflow', 'the check'), /does not say which workflow/],
      ['the name of the check in a comment', damage('# the runs of the integrity workflow)', '# the runs of records-integrity.yml)'), /names the pull request check/],
    ];
    for (const [name, text, expected] of cases) {
      test(`${name} is found`, () => {
        assert.notEqual(text, workflow);
        const found = lintRerun(text, variant.program);
        assert.ok(found.length > 0, 'nothing found');
        assert.ok(found.some((message) => expected.test(message)), found.join(' | '));
      });
    }

    test('a comment does not count as a line of the file', () => {
      assert.deepEqual(lintRerun(`# if: x\n# paths: y\n# secrets.OTHER\n# head_branch\n${workflow}`, variant.program), []);
      assert.deepEqual(lintRerun(workflow.replace('    runs-on:', '    # if: always()\n    runs-on:'), variant.program), []);
      assert.deepEqual(lintRerun(workflow.replace('permissions: {}\n', '# permissions:\n#   contents: write\npermissions: {}\n'), variant.program), []);
    });

    test('every rule that the lint has is shown to say something by at least one damaged copy', () => {
      const said = new Set(cases.flatMap(([, text]) => lintRerun(text, variant.program)).map((message) => message.replace(/:.*$/, '')));
      for (const rule of ['triggers', 'what it waits for', 'filter', 'permissions at the top are not {}, once', 'permissions of the job', 'permissions', 'concurrency', 'jobs', 'job rerun', 'timeout', 'runner', 'condition', 'continue-on-error', 'not pinned',
        'no version in a comment', 'actions', 'no checkout', 'the checkout is not of the default branch alone, without the credentials', 'node 24', 'an expression', 'from the event', 'a secret', 'run steps', 'expression in run',
        'run does not call the program as the page says', 'environment', 'github.token', 'another input of an action', 'it does not say which workflow it runs again']) {
        assert.ok([...said].some((message) => message.startsWith(rule)), `no damaged copy shows the rule: ${rule}`);
      }
    });
  });
}
