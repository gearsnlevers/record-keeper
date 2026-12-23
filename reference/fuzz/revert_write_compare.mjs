// Runs the pure functions of revert.mjs on every scenario of a revert_write_fuzz.py directory and compares them with the answers of the Python reference
// (revert_write_ref_run.py). Every difference is listed (the first ones in full), and the coverage is counted: each row of the table of step 5, each reason of the read-back, each
// limit of the body, the words for the open pull requests of commits that no line shows. Usage: node revert_write_compare.mjs <dir> <ref.json>...
// REVERT_MJS=<path> compares another file than revert.mjs (a copy with a changed line, to show that a difference is found).
// Every comparison is exact: there is no place where the page leaves a choice. The runs that start (`kind: start`) are made with `runCli`, with a `fetch` that fails at once.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [dir, ...refs] = process.argv.slice(2);
const ROOT = new URL('../../', import.meta.url).pathname;
const target = process.env.REVERT_MJS === undefined ? new URL('../../revert.mjs', import.meta.url) : pathToFileURL(path.resolve(process.env.REVERT_MJS));
const { BODY_LIMIT, branchOf, decide, differences, markerOf, parseArgs, readEntries, readPull, renderBody, revertOf, runCli, titleOf, wordsOf } = await import(target);

const scenarios = JSON.parse(fs.readFileSync(path.join(dir, 'scenarios.json'), 'utf8'));
const expected = Object.assign({}, ...refs.map((file) => JSON.parse(fs.readFileSync(file, 'utf8'))));
const ROW = { open: 1, merged: 2, closed: 3, pull: 4, other: 5, limit: 6, push: 7 };
const count = {};
const bump = (key) => { count[key] = (count[key] ?? 0) + 1; };
const short = (id) => id.slice(0, 12);

const itemOf = (pr) => {
  const item = {
    number: pr.number, state: pr.state === 'open' ? 'open' : 'closed', merged_at: pr.state === 'merged' ? '2026-12-21T00:00:00Z' : null, user: { id: pr.user }, head: { sha: pr.head, ref: pr.head_ref, repo: pr.head_repo === null ? null : { full_name: pr.head_repo } },
    base: { ref: pr.base_ref },
  };
  if (pr.body !== null) item.body = pr.body;
  return item;
};
const readOf = (prs, filter) => prs.map((pr) => ({ pr, found: revertOf(itemOf(pr), filter) })).filter(({ found }) => found !== null).map(({ pr, found }) => ({ ...readPull(itemOf(pr)), commit: found.commit }));

