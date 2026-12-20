"""Loopback-only Covex read exercise. Run with python3 -I -B from a trusted source tree."""
import argparse
import asyncio
import base64
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import resource
import shutil
import signal
import struct
import subprocess as sp
import sys
import tempfile
import time

import psutil

HERE = Path(__file__).resolve().parent


def module(path):
    spec = importlib.util.spec_from_file_location(path.stem, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


# Reuse the stock schema fixture, six GET validators, HTTP parser, query
# counters and namespace guards. No driver URL, credentials or remote option.
cap = module(HERE.parent/'capacity-benchmark.py')
summary = module(HERE/'read_report.py')
NOW = cap.CLOCK
MiB = 2**20
HELLO = {'type':'hello', 'data':{'message':'covex live feed'}}
SAMPLE = .5
FLOOR = 5500
LIMIT = 1200
WAVES = 64
CODEC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
clients = []
payload_id = 0
extra = {'duplicate_pongs':0, 'other_frames':0}
load = psutil.Process()


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def snapshot():
    r = dict(api_rss=round(api.memory_info().rss/MiB, 2), api_fds=api.num_fds(),
           client_rss=round(load.memory_info().rss/MiB, 2), client_fds=load.num_fds(),
           available=cap.memory()['MemAvailable'], cpu_seconds=round(sum(api.cpu_times()[:2]), 3))
    if r['available'] < FLOOR or r['api_rss'] > LIMIT or r['client_rss'] > 1500 or max(r['api_fds'], r['client_fds']) > 15000:
        raise RuntimeError('Local resource limit reached')
    r['threads'] = api.num_threads()
    if r['threads'] > 64 or not api.is_running() or api.status() == psutil.STATUS_ZOMBIE:
        raise RuntimeError('API thread or process safety gate')
    return r


def lat(values):
    return {'samples':len(values), **{f'p{q}_ms':cap.percentile(values, q/100) for q in (50, 95, 99, 100)}}


def closed():
    return sum(int(r.at_eof() or w.is_closing()) for r, w in clients)


def packet(op, data):
    if len(data) > 125:
        raise ValueError('control frame size')
    key = os.urandom(4)
    return bytes([0x80|op, 0x80|len(data)]) + key + bytes(b^key[i%4] for i, b in enumerate(data))


async def frame(reader):
    a, b = await reader.readexactly(2)
    if a&0xf0 != 0x80 or b&128:
        raise ValueError('Unexpected server frame')
    n = b&127
    if n == 126:
        n = struct.unpack('!H', await reader.readexactly(2))[0]
    if n == 127:
        n = struct.unpack('!Q', await reader.readexactly(8))[0]
    if n > 65536:
        raise ValueError('Unexpected large frame')
    return a&15, await reader.readexactly(n)


async def connect():
    start = NOW()
    async with asyncio.timeout(6):
        r, w = await asyncio.open_connection(cap.BIND, cap.PORT)
        key = base64.b64encode(os.urandom(16)).decode()
        w.write((f'GET /ws HTTP/1.1\r\nHost: {cap.BIND}:{cap.PORT}\r\nUpgrade: websocket\r\n'
              'Connection: Upgrade\r\nSec-WebSocket-Version: 13\r\n'
              f'Sec-WebSocket-Key: {key}\r\n\r\n').encode())
        await w.drain()
        header = (await r.readuntil(b'\r\n\r\n')).decode().split('\r\n')
        props = {k.lower():v.strip() for k, v in (line.split(':', 1) for line in header[1:] if ':' in line)}
        expect = base64.b64encode(hashlib.sha1((key+CODEC).encode()).digest()).decode()
        if (header[0].split()[1] != '101' or props.get('sec-websocket-accept') != expect
            or props.get('upgrade', '').lower() != 'websocket' or 'upgrade' not in props.get('connection', '').lower()):
            raise RuntimeError('Unexpected WebSocket handshake')
        op, payload = await frame(r)
        if op != 1 or json.loads(payload) != HELLO:
            raise RuntimeError('Incorrect welcome')
        return (r, w), NOW()-start


async def ping(connection):
    global payload_id
    payload_id += 1
    nonce = struct.pack('!Q', payload_id)
    r, w = connection
    t = NOW()
    async with asyncio.timeout(5):
        w.write(packet(9, nonce))
        await w.drain()
        for _ in range(32):
            op, data = await frame(r)
            if op == 10 and data == nonce:
                return NOW()-t
            if op == 10:
                extra['duplicate_pongs'] += 1
            elif op == 9:
                w.write(packet(10, data))
                await w.drain()
            elif op == 1:
                extra['other_frames'] += 1
            else:
                raise RuntimeError('Missing PONG or unexpected closure')
        raise RuntimeError('No matching pong')


async def open_sessions(n):
    hello = []
    begin = NOW()
    for i in range(0, n, WAVES):
        batch = await asyncio.gather(*(connect() for _ in range(min(n-i, WAVES))))
        for conn, elapsed in batch:
            clients.append(conn)
            hello.append(elapsed)
        if i%512 == 0:
            snapshot()
    return dict(hello=lat(hello), ramp_s=round(NOW()-begin, 3))


async def check():
    times = []
    for i in range(0, len(clients), 128):
        times.extend(await asyncio.gather(*(ping(conn) for conn in clients[i:i+128])))
    return lat(times)


async def close_some(n):
    remaining = n
    while remaining > 0:
        amount = min(remaining, 128)
        batch = clients[-amount:]
        del clients[-amount:]
        for _, w in batch:
            if not w.is_closing():
                w.write(packet(8, struct.pack('!H', 1000)))
            w.close()
        await asyncio.gather(*(asyncio.wait_for(w.wait_closed(), 3) for _, w in batch), return_exceptions=True)
        remaining -= amount


async def workload(n, seconds):
    """One persistent HTTP socket per active client, with one control ping per GET."""
    rate = n//5
    http = []
    for i in range(0, n, 64):
        http.extend(await asyncio.wait_for(asyncio.gather(*(asyncio.open_connection(cap.BIND, cap.PORT)
                    for _ in range(min(64, n-i)))), 5))
        if i%512 == 0:
            snapshot()
    # Reset statement counters on the disposable local cluster only.
    cap.sql("SELECT pg_stat_statements_reset();")
    state = [snapshot()]
    start = NOW()+.25
    out = []
    pings = []
    by_window = [[] for _ in range((seconds+29)//30)]
    async def drive(i):
        # Evenly stagger each user's reads, rotating the six routes over time.
        for j in range(i, n*(seconds//5), n):
            due = start+j/rate
            await asyncio.sleep(max(0, due-NOW()))
            item = j+j//n
            if item%8 < 2:
                kind = 'interactive' if item%8 else 'indexed'
                req = (kind, cap.funded_path(kind), None)
            else:
                req = cap.request(item)
            job = asyncio.create_task(ping(clients[i]))
            rec = await cap.one(*http[i], req, due)
            pings.append(await job)
            out.append(rec)
            by_window[j//(rate*30)].append(rec)
            if rec[1] != 'ok':
                raise RuntimeError('HTTP read failed: '+str(rec[:2]))
    async def monitor():
        while len(out) < rate*seconds:
            await asyncio.sleep(SAMPLE)
            r = snapshot()
            r['t'] = round(NOW()-start, 3)
            r['count'] = len(out)
            state.append(r)
            if len(state)%120 == 0:
                print(f'{len(out):,} reads passed', flush=True)
            if NOW()-start > seconds+8 or (len(state)%10 == 0 and closed()):
                raise RuntimeError('Dropped WS or schedule overrun')
    try:
        async with asyncio.TaskGroup() as group:
            group.create_task(monitor())
            for i in range(n):
                group.create_task(drive(i))
        elapsed = max(0.001, NOW()-start)
        if len(out) != seconds*rate or len(pings) != seconds*rate or closed():
            raise RuntimeError('Incomplete workload')
        result = dict(active=n, ws=len(clients), seconds=seconds, request_rate=rate, ping_rate=rate,
                elapsed=round(elapsed, 3), measured_rps=round(len(out)/elapsed, 3),
                windows=[dict(**cap.stats(window), dispatch=lat([x[3] for x in window]), body_bytes=sum(r[4] for r in window))
                         for window in by_window],
                success=cap.stats(out), pings=lat(pings),
                by_route={key:cap.stats([x for x in out if x[0] == key]) for key in summary.ROUTES},
                dispatch=lat([x[3] for x in out]), api_rss_peak=max(r['api_rss'] for r in state),
                api_fds_peak=max(r['api_fds'] for r in state),
                api_cpu_seconds=round(state[-1]['cpu_seconds']-state[0]['cpu_seconds'], 3),
                samples=state, dropped=closed(), db=cap.query_stats())
        return result
    finally:
        for _, w in http: w.close()
        await asyncio.gather(*(asyncio.wait_for(w.wait_closed(), 3) for _, w in http), return_exceptions=True)


async def experiment(p):
    data = dict(start=snapshot(), cycles=[])
    for seconds in p['durations']:
        if clients:
            raise RuntimeError('Undrained clients')
        rec = dict(opening=await open_sessions(p['sockets']), connected=snapshot(), first_sweep=await check())
        rec['load'] = await workload(p['active'], seconds)
        rec['last_sweep'] = await check()
        if closed():
            raise RuntimeError('Dropped connections')
        await close_some(p['sockets'])
        await asyncio.sleep(p['idle'])
        rec['drain_5s'] = snapshot()  # Field names match the historical sustained profile.
        if rec['drain_5s']['api_fds'] > 64 or rec['drain_5s']['client_fds'] > 32:
            raise RuntimeError('Descriptor retention')
        data['cycles'].append(rec)
    await asyncio.sleep(p['final_idle']-p['idle'])
    data.update(drained_30s=snapshot(), extra_frames=extra, pings_sent=payload_id)
    return data


def small_fixture(size):
    # The smoke profile changes only the fixture cardinality and request key range.
    seed = cap.SQL.read_text()
    for expr, change in [('generate_series(1,100000)', f'generate_series(1,{size})'),
                        ('generate_series(1,1000000)', f'generate_series(1,{size*10})'),
                        ('%100000)', f'%{size})')]:
        if expr not in seed:
            raise RuntimeError('Unexpected fixture SQL')
        seed = seed.replace(expr, change)
    cap.SQL = Path.cwd()/'smoke.sql'
    cap.SQL.write_text(seed)
    request, valid = cap.request, cap.validate

    def scaled_request(n):
        kind, path, old = request(n)
        txid = f'{1+((n*7919)%size):064x}'
        return kind, path.replace(old, txid), txid

    def scaled_validate(kind, data, txid):
        if kind in ('actions', 'detail'):
            return valid(kind, data, txid)
        if 'error' in data:
            return False
        if kind in ('list', 'feed'):
            field = 'events' if kind == 'feed' else 'covenants'
            return len(data[field]) == 25 and data['total'] == (size*10 if kind == 'feed' else size)
        rows = data['covenants']
        total = size//256 if kind == 'interactive' else size//4-size//256
        return (len(rows) == min(100, total) and data['total'] == total
                and all(row.get('interactive') is (kind == 'interactive') for row in rows))

    cap.request, cap.validate = scaled_request, scaled_validate


def bench(proc):
    global api
    api = psutil.Process(proc.pid)
    if digest(Path(f'/proc/{api.pid}/exe')) != os.environ['LAB_DIGEST']:
        raise RuntimeError('Process binary mismatch')
    cap.sql("SET covex.capacity_lab='yes';\n"+(cap.ROOT/'scripts/capacity-activity.sql').read_text())
    profile = os.environ['LAB_PROFILE']
    p = summary.PROFILES[profile]
    if profile == 'sustained':
        cap.discovery_check()
    query = 'SELECT (SELECT COUNT(*) FROM app.events),(SELECT COUNT(*) FROM app.covenants)'
    before = cap.sql(query)
    if before != f"{10*p['contracts']}|{p['contracts']}": raise RuntimeError('Fixture mismatch')
    data = asyncio.run(experiment(p))
    data.update(complete=True, tables_before=before, tables_after=cap.sql(query))
    result = summary.summarize(data, profile)
    Path('observations.json').write_text(json.dumps(result, indent=2)+'\n')


def inside():
    global FLOOR
    if (os.geteuid() != 0 or os.environ.get('LAB_PROFILE') not in summary.PROFILES or
        not Path.cwd().name.startswith('covex-capacity-') or os.environ.get('PGHOST') != str(Path.cwd()) or
        os.readlink('/proc/self/ns/net') == os.environ.get('LAB_ORIGINAL_NETNS') or
        digest(cap.BINARY) != os.environ.get('LAB_DIGEST') or cap.BIND != '127.0.0.1'):
        raise RuntimeError('Expected a new local lab namespace')
    if os.environ['LAB_PROFILE'] == 'smoke':
        FLOOR = 1536
        small_fixture(summary.PROFILES['smoke']['contracts'])
    # run_private independently checks namespace, loopback and no routes
    # before starting the API. Never enable its compiler or write workloads.
    if any(os.environ.get(k) for k in ('LAB_WRITES', 'LAB_COMPILER', 'LAB_STUDIO')):
        raise RuntimeError('Only the read profile is supported')
    cap.run_benchmark = bench
    cap.run_private()


def stop(signum, frame):
    raise SystemExit(128+signum)


def run(args):
    full = args.sustained
    if os.geteuid() == 0 or not sys.flags.isolated:
        raise SystemExit('Use python3 -I as a regular user')
    if args.output.exists() or not args.output.parent.is_dir():
        raise SystemExit('Choose a new output directory under an existing parent')
    if digest(cap.BINARY) != args.sha256:
        raise SystemExit('Release checksum differs')
    cpus = 4 if full else 1
    allowed = sorted(os.sched_getaffinity(0))
    if (len(allowed) < cpus or cap.memory()['MemAvailable'] < (6500 if full else 2048) or
        shutil.disk_usage('/tmp').free < (6144 if full else 512)*MiB or
        resource.getrlimit(resource.RLIMIT_NOFILE)[1] < 32768):
        raise SystemExit('Insufficient local CPU, RAM, temporary disk or file descriptor headroom')
    os.sched_setaffinity(0, allowed[:cpus])
    os.nice(max(0, 10-os.nice(0)))
    pg = Path(sp.check_output(['pg_config', '--bindir'], text=True).strip())
    with tempfile.TemporaryDirectory(prefix='covex-capacity-', dir='/tmp') as tmp:
        env = dict(PATH=f'{pg}:/usr/sbin:/usr/bin:/bin', HOME=tmp, TMPDIR=tmp, PGHOST=tmp, PGPORT='58493',
                 PGUSER='capacity_fixture', PGDATABASE='postgres', LC_ALL='C', LAB_EXPLORER='1',
                 LAB_PROFILE='sustained' if full else 'smoke', LAB_DIGEST=args.sha256,
                 LAB_ORIGINAL_NETNS=os.readlink('/proc/self/ns/net'))
        def pgcmd(*cmd):
            sp.run(cmd, check=True, env=env, cwd=tmp, stdout=sp.DEVNULL, timeout=60)
        pgcmd('initdb', '-U', 'capacity_fixture', '-D', 'db', '-A', 'trust', '--locale=C', '-E', 'UTF8')
        pgcmd('pg_ctl', '-D', 'db', '-l', 'pg.log', '-o',
              f"-h '' -p 58493 -k {tmp} -c shared_buffers={'512MB' if full else '32MB'} "
              "-c max_connections=32 -c shared_preload_libraries=pg_stat_statements", '-w', 'start')
        try:
            pgcmd('psql', '-Xq', '-v', 'ON_ERROR_STOP=1', '-w', '-c',
                  'CREATE EXTENSION pg_stat_statements; CREATE TABLE public.covex_private_capacity_lab(id int)')
            command = ['unshare', '--user', '--map-root-user', '--net', sys.executable, '-I', '-B', str(Path(__file__).resolve()), '--private']
            child = sp.Popen(command, env=env, cwd=tmp, start_new_session=True)
            try:
                if child.wait(timeout=2100 if full else 50):
                    raise RuntimeError('Isolated lab failed')
            finally:
                if child.poll() is None:
                    os.killpg(child.pid, signal.SIGTERM)
                    try:
                        child.wait(timeout=4)
                    except sp.TimeoutExpired:
                        os.killpg(child.pid, signal.SIGKILL)
                        child.wait()
        finally:
            pgcmd('pg_ctl', '-D', 'db', '-m', 'fast', '-w', 'stop')
        result = json.loads((Path(tmp)/'observations.json').read_text())
        summary.validate(result)
        chart = summary.chart(result)
        args.output.mkdir(mode=0o700)
        (args.output/'observations.json').write_text(json.dumps(result, indent=2)+'\n')
        (args.output/'read-lab.svg').write_text(chart)
        print(f"{result['profile']} complete. Verified {result['control_pairs']:,} control pairs.")


if __name__ == '__main__':
    os.umask(0o077)
    if sys.argv[1:] == ['--private']:
        inside()
    else:
        signal.signal(signal.SIGTERM, stop)
        parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
        mode = parser.add_mutually_exclusive_group()
        mode.add_argument('--smoke', action='store_true', help='Check the workflow using 64 sockets (default).')
        mode.add_argument('--sustained', action='store_true', help='Opt into 10,000 sockets for 30 minutes plus recovery runs.')
        parser.add_argument('--sha256', required=True, help='Expected SHA-256 of the repository release binary')
        parser.add_argument('--output', type=Path, required=True, help='New local output directory')
        run(parser.parse_args())
