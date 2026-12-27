#!/usr/bin/env python3
"""Replay opcodeBoundary.test.js inputs against the local, unsigned HTTP planners.

Run as an ordinary Linux user with PostgreSQL tools and user namespaces.
python3 -B scripts/check-opcode-boundaries.py --backend /path/to/covex-backend --engine /path/to/toccata-exec
Uses a new socket-only database and a private network. No configured server,
account, key, signer, signature field, redirect, submit route or relay.
"""
import argparse
import hashlib
import http.client
import json
import os
from pathlib import Path
import socket
import subprocess as sp
import sys
import tempfile
import time

CORPUS = Path(__file__).with_name('opcode-boundaries.json')
HOST = '127.0.0.1'
PORT = 58491


def require(condition, reason):
    if not condition:
        raise RuntimeError(reason)


def post(route, body):
    require(route in ('/script/disassemble', '/covenant/p2sh/prepare-genesis-deploy'), 'Unknown route')
    # Stay below the ordinary three-call-per-second refill rate.
    time.sleep(.35)
    conn = http.client.HTTPConnection(HOST, PORT, timeout=5)
    try:
        conn.request('POST', route, body=json.dumps(body), headers={'Content-Type':'application/json'})
        response = conn.getresponse()
        require(response.status == 200, f'Unexpected HTTP {response.status} for {route}')
        return json.loads(response.read())
    finally:
        conn.close()


def challenge(row, lane):
    script = row[lane]
    byte = row['byte']
    pushed = lane == 'pushed'
    expected = '0063'+('01' if pushed else '')+byte+'6851'
    digest = hashlib.sha256(bytes.fromhex(script)).hexdigest()
    require(script == expected and digest == row[lane+'_sha256'], 'Unexpected script or fixture hash')
    for overlay in (False, True):
        dis = post('/script/disassemble', dict(script_hex=script,toccata=overlay))
        require(dis['toccata'] is overlay and dis['ok'] is True and not dis.get('error') and dis['byte_len'] == len(script)//2,
                'Lost historical inspection')
        tokens = dis['tokens']
        require(len(tokens) == 5 and tokens[2]['offset'] == 2, 'Unexpected branch shape')
        rebuilt = ''.join(f"{token['opcode']:02x}"+(token.get('data_hex') or '') for token in tokens)
        require(rebuilt == script, 'Disassembly changed input bytes')
        if pushed:
            require(tokens[2]['opcode'] == 1 and tokens[2]['data_hex'] == byte, 'Reinterpreted push data')
        else:
            expected_name = 'OpZkPrecompile' if overlay and byte == 'a6' else 'OpUnknown'+str(int(byte,16))
            require(tokens[2]['name'] == expected_name, 'Unexpected released interpretation')

    plan = post('/covenant/p2sh/prepare-genesis-deploy', dict(
        outpoint_hex='21'*32, outpoint_index=0, input_amount=10_000_000,
        stake_sompi=9_000_000, change_sompi=900_000, lock_time=0,
        redeem_hex=script, spender_script_hex='20'+'db'*32+'ac'))
    require(all(plan.get(key) is False for key in ('submit','submitted','broadcast','exec_verified'))
            and not plan.get('wire_hex'), 'Expected an unsigned result only')
    require(plan['success'] is pushed, 'Incorrect preparation for '+lane+' '+byte)
    if pushed:
        require(plan['version'] == 1 and len(plan['covenant_id']) == len(plan['sighash']) == 64,
                'Positive control did not reach unsigned output binding')
    else:
        require('0x'+byte in plan['reason'] and 'at byte 2' in plan['reason']
                and not any(k in plan for k in ('sighash','covenant_id','covenantId')),
                'Missing admission refusal for '+byte)
    print(byte, lane, digest, 'unsigned control' if pushed else 'rejected at byte 2')


def private():
    require(os.geteuid() == 0 and os.readlink('/proc/self/ns/net') != os.environ['OP2_PARENT']
            and Path.cwd().name.startswith('covex-op2-') and Path(os.environ['PGHOST']) == Path.cwd(),
            'Missing private network or database')
    sp.run(['ip','link','set','lo','up'],check=True)
    require({name for _,name in socket.if_nameindex()} == {'lo'} and not sp.check_output(['ip','route']).strip(),
            'Loopback only')
    env = dict(PATH='/usr/bin:/bin', HOME=str(Path.cwd()), TMPDIR=str(Path.cwd()),
               COVEX_TOCCATA_EXEC=os.environ['OP2_ENGINE'], BIND_ADDR=f'{HOST}:{PORT}',
               KASPA_WRPC_URL='ws://127.0.0.1:58492', RUST_LOG='error',
               DATABASE_URL=f'postgresql://op2_fixture@localhost:58493/postgres?host={Path.cwd()}')
    with open('api.log','wb') as log:
        proc = sp.Popen([os.environ['OP2_BACKEND']],env=env,stdout=log,stderr=log)
        try:
            for _ in range(120):
                require(proc.poll() is None, 'Local API failed to start')
                try:
                    with socket.create_connection((HOST,PORT),timeout=.25):
                        break
                except ConnectionRefusedError:
                    time.sleep(.1)
            else:
                raise RuntimeError('Local API startup timeout')
            rows = json.loads(CORPUS.read_text())
            require([row['byte'] for row in rows] == ['a6','db','dc','dd','e0','e1','e2','e3','e4','e5'],
                    'Unexpected coverage')
            for row in rows:
                for lane in ('blocked','pushed'):
                    challenge(row,lane)
            print('40 exact disassemblies, 10 refusals and 10 unsigned push controls. No submission.')
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except sp.TimeoutExpired:
                proc.kill()
                proc.wait()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--backend',required=True,type=Path)
    parser.add_argument('--engine',required=True,type=Path)
    args = parser.parse_args()
    require(os.geteuid() != 0,'Use an unprivileged user')
    pg = Path(sp.check_output(['pg_config','--bindir'],text=True).strip())
    backend, engine = (f.resolve(strict=True) for f in (args.backend,args.engine))
    for label,path in [('backend',backend),('engine',engine),('corpus',CORPUS)]:
        print(label, hashlib.sha256(path.read_bytes()).hexdigest(), flush=True)
    with tempfile.TemporaryDirectory(prefix='covex-op2-',dir='/tmp') as tmp:
        env = dict(PATH=f'{pg}:/usr/bin:/bin', HOME=tmp, PGHOST=tmp, PGPORT='58493', LC_ALL='C',
                   OP2_PARENT=os.readlink('/proc/self/ns/net'),OP2_BACKEND=str(backend),OP2_ENGINE=str(engine))

        def postgres(*args):
            sp.run(args,env=env,cwd=tmp,check=True,stdout=sp.DEVNULL)

        postgres('initdb','-U','op2_fixture','-D','db','-A','trust','--locale=C','-E','UTF8')
        postgres('pg_ctl','-D','db','-l','pg.log','-o',f"-h '' -p 58493 -k {tmp}",'-w','start')
        try:
            sp.run(['unshare','--user','--map-root-user','--net',sys.executable,'-IB',
                    str(Path(__file__).resolve()),'--private'],cwd=tmp,env=env,check=True)
        finally:
            postgres('pg_ctl','-D','db','-m','fast','-w','stop')


if __name__ == '__main__':
    private() if sys.argv[1:] == ['--private'] else main()