async function programAnswer(s) {
  if (s.kind === 'names') return { branch: branchOf(s.commit), title: titleOf(s.commit), marker: markerOf(s.commit) };
  if (s.kind === 'args') {
    const got = parseArgs([...s.argv]);
    return got === null ? ['usage'] : ['ok', got];
  }
  if (s.kind === 'revert') {
    const got = revertOf(itemOf(s.pr), { repo: s.repo, defaultBranch: s.default_branch });
    return got === null ? null : got.commit;
  }
  if (s.kind === 'differences') {
    const { read, expected: want } = s;
    return differences({
      fields: { parents: [...read.parents], tree: read.tree, author: read.author, committer: read.committer, message: read.message, other: read.other }, paths: [...read.changed],
      entry: { commit: want.commit, built: { tree: want.tree }, restore: [...want.restore] }, tip: want.tip, date: want.date,
    });
  }
  if (s.kind === 'body') {
    return renderBody({ entry: structuredClone(s.entry), author: s.approvals === null ? 'alice' : s.approvals.login, approvals: s.approvals === null ? null : s.approvals.line, limit: s.limit });
  }
  if (s.kind === 'start') {
    const env = Object.fromEntries(Object.entries(s.env).filter(([, value]) => value !== null));
    let asked = false;
    const got = await runCli([...s.argv], env, { cwd: ROOT, fetch: async () => { asked = true; throw new Error('the probe answers nothing'); } });
    if (asked) return { starts: true };
    if (got.stdout !== '' || got.code !== 2) return { code: got.code, stdout: got.stdout, stderr: got.stderr };
    return got.stderr.startsWith('Usage:\n') ? { usage: got.stderr } : { stderr: got.stderr };
  }
  const filter = { repo: s.repo, defaultBranch: s.default_branch };
  const open = readOf(s.open_prs, filter).filter((pull) => pull.open);
  const found = new Map(Object.entries(s.looked).map(([commit, held]) => [commit, { pulls: readOf(held.prs, filter).filter((pull) => pull.commit === commit), branch: held.branch }]));
  const decided = decide({ entries: readEntries(structuredClone(s.entries)), owners: s.owners, open, found, cap: s.cap });
  const counts = decided.counts;
  return {
    counts: `plan: ${counts.offered} offered, ${counts['not-possible']} not possible, ${counts.undone} undone, ${counts.excused} excused`, open: decided.open, more: decided.more,
    rows: decided.items.map((item) => [item.commit, ROW[item.row]]), lines: decided.items.map((item) => wordsOf(item, s.owners)),
    named: decided.others.map(({ pull, says }) => ({ number: pull.number, commit: pull.commit, says, user: pull.user })),
  };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
let compared = 0;
let different = 0;
let errors = 0;
const shown = [];
const fail = (s, why, ref, got) => {
  different += 1;
  bump(`different:${s.kind}`);
  if (shown.length < 8) shown.push(`DIFFERENT ${s.id} (${s.kind}) ${why}\n  ref ${JSON.stringify(ref).slice(0, 700)}\n  prg ${JSON.stringify(got).slice(0, 700)}`);
};

for (const s of scenarios) {
  const want = expected[String(s.id)];
  if (want === undefined) continue;
  if (want.error !== undefined) { errors += 1; continue; }
  let got;
  try {
    got = await programAnswer(s);
  } catch (error) {
    fail(s, `the program threw ${error.message}`, want.answer, null);
    continue;
  }
  compared += 1;
  bump(`kind:${s.kind}`);
  const ref = want.answer;
  if (s.kind === 'body') {
    if (got !== ref) fail(s, `limit ${s.limit}`, ref, got);
    if (ref === null) bump('body:no body (too long with no violation line and no path left)');
    if (got !== null) {
      if (got.length === s.limit) bump('body:exactly the limit');
      if (got.length === s.limit - 1) bump('body:one under the limit');
      if (/\n- and [1-9][0-9]* more\n/.test(got)) bump('body:violation lines dropped');
      if (/ and [1-9][0-9]* more[.,]/.test(got) && s.limit < BODY_LIMIT) bump('body:fewer names');
      if (/: \n|: $/m.test(got)) bump('body:a violation with no path');
      if (got.length > s.limit) bump('body:OVER THE LIMIT');
      if (s.entry.built.acts.length > 0) bump(s.entry.built.acts.length === 1 ? 'body:with one act' : 'body:with acts');
      if (s.limit < BODY_LIMIT) bump('body:a small limit');
      if (s.entry.parent === null) bump('body:no first parent');
    }
    continue;
  }
  if (s.kind === 'differences') {
    if (!same(ref, got)) fail(s, '', ref, got);
    bump(`reasons:${got.length}`);
    for (const reason of got) bump(`reason:${reason.replace(/[0-9]+/, 'N')}`);
    continue;
  }
  if (s.kind !== 'decide') {
    if (!same(ref, got)) fail(s, '', ref, got);
    if (s.kind === 'revert') {
      bump(ref === null ? 'revert:no' : 'revert:yes');
      if (ref !== null && s.pr.head_repo !== s.repo) bump('revert:the repository in other capitals');
      if (/\r|\u2028/.test(s.pr.body ?? '')) bump('revert:a body with a carriage return or U+2028 after the marker');
    }
    if (s.kind === 'args') bump(got[0] === 'usage' ? 'args:usage' : 'args:ok');
    if (s.kind === 'start') bump(ref.usage ? 'start:usage' : ref.starts ? 'start:starts' : `start:${/^revert: cannot run: (--repo|GITHUB_TOKEN|open runs|RECORD_KEEPER_TOKEN)/.exec(ref.stderr)?.[1] ?? 'a line with a token taken out'}`);
    continue;
  }
  // decide: the rows, the lines (the rows 4 and 7 have no line here), the counts and the open pull requests that no line shows, with what the plan says of their commits
  let rowsOk = ref.rows.length === got.rows.length;
  const lineOk = [];
  ref.rows.forEach(([commit, row], index) => {
    const [gotCommit, gotRow] = got.rows[index] ?? [];
    if (gotCommit !== commit || gotRow !== row) rowsOk = false;
    lineOk.push(ref.lines[index] === null || ref.lines[index] === got.lines[index]);
    bump(`row:${row}`);
    const entry = s.entries.find((e) => e.commit === commit);
    if (row === 6 && s.looked[commit]?.branch === entry.built.commit) bump('decide:row 4 held back at the limit (row 6)');
    if (row === 6) bump('decide:the line of the limit');
  });
  const owned = (id) => s.owners.some((owner) => owner.id === id);
  const userOf = (number) => [...s.open_prs, ...Object.values(s.looked).flatMap((held) => held.prs)].find((pr) => pr.number === number)?.user;
  const lineOf = (n) => `pull request #${n.number} is open for ${short(n.commit)}, for which the plan says: ${n.says}: left alone${owned(userOf(n.number)) ? '' : ` (by account ${userOf(n.number)}, who is not an owner)`}`;
  const namedOk = same(ref.named.map((n) => [n.number, n.commit, n.says]), got.named.map((n) => [n.number, n.commit, n.says])) && ref.named.every((n, index) => n.line === lineOf(got.named[index]));
  if (!rowsOk || !lineOk.every(Boolean) || ref.counts !== got.counts || ref.open !== got.open || ref.more !== got.more || !namedOk) fail(s, `rows ${rowsOk} lines ${lineOk.every(Boolean)} named ${namedOk}`, ref, got);
  if (ref.more > 0) bump('decide:more than 50 candidates');
  if (ref.named.length > 0) bump('decide:open pull requests of commits that are no candidates');
  for (const n of ref.named) {
    if (n.says === 'there is no entry for the commit') bump('named:no entry');
    else if (n.says === 'the violations are undone') bump('named:undone');
    else if (n.says === 'the violations are excused') bump('named:excused');
    else if (n.says === 'a revert pull request can be made') bump(s.entries.filter((e) => e.status === 'offered').slice(50).some((e) => e.commit === n.commit) ? 'named:the 51st candidate or later' : 'named:offered');
    else bump(n.says.length === 400 ? 'named:a reason cut at 400' : 'named:a reason');
    if (n.line.endsWith('who is not an owner)')) bump('named:by an account that is not an owner');
  }
  if (ref.open > s.cap) bump('decide:more open pull requests than the limit');
  if (ref.open >= s.cap) bump('decide:the limit is used');
  const several = Object.values(s.looked).some((held) => ['open', 'merged', 'closed'].some((state) => held.prs.filter((p) => p.state === state && revertOf(itemOf(p), { repo: s.repo, defaultBranch: s.default_branch })).length > 1));
  if (several) bump('decide:several pull requests of a commit in one state');
}

for (const text of shown) console.log(text);
console.log(`${scenarios.length} scenarios, ${compared} compared, ${different} differences, ${errors} reference errors`);
console.log(`coverage ${JSON.stringify(Object.fromEntries(Object.entries(count).sort(([a], [b]) => a.localeCompare(b))), null, 1)}`);
process.exit(different ? 1 : 0);
