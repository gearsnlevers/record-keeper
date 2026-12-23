"""Adds up the answers of the workers of setup_batch.sh and says which branches of the core of the setup check no input reached. Usage: setup_summary.py <dir>
Reads gen-*.txt (what setup_fuzz.py counted) and cmp-*.txt (what setup_compare.mjs found); exits 1 when a branch was not reached or an answer differs."""
import glob
import json
import os
import re
import sys

dir_ = sys.argv[1]
hits, inputs, differences = {}, 0, 0
for path in sorted(glob.glob(os.path.join(dir_, 'gen-*.txt'))):
    text = open(path).read()
    inputs += int(text.split(' inputs;', 1)[0])
    for key, value in json.loads(text.split(' inputs; ', 1)[1]).items():
        hits[key] = hits.get(key, 0) + value
compared = 0
for path in sorted(glob.glob(os.path.join(dir_, 'cmp-*.txt'))):
    text = open(path).read()
    found = re.search(r'(\d+) inputs, (\d+) differences', text)
    compared += int(found.group(1))
    differences += int(found.group(2))
    if int(found.group(2)):
        print(text)

# What a run must have reached: every finding, every topic that is checked and every topic that is not, every state of every part of the input, both sides of every limit.
CODES = ['audit-dead', 'check-not-required', 'check-not-strict', 'bypass-always', 'pull-request-target-blocked', 'codeowners-missing', 'codeowners-uncovered', 'owners-few', 'owner-mismatch', 'managed-differs', 'block-unusable', 'manifest-unreadable', 'pin-missing', 'pin-unusable',
         'settings-missing', 'settings-unusable', 'secret-not-set', 'revert-secret-not-set', 'revert-not-installed', 'audit-workflow-missing', 'audit-record-unreadable', 'audit-record-future', 'single-owner', 'audit-not-yet', 'not-checked']
TOPICS = ['github', 'repository', 'rules', 'branch protection', 'strict', 'bypass', 'actions policy', 'accounts', 'codeowners', 'release', 'secret', 'audit', 'age']
PASSED = ['settings', 'owners', 'owner-accounts', 'codeowners', 'check-required', 'check-strict', 'bypass', 'actions-policy', 'pin', 'manifest', 'managed-files', 'secret', 'revert-secret', 'revert-installed', 'audit-workflow', 'audit']
PATHS = ['.github/record-keeper/settings.yml', '.github/record-keeper.yml', '.github/workflows/records-integrity.yml', '.github/workflows/records-audit.yml', '.github/workflows/records-setup-check.yml', '.github/workflows/records-updater.yml', '.github/workflows/records-review-signal.yml', '.github/workflows/records-rerun.yml', '.github/workflows/records-revert.yml']
REASONS = ['a pattern longer than 300 characters', 'a pattern that starts with !', 'a pattern with \\, [, ] or ?', 'a pattern with no name', 'a pattern with an empty part', 'a pattern with more than 12 parts', 'a pattern with ** inside a name',
           'an owner that is not @name, @org/team or an e-mail address']
WANTED = ['finding ' + code for code in CODES] + ['not-checked ' + topic for topic in TOPICS] + ['passed ' + topic for topic in PASSED]
WANTED += ['settings read', 'settings absent', 'settings unreadable', 'settings problems 0', 'settings problems 1', 'settings problems 2 or more', 'settings problem with no line', 'owners few', 'owners enough', 'owners none', 'owners exactly 30',
           'owners more than 30', 'approvals 1', 'approvals more', 'local', 'not local', 'own repository', 'event None', 'event schedule', 'event workflow_dispatch', 'event pull_request', 'secretSet True', 'secretSet False', 'secretSet None']
WANTED += ['codeowners read', 'codeowners absent', 'codeowners unreadable', 'decision with unreadable codeowners', 'codeowners covers all', 'codeowners covers some', 'codeowners covers none'] + ['codeowners uncovered ' + path for path in PATHS]
WANTED += ['pin read', 'pin absent', 'pin refused'] + ['pin refused ' + code for code in ['pin-text', 'pin-line', 'pin-key', 'pin-duplicate', 'pin-value', 'pin-missing']]
WANTED += ['release read', 'release not-checked', 'release unlisted', 'release no-asset', 'release refused', 'release upToDate True', 'release upToDate False', 'release upToDate None', 'release secrets names the secret', 'release secrets does not']
WANTED += ['file not in the tree', 'file absent', 'file not a file', 'file with no digest', 'file with another digest', 'file with another size', 'file as released', 'files differing 0', 'files differing 1', 'files differing 2 to 8', 'files differing more than 8']
WANTED += ['block not in the tree', 'block file absent', 'block file other', 'block file large', 'block no markers', 'block with another digest', 'block with another size', 'block as released', 'release has a block', 'release has no block']
WANTED += ['block refused ' + why for why in ['partial-line', 'begin-without-end', 'end-without-begin', 'reversed', 'doubled']]
WANTED += ['revert setting left out', 'revert setting report', 'revert setting pull-request', 'revert setting other', 'revert on, local: silent about the secret', 'revert on, pull request: not looked at',
           'revert on, revertFiles left out', 'revert on, files installed', 'revert on, files not installed']
