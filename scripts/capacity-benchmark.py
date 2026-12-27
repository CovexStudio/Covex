#!/usr/bin/env python3
"""Exercise only an isolated local Covex release, with a new private Unix-socket PostgreSQL cluster."""
import argparse
import asyncio
from collections import Counter
import datetime
import hashlib
import http.client
import json
import math
import multiprocessing as mp
import psutil
import os
from pathlib import Path
import resource
import shutil
import signal
import subprocess as sp
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
BINARY = ROOT / 'backend/target/release/covex-backend'
STAGES = (10, 50, 100, 250, 500, 1000, 2000, 5000, 10000)
PORT = 58491
SQL = ROOT / 'scripts/capacity-seed.sql'
CLOCK = time.perf_counter
BIND = '127.0.0.1'


def memory():
    return {k: int(v.split()[0]) // 1024 for k, v in
            (line.split(':', 1) for line in Path('/proc/meminfo').read_text().splitlines())}


def sql(statement):
    return sp.check_output(['psql', '-XAtq', '-v', 'ON_ERROR_STOP=1', '-w'],
                           input=statement, text=True, timeout=180).strip()


def probe(path):
    conn = http.client.HTTPConnection(BIND, PORT, timeout=5)
    try:
        conn.request('GET', path)
        response = conn.getresponse()
        if os.environ.get('LAB_WRITES') == '1' and response.status != 200:
            raise RuntimeError(f'Unexpected HTTP status {response.status} for synthetic activity')
        return json.loads(response.read())
    finally:
        conn.close()


def funded_path(key):
    return '/covenants?network=mainnet&limit=100&state=funded&class=' + key + ('&include_raw=1' if key == 'interactive' else '')


def validate(key, data, txid):
    if 'error' in data:
        return False
    if key in ('interactive', 'indexed'):
        rows = data.get('covenants', [])
        return (len(rows) == 100 and data.get('total') == (390 if key == 'interactive' else 24610)
                and all(row.get('interactive') is (key == 'interactive') for row in rows))
    if key == 'detail':
        return data.get('covenant', {}).get('tx_id') == txid
    if key == 'actions':
        return data.get('covenant_id') == txid and len(data.get('actions', [])) == 11
    if key == 'feed':
        return len(data.get('events', [])) == 25 and data.get('total') == 1000000
    return len(data.get('covenants', [])) == 25 and data.get('total') == 100000


def request(index):
    txid = f'{1 + ((index * 7919) % 100000):064x}'
    if os.environ.get('LAB_EXPLORER') == '1':
        if index % 4 == 0:
            return 'feed', '/events?network=mainnet&limit=25', txid
        if index % 4 == 1:
            return 'list', '/covenants?network=mainnet&limit=25', txid
        path = '/covenants/' + txid
        return ('actions', path + '/actions', txid) if index % 2 else ('detail', path, txid)
    if index % 50 == 0:
        return 'feed', '/events?network=mainnet&limit=25', txid
    if index % 50 == 25:
        return 'list', '/covenants?network=mainnet&limit=25', txid
    path = '/covenants/' + txid
    return ('actions', path + '/actions', txid) if index % 2 else ('detail', path, txid)


