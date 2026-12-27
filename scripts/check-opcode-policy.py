#!/usr/bin/env python3
"""Offline review of Covex opcode admission. Never writes or enables a policy."""

import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
PROFILE = 'docs/opcode-release-policy.json'
PROFILE_DIGEST = 'fdd97053b0e0b5b49a59630a831d71d3472fb29f85c3994e4a30074092a54a3b'
ACTIONS = ['execute', 'author', 'compile', 'assemble', 'estimate', 'construct',
           'attach', 'publish', 'fund', 'sign', 'spend', 'recover']
PRESERVE = ['decode', 'inspect', 'reconcile']


def require(condition, what):
    if not condition:
        raise ValueError(what)


def digest(value):
    wire = json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False)
    return hashlib.sha256(wire.encode()).hexdigest()


def read(path, expected=None):
    raw = (ROOT / path).read_bytes()
    if expected is not None:
        require(hashlib.sha256(raw).hexdigest() == expected, f'Review changed file {path}')
    return json.loads(raw)


def production():
    """Compare the web admission module to both checked-in tables. Wallet parity has a separate gate."""
    profile = read(PROFILE, PROFILE_DIGEST)
    require(profile['network'] == 'mainnet' and profile['automatic_activation'] is False,
            'No automatic activation or network changes')
    pins = profile['pins']['incumbent']
    caps = read('docs/opcode-capabilities.json', pins['matrix_sha256'])
    author = read('docs/opcode-authoring.json', pins['authoring_sha256'])
    require(caps['network']['node'] == pins['native_matrix'] and
            caps['referenceVm'] == pins['reference_vm'], 'Review historical VM or matrix drift')
    require(author['compilerDigests'] == pins['silverc_sha256'][:16] and
            pins['silverc_sha256'] in (ROOT / 'frontend/src/lib/scriptDeploy.js').read_text(),
            'Review compiler version')
    require(PROFILE_DIGEST in (ROOT / 'frontend/src/lib/claim/genesisPlan.js').read_text(),
            'Review funding approval profile')
    vm = (ROOT / 'backend/toccata-engine/Cargo.lock').read_text()
    sources = re.findall(r'^source = "git\+https://github.com/kaspanet/rusty-kaspa([^"]*)"', vm, re.M)
    require(sources and set(sources) == {'?tag=v' + pins['reference_vm'] + '#' + pins['vm_commit']},
            'Review embedded interpreter version')
    sdk = read('frontend/package-lock.json')['packages']['node_modules/@onekeyfe/kaspa-wasm']
    require(caps['sdk'] == pins['sdk'] == '@onekeyfe/kaspa-wasm@' + sdk['version'] and
            sdk['integrity'] == pins['sdk_integrity'], 'Review SDK version')
    require(len(caps['instructions']) == len(author['instructions']) == 256,
            'Missing opcode coverage')
    probe = """
import { OPCODE_POLICY, OPCODE_OPERATIONS, opcodeReadiness, assertOpcodeOperation }
  from './frontend/src/lib/opcodePolicy.js';
const denied = (script,operation) => {
  try {
    assertOpcodeOperation(script,{operation,network:'mainnet',enabled:true});
    return false;
  } catch { return true; }
};
const rows = Array.from({length:256},(_,byte)=>{
  const hex = byte.toString(16).padStart(2,'0');
  const complete = hex + '00'.repeat(byte<=75 ? byte : byte<=78 ? 2**(byte-76) : 0);
  return Object.fromEntries(OPCODE_OPERATIONS.map(operation=>{
    const row = opcodeReadiness(byte,operation);
    if (row.allowed === denied(complete,operation) || denied('01'+hex+'7551',operation)) {
      throw Error('Byte admission disagrees at '+hex+' for '+operation);
    }
    return [operation,row.status];
  }));
});
console.log(JSON.stringify({version:OPCODE_POLICY,rows}));
"""
    node = subprocess.run(['node', '--input-type=module', '-e', probe], cwd=ROOT, timeout=30,
                          check=True, stdout=subprocess.PIPE, text=True)
    table = json.loads(node.stdout)
    require(table['version'] == profile['schema'] and len(table['rows']) == 256,
            'Unknown decision contract')
    for i, decision in enumerate(table['rows']):
        row, use = caps['instructions'][i], author['instructions'][i]
        require(row['byte'] == use['byte'] == i and row['name'] == use['name'],
                f'Byte assignment changed at {i:02x}')
        require(set(decision) == set(ACTIONS + PRESERVE), 'Unknown action vocabulary')
        require(all(decision[a] == 'preserve' for a in PRESERVE), 'Historical access lost')
        for action in ACTIONS:
            if i == 0xa6:
                expected = 'historical'
            elif row['consensus'] == 'Trap' and action != 'execute':
                expected = 'guarded'
            elif row['canSucceedWhenReached']:
                expected = 'conditional'
            else:
                expected = 'unsupported'
            require(decision[action] == expected, f'Unexpected {action} policy at {i:02x}')
        require(use['rawInsertion'] is (decision['assemble'] in ['conditional', 'guarded']),
                f'Insertion drift at {i:02x}')
    for name, record in profile['restricted'].items():
        byte = int(record['byte'], 16)
        status = table['rows'][byte]
        require(record['enabled_for_new_value'] is False and
                all(status[a] in ['historical', 'unsupported'] for a in ACTIONS),
                'Unexpected new value route for ' + name)
        record['refused'] = ACTIONS
        record['observed'] = status['fund']
        record['negative_control'] = 'Instruction refused at every action. Pushed data preserved.'
    return profile, table['rows']


