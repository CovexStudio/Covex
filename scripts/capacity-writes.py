"""Private mode of capacity-benchmark.py. No host, port or DSN arguments."""
import asyncio
import hashlib
import json
import math
import os
from pathlib import Path
import subprocess as sp
import time

import psutil

CLOCK = time.perf_counter
STAGES = [(1, 1), (4, 2), (8, 4), (8, 4), (4, 2)]
SECONDS = 16
RATE = 5
HEAD = '/events?network=testnet-12&limit=25'
SEED = 2000
LEGACY = os.environ.get('LAB_LEGACY_ACTIVITY') == '1'

# Match the post-verification storage statements, never the publication API.
# Fixtures have no coins, signatures or source proofs. Two separate autocommit
# statements reproduce the previous record_event_once. The current version
# locks, rechecks with a new statement snapshot and only then commits.
PREPARE = """
SET search_path=app,public;
SET statement_timeout='2s';
SET lock_timeout='1500ms';
PREPARE listing(text,text,text) AS INSERT INTO app.event_listings
 (listing_id, kind, owner_pk, fee_bps, listing_cid, genesis_tx_id, listing_json)
 VALUES ($1,'capacity','fixture',0,$2,$2,$3) ON CONFLICT DO NOTHING;
PREPARE seen(text) AS SELECT 1 FROM events WHERE event_type='capacity_write' AND covenant_id=$1 LIMIT 1;
PREPARE activity(text) AS INSERT INTO events (event_type, covenant_id, network, amount_kaspa, detail)
 VALUES ('capacity_write',$1,'testnet-12',0,'Synthetic persistence fixture');
PREPARE serialize_activity(text) AS SELECT pg_advisory_xact_lock(
 hashtext('covex:activity:' || 'capacity_write'), hashtext($1));
PREPARE insert_absent(text) AS INSERT INTO events (event_type,covenant_id,network,amount_kaspa,detail)
 SELECT 'capacity_write',$1,'testnet-12',0,'Synthetic persistence fixture'
 WHERE NOT EXISTS (SELECT 1 FROM events WHERE event_type='capacity_write' AND covenant_id=$1);
"""
LOAD = "SELECT kind, listing_json FROM app.event_listings ORDER BY created_at"
RETENTION = "SELECT count(*) FROM app.events WHERE id NOT IN (SELECT id FROM app.events ORDER BY id DESC LIMIT 5000)"
MONITOR = """SELECT json_build_array(
 count(*) FILTER(WHERE application_name <> 'capacity writer'),
 count(*) FILTER(WHERE state = 'active'),
 count(*) FILTER(WHERE wait_event_type = 'Lock'))
 FROM pg_stat_activity WHERE backend_type='client backend' AND pid<>pg_backend_pid();"""


