"""Builds test/fixtures/setup/cases.json. Every case states the answer it was written to show; the generator runs the Python reference (setup_ref.py) on it and stops
if the two differ. Usage: build_setup_cases.py <out.json>"""
import calendar
import copy
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
import setup_ref as ref

HOUR = 3600 * 1000
NOW = calendar.timegm((2026, 11, 18, 12, 0, 0)) * 1000
COMMIT = 'a1' * 20
H1, H2, H3, H4, H5 = '1' * 64, '2' * 64, '3' * 64, '4' * 64, '5' * 64
SKILL = '.claude/skills/record-a-decision/SKILL.md'
AGENTS = 'AGENTS.md'
RK = '.github/record-keeper/record-keeper.mjs'
AUDIT = '.github/workflows/records-audit.yml'
INTEGRITY = '.github/workflows/records-integrity.yml'
SETUP = '.github/workflows/records-setup-check.yml'
UPDATER = '.github/workflows/records-updater.yml'
REVIEW = '.github/workflows/records-review-signal.yml'
RERUN = '.github/workflows/records-rerun.yml'
REVERT = '.github/workflows/records-revert.yml'
REVERT_PROGRAM = '.github/record-keeper/revert.mjs'
SETTINGS = '.github/record-keeper/settings.yml'
PIN = '.github/record-keeper.yml'
CHECK = 'Records integrity'
SEVERITY = {  # written out again on purpose: the reference and the fixture must agree on it
    'audit-dead': 'error', 'check-not-required': 'error',
    'check-not-strict': 'warning', 'bypass-always': 'warning', 'pull-request-target-blocked': 'warning', 'codeowners-missing': 'warning', 'codeowners-uncovered': 'warning', 'owners-few': 'warning', 'owner-mismatch': 'warning',
    'managed-differs': 'warning', 'block-unusable': 'warning', 'manifest-unreadable': 'warning', 'pin-missing': 'warning', 'pin-unusable': 'warning', 'settings-missing': 'warning', 'settings-unusable': 'warning',
    'secret-not-set': 'warning', 'revert-secret-not-set': 'warning', 'revert-not-installed': 'warning', 'audit-workflow-missing': 'warning', 'audit-record-unreadable': 'warning', 'audit-record-future': 'warning',
    'single-owner': 'notice', 'audit-not-yet': 'notice', 'not-checked': 'notice',
}
ALL = ['settings', 'owners', 'owner-accounts', 'codeowners', 'check-required', 'check-strict', 'bypass', 'pin', 'manifest', 'managed-files', 'secret', 'audit-workflow', 'audit']
ALLP = ALL[:ALL.index('pin')] + ['actions-policy'] + ALL[ALL.index('pin'):]   # what is found fine when the policy of the workflow was looked at too
ALLV = ALL[:ALL.index('audit-workflow')] + ['revert-secret', 'revert-installed'] + ALL[ALL.index('audit-workflow'):]   # what is found fine when the revert was looked at too

decisions, codeowners, times, patterns, triggers = [], [], [], [], []


def utc(year, month, day, hour=0, minute=0, second=0):
    return '%04d-%02d-%02dT%02d:%02d:%02dZ' % (year, month, day, hour, minute, second)