# Independent synthetic fixtures. No release code imports this rehearsal, and no
# real observation, account, transaction or reference is accepted as input.
PREREQUISITES = ('compiler', 'engine', 'wallet', 'fee_review', 'independent_review',
                 'recovery', 'rollback', 'program', 'release', 'historical_interpretation')
NOW = 1000
THRESHOLD = 500
FRESHNESS = 15
FIXTURE_SOURCES = ('fixture-one', 'fixture-two')


def unsigned(value):
    return type(value) is int and 0 <= value < 2**64


def fixture(operation):
    return dict(network='fixture-only', release='mock-reviewed-v1', opcode='e0',
                program='e051', operation=operation, outputs=['example:1'], cost=7,
                execution='fictional-v1', compiler='fixture-c1', engine='fixture-e1',
                wallet='fixture-w1', interpretation='example-1', rule='threshold',
                threshold=THRESHOLD)


def verdict(request, approval, proofs, observations, *, now=NOW, withdrawn=(), workspace=None):
    if request.get('network') != 'fixture-only':
        return 'outside_rehearsal'
    if request.get('rule') != 'threshold':
        return 'unreleased'
    if request.get('operation') in withdrawn:
        return 'withdrawn'
    if any(proofs.get(k) is not True for k in PREREQUISITES):
        return 'missing_prerequisite'
    if digest(request) != approval.get('binding'):
        return 'review_changed'
    operation = request.get('operation')
    # The reserve fixture is built separately from a saved local workspace.
    # A new request digest by itself cannot replace any reviewed fixture.
    if operation == 'reserve' and workspace is not None:
        expected = workspace
        history = workspace.get('history')
    elif operation in ('fund', 'recover'):
        expected = fixture(operation)
        history = 'fixture-A'
    else:
        return 'outside_rehearsal'
    if approval['binding'] != digest(expected):
        return 'outside_rehearsal'
    if (not all(unsigned(value) for value in (now, approval.get('issued'), approval.get('expires')))
            or not history or approval.get('history') != history):
        return 'invalid_review'
    if not approval['issued'] <= now < approval['expires']:
        return 'review_expired'
    required = {'source', 'network', 'release', 'synced', 'at', 'history', 'score'}
    if not isinstance(observations, (list, tuple)):
        return 'invalid_observation'
    for obs in observations:
        if (not isinstance(obs, dict) or not required.issubset(obs)
                or obs['source'] not in FIXTURE_SOURCES
                or not unsigned(obs['score']) or not unsigned(obs['at'])):
            return 'invalid_observation'
    if len(observations) < 2 or len({o['source'] for o in observations}) != len(observations):
        return 'insufficient_observations'
    for obs in observations:
        if obs['network'] != request['network'] or obs['release'] != request['release']:
            return 'wrong_context'
        if obs['synced'] is not True or not 0 <= now - obs['at'] <= FRESHNESS:
            return 'stale_or_unsynced'
        if obs['history'] != approval['history']:
            return 'history_changed'
    if len({o['score'] for o in observations}) != 1:
        return 'inconsistent_score'
    if observations[0]['score'] < request['threshold']:
        return 'before_threshold'
    return 'fixture_only'