def run_private():
    if (os.geteuid() != 0 or os.readlink('/proc/self/ns/net') == os.environ['LAB_ORIGINAL_NETNS']
            or not Path.cwd().name.startswith('covex-capacity-')
            or Path(os.environ['PGHOST']).resolve() != Path.cwd()):
        raise RuntimeError('Private network namespace and private socket directory required')
    sp.run(['ip', 'link', 'set', 'lo', 'up'], check=True)
    if {link['ifname'] for link in json.loads(sp.check_output(['ip','-j','link']))} != {'lo'} or sp.check_output(['ip','route']).strip():
        raise RuntimeError('Loopback-only network required')
    resource.setrlimit(resource.RLIMIT_NOFILE, (32768, resource.getrlimit(resource.RLIMIT_NOFILE)[1]))
    env = dict(os.environ, BIND_ADDR=f'{BIND}:{PORT}', DATABASE_URL=(
        f"postgresql://capacity_fixture@localhost:{os.environ['PGPORT']}/postgres?host={Path.cwd()}"),
        KASPA_WRPC_URL='ws://127.0.0.1:58492', RUST_LOG='error')
    if os.environ.get('LAB_WRITES') == '1':
        import runpy
        experiment = runpy.run_path(str(ROOT / 'scripts/capacity-writes.py'))
        experiment['run'](env, BINARY, sql, probe)
        return
    with open('api.log', 'wb') as log:
        proc = sp.Popen([str(BINARY)], env=env, stdout=log, stderr=log)
        try:
            for _ in range(100):
                if proc.poll() is not None:
                    # No credentials are inherited and all fixture URLs are local.
                    raise RuntimeError('Local API boot failed. ' + Path('api.log').read_text()[-450:])
                try:
                    probe('/events?limit=1')
                    break
                except OSError:
                    time.sleep(.15)
            else:
                raise RuntimeError('API did not start')
            if os.environ.get('LAB_TRANSITIONS') == '1':
                suite = dict(os.environ, COVEX_FIXTURE_REPLAY_URL=f'http://{BIND}:{PORT}')
                sp.run([suite['LAB_NODE'], str(ROOT/'scripts/critical-execution.mjs'), 'transitions'],
                       cwd=ROOT/'frontend', env=suite, check=True, timeout=90)
                return
            if os.environ.get('LAB_AUTHOR') == '1':
                suite = dict(os.environ, COVEX_API=f'http://{BIND}:{PORT}')
                sp.run([suite['LAB_NODE'], 'scripts/check-author-compile.mjs'],
                       cwd=ROOT/'frontend', env=suite, check=True, timeout=420)
                return
            if os.environ.get('LAB_COMPILER') == '1':
                # The only client address is loopback, from the isolated namespace.
                suite = dict(os.environ, COVEX_API=f'http://{BIND}:{PORT}',
                             COVEX_LIVE_COMPILE='1', RUN_LIVE_COMPILE='1',
                             COVEX_SILVERC=os.environ['SILVERC_PATH'])
                sp.run([suite['LAB_NODE'], str(ROOT/'scripts/critical-execution.mjs'), 'compiler'],
                       cwd=ROOT/'frontend', env=suite, check=True, timeout=360)
                return
            if os.environ.get('LAB_STUDIO') == '1':
                sp.run([os.environ['LAB_NODE'], 'scripts/check-logic-studio.mjs'],
                       cwd=ROOT/'frontend', check=True, timeout=160)
                return
            print('Private API ready. Loading isolated history.', flush=True)
            start = CLOCK()
            sql("SET covex.capacity_lab='yes';\n" + SQL.read_text())
            print(f'Fixture prepared in {CLOCK()-start:.1f}s', flush=True)
            for i in [0, 1, 2, 3, 25]:
                key, path, txid = request(i)
                data = probe(path)
                if not validate(key, data, txid):
                    raise RuntimeError(f'Unexpected {key} fixture result {list(data)} {data.get("total")}')
            run_benchmark(proc)
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except sp.TimeoutExpired:
                proc.kill()
                proc.wait()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--save', action='store_true', help='save mode-specific metrics under docs/capacity/')
    parser.add_argument('--smoke', action='store_true', help='short validation run with the full fixture')
    parser.add_argument('--explorer', action='store_true', help='compare a list-heavy mix before and after a lab index')
    parser.add_argument('--studio', action='store_true', help='run browser scenarios against isolated API instead of generating traffic')
    parser.add_argument('--activity', action='store_true', help='run fixed-rate traffic and a funded Explorer index rehearsal')
    parser.add_argument('--without-index', action='store_true', help='measure --activity with the stock migrations only')
    parser.add_argument('--compiler', action='store_true', help='exercise HTTP compiler tests against an isolated API')
    parser.add_argument('--writes', action='store_true', help='bounded isolated SQL writes, feed reads and API restart')
    parser.add_argument('--legacy-activity', action='store_true', help='compare the previous activity SQL in --writes')
    parser.add_argument('--transitions', action='store_true', help='check v0 and v1 transitions against the local replay engines')
    parser.add_argument('--authoring', action='store_true', help='Drive Build against an isolated compiler and database')
    args = parser.parse_args()
    if args.authoring and sum(vars(args).values())!=1:
        parser.error('Use --authoring alone')
    if args.transitions and sum(vars(args).values()) != 1:
        parser.error('Use --transitions alone')
    if args.legacy_activity and not args.writes:
        parser.error('Use --legacy-activity with --writes')
    if args.writes and any([args.studio,args.compiler,args.smoke,args.explorer,args.activity,args.without_index]):
        parser.error('Use --writes alone or with --save')
    if args.writes:
        os.sched_setaffinity(0, {max(os.sched_getaffinity(0))})
        os.nice(max(0, 12 - os.nice(0)))
    if args.compiler and any([args.studio,args.save,args.smoke,args.explorer,args.activity,args.without_index]):
        parser.error('Use --compiler alone')
    if args.without_index and not args.activity:
        parser.error('Use --without-index with --activity')
    if args.activity and (args.studio or args.explorer or args.smoke):
        parser.error('Use --activity alone or with --save')
    if args.studio and (args.save or args.smoke or args.explorer):
        parser.error('Use --studio alone')
    if args.smoke and args.save:
        parser.error('A smoke run cannot replace the report')
    if not BINARY.is_file() or os.geteuid() == 0:
        parser.error('Build the release first and run as a regular Linux user')
    if memory()['MemAvailable'] < 5000 or shutil.disk_usage('/tmp').free < 6*1024**3:
        parser.error('Need at least 5000 MiB of available RAM and 6 GiB free under /tmp')
    pg = Path(sp.check_output(['pg_config', '--bindir'], text=True).strip())
    with tempfile.TemporaryDirectory(prefix='covex-capacity-', dir='/tmp') as tmp:
        # Never pass in credentials, DSNs, proxy settings or the actual home directory.
        env = dict(PATH=f'{pg}:/usr/bin:/bin', HOME=tmp, PGHOST=tmp, PGPORT='58493',
                   PGUSER='capacity_fixture', PGDATABASE='postgres', LC_ALL='C',
                   LAB_ORIGINAL_NETNS=os.readlink('/proc/self/ns/net'),
                   LAB_WRITES=str(int(args.writes)), LAB_LEGACY_ACTIVITY=str(int(args.legacy_activity)),
                   LAB_SMOKE=str(int(args.smoke)), LAB_NO_INDEX=str(int(args.without_index)),
                   LAB_ACTIVITY=str(int(args.activity)), LAB_EXPLORER=str(int(args.explorer or args.activity)))
        if args.compiler or args.authoring:
            node = shutil.which('node')
            silverc = Path(os.environ.get('SILVERC_PATH') or shutil.which('silverc') or '')
            expected = '1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f'
            if not node or not silverc.is_file() or hashlib.sha256(silverc.read_bytes()).hexdigest()!=expected:
                parser.error('Configure Node and SILVERC_PATH pointing at the pinned silverc binary')
            env.update(LAB_COMPILER='1', LAB_NODE=node, SILVERC_PATH=str(silverc.resolve()))
            if args.authoring:
                env.update(LAB_AUTHOR='1',PLAYWRIGHT_BROWSERS_PATH=os.environ.get('PLAYWRIGHT_BROWSERS_PATH', str(Path.home()/'.cache/ms-playwright')))
                for key in ('ENGINES','WEBKIT_EXECUTABLE_PATH','COVEX_REPORTS','FRONTEND_DIST'):
                    if key in os.environ:
                        env[key]=os.environ[key]
        if args.transitions:
            node = shutil.which('node')
            engine = os.environ.get('COVEX_TOCCATA_REPLAY2') or shutil.which('toccata-replay2')
            legacy = os.environ.get('COVEX_TOCCATA_EXEC') or shutil.which('toccata-exec')
            if not node or not all(path and Path(path).is_file() and os.access(path, os.X_OK)
                                   for path in (engine, legacy)):
                parser.error('Install Node and configure COVEX_TOCCATA_EXEC and COVEX_TOCCATA_REPLAY2 first')
            env.update(LAB_TRANSITIONS='1', LAB_NODE=node,
                       COVEX_TOCCATA_EXEC=str(Path(legacy).resolve()),
                       COVEX_TOCCATA_REPLAY2=str(Path(engine).resolve()))
        if args.studio:
            node = shutil.which('node')
            engine = os.environ.get('COVEX_TOCCATA_EXEC') or shutil.which('toccata-exec')
            if not node or not engine or not os.access(engine, os.X_OK):
                parser.error('Install Node and configure COVEX_TOCCATA_EXEC first')
            env.update(LAB_STUDIO='1', LAB_NODE=node, COVEX_TOCCATA_EXEC=str(Path(engine).resolve()),
                       PLAYWRIGHT_BROWSERS_PATH=os.environ.get('PLAYWRIGHT_BROWSERS_PATH', str(Path.home()/'.cache/ms-playwright')))
            for key in ('ENGINES','WEBKIT_EXECUTABLE_PATH','COVEX_REPORTS'):
                if key in os.environ:
                    env[key] = os.environ[key]
        if (args.compiler or args.transitions) and 'COVEX_EXECUTION_DIR' in os.environ:
            env['COVEX_EXECUTION_DIR'] = os.environ['COVEX_EXECUTION_DIR']
        def pgcmd(*cmd):
            sp.run(cmd, check=True, env=env, cwd=tmp, stdout=sp.DEVNULL)
        pgcmd('initdb', '-U', 'capacity_fixture', '-D', 'db', '-A', 'trust', '--locale=C', '-E', 'UTF8')
        pgcmd('pg_ctl', '-D', 'db', '-l', 'pg.log', '-o',
              f"-h '' -p 58493 -k {tmp} -c shared_buffers=512MB -c max_connections=32 "
              "-c shared_preload_libraries=pg_stat_statements", '-w', 'start')
        try:
            pgcmd('psql', '-Xq', '-v', 'ON_ERROR_STOP=1', '-w', '-c',
                  'CREATE EXTENSION pg_stat_statements; CREATE TABLE public.covex_private_capacity_lab(id int)')
            command = ['unshare', '--user', '--map-root-user', '--net', sys.executable, str(Path(__file__).resolve()), '--private']
            child = sp.Popen(command, env=env, cwd=tmp, start_new_session=True)
            try:
                if child.wait(timeout=590):
                    raise RuntimeError('Isolated benchmark failed')
            finally:
                if child.poll() is None:
                    os.killpg(child.pid, signal.SIGTERM)
                    child.wait(timeout=5)
            if args.save:
                out = ROOT / 'docs/capacity' / (
                    'writes-legacy.json' if args.legacy_activity else 'writes.json' if args.writes else
                    'activity-unindexed.json' if args.without_index else
                    'activity.json' if args.activity else 'explorer.json' if args.explorer else 'local.json')
                out.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(Path(tmp)/'metrics.json', out)
        finally:
            try:
                pgcmd('pg_ctl', '-D', 'db', '-m', 'fast', '-w', 'stop')
            except sp.CalledProcessError:
                # The cluster is disposable. Preserve shutdown diagnostics before its directory disappears.
                tail = (Path(tmp) / 'pg.log').read_text(errors='replace').splitlines()[-18:]
                print('\n'.join(line for line in tail if 'LOG:' in line and 'statement:' not in line), file=sys.stderr)
                raise


