#!/usr/bin/env python3
"""O5. Restore only a generated fixture. Never accepts a DSN, dump, target or user data."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import subprocess as sp
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
API = ROOT / 'backend/target/release/covex-backend'
PORT = 58485


def require(test, message):
    if not test:
        raise RuntimeError(message)


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def exercise(tmp, candidate, previous):
    # The only socket this PostgreSQL instance will accept is inside the new 0700 directory.
    pg = Path(sp.check_output(['pg_config', '--bindir'], text=True).strip())
    env = dict(PATH=f'{pg}:/usr/bin:/bin', HOME=str(tmp), PGHOST=str(tmp),
               PGPORT=str(PORT), PGUSER='restore_lab', PGDATABASE='postgres', LC_ALL='C')
    def run(*cmd, **kwargs):
        return sp.check_output(cmd, cwd=tmp, env=env, text=True, timeout=60, **kwargs).strip()

    psql = ['psql','-XAtq','-v','ON_ERROR_STOP=1','-w']
    def sql(statement, db='postgres'):
        return run(*psql, '-d', db, '-c', statement)

    run('initdb', '-U', 'restore_lab', '-D', 'db', '-A', 'trust', '--locale=C', '-E', 'UTF8')
    run('pg_ctl', '-D', 'db', '-l', 'pg.log', '-o', f"-h '' -p {PORT} -k {tmp}", '-w', 'start')
    try:
        # No worker credentials, relay endpoints or real accounts are available.
        def boot(binary, phase):
            with (tmp/'api.log').open('wb') as out:
                api = sp.Popen([str(binary)], cwd=tmp, env=dict(env, BIND_ADDR='127.0.0.1:58487',
                    DATABASE_URL=f'postgresql://restore_lab@localhost:{PORT}/postgres?host={tmp}',
                    KASPA_WRPC_URL='ws://127.0.0.1:58488', RUST_LOG='error'), stdout=out, stderr=out)
                try:
                    for _ in range(120):
                        require(api.poll() is None, f'{phase} failed to start: {(tmp / "api.log").read_text()[-320:]}')
                        try:
                            with socket.create_connection(('127.0.0.1',58487),timeout=.2):
                                break
                        except OSError:
                            time.sleep(.15)
                    else:
                        raise RuntimeError('No private API listener')
                finally:
                    api.terminate()
                    api.wait(12)
        if previous:
            boot(previous, 'Pre-upgrade')
            require(sql("SELECT max(version) FROM app._sqlx_migrations") == '32',
                    'Expected the schema before exact output storage')
            sql("""INSERT INTO app.covenants(tx_id,address,amount_kaspa,network)
                VALUES ('legacy:0','legacy',1.00000005,'mainnet');
                INSERT INTO app.p2sh_covenants
                VALUES ('legacy','mainnet','legacy','aa20ff87','singlesig',100000005,0,'owner',NULL,100);""")
        boot(candidate, 'Upgrade')
        if previous:
            require(sql("SELECT deploy_amount_sompi IS NULL FROM app.covenants WHERE tx_id='legacy:0'") == 't',
                    'Migration invented a precise legacy value')
            sql("""INSERT INTO app.covenants(tx_id,address,amount_kaspa,deploy_amount_sompi,network)
                VALUES ('exact:0','exact',90071992.54740993,9007199254740993,'mainnet')""")
            boot(previous, 'Rollback')
            sql("""INSERT INTO app.covenants(tx_id,address,amount_kaspa,network)
                VALUES ('rollback:0','legacy',0.00000001,'mainnet')""")
            boot(candidate, 'Re-upgrade')
            require(sql("SELECT count(*) FROM app.covenants WHERE deploy_amount_sompi IS NULL") == '2',
                    'Legacy or rollback write was lost or assigned an unproven amount')
            require(sql("SELECT deploy_amount_sompi FROM app.covenants WHERE tx_id='exact:0'") == '9007199254740993',
                    'Rollback changed the exact deployment amount')
            require(sql("SELECT amount_sompi FROM app.p2sh_covenants WHERE tx_id='legacy'") == '100000005',
                    'Rollback damaged the original recovery evidence')
        require(sql('show listen_addresses') == '', 'Unexpected listener')
        web = tmp/'published'
        web.mkdir()
        page = web/'index.html'
        page.write_text('<!doctype html><title>Local restore fixture</title><p>View terms</p>')
        digest = sha(page)
        sql(f"""BEGIN;
          INSERT INTO app.payments(tx_id,from_address,to_address,amount_sompi,tier,network,status)
            VALUES (repeat('1',64),'payer','recipient',4200000001,'PRO','mainnet','pending'),
                   (repeat('2',64),'holder','recipient',1000000000,'BUILDER','mainnet','confirmed');
          INSERT INTO app.accounts(address,tier,payment_tx_id,network,deployments_used)
            VALUES ('holder','BUILDER',repeat('2',64),'mainnet',1);
          INSERT INTO app.generated_uis(covenant_id,owner_address,tier,ui_html,slug,revision,content_digest)
            VALUES (repeat('3',64),'holder','BUILDER','{page.read_text()}','restore-fixture',7,'{digest}');
          COMMIT;""")
        tables = ['payments','accounts','generated_uis','covenants','p2sh_covenants']
        def capture(database):
            return {t:sql('SELECT row_to_json(r)::text FROM app.'+t+' r ORDER BY 1',database) for t in tables}
        expected = capture('postgres')
        # A writer survives the start of the consistent snapshot but is stopped before commit.
        writer = sp.Popen([*psql,'-c',"""BEGIN;
          UPDATE app.payments SET status='confirmed' WHERE tx_id=repeat('1',64);
          UPDATE app.accounts SET deployments_used=2;
          DELETE FROM app.generated_uis;
          SELECT pg_sleep(120); COMMIT;"""], cwd=tmp,env=dict(env,PGAPPNAME='interrupted_writer'),
          stdout=sp.DEVNULL,stderr=sp.DEVNULL,start_new_session=True)
        try:
            for _ in range(100):
                if sql("SELECT count(*) FROM pg_stat_activity WHERE application_name='interrupted_writer' AND wait_event='PgSleep'") == '1':
                    break
                time.sleep(.05)
            else:
                raise RuntimeError('Failed to reach interrupted write')
            run('pg_dump','--no-owner','--no-privileges','--format=custom','-f','backup.dump')
            backup = tmp/'backup.dump'
            backup_hash = sha(backup)
            shutil.copytree(web,tmp/'backup-web')
            run('pg_restore','--list','backup.dump')
            start = time.monotonic()
            os.killpg(writer.pid, signal.SIGKILL)
            writer.wait(timeout=10)
        finally:
            if writer.poll() is None:
                writer.kill()
                writer.wait(timeout=5)
        require(capture('postgres') == expected, 'Unexpected committed data after interruption')
        require(sha(backup)==backup_hash, 'Unverified archive')
        run('createdb','restored')
        run('pg_restore','--exit-on-error','--single-transaction','--no-owner','--no-privileges',
            '-d','restored','backup.dump')
        sql('REINDEX DATABASE restored', 'restored')
        shutil.copytree(tmp/'backup-web',tmp/'restored-web')
        restored = tmp/'restored-web/index.html'
        require(capture('restored')==expected, 'Restore changed committed rows')
        require(sha(restored)==digest and sql("SELECT content_digest FROM app.generated_uis WHERE revision=7",'restored')==digest,
                'Restore changed publication')
        require(sql("SELECT count(*) FROM app.payments WHERE status='pending' AND amount_sompi=4200000001",'restored')=='1',
                'Missing unresolved receipt')
        require(sql("SELECT count(*) FROM app.accounts WHERE payment_tx_id=repeat('2',64) AND deployments_used=1",'restored')=='1',
                'Credit not unique')
        duration = time.monotonic()-start
        restored.write_text('substituted')
        require(sha(restored)!=digest, 'Substituted public file matched')
        print(json.dumps(dict(binary=sha(candidate),previous=sha(previous) if previous else None,
            verified_version_switches=3 if previous else 0,backup=backup_hash,publication=digest,elapsed_seconds=round(duration,3),
            committed_rows_lost=0,pending=1,credited_once=1,files=1,interrupted_write='rolled back',
            substituted_file='rejected',scope='synthetic local PostgreSQL only'),sort_keys=True))
    finally:
        run('pg_ctl','-D','db','-m','fast','-w','stop')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--candidate', type=Path, default=API)
    parser.add_argument('--previous', type=Path)
    args = parser.parse_args()
    require(os.geteuid()!=0 and {name for _,name in socket.if_nameindex()}=={'lo'}
            and not sp.check_output(['ip','route','list']).strip() and args.candidate.is_file() and (args.previous is None or args.previous.is_file()),
            'Requires a non-root isolated loopback namespace and local release binary')
    with tempfile.TemporaryDirectory(prefix='covex-restore-', dir='/tmp') as tmp:
        exercise(Path(tmp), args.candidate.resolve(), args.previous.resolve() if args.previous else None)