def rehearsal():
    request = fixture('fund')
    approval = dict(binding=digest(request), issued=NOW - 5, expires=NOW + 10, history='fixture-A')
    proofs = {k: True for k in PREREQUISITES}

    def tips(score):
        return [dict(source=s, network='fixture-only', release=request['release'], synced=True,
                     at=NOW, history='fixture-A', score=score) for s in FIXTURE_SOURCES]

    results = {}

    def check(name, expected, req=request, auth=approval, facts=proofs, reads=None, **options):
        observed = verdict(req, auth, facts, tips(THRESHOLD) if reads is None else reads, **options)
        require(observed == expected, f'{name} returned {observed}, expected {expected}')
        results[name] = observed

    check('production_network', 'outside_rehearsal', req=dict(request, network='mainnet'))
    check('development_branch', 'unreleased', req=dict(request, rule='never'))
    check('before', 'before_threshold', reads=tips(THRESHOLD - 1))
    check('at', 'fixture_only')
    check('after', 'fixture_only', reads=tips(THRESHOLD + 1))
    check('expired', 'review_expired', now=approval['expires'])
    for k in PREREQUISITES:
        check('revoke_' + k, 'missing_prerequisite', facts={**proofs, k: False})
    for k in request.keys() - {'network', 'rule'}:
        check('change_' + k, 'review_changed', req={**request, k: 'replaced'})
    observations = tips(THRESHOLD)
    check('fractional_score', 'invalid_observation', reads=tips(THRESHOLD + 0.5))
    check('unknown_source', 'invalid_observation', reads=[observations[0], dict(observations[1], source=None)])
    check('one_observation', 'insufficient_observations', reads=observations[:1])
    check('repeated_observation', 'insufficient_observations', reads=observations[:1] * 2)
    for name, patch, reason in [
        ('fork', dict(history='orphaned'), 'history_changed'),
        ('stale', dict(at=NOW - FRESHNESS - 1), 'stale_or_unsynced'),
        ('future', dict(at=NOW + 1), 'stale_or_unsynced'),
        ('sync', dict(synced=False), 'stale_or_unsynced'),
        ('conflict', dict(score=THRESHOLD + 1), 'inconsistent_score'),
        ('network', dict(network='other'), 'wrong_context'),
        ('version', dict(release='mock-unreviewed'), 'wrong_context'),
    ]:
        check(name, reason, reads=[observations[0], {**observations[1], **patch}])
    check('disable_new_funding', 'withdrawn', withdrawn=('fund',))
    recovery = fixture('recover')
    check('no_reuse_for_exit', 'review_changed', req=recovery)
    check('separate_exit', 'fixture_only', req=recovery,
          auth=dict(approval, binding=digest(recovery)), withdrawn=('fund',))
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--json', action='store_true', help='Emit the machine-readable observations')
    parser.add_argument('--matrix', action='store_true', help='Include all 256 action rows in JSON')
    parser.add_argument('--candidate', help='Optional manifest SHA-256 for the report. Never enables an operation.')
    args = parser.parse_args()
    if args.candidate is not None and not re.fullmatch('[a-f0-9]{64}', args.candidate):
        parser.error('Use the exact lower-case manifest SHA-256')
    profile, rows = production()
    synthetic = rehearsal()
    require(read(PROFILE, PROFILE_DIGEST)['automatic_activation'] is False,
            'Production settings changed during rehearsal')
    report = dict(schema='covex.opcode-review.v1', candidate=args.candidate,
                  policy=profile['schema'], policy_sha256=PROFILE_DIGEST, network=profile['network'],
                  automatic_activation=False, pins=profile['pins'], restricted=profile['restricted'],
                  observations=['256 bytes checked against the admission policy and raw insertion table',
                                'Unknown, disabled and historical proof instructions refused for new actions',
                                'Pushed data retained and historical records available for inspection',
                                'Hypothetical thresholds and approvals confined to the synthetic model'],
                  rehearsal=synthetic)
    if args.matrix:
        report['matrix'] = {f'{i:02x}': row for i, row in enumerate(rows)}
    if args.json or args.matrix:
        print(json.dumps(report, indent=2, sort_keys=True))
    else:
        print('Checked 256 byte decisions. All nine branch assignments and new proof locks stay closed.')
        print(f'{len(synthetic)} synthetic checks passed. No activation decision or live operation.')


if __name__ == '__main__':
    try:
        main()
    except (ValueError, KeyError, TypeError, OSError, subprocess.SubprocessError) as error:
        print(f'Readiness review failed. {error}', file=sys.stderr)
        sys.exit(1)