def require(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def summary(values):
    ordered = sorted(values)
    return dict(n=len(ordered), **{key: round(ordered[math.ceil(q*len(ordered))-1], 3)
                                  for key, q in [('p50', .5), ('p95', .95), ('p99', .99), ('max', 1)]})


def process_stats(api):
    mem = api.memory_full_info()
    return dict(rss_mib=round(mem.rss / 2**20, 2), uss_mib=round(mem.uss / 2**20, 2),
                descriptors=api.num_fds(), threads=api.num_threads())


class Client:
    """One persistent psql per writer. No shell, external inputs or implicit .psqlrc."""
    async def open(self):
        self.proc = await asyncio.create_subprocess_exec(
            'stdbuf','-oL','psql','-XAtq','-w','-v','ON_ERROR_STOP=1',
            stdin=sp.PIPE, stdout=sp.PIPE, env=dict(os.environ, PGAPPNAME='capacity writer'))
        await self.query(PREPARE)
        return self

    async def query(self, statement):
        self.proc.stdin.write((statement + '\n\\echo END\n').encode())
        await self.proc.stdin.drain()
        reply = await asyncio.wait_for(self.proc.stdout.readuntil(b'END\n'), 4)
        return reply[:-4].decode().strip()

    async def close(self):
        self.proc.stdin.close()
        await asyncio.wait_for(self.proc.wait(), 4)
        require(not self.proc.returncode, 'Local psql failed')


def checked(page, before=None):
    rows = page['events']
    ids = [row['id'] for row in rows]
    require(len(ids)==25 and sorted(set(ids), reverse=True)==ids, 'Missing or repeated event ID')
    require(all(row['network']=='testnet-12' and row['event_type'].startswith('capacity_')
                for row in rows), 'Unexpected event fixture')
    require(int(page['next_before_id'])==ids[-1] and (before is None or ids[0]<before),
            'Event cursor moved backwards or overlapped')
    return ids


def cardinality(sql):
    return json.loads(sql("""SELECT json_build_object(
      'listings', (SELECT count(*) FROM app.event_listings),
      'events', count(*), 'distinct_events', count(DISTINCT covenant_id))
      FROM app.events WHERE event_type='capacity_write'"""))


def wait_visible(sql, probe):
    # The first page may legitimately be cached for 750 ms.
    expected = json.loads(sql("""SELECT json_build_array(
        (SELECT count(*) FROM app.events),
        (SELECT json_agg(id) FROM (SELECT id FROM app.events ORDER BY id DESC LIMIT 25) ids))"""))
    start = CLOCK()
    while CLOCK()-start < 4:
        page = probe(HEAD)
        if [page['total'], checked(page)] == expected:
            return round((CLOCK()-start)*1000, 2)
        time.sleep(.2)
    raise RuntimeError('Settled feed differs from committed history')


async def measure(no, cpu_api, writers, readers, sql, probe):
    clients = [await Client().open() for _ in range(writers)]
    monitor = await Client().open()
    before = cardinality(sql)
    wal = sql('SELECT pg_current_wal_insert_lsn()')
    latencies = {k: [] for k in ('listing', 'event_check_and_insert', 'http', 'dispatch')}
    samples, expected = [], set()
    changed = replayed = 0
    start = CLOCK() + .15

    async def writer(i):
        nonlocal changed, replayed
        client = clients[i]
        for tick in range(RATE * SECONDS):
            due = start + tick / RATE
            await asyncio.sleep(max(0, due-CLOCK()))
            # Every fourth tick repeats the same key across simultaneous clients.
            key = no*100000 + tick*10 + (i if tick%4 else 0)
            expected.add(key)
            lid, cid = f'{key:064x}', f'{key+10000000:064x}'
            fixture = json.dumps(dict(capacity_fixture=True, serial=key, padding='x'*960))
            t = CLOCK()
            latencies['dispatch'].append((t-due)*1000)
            command = f"EXECUTE listing('{lid}','{cid}','{fixture}');\n\\echo :ROW_COUNT"
            count = await client.query(command)
            require(count in ('0','1'), 'Unexpected insert count')
            changed += int(count)
            latencies['listing'].append((CLOCK()-t)*1000)
            t = CLOCK()
            if LEGACY:
                if await client.query(f"EXECUTE seen('{cid}');") == '1':
                    replayed += 1
                else:
                    await client.query(f"EXECUTE activity('{cid}');")
            else:
                count = await client.query(f"""
                    BEGIN ISOLATION LEVEL READ COMMITTED;
                    SET LOCAL lock_timeout='2s';
                    EXECUTE serialize_activity('{cid}');
                    EXECUTE insert_absent('{cid}');
                    \\echo :ROW_COUNT
                    COMMIT;""")
                require(count in ('0','1'), 'Unexpected activity insert count')
                replayed += int(count == '0')
            latencies['event_check_and_insert'].append((CLOCK()-t)*1000)

    async def reader(i):
        before_id = None
        for tick in range(SECONDS):
            due = start + tick + i/readers
            await asyncio.sleep(max(0, due-CLOCK()))
            path = HEAD if before_id is None else HEAD+'&before_id='+str(before_id)
            response = await asyncio.to_thread(probe, path)
            ids = checked(response, before_id)
            before_id = ids[-1] if before_id is None else None
            latencies['http'].append((CLOCK()-due)*1000)

    async def watch():
        for tick in range(2*SECONDS):
            await asyncio.sleep(max(0, start+tick*.5-CLOCK()))
            require(psutil.virtual_memory().available > 2*2**30, 'Insufficient memory headroom')
            stats = process_stats(cpu_api)
            db, active, locks = json.loads(await monitor.query(MONITOR))
            samples.append(dict(t=round(CLOCK()-start,3), api_pg=db, active_pg=active,
                                lock_waiters=locks, **stats))

    try:
        tasks = [writer(i) for i in range(writers)]+[reader(i) for i in range(readers)]+[watch()]
        await asyncio.wait_for(asyncio.gather(*tasks), SECONDS+8)
        await asyncio.sleep(max(0, start+SECONDS-CLOCK()))
        elapsed = CLOCK()-start
        lag = wait_visible(sql, probe)
        after = cardinality(sql)
        require(changed == len(expected) == after['listings']-before['listings']
                == after['distinct_events']-before['distinct_events'], 'Unexpected committed keys')
        attempts = RATE * SECONDS * writers
        require(attempts == replayed + after['events']-before['events'], 'Missing activity writes')
        extra = attempts - replayed - changed
        require(LEGACY or extra == 0, 'Duplicate event after the serialized recheck')
        stats = {k: summary(v) for k,v in latencies.items()}
        result = dict(stage=no,writers=writers,readers=readers,seconds=round(elapsed,3),
                      attempts=attempts,listings=changed,conflicts=attempts-changed,
                      event_rows=attempts-replayed,extra_events=extra,settle_check_ms=lag,
                      timings_ms=stats,unique_listings_s=round(changed/elapsed,3),
                      late_ticks=sum(v>1000/RATE for v in latencies['dispatch']),
                      wal_bytes=int(sql(f"SELECT pg_wal_lsn_diff(pg_current_wal_insert_lsn(),'{wal}')")),
                      samples=samples)
        print('stage',no,changed,'new listings,',extra,'extra events,',stats['http']['p95'],'ms feed p95',flush=True)
        return result
    finally:
        await asyncio.gather(*(client.close() for client in clients+[monitor]))


def plan(sql, statement):
    root = json.loads(sql('EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) '+statement))[0]
    def simplify(node):
        return dict(node=node['Node Type'],rows=node['Actual Rows'],hits=node['Shared Hit Blocks'],
                    reads=node['Shared Read Blocks'],children=[simplify(p) for p in node.get('Plans',[])])
    return dict(ms=root['Execution Time'],tree=simplify(root['Plan']))


def run(env, binary, sql, probe):
    require(os.environ.get('LAB_WRITES')=='1' and Path(os.environ['PGHOST']).resolve()==Path.cwd()
            and Path.cwd().name.startswith('covex-capacity-') and len(os.sched_getaffinity(0))==1
            and os.nice(0)>=12 and os.readlink('/proc/self/ns/net')!=os.environ['LAB_ORIGINAL_NETNS'],
            'Use capacity-benchmark.py --writes')
    require(sql("""SELECT current_user='capacity_fixture' AND inet_server_addr() IS NULL
        AND to_regclass('public.covex_private_capacity_lab') IS NOT NULL""")=='t','Expected disposable DB')
    result = dict(activity_mode='legacy' if LEGACY else 'serialized', binary_sha256=hashlib.sha256(binary.read_bytes()).hexdigest(),
                  postgres=sql('SHOW server_version'),cpu_count=1,nice=os.nice(0),
                  seed=SEED, stages=[], boots=[])
    for run_id in (0,1):
        boot = CLOCK()
        with open(f'api-{run_id}.log','xb') as log:
            proc = sp.Popen([str(binary)], env=env, stdout=log, stderr=log)
            try:
                api = psutil.Process(proc.pid)
                for _ in range(160):
                    require(proc.poll() is None,'Private API stopped')
                    try:
                        if ('events' in probe('/events?limit=1') and
                             sql("SELECT to_regclass('app.event_listings') IS NOT NULL")=='t'):
                            break
                    except OSError:
                        pass
                    time.sleep(.1)
                else:
                    raise RuntimeError('No private API readiness')
                ready = round(1000*(CLOCK()-boot),2)
                if run_id==0:
                    require(sql('SELECT count(*) FROM app.events')=='0' and cardinality(sql)['listings']==0,
                            'Expected empty private tables')
                    sql(f"""INSERT INTO app.events(event_type,covenant_id,network,detail)
                       SELECT 'capacity_seed',i::text,'testnet-12','Synthetic capacity history'
                       FROM generate_series(1,{SEED}) i""")
                else:
                    require(cardinality(sql)==result['pre_restart'],'Restart changed committed state')
                settled = wait_visible(sql,probe)
                result['boots'].append(dict(readable_ms=ready,settle_check_ms=settled,**process_stats(api)))
                for i,(writers,readers) in enumerate(STAGES,1):
                    if (i<=3) != (run_id==0):
                        continue
                    stage = asyncio.run(measure(i, api, writers, readers, sql, probe))
                    time.sleep(2)
                    stage['idle'] = process_stats(api)
                    result['stages'].append(stage)
                if not run_id:
                    result['pre_restart'] = cardinality(sql)
                    result['load_before_restart'] = plan(sql,LOAD)
                else:
                    result['final'] = cardinality(sql)
                    result['plans'] = {k: plan(sql,q) for k,q in dict(
                        listing_reload=LOAD, trim_candidates=RETENTION,
                        feed="SELECT id,event_type,covenant_id,network,amount_kaspa,detail,timestamp FROM app.events WHERE network='testnet-12' ORDER BY id DESC LIMIT 26",
                        before="SELECT id,event_type,covenant_id,network,amount_kaspa,detail,timestamp FROM app.events WHERE network='testnet-12' AND id < 1800 ORDER BY id DESC LIMIT 26",
                        existence="SELECT 1 FROM app.events WHERE event_type='capacity_write' AND covenant_id='absent' LIMIT 1").items()}
                    require(sql(RETENTION)=='0','Unexpected retention candidates')
                    result['deadlocks']=int(sql("SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()"))
            finally:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except sp.TimeoutExpired:
                    proc.kill()
                    proc.wait()
                    raise RuntimeError('Private API did not stop in five seconds')
    Path('metrics.json').write_text(json.dumps(result,indent=2)+'\n')
    print(json.dumps(result['final']), flush=True)
