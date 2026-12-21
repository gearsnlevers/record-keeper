// Runs `revert-plan` on every scenario of a revert_ref_run.py run and compares it with the Python reference, byte for byte (the trees and the commits that are built are in it).
// Usage: node revert_compare.mjs <dir> <ref.json>...
import fs from 'node:fs';
import path from 'node:path';
import { run } from '../../record-keeper.mjs';

const [dir, ...refs] = process.argv.slice(2);
const scenarios = JSON.parse(fs.readFileSync(path.join(dir, 'scenarios.json'), 'utf8'));
const expected = Object.assign({}, ...refs.map((file) => JSON.parse(fs.readFileSync(file, 'utf8'))));
let different = 0;
let errors = 0;
let compared = 0;
const statuses = {};
const codes = {};
for (const scenario of scenarios) {
  const want = expected[String(scenario.id)];
  if (want === undefined) continue;
  if (want.error) { errors++; continue; }
  compared++;
  const folder = path.join(dir, `r${scenario.id}`);
  const args = ['revert-plan', '--repo', scenario.repo, '--head', scenario.head];
  if (want.args.adopted) args.push('--adopted');
  else if (want.args.from) args.push('--from', want.args.from);
  if (want.args.since) args.push('--since', want.args.since);
  if (want.evidence) args.push('--evidence', path.join(folder, 'evidence.json'));
  const got = run(args);
  let ok;
  if (want.kind === 'ok') {
    ok = got.code === 0 && got.stderr === '' && got.stdout === `${JSON.stringify(want.answer)}\n`;
    for (const entry of want.answer.reverts) {
      statuses[entry.status] = (statuses[entry.status] ?? 0) + 1;
      if (entry.reason) codes[entry.reason.code] = (codes[entry.reason.code] ?? 0) + 1;
    }
  } else {
    ok = got.code === 2 && got.stderr === `record-keeper: ${want.answer}\n`;
  }
  if (!ok) {
    different++;
    if (different <= 5) console.log(`DIFFERENT ${scenario.id} (${want.kind})`, '\n  ref', JSON.stringify(want.answer).slice(0, 900), '\n  lib', got.code, (got.stdout || got.stderr).slice(0, 900));
  }
}
console.log(`${compared + errors} scenarios, ${compared} compared, ${different} differences, ${errors} reference errors; entries ${JSON.stringify(statuses)}; reasons ${JSON.stringify(codes)}`);
process.exit(different ? 1 : 0);