# Connections are opened in small batches ahead of a timed request wave.
# Each process shares a clock and a barrier so launch skew is observable.
def setup_workers(sync, shared):
    global barrier, round_start
    barrier, round_start = sync, shared


async def one(reader, writer, item, start):
    key, path, txid = item
    dispatched = CLOCK()
    reason, size = 'ok', 0
    try:
        async with asyncio.timeout(35):
            writer.write(f'GET {path} HTTP/1.1\r\nHost: localhost\r\nAccept: application/json\r\n\r\n'.encode())
            await writer.drain()
            header = await reader.readuntil(b'\r\n\r\n')
            lines = header.lower().split(b'\r\n')
            status = lines[0].split()[1].decode()
            size = int(next(h.split(b':')[1] for h in lines if h.startswith(b'content-length:')))
            if not 0 <= size <= 1000000:
                raise ValueError('Unexpected response size')
            body = await reader.readexactly(size)
            if status != '200':
                reason = 'http_' + status
            elif not validate(key, json.loads(body), txid):
                reason = 'wrong_body'
    except Exception as exc:
        reason = type(exc).__name__
    return key, reason, CLOCK() - start, dispatched - start, size


async def wave_worker(config):
    slot, workers, n, rounds, offset = config
    clients = list(range(slot, n, workers))
    connections = []
    results = []
    try:
        for i in range(0, len(clients), 128):
            batch = await asyncio.wait_for(asyncio.gather(*(
                asyncio.open_connection(BIND, PORT) for _ in clients[i:i+128])), timeout=10)
            connections.extend(batch)
        for j in range(rounds):
            paths = [request(offset + j*n + i) for i in clients]
            barrier.wait(timeout=55)
            start = round_start.value
            jobs = [one(*connection, item, start) for connection, item in zip(connections, paths)]
            results.extend(await asyncio.gather(*jobs))
    finally:
        for _, writer in connections:
            writer.close()
    return results


