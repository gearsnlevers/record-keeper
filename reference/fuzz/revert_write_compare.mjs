// Runs the pure functions of revert.mjs on every scenario of a revert_write_fuzz.py directory and compares them with the answers of the Python reference
// (revert_write_ref_run.py). Every difference is listed (the first ones in full), and the coverage is counted: each row of the table of step 5, each reason of the read-back, each
// limit of the body. Usage: node revert_write_compare.mjs <dir> <ref.json>...
// REVERT_MJS=<path> compares another file than revert.mjs (a copy with a changed line, to show that a difference is found).
// Two places where the page has two readings are compared in the narrowest way and counted on their own: `row 4 at the limit` (the page says `the first row that applies` and that
// row 4 counts against the cap) and the bullet of `and N more` (the program writes `- and N more`).
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [dir, ...refs] = process.argv.slice(2);
const target = process.env.REVERT_MJS === undefined ? new URL('../../revert.mjs', import.meta.url) : pathToFileURL(path.resolve(process.env.REVERT_MJS));
const { BODY_LIMIT, branchOf, decide, differences, markerOf, parseArgs, readEntries, readPull, renderBody, revertOf, titleOf, wordsOf } = await import(target);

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

function programAnswer(s) {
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
      fields: { parents: [...read.parents], tree: read.tree, author: read.author, committer: read.committer, message: `${read.message}\n`, other: 0 }, paths: [...read.changed],
      entry: { commit: want.commit, built: { tree: want.tree }, restore: [...want.restore] }, tip: want.tip, date: want.date,
    });
  }
  if (s.kind === 'body') {
    const got = renderBody({ entry: structuredClone(s.entry), author: s.approvals === null ? 'alice' : s.approvals.login, approvals: s.approvals === null ? null : s.approvals.line, limit: s.limit });
    return got;
  }
  const filter = { repo: s.repo, defaultBranch: s.default_branch };
  const open = readOf(s.open_prs, filter).filter((pull) => pull.open);
  const found = new Map(Object.entries(s.looked).map(([commit, held]) => [commit, { pulls: readOf(held.prs, filter).filter((pull) => pull.commit === commit), branch: held.branch }]));
  const decided = decide({ entries: readEntries(structuredClone(s.entries)), owners: s.owners, open, found, cap: s.cap });
  const counts = decided.counts;
  return {
    counts: `plan: ${counts.offered} offered, ${counts['not-possible']} not possible, ${counts.undone} undone, ${counts.excused} excused`, open: decided.open, more: decided.more,
    rows: decided.items.map((item) => [item.commit, ROW[item.row]]), lines: decided.items.map((item) => wordsOf(item, s.owners)),
    named: decided.others.map(({ pull, says }) => ({ number: pull.number, commit: pull.commit, says })),
  };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
let compared = 0;
let different = 0;
let silent = 0;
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
    got = programAnswer(s);
  } catch (error) {
    fail(s, `the program threw ${error.message}`, want.answer, null);
    continue;
  }
  compared += 1;
  bump(`kind:${s.kind}`);
  const ref = want.answer;
  if (s.kind === 'body') {
    if (ref.plain === null) { silent += 1; bump('body:the page gives no body (too long with no violation left)'); continue; }
    // the page has two readings of the line `and N more` of the violation lines: a line of its own, or a bullet before it; the program is either, whole
    // and, where the body of the other reading is over the limit with no violation line left (the page says nothing then), the program names fewer paths and acts
    if (ref.bullet === null && got !== ref.plain && got !== null && got.length <= s.limit) bump('ambiguous:the program names fewer paths (the bullet makes the body too long)');
    else if (got !== ref.plain && got !== ref.bullet) fail(s, `limit ${s.limit}`, ref.plain, got);
    else if (got === ref.bullet && got !== ref.plain) bump('ambiguous:the bullet of `and N more`');
    if (got !== null) {
      if (got.length === s.limit) bump('body:exactly the limit');
      if (got.length === s.limit - 1) bump('body:one under the limit');
      if (/\n(?:- )?and [1-9][0-9]* more\n/.test(got)) bump('body:violation lines dropped');
      if (got.length > s.limit) bump('body:OVER THE LIMIT');
      if (s.entry.built.acts.length > 0) bump('body:with acts');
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
    if (s.kind === 'revert') bump(ref === null ? 'revert:no' : 'revert:yes');
    if (s.kind === 'args') bump(got[0] === 'usage' ? 'args:usage' : 'args:ok');
    continue;
  }
  // decide: the rows (a place where the program keeps a pull request back at the limit is counted on its own), the lines, the counts and the named pull requests
  let place = Math.max(0, s.cap - ref.open);
  let ambiguous = 0;
  let rowsOk = ref.rows.length === got.rows.length;
  const lineOk = [];
  ref.rows.forEach(([commit, row], index) => {
    const [gotCommit, gotRow] = got.rows[index] ?? [];
    if (gotCommit !== commit) rowsOk = false;
    if (row === 4 && place <= 0 && gotRow === 6) {
      ambiguous += 1;
      bump('ambiguous:row 4 at the limit (the program keeps the pull request back)');
      lineOk.push(true);
    } else {
      if (gotRow !== row) rowsOk = false;
      lineOk.push(ref.lines[index] === null || ref.lines[index] === got.lines[index]);
    }
    if (row === 4 || row === 7) place -= 1;
    bump(`row:${row}`);
  });
  // the order of the lines of the open pull requests that are no candidates is not on the page: both are sorted by number (the program does it)
  const refNamed = [...ref.named].sort((a, b) => a.number - b.number);
  const namedOk = same(refNamed.map((n) => [n.number, n.commit]), got.named.map((n) => [n.number, n.commit]))
    && refNamed.every((n, index) => n.line === null || n.line === `pull request #${n.number} is open for ${short(n.commit)}, for which the plan says: ${got.named[index].says}: left alone`);
  if (!rowsOk || !lineOk.every(Boolean) || ref.counts !== got.counts || ref.open !== got.open || ref.more !== got.more || !namedOk) fail(s, `rows ${rowsOk} lines ${lineOk.every(Boolean)} named ${namedOk}`, ref, got);
  if (ref.more > 0) bump('decide:more than 50 candidates');
  if (ref.named.length > 0) bump('decide:open pull requests of commits that are no candidates');
  if (ref.open >= s.cap) bump('decide:the limit is used');
  if (ambiguous > 0) bump('decide:with a row 4 at the limit');
}

for (const text of shown) console.log(text);
console.log(`${scenarios.length} scenarios, ${compared} compared, ${different} differences, ${silent} left to the program by the page, ${errors} reference errors`);
console.log(`coverage ${JSON.stringify(Object.fromEntries(Object.entries(count).sort(([a], [b]) => a.localeCompare(b))), null, 1)}`);
process.exit(different ? 1 : 0);
