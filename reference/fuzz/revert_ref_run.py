"""Gives each scenario of an audit_fuzz.py directory random evidence (not always), and asks the Python reference for the revert plan (docs/revert.md) and for the
lines of the incident issues. Usage: revert_ref_run.py <dir> <lo> <hi> <out.json>
For scenario i it writes <dir>/r<i>/evidence.json (not always), and out.json maps i to the arguments and the answer of the reference. The lines of the incident
issues are checked by effects_batch.sh, which compares the whole `audit-plan`; here the plan itself is compared, with the built trees and the built commits."""
import calendar, json, os, random, sys, time
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
import audit_effects_ref as effects
import audit_ref
import revert_ref as ref

HERE = os.path.dirname(os.path.abspath(__file__))
HOSTILE_ON = os.environ.get('FUZZ_HOSTILE') == '1'   # see change_fuzz.py: a scenario that the reference cannot write out is an error, not the end of the run
TEXTS = effects.rule_texts(os.path.join(HERE, '..', '..', 'record-keeper.mjs'))
BASE_TIME = calendar.timegm(time.strptime('2026-11-09T12:00:00Z', '%Y-%m-%dT%H:%M:%SZ'))
STATES = ['APPROVED', 'APPROVED', 'APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED']
USERS = [1001, 1002, 1003, 9999]


def stamp(seconds): return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(seconds))


def random_entry(rng, pool):
    if rng.random() < 0.3: return {'pull': None, 'started': None, 'reviews': []}
    merged = BASE_TIME + rng.randint(-3, 3) * 3600
    head = rng.choice(['e' * 40, 'd' * 40, rng.choice(pool)])
    pull = {'number': rng.randint(1, 30), 'user': {'id': rng.choice(USERS)}, 'head': {'sha': head}, 'merged_at': stamp(merged)}
    started = None if rng.random() < 0.1 else stamp(merged - rng.choice([0, 3600, 47 * 3600, 49 * 3600, 168 * 3600, 9 * 86400]))
    reviews = [{'id': 1000 + n, 'user': {'id': rng.choice(USERS)}, 'state': rng.choice(STATES), 'commit_id': head, 'submitted_at': stamp(merged - rng.choice([10, 60, 3600]))}
               for n in range(rng.choice([0, 1, 2, 3]))]
    return {'pull': pull, 'started': started, 'reviews': reviews}


def main():
    d, lo, hi, out = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), sys.argv[4]
    scenarios = json.load(open(os.path.join(d, 'scenarios.json')))[lo:hi]
    result = {}
    for s in scenarios:
        try:
            i = s['id']
            rng = random.Random(7000003 * i + 29)
            folder = os.path.join(d, f'r{i}')
            os.makedirs(folder, exist_ok=True)
            adopted = rng.random() < 0.15
            try:
                base = audit_ref.audit(s['repo'], s['head'], s['from'], s['since'])
            except Exception as e:   # a head the reference cannot audit
                result[str(i)] = {'error': 'reference: %s' % e}
                continue
            pool = [x['commit'] for x in base['acts']] or ['f' * 40]
            evidence, ev_bytes = None, None
            if rng.random() < 0.7:
                evidence = {commit: random_entry(rng, pool) for commit in sorted({a['commit'] for a in base['acts']})}
                ev_bytes = json.dumps(evidence).encode()
                open(os.path.join(folder, 'evidence.json'), 'wb').write(ev_bytes)
                kind, evidence = effects.read_evidence(ev_bytes)
                assert kind == 'ok', evidence
            args = {'adopted': adopted, 'from': None if adopted else s['from'], 'since': s['since']}
            kind, got = ref.revert_plan(s['repo'], s['head'], adopted, args['from'], s['since'], evidence, TEXTS)
            result[str(i)] = {'args': args, 'evidence': ev_bytes is not None, 'kind': kind, 'answer': got}
        except Exception as e:   # with FUZZ_HOSTILE=1: a name that the file system of this machine cannot hold (the reference writes the tree out) is an error of this scenario
            if not HOSTILE_ON: raise
            result[str(s['id'])] = {'error': 'reference: %s: %s' % (type(e).__name__, str(e)[:200])}   # the class says of which kind
    json.dump(result, open(out, 'w'))


main()