WANTED += ['revert on, secretSet %s: %s' % pair for pair in (('True', 'found fine'), ('False', 'not-set'), ('None', 'not checked'))]
WANTED += ['revert on, %s %s' % (part, state) for part in ('workflow', 'program') for state in ('file', 'absent', 'other', 'left out')]
# what must never be reached: the revert says something for a repository that did not switch it on
FORBIDDEN = ['revert said while not on', 'revert on, local: said the secret', 'revert on, pull request: said the secret', 'revert on, pull request: no note']
WANTED += ['auditWorkflow file', 'auditWorkflow absent', 'auditWorkflow other', 'repo ok', 'repo not ok', 'rules ok', 'rules not ok', 'rules requiring 0', 'rules requiring 1', 'rules requiring 2 or more', 'rules entries 0', 'rules entries some']
WANTED += ['not looked at bypass', 'not looked at own', 'not looked at secret', 'not looked at actions policy', 'approvals 1, not a pull request: silent', 'approvals 1, pull request, base absent: said', 'approvals 1, pull request, base not-read: silent',
           'approvals 1, pull request, base other approvals: said', 'approvals 1, pull request, base same owners: silent', 'approvals 1, pull request, base other owners: said']
WANTED += ['secret, event pull_request, secretSet %s: not looked at' % value for value in (True, False, None)]
WANTED += ['secret, event %s, secretSet True: found fine' % event for event in ('schedule', 'workflow_dispatch', None)] + ['secret, event %s, secretSet False: not-set' % event for event in ('schedule', 'workflow_dispatch', None)]
WANTED += ['secret, event %s, secretSet None: not checked' % event for event in ('schedule', 'workflow_dispatch', None)]
WANTED += ['no ruleset requires, branch protection not read', 'no ruleset requires, branch protection requires', 'no ruleset requires, branch protection read and does not', 'a ruleset requires, branch protection not read', 'classic not ok', 'classic requires', 'classic does not require', 'requiring strict', 'requiring not strict', 'several rulesets', 'bypass not read', 'bypass ruleset not ok', 'bypass list hidden', 'bypass actors none', 'bypass actors some',
           'bypass mode pull_request', 'bypass mode other', 'bypass actor without id']
WANTED += ['check-not-required notice, head pin read', 'check-not-required notice, head pin refused', 'check-not-required error, not a pull request, basePin absent', 'check-not-required error, not a pull request, basePin left out',
           'check-not-required error, pull request, no pin of the head, basePin absent', 'check-not-required error, pull request with a pin, basePin present', 'check-not-required error, pull request with a pin, basePin not-read',
           'check-not-required error, pull request with a pin, basePin left out']
WANTED += ['lastRun not ok', 'lastRun unreadable', 'lastRun absent', 'lastRun record', 'record at not a time', 'record at in the future', 'record at exactly 5 minutes ahead', 'record at ahead within 5 minutes', 'record at dead',
           'record at exactly 48 hours', 'record at alive', 'age not read', 'age not ok', 'age none', 'age not a time', 'age dead', 'age exactly 48 hours', 'age young']
WANTED += ['account not read', 'account not ok', 'account none', 'account same', 'account same but for the capitals', 'account another login', 'no finding', 'more than 5 findings', 'an error', 'two errors']
WANTED += ['repo public True', 'repo public False', 'repo public left out', 'triggers left out', 'trigger absent', 'trigger other', 'trigger unreadable', 'trigger target', 'trigger none', 'several workflows start on the event', 'asked about the policies',
           'policies left out', 'policies ok', 'policies refused', 'policies failed', 'policies list empty', 'policies list disabled', 'policies list evaluate', 'policies list active', 'policies list active+disabled+evaluate', 'policies list active+evaluate',
           'policies list disabled+evaluate', 'policies list active+disabled', 'trigger text target', 'trigger text none', 'trigger text unreadable']
WANTED += ['utc time', 'utc not a time', 'codeowners file with no rules', 'codeowners file with some rules', 'codeowners file with rules and unreadable lines', 'codeowners with carriage returns']
WANTED += ['codeowners unreadable: ' + reason for reason in REASONS]
WANTED += ['pattern anchored', 'pattern not anchored', 'pattern folder', 'pattern wild last part', 'pattern with **', 'pattern ending in **', 'pattern starting with **', 'pattern with no owner', 'pattern with several owners', 'owner team', 'owner email',
           'owner user', 'path owned', 'path not owned']
missing = [key for key in WANTED if hits.get(key, 0) == 0]
reached = [key for key in FORBIDDEN if hits.get(key, 0) != 0]
print(inputs, 'inputs generated,', compared, 'compared,', differences, 'differences')
for key in sorted(hits):
    print('%8d  %s' % (hits[key], key))
print('branches never hit:', 'none' if not missing else ', '.join(missing))
print('branches that must never be hit:', 'none hit' if not reached else ', '.join(reached))
sys.exit(1 if missing or reached or differences or compared != inputs else 0)
