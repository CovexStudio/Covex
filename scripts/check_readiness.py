#!/usr/bin/env python3
"""Exercise the local release barriers and emit supporting evidence. Never grants approval."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'deploy'))
import release_set
sys.path.pop(0)

FUTURE = {'vProg.proofForValue','vProg.deposit','vProg.publishForValue','vProg.settlement','vProg.withdrawal'}
SCRIPTS = {'OpSphincs','OpSigHash','OpWotsC','OpBlake2s','OpFieldAdd','OpFieldSub','OpFieldMul',
           'OpMerkleFold','OpFieldDefine','OpZkPrecompile.newFunding'}
REQUIRED = {'wallet','input_order','account','exit','proof','availability','checkpoint','review','activation','fee'}
MOCK = {'environment':'disposable','version':2,'guest':'example-a','cost':12459,
        'provider':'online','wallet_version':3,'review_version':2,'fresh':True,'operation':'reserve'}


def require(test, message):
    if not test:
        raise ValueError(message)


def digest(raw):
    return sha256(raw).hexdigest()


def fixture_only(config, evidence):
    # This fixture can never represent a real network or an executable operation.
    return (config == MOCK and all(type(value) is type(MOCK[key]) for key,value in config.items())
            and set(evidence) == REQUIRED and all(value is True for value in evidence.values()))


def rehearse():
    checks = {}
    evidence = {k: True for k in REQUIRED}
    with tempfile.TemporaryDirectory() as name:
        d = Path(name)
        for key,body in {'old':{'version':1,'guest':'example-previous','bytes':'01db'},
                         'pending':{'id':'synthetic-1','state':'unknown','quote':12459},
                         'recovery':{'version':1,'history':['reserved']}}.items():
            (d/key).write_text(json.dumps(body))
        previous = {f.name:f.read_bytes() for f in d.iterdir()}
        config = d/'config'
        config.write_text(json.dumps({'version':1,'mode':'inspect'}))
        original = config.read_bytes()
        def step(key, profile, facts, expected=False):
            tmp = d/'next'
            tmp.write_text(json.dumps(profile))
            tmp.replace(config)
            eligible = fixture_only(json.loads(config.read_text()),facts)
            require(eligible is expected,'Wrong fixture result at '+key)
            checks[key] = 'fixture_only' if eligible else 'denied'
        step('old',json.loads(original),evidence)
        step('upgrade',MOCK,evidence,True)
        for key,value in dict(version=1,guest='another',cost=12460,provider='offline',wallet_version=2,
                              fresh=False,operation='pay',environment='mainnet',enabled=True,
                              public_status='activated',branch='pq').items():
            step('changed_'+key,{**MOCK,key:value},evidence)
        for key in sorted(evidence):
            step('revoked_'+key,MOCK,{**evidence,key:False})
        step('rollback',json.loads(original),evidence)
        require(config.read_bytes()==original and all((d/k).read_bytes()==v for k,v in previous.items()),
                'Rollback modified prior activity')
        require(json.loads((d/'pending').read_bytes())['state']=='unknown','Lost pending reservation')
    return checks


def check(*cmd):
    return json.loads(subprocess.check_output(cmd,cwd=ROOT,timeout=90))


def rehearse_workspace():
    """Apply a synthetic review to the shipped model and recover its pending kit after rollback."""
    gate = runpy.run_path(str(ROOT/'scripts/check-opcode-policy.py'))
    runner = ['node', 'frontend/scripts/check-vprog-rollback.mjs']
    checker = ROOT/'frontend/src/lib/treasuryExit.py'

    def restart(phase, files):
        raw = json.dumps(files).encode()
        return json.loads(subprocess.check_output([*runner, phase], cwd=ROOT, input=raw, timeout=15))

    def independent(raw, history, state):
        result = json.loads(subprocess.check_output(
            [sys.executable, '-I', '-S', str(checker), '-', '--expect-history', history],
            input=raw.encode(), env={}, timeout=10))
        require(result['ok'] and result['historyMatched'], 'Independent history mismatch')
        for key in ('exit', 'available', 'reserved', 'recipient', 'fees', 'proofCosts',
                    'payee', 'pending', 'receipts', 'realSettlement'):
            require(result[key] == state[key], 'Recovery disagreement on '+key)
        require(state['realSettlement'] is False, 'Synthetic receipt claimed settlement')
        return result

    with tempfile.TemporaryDirectory() as name:
        root = Path(name)
        initial = check(*runner, 'prepare')
        request = dict(initial['binding'], network='fixture-only', release='mock-reviewed-v1',
                       rule='threshold', threshold=gate['THRESHOLD'], operation='reserve',
                       provider='local-model', wallet='fixture-w1')
        now = gate['NOW']
        review = dict(binding=gate['digest'](request), issued=now-1, expires=now+10,
                      history=request['history'])
        proofs = {k: True for k in gate['PREREQUISITES']}
        tips = [dict(source=source, network=request['network'], release=request['release'],
                     synced=True, at=now, history=request['history'], score=request['threshold'])
                for source in ('fixture-one', 'fixture-two')]
        policy = root/'profile'
        previous = json.dumps({'version':1, 'operations':[]})
        policy.write_text(previous)
        for key in ('legacy', 'draft'):
            (root/key).write_text(initial[key])

        def read(keys):
            return {key:(root/key).read_text() for key in keys}

        checks = {}
        def decide(label, expected, *, req=request, facts=proofs, observations=tips):
            profile = json.loads(policy.read_text())
            withdrawn = () if profile == {'version':2, 'operations':['reserve']} else ('reserve',)
            result = gate['verdict'](req, review, facts, observations, withdrawn=withdrawn, workspace=request)
            require(result == expected, label+' returned '+result+', expected '+expected)
            checks[label] = result

        decide('before_upgrade', 'withdrawn')
        policy.write_text(json.dumps({'version':2, 'operations':['reserve']}))
        for key, value in dict(program='other', fee=request['fee']+1, history='fork',
                               wallet='older', provider='offline', operation='pay',
                               inputs=list(reversed(request['inputs'])), output='other').items():
            decide('changed_'+key, 'review_changed', req={**request, key:value})
        decide('stale_tip', 'stale_or_unsynced',
               observations=[tips[0], dict(tips[1], at=now-gate['FRESHNESS']-1)])
        decide('fork', 'history_changed', observations=[tips[0], dict(tips[1], history='fork')])
        decide('upgrade', 'fixture_only')
        result = restart('upgrade', read(('legacy','draft')))
        for key in ('project', 'pending'):
            (root/key).write_text(result[key])
        protected = {k:initial[k] for k in ('legacy','draft')}
        protected.update({k:result[k] for k in ('project','pending')})
        for key in sorted(proofs):
            decide('revoked_'+key, 'missing_prerequisite', facts={**proofs, key:False})
        policy.write_text(previous)
        decide('rollback', 'withdrawn')
        require(policy.read_text() == previous and read(protected) == protected, 'Rollback changed saved files')
        recovered = restart('recover', dict(read(protected), history=result['history']))
        wait = independent(protected['pending'], result['history'], recovered['wait'])
        observed = recovered['observed']
        observed_history = json.loads(observed)['checksum']
        received = independent(observed, observed_history, recovered['received'])
        require(read(protected) == protected, 'Reconciliation modified the original files')
        require(set(recovered['denied']) == FUTURE and wait['exit'] == 'wait' and
                received['exit'] == 'received' and wait['pending'] is not None and
                received['pending'] is None, 'Operation denial or pending state lost')
        return dict(checks=checks, protected=sorted(protected), binding=review['binding'],
                    pending_history=result['history'], observed_history=observed_history,
                    pending={k:wait[k] for k in ('exit','reserved','fees','proofCosts')},
                    observed={k:received[k] for k in ('exit','recipient','fees','proofCosts')},
                    denied_actions=recovered['denied'], realSettlement=False)


def collect(sources=None):
    py = sys.executable
    cmd = [py,'-B','scripts/review_protocol.py']
    if sources:
        cmd.extend(['--sources',*map(str,sources)])
    reference = check(*cmd)
    op = check(py,'-B','scripts/check-opcode-policy.py','--json','--matrix')
    vp = check('node','frontend/scripts/check-vprog-denials.mjs')
    require(reference['eligible_for_new_value'] is False and
            all(r['automatic_activation'] is False for r in (reference,op,vp)),'Automatic activation detected')
    require(set(op['restricted'])==SCRIPTS and set(vp['restricted'])==FUTURE,'Unexpected scope')
    require(len(op['matrix'])==256 and op['network']=='mainnet','Incomplete action map')
    rows = {**op['restricted'], **vp['restricted']}
    for key,item in rows.items():
        require(item['enabled_for_new_value'] is False and all(
            isinstance(item[n],str) and item[n].strip() for n in ('observed','owner','next_check')),
            'Unresolved or unsafe capability '+key)
    return dict(automatic_activation=False, restricted=rows, reference=reference,
                opcodes=op, program=vp, rollback=rehearse(), workspace_rollback=rehearse_workspace())


def private_record(root, name, expected=None):
    """Read fixed private files only. Keep the content out of the report."""
    path = root/(name+'.json')
    require(path.is_file() and not path.is_symlink(), 'Missing private '+name)
    raw = path.read_bytes()
    if expected is not None:
        require(digest(raw) == expected, 'Private '+name+' digest mismatch')
    record = release_set.parse(raw)
    require(type(record) is dict, 'Invalid private '+name)
    return record, digest(raw)


def candidate_inputs(root, stage, manifest):
    pins = manifest.get('revisions')
    require(type(pins) is dict and set(pins) == set(release_set.REPOS), 'Invalid release source pins')
    binding = {'revisions':pins}

    def pinned(name):
        key = name+'_sha256'
        expected = manifest.get(key)
        require(type(expected) is str and expected, 'Missing '+name+' digest')
        record, binding[key] = private_record(root, name, expected)
        return record

    inventory = pinned('inventory')
    settings = pinned('configuration')
    tools = pinned('toolchain')
    require(inventory.get('source') == pins, 'Source pins differ from the inventory')
    # Reuse the promotion checks for build stamps, archive, wallet and current
    # roadmap assets. Do not execute staged programs or consume CI approvals.
    actual = release_set.release(stage, pins)
    require(type(inventory.get('version')) is int and type(inventory.get('protocol')) is int
            and inventory == actual, 'Staged files differ from the frozen inventory')
    for compiler in ('silverc','argentc'):
        require(tools.get(compiler+'_sha256') == actual['files']['bin/'+compiler],
                'Toolchain compiler digest mismatch for '+compiler)

    flags = settings.get('enabled_for_new_value')
    require(set(settings) == {'network','protocol_version','scope','automatic_activation','enabled_for_new_value'}
            and settings['network'] == 'mainnet' and settings['scope'] == 'local-preview-only'
            and type(settings['protocol_version']) is int and settings['protocol_version'] == actual['protocol']
            and settings['automatic_activation'] is False
            and type(flags) is dict and set(flags) == SCRIPTS | FUTURE
            and all(value is False for value in flags.values()), 'Invalid release configuration')
    return binding


def report_for_candidate(directory, sources, *, stage=None):
    """Bind the clean source and paired staged release before and after the checks."""
    require(sources is not None and len(sources) == 2, 'Supply both reviewed source trees for a candidate report')
    require(stage is not None, 'Supply --stage for a candidate report')
    root, stage = Path(directory), Path(stage)
    require(not root.is_symlink() and not stage.is_symlink() and root.is_dir() and stage.is_dir(),
            'Use real review and staging directories')
    root, stage = root.resolve(strict=True), stage.resolve(strict=True)
    require(not root.is_relative_to(ROOT) and not stage.is_relative_to(ROOT)
            and not root.is_relative_to(stage) and not stage.is_relative_to(root),
            'Keep staging and private records separate and outside the checkout')
    metadata, identity = private_record(root, 'manifest')

    def clean():
        def git(*args):
            return subprocess.check_output(['git',*args],cwd=ROOT,text=True).strip()
        require(not git('status','--porcelain','--untracked-files=all'),'Use clean sources')
        binding = candidate_inputs(root, stage, metadata)
        require(git('rev-parse','HEAD') == binding['revisions']['Covex'], 'Wrong source candidate')
        require(private_record(root, 'manifest')[1] == identity,'Manifest changed')
        return binding

    binding = clean()
    data = collect(sources)
    require(clean() == binding, 'Release inputs changed during review')
    reports=root/'evidence'
    require(not reports.is_symlink() and reports.is_dir(),'Missing private evidence directory')
    proof=reports/'protocol-observations.json'
    summary=reports/'readiness.json'
    require(not proof.exists() and not summary.exists(),'Keep prior observations immutable')
    body=json.dumps(dict(candidate=identity,release_inputs=binding,**data),indent=2,sort_keys=True).encode()+b'\n'
    with proof.open('xb') as stream:
        stream.write(body)
    rows={key:dict(**item,evidence='evidence/'+proof.name,sha256=digest(body))
          for key,item in data['restricted'].items()}
    report=dict(id='READINESS',candidate=identity,automatic_activation=False,
                route='https://covex.studio/roadmap',scope='local-preview-only',restricted=rows)
    with summary.open('x') as stream:
        stream.write(json.dumps(report,indent=2,sort_keys=True)+'\n')
    return dict(candidate=identity,sha256=digest(summary.read_bytes()),approval=False)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--sources',nargs=2,type=lambda s:Path(s).resolve(strict=True))
    parser.add_argument('--candidate-directory')
    parser.add_argument('--stage', type=Path, help='Paired staging tree for --candidate-directory')
    args=parser.parse_args()
    if args.candidate_directory is not None:
        print(json.dumps(report_for_candidate(args.candidate_directory,args.sources,stage=args.stage)))
    elif args.stage is not None:
        parser.error('--stage requires --candidate-directory')
    else:
        print(json.dumps(collect(args.sources),indent=2,sort_keys=True))


if __name__ == '__main__':
    try:
        main()
    except (ValueError,TypeError,KeyError,AttributeError,OSError,subprocess.SubprocessError) as err:
        print('Readiness blocked:',err,file=sys.stderr)
        sys.exit(1)