def execute_worker(config):
    return asyncio.run(wave_worker(config))


def percentile(xs, q):
    ordered = sorted(xs)
    return round(ordered[max(0, math.ceil(len(xs) * q) - 1)] * 1000, 3) if xs else None


def stats(results):
    ok = [r[2] for r in results if r[1] == 'ok']
    return dict(count=len(results), success=len(ok), p50=percentile(ok, .50),
                p95=percentile(ok, .95), p99=percentile(ok, .99),
                errors=dict(Counter(r[1] for r in results if r[1] != 'ok')))


def stage(api, clients, offset, smoke):
    workers = min(4, max(1, clients // 100))
    rounds = 2 if smoke else max(3, math.ceil(1000/clients))
    shared = mp.Value('d', 0)
    def release():
        shared.value = CLOCK()
    sync = mp.Barrier(workers, action=release)
    sql("SELECT pg_stat_statements_reset();")
    start = CLOCK()
    t0 = sum(api.cpu_times()[:2])
    peak, available, sockets = api.memory_info().rss, memory()['MemAvailable'], 0
    with mp.Pool(workers, initializer=setup_workers, initargs=(sync, shared)) as pool:
        future = pool.map_async(execute_worker, [(w, workers, clients, rounds, offset) for w in range(workers)])
        while not future.ready():
            peak = max(peak, api.memory_info().rss)
            available = min(available, memory()['MemAvailable'])
            sockets = max(sockets, api.num_fds())
            if available < 2500 or CLOCK()-start > 160:
                raise RuntimeError('Stopped at resource or time limit')
            future.wait(.1)
        batches = future.get()
    cpu_s = sum(api.cpu_times()[:2]) - t0
    results = [r for batch in batches for r in batch]
    # Throughput excludes TCP setup but includes waiting for the slowest response in each wave.
    latency = [max(row[2] for b in batches for row in b[j*(clients//workers):(j+1)*(clients//workers)])
               for j in range(rounds)]
    summary = stats(results)
    if len(results) != rounds * clients or clients % workers:
        raise RuntimeError('Worker partition error')
    summary.update(clients=clients, processes=workers, waves=rounds, seconds=round(sum(latency),4),
                   successful_rps=round(summary['success']/sum(latency), 1),
                   launch_p95=percentile([r[3] for r in results],.95),
                   rss_peak_mib=round(peak/2**20,1), min_available_mib=available,
                   peak_api_fds=sockets, backend_cpu_seconds=round(cpu_s,3),
                   response_bytes=sum(r[4] for r in results),
                   routes={k:stats([r for r in results if r[0] == k]) for k in ['list','feed','detail','actions']})
    summary['db'] = query_stats()
    print(f"{clients:>5} clients   {summary['count']:>5} requests   {summary['successful_rps']} ok/s   "
          f"p95 {summary['p95']} ms   errors {summary['errors']}", flush=True)
    return summary


def query_stats():
    # Report aggregate counters from this disposable cluster, never raw request bodies.
    return json.loads(sql("""
    WITH queries AS (
      SELECT CASE
        WHEN query ILIKE 'SELECT COUNT(*) FROM events%' THEN 'feed_count'
        WHEN query ILIKE 'SELECT COUNT(*) FROM covenants%' THEN 'contract_count'
        WHEN query ILIKE 'SELECT%FROM events WHERE covenant_id%' THEN 'history'
        WHEN query ILIKE 'SELECT%FROM events WHERE network%'
          OR query ILIKE 'SELECT%FROM events e WHERE%ORDER BY e.id DESC%' THEN 'feed_page'
        WHEN query ILIKE 'SELECT%FROM covenants WHERE tx_id%' THEN 'single_contract'
        WHEN query ILIKE 'SELECT%FROM covenants%LIMIT%' THEN 'contract_page'
        ELSE 'other_reads' END AS kind, calls, total_exec_time, shared_blks_hit, shared_blks_read, temp_blks_written
      FROM pg_stat_statements WHERE query ILIKE 'SELECT%' AND query NOT ILIKE '%pg_stat_statements%'
    ), counters AS (
      SELECT kind, sum(calls) AS calls, round(sum(total_exec_time)::numeric,2) AS exec_ms,
             sum(shared_blks_hit) AS hits, sum(shared_blks_read) AS reads,
             sum(temp_blks_written) AS temp_writes FROM queries GROUP BY kind)
    SELECT json_object_agg(kind, row_to_json(counters) ORDER BY kind) FROM counters;
    """))


def profiles():
    queries = {
        'feed_count': "SELECT COUNT(*) FROM app.events WHERE network='mainnet'",
        'feed_page': """SELECT id, event_type, covenant_id, network, amount_kaspa, detail, timestamp
                           FROM app.events WHERE network='mainnet' ORDER BY id DESC LIMIT 25""",
        'history': """SELECT event_type,amount_kaspa,detail,timestamp FROM app.events
                      WHERE covenant_id=lpad('1',64,'0') ORDER BY id ASC LIMIT 200""",
    }
    out = {}
    for key, query in queries.items():
        plan = json.loads(sql('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ' + query))[0]
        def describe(node):
            return dict(op=node['Node Type'], index=node.get('Index Name'),
                        rows=node['Actual Rows'], loops=node['Actual Loops'],
                        hits=node.get('Shared Hit Blocks'), reads=node.get('Shared Read Blocks'),
                        children=[describe(child) for child in node.get('Plans', [])])
        out[key] = dict(ms=plan['Execution Time'], root=describe(plan['Plan']))
    return out


def discovery_check():
    """Check page continuity, class totals, count edges and descending feed cursor."""
    first = probe('/events?network=mainnet&limit=25')
    next_page = probe('/events?network=mainnet&limit=25&before_id=' + first['next_before_id'])
    offset_page = probe('/events?network=mainnet&limit=25&offset=25')
    if next_page != offset_page or [e['id'] for e in first['events']+next_page['events']] != list(range(1000000, 999950, -1)):
        raise RuntimeError('Event cursor and offset disagree')
    if 'error' not in probe('/events?before_id=5&offset=1'):
        raise RuntimeError('Ambiguous feed cursor was accepted')
    ids = []
    for key in ('interactive', 'indexed'):
        path = funded_path(key)
        pages = [probe(path + '&offset=' + str(offset)) for offset in (0, 100)]
        for page in pages:
            if not validate(key, page, None):
                raise RuntimeError('Unexpected ' + key + ' row count or class')
        actual = [r['tx_id'] for p in pages for r in p['covenants']]
        if len(set(actual)) != 200:
            raise RuntimeError('Duplicate contract across pages')
        ids.extend(actual)
    if len(set(ids)) != 400:
        raise RuntimeError('Class partition overlaps')
    end = probe(funded_path('interactive') + '&offset=390')
    if end.get('covenants') != [] or end.get('total') != 390:
        raise RuntimeError('Last page lost its total')
    return hashlib.sha256(''.join(ids).encode()).hexdigest()


def index_rehearsal():
    before = discovery_check()
    start = CLOCK()
    sql("SET covex.capacity_lab='yes';\n" + (ROOT/'scripts/capacity-index.sql').read_text())
    elapsed = CLOCK() - start
    sizes = json.loads(sql("""SELECT json_object_agg(c.relname, pg_relation_size(c.oid))
        FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid
        WHERE i.indrelid='app.covenants'::regclass AND i.indisvalid AND i.indisready
          AND c.relname IN ('idx_covenants_active_network_rank','idx_covenants_funded_network_rank')"""))
    time.sleep(1)  # let all pre-index 750ms snapshots expire
    if not sizes or len(sizes) != 2 or before != discovery_check():
        raise RuntimeError('Online build validity or page mismatch')
    return dict(seconds=round(elapsed, 3), index_bytes=sizes, first_400_ids_sha256=before)


def remove_lab_indexes(record):
    for name in ['idx_covenants_active_network_rank', 'idx_covenants_funded_network_rank']:
        if sql(f"""SELECT pg_relation_size('app.{name}') FROM pg_index
                    WHERE indexrelid='app.{name}'::regclass AND indrelid='app.covenants'::regclass
                    AND current_user='capacity_fixture' AND inet_server_addr() IS NULL
                    AND to_regclass('public.covex_private_capacity_lab') IS NOT NULL""") != str(record['index_bytes'][name]):
            raise RuntimeError('Unexpected private index')
        sql(f'DROP INDEX CONCURRENTLY app.{name};')
        if sql(f"SELECT to_regclass('app.{name}') IS NULL") != 't':
            raise RuntimeError('Rollback failed')
    if discovery_check() != record['first_400_ids_sha256']:
        raise RuntimeError('Page mismatch after rollback')
    record['rollback_verified'] = True


async def activity(api, seconds=60, target=400, clients=100):
    """Fixed offered rate. Include all lateness and queuing in end-to-end latency."""
    sql("SELECT pg_stat_statements_reset();")
    sockets = await asyncio.gather(*(asyncio.open_connection(BIND, PORT) for _ in range(clients)))
    start = CLOCK() + .2
    results = []
    rss = []
    async def drive(i):
        for j in range(i, target * seconds, clients):
            due = start + j / target
            await asyncio.sleep(max(0, due - CLOCK()))
            if j % 8 < 2:
                key = 'interactive' if j % 8 else 'indexed'
                item = key, funded_path(key), None
            else:
                item = request(j)
            results.append(await one(*sockets[i], item, due))
    async def monitor():
        while len(results) < target * seconds:
            if memory()['MemAvailable'] < 2500 or CLOCK()-start > seconds + 10:
                raise RuntimeError('Activity stopped at resource or lateness limit')
            rss.append(round(api.memory_info().rss / 2**20, 1))
            await asyncio.sleep(.2)
    try:
        await asyncio.gather(monitor(), *(drive(i) for i in range(clients)))
    finally:
        for _, writer in sockets:
            writer.close()
    out = stats(results)
    out.update(scheduled_seconds=seconds, offered_rps=target, sockets=clients,
               launch_p95=percentile([r[3] for r in results],.95),
               rss_start_mib=rss[0], rss_peak_mib=max(rss), rss_end_mib=rss[-1],
               rss_every_5s_mib=rss[::25], db=query_stats(),
               routes={k:stats([r for r in results if r[0] == k]) for k in sorted({r[0] for r in results})})
    if out['success'] != target * seconds:
        raise RuntimeError('Invalid sustained results ' + str(out['errors']))
    print(f"Activity {out['success']} reads, p95 {out['p95']} ms", flush=True)
    return out


def run_benchmark(proc):
    api = psutil.Process(proc.pid)
    smoke = os.environ.get('LAB_SMOKE') == '1'
    counts = """SELECT json_object_agg(name, n) FROM (
       SELECT 'covenants' name,count(*) n FROM app.covenants
       UNION ALL SELECT 'events',count(*) FROM app.events
       UNION ALL SELECT 'event_identities',count(*) FROM app.event_identities WHERE event_id LIKE 'lab-%'
       UNION ALL SELECT 'event_covenant_links',count(*) FROM app.event_covenant_links WHERE event_id LIKE 'lab-%'
    ) AS t;"""
    summary = dict(utc=datetime.datetime.now(datetime.timezone.utc).isoformat(),
                   binary_sha256=hashlib.sha256(BINARY.read_bytes()).hexdigest(),
                   postgres=sql('SHOW server_version'), cores=len(os.sched_getaffinity(0)),
                   memory_mib=memory()['MemTotal'], tables=json.loads(sql(counts)),
                   migrations=int(sql('SELECT count(*) FROM app._sqlx_migrations WHERE success')),
                   database_bytes=int(sql('SELECT pg_database_size(current_database())')),
                   plans=profiles(), rss_start_mib=round(api.memory_info().rss/2**20,1), stages=[])
    explorer = os.environ.get('LAB_EXPLORER') == '1'
    if summary['tables'] != dict(covenants=100000, events=1000000, event_identities=100000, event_covenant_links=100000):
        raise RuntimeError('Unexpected row counts ' + str(summary['tables']))
    active = os.environ.get('LAB_ACTIVITY') == '1'
    if active:
        sql("SET covex.capacity_lab='yes';\n" + (ROOT/'scripts/capacity-activity.sql').read_text())
        time.sleep(1)
        discovery_check()
    if smoke:
        # Exercise only on this run's private schema, in separate autocommit sessions.
        name = 'app.idx_covenants_active_network_rank'
        if sql(f"SELECT to_regclass('{name}') IS NULL") != 't':
            raise RuntimeError('Optional index name already present, skipping DDL rehearsal')
        sql("""CREATE INDEX CONCURRENTLY idx_covenants_active_network_rank ON app.covenants (
          network, tier_rank DESC, (COALESCE(current_balance_kas, amount_kaspa)) DESC,
          timestamp DESC, tx_id ASC
        ) WHERE is_active = 1;""")
        if sql(f"""SELECT indisvalid AND indisready FROM pg_index
                    WHERE indexrelid='{name}'::regclass AND indrelid='app.covenants'::regclass""") != 't':
            raise RuntimeError('Concurrent index not valid and ready')
        sql('DROP INDEX CONCURRENTLY app.idx_covenants_active_network_rank;')
        if sql(f"SELECT to_regclass('{name}') IS NULL") != 't':
            raise RuntimeError('Isolated index rollback failed')
        print('Isolated concurrent build and rollback OK', flush=True)
    offset = 0
    stages = (100, 1000) if explorer else STAGES
    if smoke:
        stages = (50, 500)
    for clients in stages:
        result = stage(api, clients, offset, smoke)
        summary['stages'].append(result)
        offset += result['count']
        if result['success'] < .95 * result['count']:
            raise RuntimeError('Stopping scale-up after >5% errors')
    if explorer and os.environ.get('LAB_NO_INDEX') != '1':
        index = '''CREATE INDEX capacity_rank_lab ON app.covenants (
          network, tier_rank DESC, (COALESCE(current_balance_kas, amount_kaspa)) DESC,
          timestamp DESC, tx_id ASC
        ) WHERE is_active = 1'''
        if active:
            summary['rehearsal'] = index_rehearsal()
        else:
            sql(index+'; ANALYZE app.covenants;')
            summary['lab_index'] = index
            summary['index_bytes'] = int(sql("SELECT pg_relation_size('app.capacity_rank_lab')"))
        summary['indexed'] = []
        print('Isolated expression index built', flush=True)
        for i in [0, 1, 2, 3]:
            key, path, txid = request(i)
            if not validate(key, probe(path), txid):
                raise RuntimeError('Probe failed after adding index')
        offset = 0
        for clients in stages:
            result = stage(api, clients, offset, smoke)
            summary['indexed'].append(result)
            offset += result['count']
    if active:
        time.sleep(1)  # start the sustained run without a first-page cache hit
        summary['activity'] = asyncio.run(activity(api))
        time.sleep(8)
        summary['rss_after_idle_8s_mib'] = round(api.memory_info().rss/2**20,1)
        if 'rehearsal' in summary:
            remove_lab_indexes(summary['rehearsal'])
    if active and any(item['count'] != item['success'] for key in ('stages', 'indexed')
                      for item in summary.get(key, [])):
        raise RuntimeError('Activity burst returned failures')
    time.sleep(2)
    summary['rss_end_mib'] = round(api.memory_info().rss/2**20,1)
    if json.loads(sql(counts)) != summary['tables']:
        raise RuntimeError('Fixture changed during run')
    Path('metrics.json').write_text(json.dumps(summary, indent=2)+'\n')


if __name__ == '__main__':
    mp.set_start_method('fork')
    run_private() if sys.argv[1:] == ['--private'] else main()