def ago(ms):
    """The time written as GitHub writes it, `ms` before now."""
    return utc(*time.gmtime((NOW - ms) // 1000)[:6])


def healthy():
    """A repository in which nothing is wrong: it adopted v1.0.0, has two owners, a ruleset that requires the check, the audit ran three hours ago."""
    return {
        'now': NOW, 'local': False, 'own': False, 'event': 'schedule', 'secretSet': True,
        'settings': {'state': 'read', 'problems': [], 'owners': [{'login': 'alice', 'id': 1001}, {'login': 'bob', 'id': 1002}], 'approvals': 2},
        'baseSettings': {'state': 'not-read'},
        'codeowners': {'state': 'read', 'path': '.github/CODEOWNERS', 'text': '# the kit\n/.github/ @alice @bob\n'},
        'pin': {'state': 'read', 'source': 'example/kit', 'version': 'v1.0.0', 'commit': COMMIT, 'channel': 'stable'},
        'release': {'state': 'read', 'secrets': ['RECORD_KEEPER_TOKEN'], 'upToDate': True, 'files': [
            {'path': RK, 'sha256': H1, 'size': 100}, {'path': AUDIT, 'sha256': H2, 'size': 200}, {'path': INTEGRITY, 'sha256': H3, 'size': 300}, {'path': SKILL, 'sha256': H4, 'size': 400}],
            'blocks': [{'path': AGENTS, 'sha256': H5, 'size': 500}]},
        'tree': {RK: {'kind': 'file', 'sha256': H1, 'size': 100}, AUDIT: {'kind': 'file', 'sha256': H2, 'size': 200}, INTEGRITY: {'kind': 'file', 'sha256': H3, 'size': 300}, SKILL: {'kind': 'file', 'sha256': H4, 'size': 400},
                 AGENTS: {'kind': 'block', 'state': 'one', 'sha256': H5, 'size': 500}},
        'auditWorkflow': 'file',
        'github': {
            'repo': {'ok': True, 'branch': 'main'},
            'rules': {'ok': True, 'rules': [{'id': 11, 'checks': [CHECK], 'strict': True}]},
            'classic': {'ok': True, 'requires': False},
            'bypass': {'11': {'ok': True, 'name': 'protect main', 'actors': [{'type': 'RepositoryRole', 'id': 5, 'mode': 'pull_request'}]}},
            'accounts': {'1001': {'ok': True, 'login': 'alice'}, '1002': {'ok': True, 'login': 'Bob'}},
            'lastRun': {'ok': True, 'state': 'record', 'at': ago(3 * HOUR)},
        },
    }


def without(*topics):
    return [topic for topic in ALL if topic not in topics]


def finding(code, detail='', severity=None):
    return {'code': code, 'severity': SEVERITY[code] if severity is None else severity, 'detail': detail}


def case(id, note, edit=None, findings=(), passed=None, looked=()):
    """A decision. `edit` changes a copy of the healthy repository; `findings` are (code, detail) in the order that is expected; `passed` are the topics found fine; `looked` are
    the (topic, why) that were not looked at."""
    state = healthy()
    if edit is not None:
        edit(state)
    if passed is None and state['release'].get('secrets') == [] and state['event'] == 'pull_request':
        passed = without('secret')   # the helper of a pull request asks for no secret, so that the secret is not judged
    decisions.append({'id': id, 'note': note, 'input': state, 'expect': {'findings': [finding(*item) for item in findings], 'passed': ALL if passed is None else passed,
                                                                             'notLookedAt': [{'topic': topic, 'why': why} for topic, why in looked]}})


def g(state):
    return state['github']


def local(state):
    state['local'] = True
    state['github'] = None
    state['release'] = {'state': 'not-checked', 'why': '--local'}


def owners(*pairs):
    def edit(state):
        state['settings']['owners'] = [{'login': login, 'id': number} for login, number in pairs]
    return edit


def chain(*edits):
    def edit(state):
        for step in edits:
            step(state)
    return edit


def set_rules(*rules):
    def edit(state):
        g(state)['rules'] = {'ok': True, 'rules': [{'id': a, 'checks': b, 'strict': c} for a, b, c in rules]}
    return edit


def set_last(**fields):
    def edit(state):
        g(state)['lastRun'] = dict({'ok': True}, **fields)
    return edit


def pull_request(base):
    """A run for a pull request whose base has these settings. The release asks for no secret: the secret is not what these cases are about."""
    def edit(state):
        state['event'] = 'pull_request'
        state['baseSettings'] = base
        state['release']['secrets'] = []
    return edit


def single(*pairs):
    def edit(state):
        state['settings']['approvals'] = 1
        state['settings']['owners'] = [{'login': login, 'id': number} for login, number in pairs]
    return edit


def silent(state):
    g(state)['lastRun'] = {'ok': True, 'state': 'absent'}


def aged(**fields):
    def edit(state):
        silent(state)
        g(state)['age'] = fields
    return edit


# ---- the healthy repository, and what is true of every one ---------------------------------------------------------------------------------------------
case('h-0', 'a repository in which nothing is wrong has no finding, and every check is found fine')
case('h-1', 'the audit ran 47 hours ago: still alive', set_last(state='record', at=ago(47 * HOUR)))
case('h-2', 'the audit ran exactly 48 hours ago: not older than two days', set_last(state='record', at=ago(48 * HOUR)))
case('h-3', 'the audit ran 48 hours and a second ago: dead', set_last(state='record', at=ago(48 * HOUR + 1000)),
     [('audit-dead', 'the last run was at %s, more than two days ago' % ago(48 * HOUR + 1000))], without('audit'))

# ---- the settings and the owners ---------------------------------------------------------------------------------------------------------------------
case('s-0', 'no settings file: no owner is known, so nothing that depends on the owners is judged', lambda s: s['settings'].clear() or s['settings'].update({'state': 'absent'}),
     [('settings-missing', '')], without('settings', 'owners', 'owner-accounts'))
case('s-1', 'a settings file that is not a regular file of text', lambda s: s['settings'].clear() or s['settings'].update({'state': 'unreadable'}),
     [('settings-unusable', 'not a regular file of text')], without('settings', 'owners', 'owner-accounts'))
case('s-2', 'one problem in the settings: its rule and its line; the owners that were read are still judged', lambda s: s['settings'].update({'problems': [{'rule': 'S-05', 'line': 3}]}),
     [('settings-unusable', 'S-05 at line 3')], without('settings'))
case('s-3', 'several problems: the first, and how many more', lambda s: s['settings'].update({'problems': [{'rule': 'S-03', 'line': 2}, {'rule': 'S-07', 'line': 5}, {'rule': 'S-07', 'line': 9}]}),
     [('settings-unusable', 'S-03 at line 2 and 2 more')], without('settings'))
case('s-4', 'a problem that has no line', lambda s: s['settings'].update({'problems': [{'rule': 'S-02', 'line': None}]}),
     [('settings-unusable', 'S-02')], without('settings'))
case('s-12', 'two problems: the first, and one more', lambda s: s['settings'].update({'problems': [{'rule': 'S-03', 'line': 2}, {'rule': 'S-07', 'line': 5}]}),
     [('settings-unusable', 'S-03 at line 2 and 1 more')], without('settings'))
case('s-5', 'one owner where two approvals are needed', chain(owners(('alice', 1001))),
     [('owners-few', '1 listed, 2 needed')], without('owners'))
case('s-6', 'no owner at all: nothing to ask GitHub about', chain(owners()),
     [('owners-few', '0 listed, 2 needed')], without('owners', 'owner-accounts'))
case('s-7', 'the single-owner mode on a schedule: nothing is said, whatever the settings were before', lambda s: (owners(('alice', 1001))(s), s['settings'].update({'approvals': 1}), s.update({'baseSettings': {'state': 'absent'}})))
case('s-8', 'the single-owner mode with two owners listed, on a manual run of the workflow: nothing is said', lambda s: (s['settings'].update({'approvals': 1}), s.update({'event': 'workflow_dispatch', 'baseSettings': {'state': 'absent'}})))
case('s-9', 'three approvals needed, two owners', lambda s: s['settings'].update({'approvals': 3}), [('owners-few', '2 listed, 3 needed')], without('owners'))
case('s-10', 'the single-owner mode with no owner, on a pull request that starts it: both are said', lambda s: (single()(s), pull_request({'state': 'absent'})(s)),
     [('owners-few', '0 listed, 1 needed'), ('single-owner', '')], without('owners', 'owner-accounts', 'secret'))
case('s-11', 'the notice does not depend on a problem in another line', lambda s: (s['settings'].update({'approvals': 1, 'problems': [{'rule': 'S-05', 'line': 1}]}), pull_request({'state': 'absent'})(s)),
     [('settings-unusable', 'S-05 at line 1'), ('single-owner', '')], without('settings', 'secret'))

# ---- the accounts of the owners ----------------------------------------------------------------------------------------------------------------------
case('a-0', 'an owner whose login is another one on GitHub', lambda s: g(s)['accounts'].update({'1001': {'ok': True, 'login': 'carol'}}),
     [('owner-mismatch', 'alice/1001: GitHub says carol')], without('owner-accounts'))
case('a-1', 'logins are compared without regard to case: Bob is bob', lambda s: g(s)['accounts'].update({'1002': {'ok': True, 'login': 'BOB'}}))
case('a-2', 'an ID that no account has', lambda s: g(s)['accounts'].update({'1002': {'ok': True, 'login': None}}),
     [('owner-mismatch', 'bob/1002: no account has this ID')], without('owner-accounts'))
case('a-3', 'an account that could not be read: not checked, and no pass', lambda s: g(s)['accounts'].update({'1001': {'ok': False, 'why': 'GET /user/1001 answered 403'}}),
     [('not-checked', 'accounts: alice/1001: GET /user/1001 answered 403')], without('owner-accounts'))
case('a-4', 'an account that was not asked for', lambda s: g(s)['accounts'].pop('1002'), [('not-checked', 'accounts: bob/1002: not read')], without('owner-accounts'))
case('a-5', 'two owners that are wrong: both are said, in the order of the settings', lambda s: g(s)['accounts'].update({'1001': {'ok': True, 'login': 'x'}, '1002': {'ok': True, 'login': None}}),
     [('owner-mismatch', 'alice/1001: GitHub says x'), ('owner-mismatch', 'bob/1002: no account has this ID')], without('owner-accounts'))
case('a-6', 'one owner is wrong and one cannot be read: both are said', lambda s: g(s)['accounts'].update({'1001': {'ok': True, 'login': 'x'}, '1002': {'ok': False, 'why': 'timeout'}}),
     [('owner-mismatch', 'alice/1001: GitHub says x'), ('not-checked', 'accounts: bob/1002: timeout')], without('owner-accounts'))
case('a-7', 'two accounts that cannot be read: one notice that names both', lambda s: g(s)['accounts'].update({'1001': {'ok': False, 'why': 'a'}, '1002': {'ok': False, 'why': 'b'}}),
     [('not-checked', 'accounts: alice/1001: a; bob/1002: b')], without('owner-accounts'))
case('a-8', 'a login that differs only in what is not a letter', lambda s: g(s)['accounts'].update({'1001': {'ok': True, 'login': 'alice-'}}),
     [('owner-mismatch', 'alice/1001: GitHub says alice-')], without('owner-accounts'))
many = [('o%d' % n, 2000 + n) for n in range(31)]
case('a-9', 'more owners than the check asks about: the first 30 are read, and the others are said', lambda s: (owners(*many)(s), g(s)['accounts'].update({str(i): {'ok': True, 'login': l} for l, i in many})),
     [('not-checked', 'accounts: 1 more owners')], without('owner-accounts'))
case('a-10', 'exactly 30 owners, all read', lambda s: (owners(*many[:30])(s), g(s)['accounts'].update({str(i): {'ok': True, 'login': l} for l, i in many})))
case('a-11', 'an account that is not read when the repository is not either: the accounts do not depend on the repository', lambda s: g(s).update({'repo': {'ok': False, 'why': 'x'}}),
     [('not-checked', 'repository: x')], without('check-required', 'check-strict', 'bypass', 'audit-workflow', 'audit'))
case('a-12', 'a login that GitHub writes with other capitals, and an ID that is not a number of 4 digits', lambda s: (owners(('Alice', 7))(s), s['settings'].update({'approvals': 1}), g(s)['accounts'].update({'7': {'ok': True, 'login': 'aLICE'}})))

# ---- the single-owner mode is said once: by the pull request that starts it, or changes the owners while it is on ---------------------------------------------------
ALICE = {'login': 'alice', 'id': 1001}
BOB = {'login': 'bob', 'id': 1002}
base_read = lambda approvals, *owners_: {'state': 'read', 'approvals': approvals, 'owners': list(owners_)}
case('so-1', 'a pull request puts the mode on: the base has no settings file', lambda s: (single(('alice', 1001))(s), pull_request({'state': 'absent'})(s)), [('single-owner', '')])
case('so-2', 'a pull request puts the mode on: the base wants two approvals', lambda s: (single(('alice', 1001))(s), pull_request(base_read(2, ALICE, BOB))(s)), [('single-owner', '')])
case('so-3', 'a pull request puts the mode on: the base says 3 approvals and names the same owner', lambda s: (single(('alice', 1001))(s), pull_request(base_read(3, ALICE))(s)), [('single-owner', '')])
case('so-4', 'the base is in the mode already, with the same owner: nothing is said', lambda s: (single(('alice', 1001))(s), pull_request(base_read(1, ALICE))(s)))
case('so-5', 'the base is in the mode already, with the same owners in another order: nothing is said', lambda s: (single(('alice', 1001), ('bob', 1002))(s), pull_request(base_read(1, BOB, ALICE))(s)))
case('so-6', 'a pull request changes the owner of the mode: another owner at the base', lambda s: (single(('alice', 1001))(s), pull_request(base_read(1, BOB))(s)), [('single-owner', '')])
case('so-7', 'a pull request adds an owner to the mode', lambda s: (single(('alice', 1001), ('bob', 1002))(s), pull_request(base_read(1, ALICE))(s)), [('single-owner', '')])
case('so-8', 'a pull request changes the login of an owner who is the same account', lambda s: (single(('alice', 1001))(s), pull_request(base_read(1, {'login': 'alice2', 'id': 1001}))(s)), [('single-owner', '')])
case('so-9', 'the settings of the base could not be read, or were not asked for: nothing is said', lambda s: (single(('alice', 1001))(s), pull_request({'state': 'not-read'})(s)))
case('so-10', 'a pull request that ends the mode says nothing', lambda s: pull_request(base_read(1, ALICE))(s))
case('so-11', 'a pull request that leaves the mode off says nothing, whatever the base says', lambda s: pull_request({'state': 'absent'})(s))
case('so-12', 'a manual run of the workflow never says it', lambda s: (single(('alice', 1001))(s), s.update({'event': 'workflow_dispatch', 'baseSettings': {'state': 'absent'}})))
case('so-13', 'a run with no event, as a person starts it, never says it', lambda s: (single(('alice', 1001))(s), s.update({'event': None, 'baseSettings': {'state': 'absent'}})))
case('so-14', 'a schedule never says it', lambda s: (single(('alice', 1001))(s), s.update({'event': 'schedule', 'baseSettings': base_read(2, ALICE, BOB)})))
case('so-15', 'a run for a pull request with --local says nothing: the base is not asked for', lambda s: (single(('alice', 1001))(s), local(s), s.update({'event': 'pull_request'})),
     [('not-checked', 'github: the command line says --local')],
     without('owner-accounts', 'check-required', 'check-strict', 'bypass', 'manifest', 'managed-files', 'secret', 'audit-workflow', 'audit'))
case('so-16', 'on a pull request the secret is not looked at, and the notice about the mode is made all the same', lambda s: (single(('alice', 1001))(s), s.update({'event': 'pull_request', 'baseSettings': {'state': 'absent'}})),
     [('single-owner', '')], without('secret'), [('secret', 'a run for a pull request is not given the secrets')])

# ---- CODEOWNERS --------------------------------------------------------------------------------------------------------------------------------------
case('c-0', 'no CODEOWNERS file', lambda s: s['codeowners'].update({'state': 'absent', 'path': ''}), [('codeowners-missing', '')], without('codeowners'))
case('c-1', 'a CODEOWNERS file that is not a small file of text', lambda s: s['codeowners'].update({'state': 'unreadable', 'path': 'CODEOWNERS'}),
     [('not-checked', 'codeowners: CODEOWNERS is not a small file of text')], without('codeowners'))
case('c-2', 'one owner for every file', lambda s: s['codeowners'].update({'text': '* @alice\n'}))
case('c-3', 'only the workflows are owned: the settings and the pin are not', lambda s: s['codeowners'].update({'text': '/.github/workflows/ @alice\n'}),
     [('codeowners-uncovered', '.github/record-keeper/settings.yml, .github/record-keeper.yml')], without('codeowners'))
case('c-4', 'the last pattern that matches wins, and it may give no owner', lambda s: s['codeowners'].update({'text': '/.github/ @alice\n/.github/record-keeper.yml\n'}),
     [('codeowners-uncovered', '.github/record-keeper.yml')], without('codeowners'))
case('c-5', 'a later pattern that gives the owner back', lambda s: s['codeowners'].update({'text': '/.github/ @alice\n/.github/record-keeper.yml\n/.github/record-keeper.yml @bob\n'}))
case('c-6', 'a pattern that cannot be read: the whole file is not checked', lambda s: s['codeowners'].update({'text': '/.github/ @alice\n/docs/[ab].md @bob\n'}),
     [('not-checked', 'codeowners: .github/CODEOWNERS line 2: a pattern with \\, [, ] or ?')], without('codeowners'))
case('c-7', 'an owner that is not a name: the line is not read', lambda s: s['codeowners'].update({'text': '/.github/ alice\n'}),
     [('not-checked', 'codeowners: .github/CODEOWNERS line 1: an owner that is not @name, @org/team or an e-mail address')], without('codeowners'))
case('c-8', 'teams and e-mail addresses are owners', lambda s: s['codeowners'].update({'text': '/.github/ @example/maintainers dev@example.com # the kit\n'}))
case('c-9', 'nothing is owned', lambda s: s['codeowners'].update({'text': '# empty\n\n'}),
     [('codeowners-uncovered', '.github/record-keeper/settings.yml, .github/record-keeper.yml, .github/workflows/records-integrity.yml, .github/workflows/records-audit.yml, .github/workflows/records-setup-check.yml, .github/workflows/records-updater.yml, .github/workflows/records-review-signal.yml, .github/workflows/records-rerun.yml, .github/workflows/records-revert.yml')],
     without('codeowners'))
case('c-10', 'CODEOWNERS at the root is read', lambda s: s['codeowners'].update({'path': 'CODEOWNERS', 'text': '/.github/ @alice\n'}))
case('c-11', 'the first unreadable line is the one that is said', lambda s: s['codeowners'].update({'text': '\n!x @a\n/y[ @a\n'}),
     [('not-checked', 'codeowners: .github/CODEOWNERS line 2: a pattern that starts with !')], without('codeowners'))

# ---- the rules of the default branch -----------------------------------------------------------------------------------------------------------------
case('r-0', 'no rule requires the check', set_rules(), [('check-not-required', 'main')], without('check-required', 'check-strict', 'bypass'))
case('r-1', 'rules that require other checks', set_rules((11, ['Test gate'], True)), [('check-not-required', 'main')], without('check-required', 'check-strict', 'bypass'))
case('r-2', 'the name of the check is compared as it is', set_rules((11, ['records integrity', 'Records integrity '], True)), [('check-not-required', 'main')], without('check-required', 'check-strict', 'bypass'))
case('r-3', 'branch protection could not be read, and no ruleset requires the check: a notice, and no error', lambda s: (set_rules()(s), g(s).update({'classic': {'ok': False, 'why': 'GET answered 403'}})),
     [('not-checked', 'branch protection: GET answered 403')], without('check-required', 'check-strict', 'bypass'))
case('r-4', 'branch protection requires the check and no ruleset does: required, but whether it is up to date is not said', lambda s: (set_rules()(s), g(s).update({'classic': {'ok': True, 'requires': True}})),
     [('not-checked', 'strict: the check is required by branch protection, and not by a ruleset')], without('check-strict', 'bypass'))
case('r-5', 'the rule requires the check but does not require branches to be up to date', set_rules((11, [CHECK], False)), [('check-not-strict', 'main')], without('check-strict'))
case('r-6', 'two rules require the check and one of them is strict', set_rules((11, [CHECK], False), (12, [CHECK, 'Test gate'], True)),
     [('not-checked', 'bypass: ruleset 12: not read')], without('bypass'))
case('r-7', 'the release says that up to date is not wanted: no finding, and no pass', lambda s: (set_rules((11, [CHECK], False))(s), s['release'].update({'upToDate': False})), [], without('check-strict'))
case('r-8', 'the release says nothing about up to date: it is wanted', lambda s: (set_rules((11, [CHECK], False))(s), s['release'].update({'upToDate': None})), [('check-not-strict', 'main')], without('check-strict'))
case('r-9', 'the release cannot be read: up to date is wanted', lambda s: (set_rules((11, [CHECK], False))(s), s['release'].clear(), s['release'].update({'state': 'unlisted'})),
     [('check-not-strict', 'main'), ('manifest-unreadable', 'v1.0.0 is not in the list of releases of example/kit')], without('check-strict', 'manifest', 'managed-files', 'secret'))
case('r-10', 'a rule of the check that does not require it and one that does', set_rules((12, ['Test gate'], True), (11, [CHECK], True)))
case('r-11', 'the rules cannot be read', lambda s: g(s).update({'rules': {'ok': False, 'why': 'GET /repos/x/rules/branches/main answered 403'}}),
     [('not-checked', 'rules: GET /repos/x/rules/branches/main answered 403')], without('check-required', 'check-strict', 'bypass'))
case('r-12', 'the repository cannot be read: nothing of the default branch and nothing of the audit is judged', lambda s: g(s).update({'repo': {'ok': False, 'why': 'GET /repos/x answered 404'}}),
     [('not-checked', 'repository: GET /repos/x answered 404')], without('check-required', 'check-strict', 'bypass', 'audit-workflow', 'audit'))
case('r-13', 'a bypass actor in the mode always', lambda s: g(s)['bypass'].update({'11': {'ok': True, 'name': 'protect main', 'actors': [{'type': 'RepositoryRole', 'id': 5, 'mode': 'always'}]}}),
     [('bypass-always', 'protect main: RepositoryRole 5, mode always')], without('bypass'))
case('r-14', 'a mode that is not the mode of a pull request is said, whatever its name', lambda s: g(s)['bypass'].update({'11': {'ok': True, 'name': 'r', 'actors': [
    {'type': 'Team', 'id': 9, 'mode': 'exempt'}, {'type': 'RepositoryRole', 'id': 5, 'mode': 'pull_request'}, {'type': 'DeployKey', 'id': None, 'mode': 'always'}]}}),
     [('bypass-always', 'r: Team 9, mode exempt'), ('bypass-always', 'r: DeployKey without an ID, mode always')], without('bypass'))
case('r-15', 'the token was not shown the bypass list: no finding, and it is not looked at', lambda s: g(s)['bypass'].update({'11': {'ok': True, 'name': 'protect main', 'actors': None}}),
     [], without('bypass'), [('bypass', 'ruleset 11: the token cannot see the bypass list')])
case('r-16', 'the ruleset could not be read', lambda s: g(s)['bypass'].update({'11': {'ok': False, 'why': 'GET /repos/x/rulesets/11 answered 403'}}),
     [('not-checked', 'bypass: ruleset 11: GET /repos/x/rulesets/11 answered 403')], without('bypass'))
case('r-17', 'no bypass actor at all', lambda s: g(s)['bypass'].update({'11': {'ok': True, 'name': 'protect main', 'actors': []}}))
case('r-18', 'two rulesets that carry the rule: both are read, in the order of their numbers', lambda s: (set_rules((20, [CHECK], True), (3, [CHECK], False))(s), g(s)['bypass'].update({
    '3': {'ok': True, 'name': 'three', 'actors': [{'type': 'OrganizationAdmin', 'id': 1, 'mode': 'always'}]}, '20': {'ok': True, 'name': 'twenty', 'actors': None}})),
     [('bypass-always', 'three: OrganizationAdmin 1, mode always')], without('bypass'), [('bypass', 'ruleset 20: the token cannot see the bypass list')])
case('r-19', 'two rules of one ruleset: read once', lambda s: set_rules((11, [CHECK], False), (11, [CHECK], True))(s))
case('r-20', 'the ruleset that does not carry the rule is not read', lambda s: (set_rules((11, [CHECK], True), (30, ['Test gate'], True))(s)))
case('r-21', 'a ruleset that was not read, and a bypass that is always: both are said', lambda s: (set_rules((11, [CHECK], True), (12, [CHECK], True))(s), g(s)['bypass'].update({
    '11': {'ok': True, 'name': 'a', 'actors': [{'type': 'Integration', 'id': 3, 'mode': 'always'}]}, '12': {'ok': False, 'why': 'x'}})),
     [('bypass-always', 'a: Integration 3, mode always'), ('not-checked', 'bypass: ruleset 12: x')], without('bypass'))
case('r-22', 'a rule not strict but required: the manifest asks for up to date', lambda s: (set_rules((11, [CHECK], False))(s), s['release'].update({'upToDate': True})), [('check-not-strict', 'main')], without('check-strict'))
case('r-24', 'two rulesets that carry the rule and cannot be seen: one notice that names both, in the order of their numbers', lambda s: (set_rules((12, [CHECK], True), (11, [CHECK], True))(s), g(s)['bypass'].update({
    '11': {'ok': False, 'why': 'x'}, '12': {'ok': True, 'name': 'twelve', 'actors': None}})),
     [('not-checked', 'bypass: ruleset 11: x')], without('bypass'), [('bypass', 'ruleset 12: the token cannot see the bypass list')])
case('r-29', 'two rulesets that carry the rule and are not shown to the token: one entry that names both, in the order of their numbers', lambda s: (set_rules((12, [CHECK], True), (11, [CHECK], True))(s), g(s)['bypass'].update({
    '11': {'ok': True, 'name': 'eleven', 'actors': None}, '12': {'ok': True, 'name': 'twelve', 'actors': None}})),
     [], without('bypass'), [('bypass', 'ruleset 11: the token cannot see the bypass list; ruleset 12: the token cannot see the bypass list')])
case('r-30', 'two rulesets that carry the rule and cannot be read, or were not asked for: one notice that names both, in the order of their numbers', lambda s: (set_rules((12, [CHECK], True), (11, [CHECK], True))(s), g(s)['bypass'].clear(), g(s)['bypass'].update({
    '11': {'ok': False, 'why': 'x'}})),
     [('not-checked', 'bypass: ruleset 11: x; ruleset 12: not read')], without('bypass'))
case('r-25', 'branch protection could not be read, but a ruleset requires the check: nothing is said of it', lambda s: g(s).update({'classic': {'ok': False, 'why': 'GET answered 403'}}))
case('r-26', 'branch protection could not be read, and the rules require other checks only: a notice, and no error', lambda s: (set_rules((11, ['Test gate'], True))(s), g(s).update({'classic': {'ok': False, 'why': 'timeout'}})),
     [('not-checked', 'branch protection: timeout')], without('check-required', 'check-strict', 'bypass'))
case('r-27', 'branch protection could be read and does not require the check, and no ruleset does: the error', lambda s: (set_rules()(s), g(s).update({'classic': {'ok': True, 'requires': False}})),
     [('check-not-required', 'main')], without('check-required', 'check-strict', 'bypass'))
case('r-28', 'branch protection could be read and requires the check, and the rules require other checks only: required, and not known whether up to date', lambda s: (set_rules((11, ['Test gate'], True))(s), g(s).update({'classic': {'ok': True, 'requires': True}})),
     [('not-checked', 'strict: the check is required by branch protection, and not by a ruleset')], without('check-strict', 'bypass'))
case('r-23', 'a default branch with a slash in its name', lambda s: (g(s).update({'repo': {'ok': True, 'branch': 'release/next'}}), set_rules()(s)),
     [('check-not-required', 'release/next')], without('check-required', 'check-strict', 'bypass'))

# ---- the pull request that installs the kit: the ruleset is set after its merge, so the finding is a notice there -------------------------------------------------
def installing(base=None, pin=None, event='pull_request', rules=None):
    """A run in which no rule requires the check: `base` is what was read of the pin of the base (left out of the input when None, as when it was not asked for)."""
    def edit(state):
        state['event'] = event
        state['release']['secrets'] = []   # the secret is not what these cases are about
        if base is not None:
            state['basePin'] = {'state': base}
        if pin is not None:
            state['pin'].clear()
            state['pin'].update(pin)
        set_rules(*(rules or ()))(state)
    return edit


NO_RULE = without('check-required', 'check-strict', 'bypass', 'secret')
case('r-31', 'the pull request that installs the kit: the head has a pin, the base has none, and the check is not required yet: a notice, because the ruleset is set after the merge', installing('absent'),
     [('check-not-required', 'main', 'notice')], NO_RULE)
case('r-32', 'the base has a pin: the kit is installed there, and the check is not required: the error', installing('present'), [('check-not-required', 'main')], NO_RULE)
case('r-33', 'the pin of the base could not be read: the error', installing('not-read'), [('check-not-required', 'main')], NO_RULE)
case('r-34', 'the pin of the base was not asked for (the key is left out): the error', installing(), [('check-not-required', 'main')], NO_RULE)
case('r-35', 'a run on a schedule never takes it for a first adoption, whatever the base says: the error', installing('absent', event='schedule'), [('check-not-required', 'main')], NO_RULE)
for number, event in enumerate(['workflow_dispatch', 'push', None]):
    case('r-36%s' % 'abc'[number], 'a run with the event %s never takes it for a first adoption: the error' % ('(none: by hand)' if event is None else event), installing('absent', event=event), [('check-not-required', 'main')], NO_RULE)
case('r-37', 'the head has no pin either: this pull request does not install the kit, so the error, and the missing pin', installing('absent', pin={'state': 'absent'}),
     [('check-not-required', 'main'), ('pin-missing', '')], without('check-required', 'check-strict', 'bypass', 'pin', 'manifest', 'managed-files', 'secret'))
case('r-38', 'the pin of the head is one that the updater does not read: it is a pin all the same, and the other findings are shown with the notice', installing('absent', pin={'state': 'refused', 'code': 'pin-line'}),
     [('pin-unusable', 'pin-line'), ('check-not-required', 'main', 'notice')], without('check-required', 'check-strict', 'bypass', 'pin', 'manifest', 'managed-files', 'secret'))
case('r-39', 'a ruleset that requires the check: no finding at all, whatever the pin of the base says', installing('absent', rules=[(11, [CHECK], True)]), [], without('secret'))
case('r-40', 'branch protection that could be read and does not require the check: the same notice', lambda s: (installing('absent')(s), g(s).update({'classic': {'ok': True, 'requires': False}})),
     [('check-not-required', 'main', 'notice')], NO_RULE)
case('r-41', 'branch protection that could not be read: only the notice that it was not read, whatever the base says', lambda s: (installing('absent')(s), g(s).update({'classic': {'ok': False, 'why': 'timeout'}})),
     [('not-checked', 'branch protection: timeout')], NO_RULE)
case('r-42', 'the notice does not hide the others: a warning is shown before it', lambda s: (installing('absent')(s), s['codeowners'].update({'state': 'absent', 'path': ''})),
     [('codeowners-missing', ''), ('check-not-required', 'main', 'notice')], [topic for topic in NO_RULE if topic != 'codeowners'])

# ---- --local, and the repository of the kit -----------------------------------------------------------------------------------------------------------
case('l-0', 'with --local nothing that GitHub holds is judged, and it is said once', local, [('not-checked', 'github: the command line says --local')],
     without('owner-accounts', 'check-required', 'check-strict', 'bypass', 'manifest', 'managed-files', 'secret', 'audit-workflow', 'audit'))
case('l-1', 'with --local the files are still read: the settings, CODEOWNERS and the pin', lambda s: (local(s), s['settings'].update({'approvals': 1}), s['codeowners'].update({'state': 'absent', 'path': ''}), s['pin'].clear(), s['pin'].update({'state': 'absent'})),
     [('codeowners-missing', ''), ('pin-missing', ''), ('not-checked', 'github: the command line says --local')],
     ['settings', 'owners'])
case('l-2', 'the repository of the kit has no pin of its own and nothing installed: no pin is asked for, and it is not looked at', lambda s: (s.update({'own': True}), s['pin'].clear(), s['pin'].update({'state': 'absent'})),
     [], without('pin', 'manifest', 'managed-files', 'secret'), [('own', 'this is the repository of the kit: install.json is at its root')])
case('l-3', 'the repository of the kit, with --local', lambda s: (local(s), s.update({'own': True})),
     [('not-checked', 'github: the command line says --local')],
     without('owner-accounts', 'check-required', 'check-strict', 'bypass', 'pin', 'manifest', 'managed-files', 'secret', 'audit-workflow', 'audit'), [('own', 'this is the repository of the kit: install.json is at its root')])

# ---- the pin, the pinned release, the files that were installed, the secret ----------------------------------------------------------------------------
case('p-0', 'no pin', lambda s: (s['pin'].clear(), s['pin'].update({'state': 'absent'})), [('pin-missing', '')], without('pin', 'manifest', 'managed-files', 'secret'))
case('p-1', 'a pin that cannot be read: the reason of the updater', lambda s: (s['pin'].clear(), s['pin'].update({'state': 'refused', 'code': 'pin-line'})), [('pin-unusable', 'pin-line')], without('pin', 'manifest', 'managed-files', 'secret'))
case('p-2', 'the manifest of the pinned release could not be read now', lambda s: s['release'].update({'state': 'not-checked', 'why': 'GET /repos/example/kit/releases answered 502'}),
     [('not-checked', 'release: GET /repos/example/kit/releases answered 502')], without('manifest', 'managed-files', 'secret'))
case('p-3', 'the pinned release is not in the list', lambda s: s['release'].update({'state': 'unlisted'}),
     [('manifest-unreadable', 'v1.0.0 is not in the list of releases of example/kit')], without('manifest', 'managed-files', 'secret'))
case('p-4', 'the pinned release has no manifest', lambda s: s['release'].update({'state': 'no-asset'}), [('manifest-unreadable', 'v1.0.0 has no release-manifest.json')], without('manifest', 'managed-files', 'secret'))
case('p-5', 'the manifest of the pinned release is refused: the reason of the updater', lambda s: s['release'].update({'state': 'refused', 'code': 'manifest-commit-moved'}),
     [('manifest-unreadable', 'v1.0.0: manifest-commit-moved')], without('manifest', 'managed-files', 'secret'))
case('p-6', 'one file that is not the release\'s', lambda s: s['tree'].update({RK: {'kind': 'file', 'sha256': H2, 'size': 100}}), [('managed-differs', RK + ' (differs)')], without('managed-files'))
case('p-7', 'a file with the digest of the release and another size', lambda s: s['tree'].update({RK: {'kind': 'file', 'sha256': H1, 'size': 101}}), [('managed-differs', RK + ' (differs)')], without('managed-files'))
case('p-8', 'a file that differs, a file that is missing and a folder in its place: in the order of the bytes of the paths', lambda s: s['tree'].update({AUDIT: {'kind': 'absent'}, INTEGRITY: {'kind': 'other'}, RK: {'kind': 'file', 'sha256': None, 'size': 100}}),
     [('managed-differs', '%s (differs), %s (missing), %s (not a file)' % (RK, AUDIT, INTEGRITY))], without('managed-files'))
case('p-9', 'a path that is not in the tree is missing', lambda s: s['tree'].pop(INTEGRITY), [('managed-differs', INTEGRITY + ' (missing)')], without('managed-files'))
many_files = [{'path': '.github/record-keeper/p%02d.mjs' % n, 'sha256': H1, 'size': 1} for n in range(11)]
case('p-10', 'more files than are listed: the first eight, and how many more', lambda s: (s['release'].update({'files': many_files, 'blocks': []}), s['tree'].clear()),
     [('managed-differs', ', '.join('.github/record-keeper/p%02d.mjs (missing)' % n for n in range(8)) + ', and 3 more')], without('managed-files'))
case('p-11', 'exactly eight files that differ', lambda s: (s['release'].update({'files': many_files[:8], 'blocks': []}), s['tree'].clear()),
     [('managed-differs', ', '.join('.github/record-keeper/p%02d.mjs (missing)' % n for n in range(8)))], without('managed-files'))
# ---- the files of the agents: the skill is a managed file, the block of AGENTS.md is compared by its digest ------------------------------------------------------
case('b-1', 'the skill is a managed file: a skill that differs is found like any other', lambda s: s['tree'].update({SKILL: {'kind': 'file', 'sha256': H5, 'size': 400}}), [('managed-differs', SKILL + ' (differs)')], without('managed-files'))
case('b-2', 'the skill is missing', lambda s: s['tree'].pop(SKILL), [('managed-differs', SKILL + ' (missing)')], without('managed-files'))
case('b-3', 'AGENTS.md has no block: the block is missing, and the updater puts it back', lambda s: s['tree'].update({AGENTS: {'kind': 'block', 'state': 'none'}}), [('managed-differs', AGENTS + ' (block missing)')], without('managed-files'))
case('b-4', 'AGENTS.md is not there', lambda s: s['tree'].pop(AGENTS), [('managed-differs', AGENTS + ' (missing)')], without('managed-files'))
case('b-5', 'AGENTS.md is a folder or a link', lambda s: s['tree'].update({AGENTS: {'kind': 'other'}}), [('managed-differs', AGENTS + ' (not a file)')], without('managed-files'))
case('b-6', 'the block is not the release\'s: another digest', lambda s: s['tree'].update({AGENTS: {'kind': 'block', 'state': 'one', 'sha256': H1, 'size': 500}}), [('managed-differs', AGENTS + ' (block differs)')], without('managed-files'))
case('b-7', 'the block is not the release\'s: another size', lambda s: s['tree'].update({AGENTS: {'kind': 'block', 'state': 'one', 'sha256': H5, 'size': 501}}), [('managed-differs', AGENTS + ' (block differs)')], without('managed-files'))
for n, why in enumerate(['partial-line', 'begin-without-end', 'end-without-begin', 'reversed', 'doubled'], 8):
    case('b-%d' % n, 'the markers of AGENTS.md are refused (%s): the block cannot be used, and the updater leaves the file alone' % why, lambda s, why=why: s['tree'].update({AGENTS: {'kind': 'block', 'state': 'refused', 'why': why}}),
         [('block-unusable', why)], without('managed-files'))
case('b-13', 'AGENTS.md is larger than the check reads', lambda s: s['tree'].update({AGENTS: {'kind': 'large'}}), [('block-unusable', 'too-large')], without('managed-files'))
case('b-14', 'a file that differs and markers that are refused: two findings, the files first', lambda s: s['tree'].update({RK: {'kind': 'file', 'sha256': H2, 'size': 100}, AGENTS: {'kind': 'block', 'state': 'refused', 'why': 'doubled'}}),
     [('managed-differs', RK + ' (differs)'), ('block-unusable', 'doubled')], without('managed-files'))
case('b-15', 'every file differs, the skill and the block too: in the order of the bytes of the paths, and the block is one of the first eight',
     lambda s: s['tree'].update({RK: {'kind': 'absent'}, AUDIT: {'kind': 'absent'}, INTEGRITY: {'kind': 'absent'}, SKILL: {'kind': 'absent'}, AGENTS: {'kind': 'block', 'state': 'none'}}),
     [('managed-differs', ', '.join([SKILL + ' (missing)', RK + ' (missing)', AUDIT + ' (missing)', INTEGRITY + ' (missing)', AGENTS + ' (block missing)']))], without('managed-files'))
case('b-16', 'a release that has no block: AGENTS.md is not looked at', lambda s: (s['release'].update({'blocks': []}), s['tree'].update({AGENTS: {'kind': 'block', 'state': 'refused', 'why': 'doubled'}})), [])
case('b-17', 'with --local the files that the release installs are not compared, the block neither', lambda s: (local(s), s['tree'].update({AGENTS: {'kind': 'absent'}}), s['codeowners'].update({'state': 'absent', 'path': ''})),
     [('codeowners-missing', ''), ('not-checked', 'github: the command line says --local')], ['settings', 'owners', 'pin'])
case('b-18', 'the pinned release cannot be read: nothing is compared', lambda s: (s['release'].clear(), s['release'].update({'state': 'unlisted'}), s['tree'].update({AGENTS: {'kind': 'absent'}})),
     [('manifest-unreadable', 'v1.0.0 is not in the list of releases of example/kit')], without('manifest', 'managed-files', 'secret'))
case('b-19', 'the repository of the kit has no block to look at', lambda s: (s.update({'own': True}), s['pin'].clear(), s['pin'].update({'state': 'absent'}), s['tree'].clear()), [],
     without('pin', 'manifest', 'managed-files', 'secret'), [('own', 'this is the repository of the kit: install.json is at its root')])

case('p-12', 'the release does not name the secret: it is not asked for', lambda s: (s['release'].update({'secrets': []}), s.update({'secretSet': False})), [], without('secret'))
case('p-13', 'the secret is not set', lambda s: s.update({'secretSet': False}), [('secret-not-set', '')], without('secret'))
SECRET_PR = ('secret', 'a run for a pull request is not given the secrets')
case('p-14', 'a run for a pull request is not given the secrets: not looked at, whatever the workflow says it has', lambda s: s.update({'event': 'pull_request', 'secretSet': False}), [], without('secret'), [SECRET_PR])
case('p-14a', 'a run for a pull request, and the workflow says the secret is set: the same, not looked at', lambda s: s.update({'event': 'pull_request', 'secretSet': True}), [], without('secret'), [SECRET_PR])
case('p-14b', 'a run for a pull request, and the workflow did not say: the same, not looked at', lambda s: s.update({'event': 'pull_request', 'secretSet': None}), [], without('secret'), [SECRET_PR])
case('p-14c', 'a run for a pull request, and the release does not name the secret: there is nothing that it did not look at', lambda s: s.update({'event': 'pull_request', 'secretSet': False, 'release': dict(s['release'], secrets=[])}), [], without('secret'))
case('p-14d', 'a run for a pull request, and the release cannot be read: the release is said, and the secret is not in it', lambda s: s.update({'event': 'pull_request', 'secretSet': False, 'release': {'state': 'not-checked', 'why': 'GET /repos/example/kit/releases answered 502'}}),
     [('not-checked', 'release: GET /repos/example/kit/releases answered 502')], without('manifest', 'managed-files', 'secret'))
case('p-14e', 'a run for a pull request, and a file differs: the file is a finding, and the secret is not looked at all the same', lambda s: (s.update({'event': 'pull_request'}), s['tree'].pop(INTEGRITY)),
     [('managed-differs', INTEGRITY + ' (missing)')], without('managed-files', 'secret'), [SECRET_PR])
case('p-15', 'the workflow did not say whether the secret is set', lambda s: s.update({'secretSet': None}), [('not-checked', 'secret: the workflow did not say whether it is set')], without('secret'))
case('p-15a', 'a manual run, and the workflow did not say: the same', lambda s: s.update({'event': 'workflow_dispatch', 'secretSet': None}), [('not-checked', 'secret: the workflow did not say whether it is set')], without('secret'))
case('p-15b', 'no event is known, and the workflow did not say: the same', lambda s: s.update({'event': None, 'secretSet': None}), [('not-checked', 'secret: the workflow did not say whether it is set')], without('secret'))
case('p-16', 'a run by hand with the secret set', lambda s: s.update({'event': 'workflow_dispatch'}))
case('p-16a', 'a manual run, and the secret is not set', lambda s: s.update({'event': 'workflow_dispatch', 'secretSet': False}), [('secret-not-set', '')], without('secret'))
case('p-17', 'no event is known: the secret is judged all the same', lambda s: s.update({'event': None, 'secretSet': False}), [('secret-not-set', '')], without('secret'))
case('p-17a', 'no event is known, and the secret is set', lambda s: s.update({'event': None, 'secretSet': True}))
case('p-18', 'with --local and a pin that is read: the release is not read, and nothing is said of it', lambda s: (local(s), s['codeowners'].update({'state': 'absent', 'path': ''})),
     [('codeowners-missing', ''), ('not-checked', 'github: the command line says --local')], ['settings', 'owners', 'pin'])

# ---- the audit -----------------------------------------------------------------------------------------------------------------------------------------
case('u-0', 'the audit workflow is not in the checkout', lambda s: s.update({'auditWorkflow': 'absent'}), [('audit-workflow-missing', '')], without('audit-workflow'))
case('u-1', 'the audit workflow is a folder', lambda s: s.update({'auditWorkflow': 'other'}), [('audit-workflow-missing', 'not a file')], without('audit-workflow'))
case('u-2', 'the audit ran a week ago', set_last(state='record', at=ago(7 * 24 * HOUR)), [('audit-dead', 'the last run was at %s, more than two days ago' % ago(7 * 24 * HOUR))], without('audit'))
case('u-3', 'a time that is in the future by more than five minutes', set_last(state='record', at=ago(-5 * 60 * 1000 - 1000)), [('audit-record-future', ago(-5 * 60 * 1000 - 1000))], without('audit'))
case('u-4', 'a time that is five minutes in the future: the clocks of two runners', set_last(state='record', at=ago(-5 * 60 * 1000)))
case('u-5', 'a time that is a minute in the future', set_last(state='record', at=ago(-60 * 1000)))
case('u-6', 'the record has no time that is a time', set_last(state='record', at=None), [('audit-record-unreadable', 'at is not a UTC time')], without('audit'))
case('u-7', 'the record has a time in another form', set_last(state='record', at='2026-11-18T09:00:00+00:00'), [('audit-record-unreadable', 'at is not a UTC time')], without('audit'))
case('u-8', 'the record has a day that does not exist', set_last(state='record', at='2026-02-30T09:00:00Z'), [('audit-record-unreadable', 'at is not a UTC time')], without('audit'))
case('u-9', 'the record has a year before 1970', set_last(state='record', at='1969-12-31T23:59:59Z'), [('audit-record-unreadable', 'at is not a UTC time')], without('audit'))
case('u-10', 'the record is not a record', set_last(state='unreadable', why='not JSON in UTF-8'), [('audit-record-unreadable', 'not JSON in UTF-8')], without('audit'))
case('u-11', 'the record could not be read now', lambda s: g(s).update({'lastRun': {'ok': False, 'why': 'GET /repos/x/contents/last-run.json answered 502'}}),
     [('not-checked', 'audit: GET /repos/x/contents/last-run.json answered 502')], without('audit'))
case('u-12', 'no record, and the audit workflow has been on the default branch for three days', aged(ok=True, at=ago(72 * HOUR)),
     [('audit-dead', 'there is no record of a run, and the audit workflow has been in the repository since %s' % ago(72 * HOUR))], without('audit'))
case('u-13', 'no record, and the audit workflow is a day old: its first run is not due', aged(ok=True, at=ago(24 * HOUR)),
     [('audit-not-yet', 'there is no record of a run yet, and the audit workflow is on the default branch since %s' % ago(24 * HOUR))], without('audit'))
case('u-14', 'no record, and the workflow is exactly 48 hours old', aged(ok=True, at=ago(48 * HOUR)),
     [('audit-not-yet', 'there is no record of a run yet, and the audit workflow is on the default branch since %s' % ago(48 * HOUR))], without('audit'))
case('u-15', 'no record, and the workflow is 48 hours and a second old', aged(ok=True, at=ago(48 * HOUR + 1000)),
     [('audit-dead', 'there is no record of a run, and the audit workflow has been in the repository since %s' % ago(48 * HOUR + 1000))], without('audit'))
case('u-16', 'no record, and no commit of the default branch touches the workflow yet', aged(ok=True, at=None),
     [('audit-not-yet', 'there is no record of a run, and the audit workflow is not on the default branch yet')], without('audit'))
case('u-17', 'no record, and the age could not be read', aged(ok=False, why='GET /repos/x/commits answered 403'), [('not-checked', 'age: GET /repos/x/commits answered 403')], without('audit'))
case('u-18', 'no record, and the age was not asked for', silent, [('not-checked', 'age: not read')], without('audit'))
case('u-19', 'no record, and a date that is not a time', aged(ok=True, at='yesterday'), [('not-checked', 'age: the date of the first commit is not a UTC time')], without('audit'))
case('u-20', 'no record and no audit workflow: the missing workflow is said, and nothing is dead', lambda s: (silent(s), s.update({'auditWorkflow': 'absent'})), [('audit-workflow-missing', '')], without('audit-workflow', 'audit'))
case('u-21', 'a record that is old, and no audit workflow: both are said', lambda s: (set_last(state='record', at=ago(5 * 24 * HOUR))(s), s.update({'auditWorkflow': 'absent'})),
     [('audit-dead', 'the last run was at %s, more than two days ago' % ago(5 * 24 * HOUR)), ('audit-workflow-missing', '')], without('audit-workflow', 'audit'))
case('u-22', 'no record and a date in the future: the workflow is not old', aged(ok=True, at=ago(-10 * HOUR)),
     [('audit-not-yet', 'there is no record of a run yet, and the audit workflow is on the default branch since %s' % ago(-10 * HOUR))], without('audit'))
case('u-23', 'a record that is fine does not ask for the age', lambda s: (set_last(state='record', at=ago(HOUR))(s), g(s).update({'age': {'ok': True, 'at': ago(900 * HOUR)}})))

# ---- the default Actions policy of GitHub for pull_request_target -----------------------------------------------------------------------------------
def without_p(*topics):
    return [topic for topic in ALLP if topic not in topics]


def policy(id, enforcement='active'):
    """A policy as the runner reads it: the list gives the number and the enforcement, and the check reads no more."""
    return {'id': id, 'enforcement': enforcement}


def publicly(state):
    """A public repository whose integrity workflow starts on pull_request_target, and one active policy (what was read on GitHub: a policy of two workflows)."""
    g(state)['repo']['public'] = True
    state['triggers'] = {AUDIT: 'none', INTEGRITY: 'target', SETUP: 'none', UPDATER: 'none', REVIEW: 'none', RERUN: 'none', REVERT: 'none'}
    g(state)['policies'] = {'ok': True, 'list': [policy(21201)]}


def pcase(id, note, edit=None, findings=(), passed=None, looked=()):
    def make(state):
        publicly(state)
        if edit is not None:
            edit(state)
    case(id, note, make, findings, ALLP if passed is None else passed, looked)


def policies(*items):
    def edit(state):
        g(state)['policies'] = {'ok': True, 'list': list(items)}
    return edit


def triggered(**states):
    def edit(state):
        state['triggers'] = {AUDIT: 'none', INTEGRITY: 'target', SETUP: 'none', UPDATER: 'none', REVIEW: 'none', RERUN: 'none', REVERT: 'none'}
        for key, value in states.items():
            state['triggers'][{'audit': AUDIT, 'integrity': INTEGRITY, 'setup': SETUP, 'updater': UPDATER, 'review': REVIEW, 'rerun': RERUN, 'revert': REVERT}[key]] = value
    return edit


BLOCKED = 'pull-request-target-blocked'
POLICY = 'actions policy'
LISTS = 'GET /repos/example/repo/actions/policies?has_parents=true&per_page=100 answered 403'
case('e-0', 'a public repository, a workflow that starts on pull_request_target, and one active policy: nothing is said, and it is found fine', lambda s: publicly(s), [], ALLP)
pcase('e-1', 'no policy at all: GitHub blocks the event for the integrity workflow', policies(), [(BLOCKED, INTEGRITY)], without_p('actions-policy'))
pcase('e-2', 'a policy that is disabled does not count', policies(policy(7, 'disabled')), [(BLOCKED, INTEGRITY)], without_p('actions-policy'))
pcase('e-3', 'several policies that are disabled', policies(policy(7, 'disabled'), policy(9, 'disabled')), [(BLOCKED, INTEGRITY)], without_p('actions-policy'))
pcase('e-4', 'one active policy among disabled ones is enough, whatever it names: the policies are not read one by one', policies(policy(7, 'disabled'), policy(9), policy(11, 'disabled')), [])
pcase('e-5', 'a policy in evaluate mode: whether GitHub counts it is not known, so nothing is said', policies(policy(7, 'evaluate')), [], without_p('actions-policy'), [(POLICY, 'policy 7 is in evaluate mode')])
pcase('e-6', 'two policies in evaluate mode and one disabled: each evaluate policy is a reason, in the order of the list', policies(policy(3, 'evaluate'), policy(5, 'disabled'), policy(7, 'evaluate')), [], without_p('actions-policy'),
      [(POLICY, 'policy 3 is in evaluate mode; policy 7 is in evaluate mode')])
pcase('e-7', 'an active policy decides, whatever others are in evaluate mode', policies(policy(7, 'evaluate'), policy(9)), [])
pcase('e-8', 'the list was refused: not looked at, no finding, and no pass', lambda s: g(s).update({'policies': {'ok': False, 'refused': True, 'why': LISTS}}), [], without_p('actions-policy'), [(POLICY, LISTS)])
pcase('e-9', 'the list could not be read (not a refusal): a notice', lambda s: g(s).update({'policies': {'ok': False, 'why': 'GET /repos/example/repo/actions/policies?has_parents=true&per_page=100 answered 502'}}),
      [('not-checked', 'actions policy: GET /repos/example/repo/actions/policies?has_parents=true&per_page=100 answered 502')], without_p('actions-policy'))
pcase('e-10', 'a reading that says "not refused" with the word false is a failed read, not a refusal', lambda s: g(s).update({'policies': {'ok': False, 'refused': False, 'why': 'x'}}), [('not-checked', 'actions policy: x')], without_p('actions-policy'))
pcase('e-11', 'the policies were not asked for although a workflow starts on the event: a missing reading is not checked', lambda s: g(s).pop('policies'),
      [('not-checked', 'actions policy: not read')], without_p('actions-policy'))
pcase('e-12', 'a private repository is not under the default policy: nothing is said, whatever the policies are', lambda s: (g(s)['repo'].update({'public': False}), policies()(s)), [], ALL)
pcase('e-13', 'a repository that does not say whether it is public says nothing', lambda s: (g(s)['repo'].pop('public'), policies()(s)), [], ALL)
case('e-14', '--local reads no policy: the one notice is that GitHub was not read', lambda s: (publicly(s), local(s)), [('not-checked', 'github: the command line says --local')],
     without('owner-accounts', 'check-required', 'check-strict', 'bypass', 'manifest', 'managed-files', 'secret', 'audit-workflow', 'audit'))
pcase('e-15', 'a repository that could not be read: the policies are not asked about', lambda s: g(s).update({'repo': {'ok': False, 'why': 'GET /repos/example/repo answered 502'}}),
      [('not-checked', 'repository: GET /repos/example/repo answered 502')], ['settings', 'owners', 'owner-accounts', 'codeowners', 'pin', 'manifest', 'managed-files', 'secret'])
pcase('e-16', 'no workflow of the kit starts on the event: nothing is said, and nothing is found fine', lambda s: (triggered(integrity='none')(s), policies()(s)), [], ALL)
pcase('e-17', 'a workflow whose triggers are not read exactly is not looked at', lambda s: (triggered(integrity='unreadable', setup='none')(s), policies()(s)), [], ALL,
      [(POLICY, '%s: the triggers of the workflow are not read exactly' % INTEGRITY)])
pcase('e-18', 'two workflows start on the event, and no policy: both are named, in the order of their bytes', lambda s: (triggered(audit='target')(s), policies()(s)), [(BLOCKED, '%s, %s' % (AUDIT, INTEGRITY))], without_p('actions-policy'))
pcase('e-28', 'two workflows whose triggers are not read: both are named in one reason, in the order of their bytes', lambda s: triggered(audit='unreadable', setup='unreadable')(s), [], without_p('actions-policy'),
      [(POLICY, '%s, %s: the triggers of the workflow are not read exactly' % (AUDIT, SETUP))])
pcase('e-19', 'the repository has an active policy, and the triggers of another workflow are not read: no finding, and no pass', lambda s: triggered(setup='unreadable')(s), [], without_p('actions-policy'),
      [(POLICY, '%s: the triggers of the workflow are not read exactly' % SETUP)])
pcase('e-20', 'a workflow that is absent or is not a file starts nothing', lambda s: (triggered(integrity='absent', audit='other')(s), policies()(s)), [], ALL)
pcase('e-21', 'the bypass list is not looked at and the policies were refused: both are listed, in the order of the checks', lambda s: (g(s)['bypass']['11'].update({'actors': None}), g(s).update({'policies': {'ok': False, 'refused': True, 'why': LISTS}})),
      [], without_p('bypass', 'actions-policy'), [('bypass', 'ruleset 11: the token cannot see the bypass list'), (POLICY, LISTS)])
pcase('e-22', 'a triggers file that is not read, and the list was refused: the first reason is the file', lambda s: (triggered(setup='unreadable')(s), g(s).update({'policies': {'ok': False, 'refused': True, 'why': LISTS}})), [], without_p('actions-policy'),
      [(POLICY, '%s: the triggers of the workflow are not read exactly; %s' % (SETUP, LISTS))])
pcase('e-23', 'no policy, and a workflow whose triggers are not read: the finding is made for the workflow that was read, and the other is not looked at', lambda s: (triggered(setup='unreadable')(s), policies()(s)),
      [(BLOCKED, INTEGRITY)], without_p('actions-policy'), [(POLICY, '%s: the triggers of the workflow are not read exactly' % SETUP)])
pcase('e-24', 'the finding does not depend on the event: a pull request is told too', lambda s: (s.update({'event': 'pull_request'}), s['release'].update({'secrets': []}), policies()(s)), [(BLOCKED, INTEGRITY)], without_p('actions-policy', 'secret'))
pcase('e-25', 'a repository whose check is not required and whose workflow is blocked: both are said, the error first', lambda s: (g(s).update({'rules': {'ok': True, 'rules': []}}), policies()(s)),
      [('check-not-required', 'main'), (BLOCKED, INTEGRITY)], ['settings', 'owners', 'owner-accounts', 'codeowners', 'pin', 'manifest', 'managed-files', 'secret', 'audit-workflow', 'audit'])
pcase('e-26', 'a policy in evaluate mode and no workflow that starts on the event: nothing is said', lambda s: (triggered(integrity='none')(s), policies(policy(7, 'evaluate'))(s)), [], ALL)
pcase('e-27', 'the list of a repository that has many policies is no different: one that is active is enough', policies(*[policy(n, 'disabled') for n in range(1, 40)], policy(40)), [])

# ---- everything at once: the order of the findings --------------------------------------------------------------------------------------------------
def all_wrong(s):
    s['settings'].update({'approvals': 1, 'owners': [{'login': 'alice', 'id': 1001}]})
    g(s)['accounts'] = {'1001': {'ok': True, 'login': 'zed'}}
    s['codeowners'].update({'state': 'absent', 'path': ''})
    g(s)['rules'] = {'ok': True, 'rules': []}
    s['pin'].clear()
    s['pin'].update({'state': 'absent'})
    s['secretSet'] = False
    s['auditWorkflow'] = 'absent'
    g(s)['lastRun'] = {'ok': True, 'state': 'record', 'at': ago(100 * HOUR)}


case('z-0', 'everything is wrong: errors first, then warnings, then notices, each in the order of the checks', all_wrong,
     [('check-not-required', 'main'), ('audit-dead', 'the last run was at %s, more than two days ago' % ago(100 * HOUR)), ('owner-mismatch', 'alice/1001: GitHub says zed'), ('codeowners-missing', ''),
      ('pin-missing', ''), ('audit-workflow-missing', '')], ['settings', 'owners'])
case('z-1', 'everything is wrong on a pull request that starts the single-owner mode: the notice comes last', lambda s: (all_wrong(s), pull_request({'state': 'absent'})(s)),
     [('check-not-required', 'main'), ('audit-dead', 'the last run was at %s, more than two days ago' % ago(100 * HOUR)), ('owner-mismatch', 'alice/1001: GitHub says zed'), ('codeowners-missing', ''),
      ('pin-missing', ''), ('audit-workflow-missing', ''), ('single-owner', '')], ['settings', 'owners'])

case('z-2', 'everything is wrong in a public repository whose integrity workflow is blocked: the finding comes among the warnings, in the order of the checks', lambda s: (publicly(s), policies()(s), all_wrong(s)),
     [('check-not-required', 'main'), ('audit-dead', 'the last run was at %s, more than two days ago' % ago(100 * HOUR)), ('owner-mismatch', 'alice/1001: GitHub says zed'), ('codeowners-missing', ''),
      ('pull-request-target-blocked', INTEGRITY), ('pin-missing', ''), ('audit-workflow-missing', '')], ['settings', 'owners'])

# ---- the revert (docs/revert.md, "The setup check"): two findings for `revert: pull-request`, and nothing for `report` -------------------------------------------------
RV_WF, RV_PROG = REVERT, REVERT_PROGRAM
FILES_THERE = {'workflow': 'file', 'program': 'file'}


def revert_on(**files):
    """The settings say `revert: pull-request`, and what is at the two files is what the runner read (both are files unless said)."""
    def edit(state):
        state['settings']['revert'] = 'pull-request'
        state['revertFiles'] = dict(FILES_THERE, **files)
    return edit


def revert_with(edit_more, **files):
    return chain(revert_on(**files), edit_more)


SECRET_RV = ('secret', 'a run for a pull request is not given the secrets')
case('v-0', 'a repository that switched the revert on, with both files there and the secret set: both are found fine, after the secret and before the audit', revert_on(), [], ALLV)
case('v-1', 'the setting is report: the files are not there and the secret is not set, and the revert says nothing, not even a pass (the release does not name the secret, so nothing else says it)',
     lambda s: (s['settings'].update({'revert': 'report'}), s.update({'revertFiles': {'workflow': 'absent', 'program': 'absent'}, 'secretSet': False}), s['release'].update({'secrets': []})), [], without('secret'))
case('v-2', 'the settings say nothing about the revert (the key is left out of what the runner read): nothing at all', lambda s: s.update({'revertFiles': {'workflow': 'absent', 'program': 'other'}}))
case('v-3', 'the secret is not set, and the release names it: the secret of the updater and the secret of the revert are both said, the revert after', revert_with(lambda s: s.update({'secretSet': False})),
     [('secret-not-set', ''), ('revert-secret-not-set', '')], [topic for topic in ALLV if topic not in ('secret', 'revert-secret')])
case('v-4', 'the secret is not set, and the release does not name it: only the revert says so, because the revert is switched on', revert_with(lambda s: (s.update({'secretSet': False}), s['release'].update({'secrets': []}))),
     [('revert-secret-not-set', '')], [topic for topic in ALLV if topic not in ('secret', 'revert-secret')])
case('v-5', 'the workflow did not say whether the secret is set: one notice of the topic secret, whether the release names the secret or not', revert_with(lambda s: s.update({'secretSet': None})),
     [('not-checked', 'secret: the workflow did not say whether it is set')], [topic for topic in ALLV if topic not in ('secret', 'revert-secret')])
case('v-6', 'the workflow did not say, and the release does not name the secret: the notice is the revert\'s own', revert_with(lambda s: (s.update({'secretSet': None}), s['release'].update({'secrets': []}))),
     [('not-checked', 'secret: the workflow did not say whether it is set')], [topic for topic in ALLV if topic not in ('secret', 'revert-secret')])
case('v-7', 'a run for a pull request is not given the secrets and does not look: one note, and the files are looked at', revert_with(lambda s: s.update({'event': 'pull_request', 'secretSet': False})),
     [], [topic for topic in ALLV if topic not in ('secret', 'revert-secret')], [SECRET_RV])
case('v-8', 'a run for a pull request, and the release does not name the secret: the revert is what has not looked, so the note is there', revert_with(lambda s: (s.update({'event': 'pull_request', 'secretSet': False}), s['release'].update({'secrets': []}))),
     [], [topic for topic in ALLV if topic not in ('secret', 'revert-secret')], [SECRET_RV])
case('v-9', 'a manual run is a run that looks at the secret', revert_with(lambda s: s.update({'event': 'workflow_dispatch', 'secretSet': False})),
     [('secret-not-set', ''), ('revert-secret-not-set', '')], [topic for topic in ALLV if topic not in ('secret', 'revert-secret')])
case('v-10', 'no event is known: the secret is judged all the same', revert_with(lambda s: s.update({'event': None, 'secretSet': False})),
     [('secret-not-set', ''), ('revert-secret-not-set', '')], [topic for topic in ALLV if topic not in ('secret', 'revert-secret')])
case('v-11', 'the workflow of the revert is not in the working tree', revert_on(workflow='absent'), [('revert-not-installed', RV_WF)], [topic for topic in ALLV if topic != 'revert-installed'])
case('v-12', 'the program of the revert is not in the working tree', revert_on(program='absent'), [('revert-not-installed', RV_PROG)], [topic for topic in ALLV if topic != 'revert-installed'])
case('v-13', 'both are not there: both paths, the workflow first', revert_on(workflow='absent', program='absent'), [('revert-not-installed', RV_WF + ', ' + RV_PROG)], [topic for topic in ALLV if topic != 'revert-installed'])
case('v-14', 'a folder or a link at the path of the program is not a file', revert_on(program='other'), [('revert-not-installed', RV_PROG)], [topic for topic in ALLV if topic != 'revert-installed'])
case('v-15', 'a folder or a link at the path of the workflow is not a file', revert_on(workflow='other'), [('revert-not-installed', RV_WF)], [topic for topic in ALLV if topic != 'revert-installed'])
case('v-16', 'a file of the revert that is not there and that the release lists: managed-differs says it, and the revert says it in its own words',
     revert_with(lambda s: (s['release']['files'].append({'path': RV_WF, 'sha256': H1, 'size': 10}), s['release']['files'].append({'path': RV_PROG, 'sha256': H2, 'size': 20}),
                            s['tree'].update({RV_PROG: {'kind': 'file', 'sha256': H2, 'size': 20}}), s['revertFiles'].update({'workflow': 'absent'}))),
     [('managed-differs', RV_WF + ' (missing)'), ('revert-not-installed', RV_WF)], [topic for topic in ALLV if topic not in ('managed-files', 'revert-installed')])
case('v-17', 'a file of the revert that is there and differs from the release: managed-differs, and no word of the revert (it is a file of the working tree)',
     revert_with(lambda s: (s['release']['files'].append({'path': RV_WF, 'sha256': H1, 'size': 10}), s['release']['files'].append({'path': RV_PROG, 'sha256': H2, 'size': 20}),
                            s['tree'].update({RV_WF: {'kind': 'file', 'sha256': H3, 'size': 10}, RV_PROG: {'kind': 'file', 'sha256': H2, 'size': 21}}))),
     [('managed-differs', RV_PROG + ' (differs), ' + RV_WF + ' (differs)')], [topic for topic in ALLV if topic != 'managed-files'])
case('v-18', 'a problem in another line of the settings does not hide the revert', revert_with(lambda s: s['settings'].update({'problems': [{'rule': 'S-05', 'line': 4}]}), program='absent'),
     [('settings-unusable', 'S-05 at line 4'), ('revert-not-installed', RV_PROG)], [topic for topic in ALLV if topic not in ('settings', 'revert-installed')])
case('v-19', 'no settings file: nothing is said of the revert', lambda s: (s['settings'].clear(), s['settings'].update({'state': 'absent'}), s.update({'revertFiles': {'workflow': 'absent', 'program': 'absent'}, 'secretSet': False})),
     [('settings-missing', ''), ('secret-not-set', '')], without('settings', 'owners', 'owner-accounts', 'secret'))
case('v-20', 'with --local the files are looked at and the secret is not: the working tree is all there is', lambda s: (revert_on(workflow='absent')(s), local(s), s.update({'secretSet': False})),
     [('revert-not-installed', RV_WF), ('not-checked', 'github: the command line says --local')], ['settings', 'owners', 'codeowners', 'pin'])
case('v-21', 'with --local and both files there: found fine, and nothing is said of the secret', lambda s: (revert_on()(s), local(s), s.update({'secretSet': False})),
     [('not-checked', 'github: the command line says --local')], ['settings', 'owners', 'codeowners', 'pin', 'revert-installed'])
case('v-22', 'the repository of the kit is not exempt: the revert is judged where its settings say pull-request', lambda s: (revert_on(workflow='absent')(s), s.update({'own': True})),
     [('revert-not-installed', RV_WF)], [topic for topic in ['settings', 'owners', 'owner-accounts', 'codeowners', 'check-required', 'check-strict', 'bypass', 'revert-secret', 'audit-workflow', 'audit']],
     [('own', 'this is the repository of the kit: install.json is at its root')])
case('v-23', 'the runner did not read the files (the key is left out): the secret is judged and the files are not', lambda s: (s['settings'].update({'revert': 'pull-request'}), s.update({'secretSet': False})),
     [('secret-not-set', ''), ('revert-secret-not-set', '')], [topic for topic in ALL if topic != 'secret'])
case('v-24', 'a part of the files that the runner did not read is not a file', lambda s: (s['settings'].update({'revert': 'pull-request'}), s.update({'revertFiles': {'workflow': 'file'}})),
     [('revert-not-installed', RV_PROG)], [topic for topic in ALLV if topic != 'revert-installed'])
case('v-25', 'a value that is not the word pull-request says nothing, whatever the files', lambda s: (s['settings'].update({'revert': 'Pull-Request'}), s.update({'revertFiles': {'workflow': 'absent', 'program': 'absent'}, 'secretSet': False})),
     [('secret-not-set', '')], without('secret'))
case('v-26', 'every finding of the revert and of the other warnings, in the order of the checks: the revert after the secret and before the audit', lambda s: (all_wrong(s), revert_on(workflow='absent', program='absent')(s)),
     [('check-not-required', 'main'), ('audit-dead', 'the last run was at %s, more than two days ago' % ago(100 * HOUR)), ('owner-mismatch', 'alice/1001: GitHub says zed'), ('codeowners-missing', ''),
      ('pin-missing', ''), ('revert-secret-not-set', ''), ('revert-not-installed', RV_WF + ', ' + RV_PROG), ('audit-workflow-missing', '')], ['settings', 'owners'])

# ---- the patterns of CODEOWNERS ---------------------------------------------------------------------------------------------------------------------------

def owned(id, note, text, expect):
    """`expect` maps a path to the owners that CODEOWNERS gives it, for the paths this case is about."""
    codeowners.append({'id': id, 'note': note, 'text': text, 'unreadable': [], 'owners': expect})


def unreadable(id, note, text, expect):
    codeowners.append({'id': id, 'note': note, 'text': text, 'unreadable': expect, 'owners': {}})


owned('o-0', 'a folder with a slash at both ends', '/.github/ @a\n', {'.github/record-keeper.yml': ['@a'], '.github/workflows/x.yml': ['@a'], 'docs/.github/y': [], '.githubx/y': []})
owned('o-1', 'a folder anywhere: no slash at the start', '.github/ @a\n', {'.github/record-keeper.yml': ['@a'], 'docs/.github/y': ['@a'], 'a': []})
owned('o-2', 'a name without a slash matches a file or a folder at any depth', 'workflows @a\n', {'.github/workflows/x.yml': ['@a'], 'workflows': ['@a'], 'a/workflows': ['@a'], 'workflows.md': []})
owned('o-3', 'a name with a slash at the start is anchored, and covers what is below it', '/.github @a\n', {'.github': ['@a'], '.github/x': ['@a'], 'a/.github/x': []})
owned('o-4', 'a star does not cross a slash, and does not go below the folder', '/.github/workflows/* @a\n', {'.github/workflows/x.yml': ['@a'], '.github/workflows/a/x.yml': [], '.github/x.yml': []})
owned('o-5', 'a star in a name', '/.github/workflows/records-*.yml @a @b\n', {'.github/workflows/records-audit.yml': ['@a', '@b'], '.github/workflows/records-.yml': ['@a', '@b'], '.github/workflows/records.yml': [], '.github/workflows/records-audit.yaml': []})
owned('o-6', 'a star alone matches every file at every depth', '* @a\n', {'x': ['@a'], 'a/b/c': ['@a'], '.github/record-keeper.yml': ['@a']})
owned('o-7', 'a slash and a star matches the top level only', '/* @a\n', {'x': ['@a'], 'a/b': []})
owned('o-8', 'two stars at the end match everything below', '/.github/** @a\n', {'.github/x': ['@a'], '.github/a/b': ['@a'], '.github': []})
owned('o-9', 'two stars at the start match at any depth', '**/workflows/*.yml @a\n', {'.github/workflows/x.yml': ['@a'], 'workflows/x.yml': ['@a'], 'a/b/workflows/x.yml': ['@a'], 'workflows/a/x.yml': []})
owned('o-10', 'two stars in the middle match no folder or many', '/a/**/z @a\n', {'a/z': ['@a'], 'a/b/z': ['@a'], 'a/b/c/z': ['@a'], 'a/b/c/y': [], 'z': []})
owned('o-11', 'the last pattern that matches decides', '* @a\n/.github/ @b\n/.github/record-keeper.yml @c\n', {'x': ['@a'], '.github/y': ['@b'], '.github/record-keeper.yml': ['@c']})
owned('o-12', 'a pattern with no owner takes the owners away', '* @a\n/.github/\n', {'x': ['@a'], '.github/y': []})
owned('o-13', 'a comment on its own line and after the owners', '# a comment\n/x/ @a # who\n  \t/y/\t@b\t@c  \n', {'x/f': ['@a'], 'y/f': ['@b', '@c']})
owned('o-14', 'a line ending in a carriage return', '/x/ @a\r\n/y/ @b\r\n', {'x/f': ['@a'], 'y/f': ['@b']})
owned('o-15', 'a hash that is not at the start of a word is part of the pattern', '/a#b @a\n', {'a#b': ['@a'], 'a': []})
owned('o-16', 'a folder pattern does not match a file of that name', '/docs/ @a\n', {'docs': [], 'docs/x': ['@a']})
owned('o-17', 'a pattern with a name that is a star and more, at the end, does not go below', 'docs/a* @a\n', {'docs/ab': ['@a'], 'docs/ab/c': [], 'x/docs/ab': []})
owned('o-18', 'an owner that is a team and an e-mail', '/x/ @org/team a.b+c@example.com\n', {'x/f': ['@org/team', 'a.b+c@example.com']})
owned('o-19', 'no pattern matches', '/x/ @a\n', {'y': []})
owned('o-20', 'an empty file', '', {'x': []})
owned('o-21', 'a name with several stars', '/a/*b*c* @a\n', {'a/xbyczz': ['@a'], 'a/bc': ['@a'], 'a/cb': [], 'a/b/c': []})
owned('o-22', 'the same name at several depths, and what is below a name that is a file name', 'x @a\n', {'a/x/b': ['@a'], 'a/b/x': ['@a'], 'xx': []})
owned('o-23', 'a pattern that is deeper than the path', '/a/b/c/d @a\n', {'a/b/c': [], 'a/b/c/d': ['@a'], 'a/b/c/d/e': ['@a']})
owned('o-24', 'two stars alone match everything', '** @a\n', {'x': ['@a'], 'a/b': ['@a']})
owned('o-25', 'a star before two stars', '/a/*/**/z @a\n', {'a/b/z': ['@a'], 'a/b/c/z': ['@a'], 'a/z': []})
owned('o-27', 'a comment right after the pattern: no owner', '/x/ # nobody\n/y/ #\n', {'x/f': [], 'y/f': []})
owned('o-26', 'upper and lower case are different', '/Docs/ @a\n', {'docs/x': [], 'Docs/x': ['@a']})
unreadable('x-0', 'a pattern with a bracket', '/a[b] @a\n', [{'line': 1, 'reason': 'a pattern with \\, [, ] or ?'}])
unreadable('x-1', 'a pattern with a question mark', '/a? @a\n', [{'line': 1, 'reason': 'a pattern with \\, [, ] or ?'}])
unreadable('x-2', 'a pattern with a backslash', '/a\\ b @a\n', [{'line': 1, 'reason': 'a pattern with \\, [, ] or ?'}])
unreadable('x-3', 'a negation', '!/a @a\n', [{'line': 1, 'reason': 'a pattern that starts with !'}])
unreadable('x-4', 'a pattern that is a slash', '/ @a\n', [{'line': 1, 'reason': 'a pattern with no name'}])
unreadable('x-5', 'an empty part', '/a//b @a\n', [{'line': 1, 'reason': 'a pattern with an empty part'}])
unreadable('x-6', 'two stars inside a name', '/a**b @a\n', [{'line': 1, 'reason': 'a pattern with ** inside a name'}])
unreadable('x-7', 'a pattern of more than twelve parts', '/' + '/'.join('a' * 1 for _ in range(13)) + ' @a\n', [{'line': 1, 'reason': 'a pattern with more than 12 parts'}])
unreadable('x-8', 'a pattern of twelve parts is read', '/' + '/'.join('a' * 1 for _ in range(12)) + ' @a\n', [])
unreadable('x-9', 'a pattern of more than 300 characters', '/' + 'a' * 300 + ' @a\n', [{'line': 1, 'reason': 'a pattern longer than 300 characters'}])
unreadable('x-10', 'a pattern of exactly 300 characters', 'a' * 300 + ' @a\n', [])
unreadable('x-11', 'an owner without an at sign', '/a b\n', [{'line': 1, 'reason': 'an owner that is not @name, @org/team or an e-mail address'}])
unreadable('x-12', 'an owner that is not an e-mail address', '/a @\n', [{'line': 1, 'reason': 'an owner that is not @name, @org/team or an e-mail address'}])
unreadable('x-13', 'several lines, with the numbers of the lines', '\n/a @a\n# c\n/b[ @a\n!c\n', [{'line': 4, 'reason': 'a pattern with \\, [, ] or ?'}, {'line': 5, 'reason': 'a pattern that starts with !'}])
unreadable('x-14', 'a name of an owner of 40 characters is too long', '/a @' + 'a' * 40 + '\n', [{'line': 1, 'reason': 'an owner that is not @name, @org/team or an e-mail address'}])
unreadable('x-15', 'a name of an owner of 39 characters', '/a @' + 'a' * 39 + '\n', [])
unreadable('x-16', 'a team with a dot, an underscore and a hyphen', '/a @o/t.e_a-m\n', [])
unreadable('x-18', 'a bracket that is closed and not opened', '/a] @a\n', [{'line': 1, 'reason': 'a pattern with \\, [, ] or ?'}])
VALID_OWNERS = ['@a', '@A', '@0', '@a-b', '@a-', '@' + 'a' * 39, '@org/team', '@org/Te_am.x-1', '@org/' + 't' * 100, 'a@b.co', 'A.b_c%d+e-f@x-y.example.com', 'x@a-b.c-d.e', 'a@B.C-d.Ex', '@0/1', '@aB1', '@a1-B2', 'A1@B2.C3', 'z9@y8.x7']
INVALID_OWNERS = ['a', '@', '@-a', '@' + 'a' * 40, '@org/', '@org/' + 't' * 101, '@org/te!am', 'a@b', 'a@.b', 'a@b.', 'a@b..c', '@a/b/c', 'x@@y.z', 'a@b_c.d', '@x.y', 'x!@a', '!@a', '@a.b', '@a_b', '\u00e9@x.y', '@a/b+c']
for n, owner in enumerate(VALID_OWNERS):
    unreadable('xo-%d' % n, 'a pattern with the owner %s, which is read' % json.dumps(owner), '/a %s\n' % owner, [])
for n, owner in enumerate(INVALID_OWNERS):
    unreadable('xi-%d' % n, 'a pattern with the owner %s, which is not read' % json.dumps(owner), '/a %s\n' % owner, [{'line': 1, 'reason': 'an owner that is not @name, @org/team or an e-mail address'}])
unreadable('x-17', 'a pattern that starts with a hash is a comment, with an escape it is not read', '#/a @a\n\\#/b @a\n', [{'line': 2, 'reason': 'a pattern with \\, [, ] or ?'}])

# ---- times ---------------------------------------------------------------------------------------------------------------------------------------------
for text, note in [
    ('2026-11-18T12:00:00Z', 'a time'), ('2026-11-30T12:00:00Z', 'the 30th'), ('2026-04-30T00:00:00Z', 'the 30th of April'), ('2026-12-31T23:59:59Z', 'the 31st'), ('2026-10-20T20:20:20Z', 'a time with the digit 2 and 0 in every part'),
    ('2026-09-09T09:09:09Z', 'a time with 9 in every part'), ('1999-01-01T01:01:01Z', 'the year 1999'), ('2100-02-28T05:15:45Z', 'the year 2100'), ('1970-01-01T00:00:00Z', 'the first second'), ('1970-01-01T00:00:01Z', 'the second second'), ('9999-12-31T23:59:59Z', 'the last year'),
    ('2024-02-29T00:00:00Z', 'a leap day'), ('2026-02-29T00:00:00Z', 'a leap day in a year that is not one'), ('2026-04-31T00:00:00Z', 'the 31st of April'),
    ('2026-13-01T00:00:00Z', 'a thirteenth month'), ('2026-00-01T00:00:00Z', 'a month 0'), ('2026-01-00T00:00:00Z', 'a day 0'), ('2026-01-01T24:00:00Z', 'the hour 24'),
    ('2026-01-01T00:60:00Z', 'the minute 60'), ('2026-01-01T00:00:60Z', 'a leap second'), ('1969-12-31T23:59:59Z', 'before 1970'), ('0000-01-01T00:00:00Z', 'the year 0'),
    ('2026-11-18T12:00:00', 'no zone'), ('2026-11-18T12:00:00z', 'a small z'), ('2026-11-18t12:00:00Z', 'a small t'), ('2026-11-18 12:00:00Z', 'a space'), ('2026-11-18T12:00:00.000Z', 'milliseconds'),
    ('2026-11-18T12:00:00+00:00', 'an offset'), ('2026-11-18T12:00:00Z\n', 'a line feed'), (' 2026-11-18T12:00:00Z', 'a space before'), ('2026-1-18T12:00:00Z', 'a month of one digit'),
    ('', 'nothing'), ('2026-11-18', 'a date'), ('2026-11-18T12:00:00Z2', 'more after'), ('٢026-11-18T12:00:00Z', 'an Arabic-Indic digit'), (None, 'no text'), (7, 'a number'),
]:
    times.append({'text': text, 'note': note, 'expect': ref.parse_utc(text)})

# the times that were written by hand, so that the reference is not the only witness
for text, expect in [('2026-11-18T12:00:00Z', 1795003200000), ('1970-01-01T00:00:00Z', 0), ('1970-01-01T00:00:01Z', 1000), ('2024-02-29T00:00:00Z', 1709164800000)]:
    assert [item for item in times if item['text'] == text][0]['expect'] == expect, text
assert NOW == 1795003200000

# ---- the triggers of a workflow: what `on:` says -----------------------------------------------------------------------------------------------------
def trig(id, note, text, expect):
    triggers.append({'id': id, 'note': note, 'text': text, 'expect': expect})


INTEGRITY_TEXT = """name: Records integrity

# Judges a pull request. It runs on pull_request_target, so GitHub takes this file from the default branch and a pull request cannot change the check it is judged by.
on:
  pull_request_target:
    types: [opened, synchronize, reopened, ready_for_review, edited]

permissions: {}

jobs:
  check:
    # The name of the job is the name of the check that a ruleset requires.
    name: Records integrity
    runs-on: ubuntu-latest
    timeout-minutes: 10
    permissions:
      checks: read
      contents: read
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          ref: ${{ github.event.repository.default_branch }}
      - name: Judge the pull request
        env:
          PULL_REQUEST: ${{ github.event.pull_request.number }}
        run: node .github/record-keeper/check-pull-request.mjs --repo "$GITHUB_REPOSITORY" --pr "$PULL_REQUEST"
"""
SETUP_TEXT = """name: Records setup check

# It runs every day, by hand, and on a pull request that changes a file of the kit (pull_request, never pull_request_target: it runs what the pull request holds, with
# a token that can only read).
on:
  schedule:
    - cron: '37 7 * * *'
  workflow_dispatch:
  pull_request:
    paths:
      - '.github/record-keeper.yml'
      - '.github/record-keeper/**'

permissions:
  contents: read

concurrency:
  group: records-setup-check-${{ github.ref }}
  cancel-in-progress: true

jobs:
  check:
    name: Records setup check
    runs-on: ubuntu-latest
    steps:
      - name: Check the setup
        run: node .github/record-keeper/setup-check.mjs --repo "$GITHUB_REPOSITORY"
"""
AUDIT_TEXT = """name: Records audit

on:
  schedule:
    - cron: '17 3 * * *'
  push:
    branches: [main]
  workflow_dispatch:
    inputs:
      dry-run:
        description: 'Plan only: write no issue and no log (it is not pull_request_target)'
        type: boolean
        default: false

permissions: {}
"""
trig('t-0', 'the integrity workflow of the kit starts on pull_request_target', INTEGRITY_TEXT, 'target')
trig('t-1', 'the setup check workflow names the event in a comment and starts on pull_request', SETUP_TEXT, 'none')
trig('t-2', 'the audit workflow: the event is in a description, and the inputs of a dispatch are below the entries', AUDIT_TEXT, 'none')
trig('t-3', 'the same workflow with the CRLF line ends of a Windows checkout', INTEGRITY_TEXT.replace('\n', '\r\n'), 'target')
trig('t-4', 'a comment at the left edge and an indented comment name the event: neither counts', '# on: pull_request_target\non:\n  push:\n  # pull_request_target:\n', 'none')
trig('t-5', 'a comment after a key names the event', 'on:\n  pull_request: # never pull_request_target\n  push: # pull_request_target:\n', 'none')
trig('t-6', 'the event is a value below an entry, and a name', 'on:\n  workflow_dispatch:\n    inputs:\n      event:\n        description: pull_request_target\n        default: pull_request_target\n  pull_request_target_x:\n  xpull_request_target:\n', 'none')
trig('t-7', 'a script in a job holds the text of an on: with the event, indented', 'on: push\njobs:\n  a:\n    steps:\n      - run: |\n          on:\n            pull_request_target:\n', 'none')
trig('t-8', 'the form of a name: on: pull_request_target', 'on: pull_request_target\n', 'target')
trig('t-9', 'the form of a name with a comment and spaces after', 'on: pull_request_target   # why\njobs: {}\n', 'target')
trig('t-10', 'the form of a name for another event', 'on: push\n', 'none')
trig('t-11', 'a list on one line that has the event', 'on: [push, pull_request_target]\n', 'target')
trig('t-12', 'a list on one line without it, with spaces', 'on: [ push , pull_request ]\n', 'none')
trig('t-13', 'a list on one line with no spaces', 'on: [push,pull_request_target]\n', 'target')
trig('t-14', 'an empty list is not read', 'on: []\n', 'unreadable')
trig('t-15', 'a list with a comma at its end is not read', 'on: [push,]\n', 'unreadable')
trig('t-16', 'a name in quotes in a list is not read', 'on: [push, "pull_request_target"]\n', 'unreadable')
trig('t-17', 'a list over two lines is not read', 'on: [push,\n  pull_request_target]\n', 'unreadable')
trig('t-18', 'a comment after a list', 'on: [push] # [pull_request_target]\n', 'none')
trig('t-19', 'a comment with no space in front of it is part of the list', 'on: [pull_request_target]# c\n', 'unreadable')
trig('t-20', 'a block sequence of names', 'on:\n  - push\n  - pull_request_target\n', 'target')
trig('t-21', 'a block sequence with comments, blank lines and a comment on an entry', 'on:\n  # which events\n  - push # a\n\n  - pull_request   # b\n', 'none')
trig('t-22', 'a block sequence with something below an entry is not read', 'on:\n  - push:\n      branches: [main]\n', 'unreadable')
trig('t-23', 'a sequence entry with no space after the dash is not read', 'on:\n  -push\n', 'unreadable')
trig('t-24', 'a sequence and then a mapping at the same indent is not read', 'on:\n  - push\n  pull_request_target:\n', 'unreadable')
trig('t-25', 'a mapping and then a sequence at the same indent is not read', 'on:\n  push:\n  - pull_request_target\n', 'unreadable')
trig('t-26', 'keys in single and double quotes', 'on:\n  "pull_request_target":\n  \'push\':\n', 'target')
trig('t-27', 'a key in quotes for another event', 'on:\n  "push":\n', 'none')
trig('t-28', 'the key on in double quotes', '"on":\n  pull_request_target:\n', 'target')
trig('t-29', 'the key on in single quotes', "'on':\n  pull_request_target:\n", 'target')
trig('t-30', 'two on: keys are not read', 'on:\n  push:\n"on":\n  pull_request_target:\n', 'unreadable')
trig('t-31', 'no on: key is not read', 'name: x\njobs: {}\n', 'unreadable')
trig('t-32', 'a document that starts with ---', '---\non:\n  pull_request_target:\n', 'target')
trig('t-33', '--- with a comment after it', '--- # the workflow\non:\n  push:\n', 'none')
trig('t-34', 'a second document is not read', '---\non:\n  push:\n---\non:\n  pull_request_target:\n', 'unreadable')
trig('t-35', '--- after content is not read', 'name: x\n---\non:\n  push:\n', 'unreadable')
trig('t-36', 'the end of a document is not read', 'on:\n  push:\n...\n', 'unreadable')
trig('t-37', 'a directive is not read', '%YAML 1.2\n---\non:\n  push:\n', 'unreadable')
trig('t-38', '--- followed by text on its line is not read', '--- text\non:\n  push:\n', 'unreadable')
trig('t-39', 'a tab in the indent is not read', 'on:\n\tpull_request_target:\n', 'unreadable')
trig('t-40', 'a tab after spaces in the indent of a line below an entry is not read', 'on:\n  push:\n  \tbranches: [main]\n', 'unreadable')
trig('t-41', 'a line at the left edge that is not a key is not read', 'on:\n  push:\n- x\n', 'unreadable')
trig('t-42', 'a line at the left edge that is text is not read', 'on:\n  push:\nsome words here\n', 'unreadable')
trig('t-43', 'a flow mapping after on: is not read', 'on: {push: {}, pull_request_target: {}}\n', 'unreadable')
trig('t-44', 'an alias after on: is not read', 'on: *events\n', 'unreadable')
trig('t-45', 'a quote after on: is not read', 'on: "pull_request_target"\n', 'unreadable')
trig('t-46', 'a quote in the comment after on: is not read either', "on: # it's the trigger\n  pull_request_target:\n", 'unreadable')
trig('t-47', 'a value after on: and entries below it is not read', 'on: push\n  pull_request_target:\n', 'unreadable')
trig('t-48', 'an entry that is less indented than the first is not read', 'on:\n    push:\n  pull_request_target:\n', 'unreadable')
trig('t-49', 'a first entry that is less indented than a later one: the later one belongs to the entry', 'on:\n  push:\n    pull_request_target:\n', 'none')
trig('t-50', 'empty text is not read', '', 'unreadable')
trig('t-51', 'only comments are not read', '# on:\n#   pull_request_target:\n', 'unreadable')
trig('t-52', 'on: and no entries is not read', 'on:\nname: x\n', 'unreadable')
trig('t-53', 'a space before the colon of on', 'on :\n  pull_request_target:\n', 'target')
trig('t-54', 'a space before the colon of an entry', 'on:\n  pull_request_target :\n', 'target')
trig('t-55', 'no space after the colon of an entry is not read', 'on:\n  pull_request_target:x\n', 'unreadable')
trig('t-56', 'no space after the colon of on is not read', 'on:x\n', 'unreadable')
trig('t-57', 'a comment after on:', 'on:   # the triggers\n  pull_request_target:\n', 'target')
trig('t-58', 'entries with no values', 'on:\n  push:\n  pull_request_target:\n  schedule:\n', 'target')
trig('t-59', 'comments at the left edge between the entries do not end the block', 'on:\n  push:\n# a comment\n  pull_request_target:\n', 'target')
trig('t-60', 'a deeper line that holds the name of the event as a list', 'on:\n  push:\n    branches: [pull_request_target]\n', 'none')
trig('t-61', 'a comment with characters that are not ASCII', 'on:\n  # \u00e9\u00e8 \u2028 pull_request_target\n  push:\n', 'none')
trig('t-62', 'an entry key that is not a name is not read', 'on:\n  ? push\n', 'unreadable')
trig('t-63', 'an entry with a quote that is not closed is not read', 'on:\n  "push:\n', 'unreadable')
trig('t-64', 'a key in quotes that holds a backslash is not read', 'on:\n  "pull\\_request_target":\n', 'unreadable')
trig('t-65', 'a key in quotes with nothing in it is a name that is not the event', 'on:\n  "":\n  push:\n', 'none')
trig('t-66', 'a key at the left edge in quotes', '"name": x\non:\n  push:\n', 'none')
trig('t-67', 'a key at the left edge in quotes that holds a backslash is not read', '"na\\me": x\non:\n  push:\n', 'unreadable')
trig('t-68', 'a key at the left edge that is not a name is not read', 'a b: x\non:\n  push:\n', 'unreadable')
trig('t-69', 'a key with a dot and a hyphen at the left edge', 'run-name: x\nenv.x: y\non:\n  push:\n', 'none')
trig('t-70', 'a value that goes on to the next lines, indented, with the word of an on: in it', 'name: >\n  on:\n  pull_request_target:\non:\n  push:\n', 'none')
trig('t-71', 'the on: after the jobs', 'jobs:\n  a:\n    runs-on: x\non:\n  pull_request_target:\n', 'target')
trig('t-72', 'a line with a carriage return in it and a name after on:', 'on: pull_request_target\r\r\n', 'unreadable')
trig('t-73', 'a name with a hyphen and digits', 'on: push2-x\n', 'none')
trig('t-74', 'a name that is the event with a letter more', 'on: pull_request_targets\n', 'none')
trig('t-75', 'on: and the value on the line after, with no entries at an indent', 'on:\npull_request_target:\n', 'unreadable')
trig('t-76', 'blank lines first, then the block', '\n\n# x\non:\n\n  pull_request_target:\n\n', 'target')
trig('t-77', 'a list on one line with a name that is not plain', 'on: [push, pull request]\n', 'unreadable')
trig('t-78', 'a bare dash is not an entry', 'on:\n  -\n', 'unreadable')
trig('t-79', 'a block with a first entry that is deeper than a later key of the document', 'on:\n      pull_request_target:\nname: x\n', 'target')
trig('t-80', 'a tab alone on a line inside the block is an empty line', 'on:\n  push:\n\t\n  pull_request_target:\n', 'target')
trig('t-81', 'a line that starts with a tab outside the block is an indented line, and is not a key', 'name:\n\tx\non:\n  push:\n', 'none')
trig('t-82', 'a tab after the name of the event, and between on: and the name', 'on:\tpull_request_target\t\n', 'target')
trig('t-83', 'a tab between the names of a list', 'on: [push,\tpull_request_target\t]\n', 'target')
trig('t-84', 'text that ends in --- is not a document marker', 'on:\n  push:\nfoo ---\n', 'unreadable')
trig('t-85', '--- with a tab and a comment, and --- with a tab', '---\t# c\non:\n  push:\n', 'none')
trig('t-86', '--- with a tab after it', '---\t\non:\n  pull_request_target:\n', 'target')
trig('t-87', '--- with a comment and no space before the hash is not a marker', '---# c\non:\n  push:\n', 'unreadable')
trig('t-88', 'two --- one after the other', '---\n---\non:\n  push:\n', 'unreadable')
trig('t-89', 'on: and text glued to the colon, with an entry below', 'on:x\n  push:\n', 'unreadable')
trig('t-90', 'a tab before the colon of on', 'on\t:\n  push:\n', 'none')
trig('t-91', 'a space after the colon of on and nothing else', 'on: \n  pull_request_target:\n', 'target')
trig('t-92', 'keys at the left edge with capitals, digits and underscores', 'Name: x\na1: y\nb_c: z\non:\n  push:\n', 'none')
trig('t-93', 'a key at the left edge with text glued to the colon', 'a:b\non:\n  push:\n', 'unreadable')
trig('t-94', 'a tab before and after the colon of a key at the left edge', 'a\t:\tx\non:\n  push:\n', 'none')
trig('t-95', 'keys at the left edge in quotes with nothing in them, and in single quotes', '"": 1\n\'\': 2\n\'q\': 3\non:\n  push:\n', 'none')
trig('t-96', 'a double quote in the comment after on: is not read', 'on: # "x"\n  pull_request_target:\n', 'unreadable')
trig('t-97', 'a tab before the comment after the name', 'on: push\t# c\n', 'none')
trig('t-98', 'a comment that is only a hash after the name', 'on: pull_request_target #\n', 'target')
trig('t-99', 'text in front of a list is not a list', 'on: x[pull_request_target]\n', 'unreadable')
trig('t-100', 'a name in capitals', 'on: PUSH\n', 'none')
trig('t-101', 'a tab inside a value is not the indent', 'on:\n  push: x\ty\n', 'none')
trig('t-102', 'a sequence entry with a deeper line is not read', 'on:\n  - push\n      extra\n', 'unreadable')
trig('t-103', 'sequence entries with capitals, digits, underscores and hyphens, a tab after the dash, and comments after them', 'on:\n  - Push\n  - a1\n  - a_b\n  - a-b\n  -\tc\n  - d\t# c\n  - e   # c\n  - f   \n', 'none')
trig('t-104', 'a sequence entry with text after the name is not read', 'on:\n  - push extra\n', 'unreadable')
trig('t-105', 'a line that holds a dash entry inside text is not an entry', 'on:\n  - push\n  a- pull_request_target\n', 'unreadable')
trig('t-106', 'a dash and nothing else after the spaces is not an entry', 'on:\n  - \n', 'unreadable')
trig('t-107', 'a comment glued to the name of an entry is not a comment', 'on:\n  - push#c\n', 'unreadable')
trig('t-108', 'a mapping entry with capitals, digits and hyphens, a tab before and after the colon', 'on:\n  Push:\n  a1:\n  a-b:\n  c\t:\td\n', 'none')
trig('t-109', 'an entry with no name before the colon is not read', 'on:\n  : x\n', 'unreadable')
trig('t-110', 'an entry with nothing in single quotes is a name', "on:\n  '':\n  push:\n", 'none')
trig('t-111', 'a single-quoted key that is the event', "on:\n  'pull_request_target':\n", 'target')
trig('t-112', 'the key of an entry in single quotes with text after it, and a double-quoted key with a space', 'on:\n  \'a\' : x\n  "b c": y\n', 'none')
trig('t-113', 'text that ends in --- before anything else is not a document marker', 'foo ---\non:\n  push:\n', 'unreadable')
trig('t-114', '--- with spaces after it, and --- with a hash and nothing after it', '---   \n--- #\non:\n  push:\n', 'unreadable')
trig('t-115', '--- with spaces after it', '---   \non:\n  push:\n', 'none')
trig('t-116', '--- with a hash and nothing after it', '--- #\non:\n  push:\n', 'none')
trig('t-117', 'a key at the left edge with a space before the colon', 'a : x\non:\n  push:\n', 'none')
trig('t-118', 'a colon with no key at the left edge is not read', ': x\non:\n  push:\n', 'unreadable')
trig('t-119', 'a key at the left edge with a colon, a space and nothing else', 'name: \non:\n  push:\n', 'none')
trig('t-120', 'a sequence entry with a tab at its end, and a comment that is only a hash', 'on:\n  - g\t\n  - h #\n', 'none')
trig('t-121', 'a mapping entry with a colon, a space and nothing else', 'on:\n  push: \n', 'none')
trig('t-122', 'keys in single quotes with the letter x, at the left edge and in the block', "'xyz': 1\non:\n  'xyz':\n  push:\n", 'none')


bad = 0
for item in decisions:
    got = ref.decide(copy.deepcopy(item['input']))
    if json.dumps(got, sort_keys=True) != json.dumps(item['expect'], sort_keys=True):
        bad += 1
        print('DIFFERENT', item['id'], '\n  intended ', json.dumps(item['expect'], sort_keys=True)[:900], '\n  reference', json.dumps(got, sort_keys=True)[:900])
for item in codeowners:
    parsed = ref.parse_codeowners(item['text'])
    if parsed['unreadable'] != item['unreadable']:
        bad += 1
        print('DIFFERENT', item['id'], parsed['unreadable'])
    for file, owners_ in item['owners'].items():
        if ref.owners_of(parsed['rules'], file) != owners_:
            bad += 1
            print('DIFFERENT', item['id'], file, ref.owners_of(parsed['rules'], file), 'intended', owners_)
for item in triggers:
    got = ref.uses_pull_request_target(item['text'])
    if got != item['expect']:
        bad += 1
        print('DIFFERENT', item['id'], got, 'intended', item['expect'])
ids = [item['id'] for item in decisions + codeowners + triggers]
assert len(set(ids)) == len(ids), 'a case id is used twice'
if bad:
    sys.exit('%d cases differ' % bad)

out = {'decisions': decisions, 'codeowners': codeowners, 'times': times, 'triggers': triggers}
with open(sys.argv[1], 'w', encoding='utf-8') as handle:
    json.dump(out, handle, ensure_ascii=True, indent=1)
    handle.write('\n')
print(len(decisions), 'decisions,', len(codeowners), 'codeowners,', len(times), 'times,', len(triggers), 'triggers')
