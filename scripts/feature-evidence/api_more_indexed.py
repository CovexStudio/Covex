"""Verify API reads using a private migrated PostgreSQL cluster.

Run only as an unprivileged user in a network namespace with loopback alone.
No DATABASE_URL is used. The cluster has no TCP listener or durable storage.
"""
import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import shlex
import socket
import subprocess
from tempfile import TemporaryDirectory
import uuid

from api_outcomes import BACKEND, SOURCE, check_live_document, refusal, visitor_observation
from check import digest, encode, require, unique
from public_routes import measure
from studio import binding


PROBE = SOURCE/'api_probe/indexed.rs'
OBSERVER = Path(__file__)
TEST = 'api_probe::indexed::indexed_outcomes'
PORT = 58945


@contextmanager
def isolated():
    require({name for _, name in socket.if_nameindex()} == {'lo'}, 'isolate the loopback namespace')
    require(os.geteuid() != 0, 'use an unprivileged user')
    require(not any(k.startswith('PG') or k in {'DATABASE_URL', 'SQLX_DATABASE_URL'}
                    for k in os.environ), 'remove inherited database settings')
    with TemporaryDirectory(prefix='covex-pg-') as tmp:
        token = 'covex_idx_'+uuid.uuid4().hex
        root = Path(tmp).resolve()/token
        root.mkdir(mode=0o700)
        sock = root.parent/'socket'
        sock.mkdir(mode=0o700)
        socket_file = sock/f'.s.PGSQL.{PORT}'
        require(len(os.fsencode(socket_file)) < 108, 'use a shorter private TMPDIR')
        data = root/'db'
        subprocess.run(['initdb','-D',data,'-U','covex_fixture','--auth-local=trust',
                        '--auth-host=reject','--no-sync','--no-locale','--encoding=UTF8'],
                       check=True, stdout=subprocess.DEVNULL, timeout=60)
        ctl = ['pg_ctl','-D',data,'-w','-t','30']
        options = shlex.join(['-h','','-k',str(sock),'-p',str(PORT),'-F',
                              '-c','unix_socket_permissions=0700','-c','cluster_name='+token,
                              '-c','max_connections=12','-c','shared_buffers=16MB'])
        try:
            subprocess.run([*ctl, '-l',root/'server.log','-o',options,'start'],check=True,timeout=45)
            require(socket_file.is_socket() and not socket_file.is_symlink(),
                    'missing private PostgreSQL socket')
            yield dict(os.environ, COVEX_INDEXED_ROOT=str(root), COVEX_INDEXED_FIXTURE=token,
                       CARGO_NET_OFFLINE='true', CARGO_BUILD_JOBS='1')
        finally:
            if (data/'postmaster.pid').exists():
                subprocess.run([*ctl,'-m','fast','stop'], check=True,timeout=45)
            require(not (data/'postmaster.pid').exists() and not socket_file.exists(),
                    'private PostgreSQL did not stop')


def parse(log):
    marker = 'COVEX_INDEXED '
    require(log.count(marker) == 1 and log.count('test result:') == 1
            and f'test {TEST} ... ' + marker in log
            and re.search(r'^test result: ok\. 1 passed; 0 failed; 0 ignored; 0 measured; \d+ filtered out;',
                          log, re.M), 'missing isolated indexed result or unsuccessful test')
    value = json.loads(log.split(marker, 1)[1].splitlines()[0], object_pairs_hook=unique)
    require(type(value) is dict and value, 'no observed indexed outcomes')
    return value


def observe(_bundle):
    with isolated() as env:
        log = subprocess.check_output([
            'cargo','test','--locked','--offline','--jobs','1','--bin','covex-backend',
            TEST,'--','--ignored','--exact','--nocapture','--test-threads=1',
        ], cwd=BACKEND, env=env, timeout=600, text=True)
    return parse(log)


PUBLIC = {'GET /events', 'GET /explore/events', 'GET /covenants'}
OWNER = 'kaspa:qrllllllllllllllllllllllllllllllllllllllllllllllllll7dwxzl23r'
BENEFICIARY = 'kaspa:qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqkx9awp4e'
NETWORK = 'mainnet'
IDENTITY = dict(address=OWNER, network=NETWORK)
PERIOD = 30 * 24 * 60 * 60
TXID = '8'*64
OUTPOINT = TXID + ':7'
DAA = 500_008_811
SOMPI = 650_012_345
KAS = SOMPI / 100_000_000
DISPLAY = '<h1>Field report</h1>'


def membership(add):
    def grade(status, tier=None, prior=None):
        return dict(status=status, network=NETWORK, highest_tier=tier, lapsed_tier=prior,
                    validity_secs=PERIOD)

    beneficiary = dict(highest_tier='BUILDER', status='active', validity_secs=PERIOD)
    unavailable = dict(highest_tier=None, status='unavailable', lapsed_tier=None,
                       expires_at=None, renewal=None)
    wrong = dict(unavailable, error='invalid address parameter', paid_at=None, expires_at_iso=None,
                 expires_in_secs=None, validity_secs=PERIOD)
    add('GET /paid-status', 'main', 'paid_status_handler',
        dict(active=grade('active','PRO'), free=grade('free'), no_account=beneficiary,
             free_account=beneficiary),
        dict(expired=grade('lapsed',prior='PRO'), failed=unavailable, wrong=wrong),
        'A valid payment can establish Builder after a successful absent or Free account lookup. '
        'An unreadable account, a lapsed plan and a mismatched network must remain distinct.')

    def storage(tier, paid_status, megabytes):
        size = megabytes * 1_000_000
        return dict(IDENTITY, ok=True, tier=tier, paid_status=paid_status, quota_bytes=size,
                    available_bytes=size, used_bytes=0, reserved_bytes=0, bytes_over=0,
                    over_quota=False, per_event_breakdown=[])

    builder = dict(tier='BUILDER', paid_status='active', quota_bytes=25_000_000)
    add('GET /platform/storage', 'platform', 'storage_handler',
        dict(free=dict(storage('FREE','free',5), expires_at=None), active=storage('PRO','active',125),
             no_account=builder, free_account=builder),
        dict(expired=storage('FREE','lapsed',5), failed=refusal(503, 'tier_unavailable')),
        'Use decimal byte quotas. PRO, paid fallback and expiry must reconcile with paid status. '
        'An unavailable account table cannot authorize a Free quota.', sources=('wallet_storage',))
    no_credits = dict(IDENTITY, can_deploy=False, deployments_remaining=0,
                      deployments_used=0, max_deployments=0)
    add('GET /deploy-capacity', 'main', 'deploy_capacity_handler',
        dict(IDENTITY, can_deploy=True, deployments_remaining=6, deployments_used=2, max_deployments=8),
        dict(none=no_credits, failed=dict(can_deploy=False, status='unavailable')),
        'Eight purchased credits less two consumed leaves six. No plan and unreadable credits '
        'are different outcomes. A failed read must never suggest another purchase.')
    active = dict(tier='PRO', tier_status='active')
    unavailable = dict(token=None, tier_status='unavailable')
    exhausted = dict(active, token=None, deployments_exhausted=True)
    add('POST /auth-session', 'main', 'auth_session_handler',
        dict(IDENTITY, **active, expires_in_secs=3600),
        dict(failed=unavailable, exhausted=exhausted,
             expired=dict(exhausted, tier='FREE', tier_status='lapsed')),
        'An hour-long local authorization and the purchased plan have separate clocks. '
        'Exhaustion blocks new sessions without changing the owner’s current membership.')
    add('POST /auth-session/consume', 'main', 'consume_auth_token_handler',
        dict(IDENTITY, tier='PRO', consumed=True, deployments_remaining=0),
        dict(repeat=False, other=False, limit=8, used=8,
             failed=dict(http=503, consumed=False, status='unavailable'),
             race=dict(absent=False, inactive=False, successes=1, used=8)),
        'One final credit admits exactly one consume across two open reviews, sequentially and '
        'concurrently. Reject a repeated submit, a deactivated account and a missing account. '
        'An unreadable token record returns 503 without claiming a debit.')


def payments(add):
    # Independent integer conversion. The permanent reference adds exactly
    # 12,345 sompi to a 3.25 KAS price. These are stored accounting facts.
    base = 325_000_000
    amount = base + 12_345
    whole, remainder = divmod(amount, 100_000_000)
    kas = f'{whole}.{remainder:08}'
    tx = '93'*32
    treasury = 'offline-fixture-treasury'
    payer = 'offline-fixture-payer'
    terms = dict(ok=True, network=NETWORK, beneficiary=BENEFICIARY, payer=payer, tier='BUILDER',
                 treasury_address=treasury, intent_id='readfixture', tx_id=tx,
                 required_confirmations=6, amount_sompi_exact=str(amount))
    paid = dict(terms, confirmations=6, status='confirmed')
    marker = dict(terms, via='tag', confirmations=4, status='seen')
    waiting = dict(ok=True, confirmations=0, required_confirmations=6, status='waiting', tx_id=tx)
    add('GET /tier-payments/:tx_id', 'tier_intent', 'payment_handler',
        dict(paid, via='tag'), dict(waiting=waiting, marker=marker),
        'The display marker alone cannot prove credit. Require an exact matching payment and '
        'six confirmations independent of the number already reported by a lookup.',
        sources=('payment_verifier',))
    purchase = dict(paid, amount_kas=kas, amount_sompi=amount, price_kas='3.25', price_sompi=base,
                    price_sompi_exact=str(base), created_at=101, seen_at=111, paid_count=1,
                    payment_note='covex:tier:v1:BUILDER:'+BENEFICIARY, permanent=True,
                    payment_uri=treasury+'?amount='+kas)
    seen = dict(confirmations=4, paid_count=0, payer=payer, required_confirmations=6,
                status='seen', tx_id=tx)
    earlier = dict(seen, confirmations=0, payer=None, status='waiting', paid_count=1, tx_id=None)
    add('GET /tier-intents/:id', 'tier_intent', 'get_handler', purchase,
        dict(marker=seen, earlier=earlier),
        'Preserve the exact price and tagged amount. A renewal may show the earlier paid count '
        'but cannot treat the old payment as a new confirmation.', sources=('payment_verifier',))


def library(add):
    shared = dict(page='/explore')
    summary = dict(tx_id=OUTPOINT, interactive=True, amount_sompi_at_deploy=str(SOMPI),
                   funding_state='unverified', current_balance_kas=None, creator_addr=OWNER,
                   has_custom_ui=True, classification_source='deploy-record')
    add('GET /covenants', 'main', 'covenants_handler', dict(row=summary, total=1),
        dict(error='network_unsupported', ok=False),
        'A post-activation record keeps its exact deployment amount with unknown current balance. '
        'An unsupported network must not look like a successful empty result.',
        sources=('listing_reads',), **shared)
    detail = dict(tx_id=OUTPOINT, owner_addr=OWNER, outpoint_index=7, redeem_script_hex='00',
                  spendable=True, interactive=True, custom_ui_html=DISPLAY, custom_ui_source='creator',
                  amount_sompi_at_deploy=str(SOMPI))
    retired = dict(interactive=False, spendable=False, spent_tx_id='2'*64)
    add('GET /covenants/:covenant_id', 'main', 'covenant_by_id_handler', detail,
        dict(missing=dict(error='covenant not found'), retired=retired),
        'Resolve the exact output and creator document. Re-read the same route immediately '
        'after retirement so cached metadata cannot re-enable a spend.', **shared)
    item = dict(amount_sompi=SOMPI, block_daa_score=DAA, covenant_type='Field & record',
                creator_addr=OWNER, current_coin=None, genesis_covenant_id=None, outpoint_index=7,
                page='html', redeem_kind='demo', revision=3, slug='field-report', tx_id=OUTPOINT)
    events = dict(success=True, coin_rule='covenant-id', events=[item])
    add('GET /explore/events', 'explore_allowlist', 'handler', events, dict(events, events=[]),
        'An exact creator-owned Terminal page disappears when its last indexed output is spent.',
        sources=('genesis_record',), **shared)
    add('GET /terminal-config/:covenant_id', 'main', 'get_terminal_config_handler',
        dict(config=dict(theme='mint'), revision=3, success=True, content_digest='9'*64, ui_html=DISPLAY),
        dict(config={}, revision=0, success=True, content_digest='', ui_html=''),
        'A creator page must retain its revision and digest. An unknown page has no saved version.')
    # The legacy account summary is explicitly cent-rounded (db::round_kas).
    # All monetary decisions above use the separately pinned integer amount.
    account = dict(address=OWNER, total_covenants=1, summary_scope='page', paid_covenants=0,
                   value_at_deploy_kas=round(KAS, 2), verified_balance_kas=-0.0, funded_covenants=0,
                   unverified_covenants=1)
    add('GET /address/:addr', 'main', 'address_summary_handler', account,
        dict(code='portfolio_changed', error='Portfolio order or membership changed. Restart from page 1.'),
        'A stable portfolio keeps the exact indexed row and separates historical and verified sums. '
        'A mismatched revision forces a fresh first page.', **shared)
    claim = dict(covenant_id=OUTPOINT, tx_id=TXID, outpoint_index=7, network=NETWORK,
                 p2sh_address='fixture-lock', redeem_kind='demo', redeem_script_hex='00',
                 amount_sompi=str(SOMPI), amount_source='record', owner_addr=OWNER,
                 spent=False, spent_tx_id=None)
    claimed = dict(address=OWNER, total=1, amount_source='record', covenants=[claim])
    add('GET /address/:addr/claimed', 'main', 'claimed_covenants_handler', claimed,
        dict(claimed, covenants=[dict(claim, spent=True, spent_tx_id='2'*64)]),
        'The claim list preserves the recorded amount and script after spend with the actual '
        'spent marker, never a new chain observation.', **shared)
    attested = dict(kind='attested', name=None, vouched_by=None, label='attested by the name service',
                    fresh_for_secs=None, reason=dict(code='no_claim',
                                                    note='This address has not claimed a .kas domain.'))
    chosen = dict(kind='self_chosen', label='chosen by this address', name=None, vouched_by='nobody')
    name = dict(ok=True, address=OWNER, attested=attested, self_chosen=chosen)
    add('GET /profile/:address/names', 'main', 'profile_names_handler',
        dict(name, self_chosen=dict(chosen, name='Field reader')), name,
        'A chosen name stays separate from a missing independent attestation.',
        sources=('attested_name',))


def activity(add):
    created = dict(action='created', amount_kaspa=KAS, detail='Created locally', timestamp=102)
    updated = dict(action='updated', amount_kaspa=0.0, detail='Page updated', timestamp=103)
    deploy = dict(action='deployed', amount_kaspa=KAS, detail='Field & record',
                  network=NETWORK, timestamp=101, daa_score=DAA)
    actions = dict(covenant_id=OUTPOINT, total=3, actions=[deploy, created, updated], truncated=False)
    add('GET /covenants/:covenant_id/actions', 'main', 'covenant_actions_handler', actions,
        dict(actions, covenant_id='fe'*32, total=0, actions=[]),
        'The indexed deployment precedes the two event rows. No unrelated activity is included.',
        page='/explore')

    def page(item, key, cursor):
        row = dict(item)
        row.update(event_type=row.pop('action'), id=key, network=NETWORK, covenant_id=OUTPOINT)
        return dict(address=OWNER, total=None, returned=1, events=[row], next_before_id=cursor)

    add('GET /events', 'main', 'events_handler',
        dict(latest=page(updated,2,'2'), earlier=page(created,1,None)),
        dict(events=[], invalid_query=True, error='Use a positive before_id without an offset.'),
        'The address cursor returns precisely the two matching rows. Mixing an offset and cursor '
        'must be refused.', sources=('listing_reads',), page='/explore')
    origin = 'https://covex.studio/'
    add('GET /og/covenant/:covenant_id', 'main', 'og_covenant_handler',
        dict(title='Field &amp; record · 6.50 KAS at deploy on Covex', canonical=origin+'covenant/'+OUTPOINT,
             image=origin+'api/og-card/'+TXID+'%3A7'),
        dict(title='Covenant on Covex', canonical=origin+'covenant/'+'ff'*32, image=origin+'og-cover.png'),
        'Anonymous previews escape the title, distinguish deployment value and percent-encode '
        'the exact output in the image link. No amount is invented for an unknown output.',
        page='/explore', sources=('site_config',))
    add('GET /og-card/:covenant_id', 'main', 'og_card_handler',
        dict(type='image/png', width=1200, height=630), dict(status=307, to=origin+'og-cover.png'),
        'Decode the exact output’s populated share image. Missing records redirect to the static cover.',
        page='/explore', sources=('site_config',), observer='render')


def contracts():
    result = {}
    probe = binding(PROBE)
    source = binding(OBSERVER)
    router = binding(SOURCE/'main.rs')
    helpers = [binding(SOURCE/'api_probe.rs'), binding(OBSERVER.with_name('api_outcomes.py'))]
    migrations = sorted((BACKEND/'migrations').glob('*.sql'))
    require(migrations, 'missing indexed migrations')
    schema = digest(encode([binding(path) for path in migrations]))

    def add(action, module, entry, positive, negative, basis, *,
            sources=(), observer='ledger', page='/studio'):
        key = 'api:'+action
        require(key not in result, 'duplicate indexed contract')
        if action in PUBLIC:
            mode = 'read-back'
            live = dict(action=action, status=200, build=True, document=True)
            boundary = ('Validate the existing anonymous GET and backend identity. '
                        'Store no addresses, creator content or requests.')
        else:
            mode = 'policy'
            live = dict(action=action, page=page, requests=0, writes=0, walletRequests=0, build=True)
            boundary = ('Open '+page+' on the verified frontend without a wallet. Stop before '
                        'any personal lookup or write. Replay cases only on a private migrated database.')
        deps = sorted({i for i in ('db', *sources) if i != module})
        result[key] = dict(
            version='covex.api-observation.v2', owner='API',
            implementation=binding(SOURCE/(module+'.rs')), entry='async fn '+entry+'(',
            router=router, sources=helpers+[binding(SOURCE/(src+'.rs')) for src in deps],
            observer=source, migrations=schema, expectedSource=basis, boundary=boundary, liveMode='read-only',
            cases=dict(positive=dict(test=probe, observer=observer, expected=positive),
                       negative=dict(test=probe, observer=observer, expected=negative),
                       live=dict(test=source, observer=mode, expected=live)))
    for group in (membership, payments, library, activity):
        group(add)
    return result


def public_document(action, body):
    """Check redacted public listings, never a personal history or a treasury request."""
    require(action in PUBLIC and type(body) is dict and 'error' not in body, 'unexpected public response')
    if action == 'GET /covenants':
        rows = body.get('covenants')
        require(type(rows) is list and type(body.get('total')) is int
                and 0 <= len(rows) <= body['total'] and body.get('offset') == 0
                and (rows or body['total'] == 0), 'inconsistent first page')
        ids = set()
        for row in rows:
            require(type(row) is dict and type(row.get('tx_id')) is str and row['tx_id']
                    and row['tx_id'] not in ids and type(row.get('network')) is str
                    and row['network'].startswith('mainnet')
                    and type(row.get('block_daa_score')) is int and row['block_daa_score'] >= 474_165_565
                    and type(row.get('interactive')) is bool
                    and row.get('funding_state') in ('funded','empty','unverified'),
                    'wrong network, funding state or repeated covenant')
            ids.add(row['tx_id'])
            amount = row.get('amount_sompi_at_deploy')
            require(amount is None or type(amount) is str and re.fullmatch('0|[1-9][0-9]*', amount),
                    'imprecise deployment amount')
            require('current_balance_kas' in row, 'missing current balance field')
            balance = row['current_balance_kas']
            if row['funding_state'] == 'unverified':
                require(balance is None, 'unverified balance presented as measured')
            else:
                require(type(balance) in (int,float) and balance >= 0
                        and (balance > 0) == (row['funding_state'] == 'funded'), 'wrong verified balance')
        return
    rows = body.get('events')
    require(type(rows) is list, 'missing public events')
    if action == 'GET /explore/events':
        require(body.get('success') is True and body.get('coin_rule') == 'covenant-id',
                'incomplete active-event coverage')
        seen = set()
        for row in rows:
            require(type(row) is dict and type(row.get('tx_id')) is str and row['tx_id']
                    and row['tx_id'] not in seen and row.get('page') in ('html','puck')
                    and type(row.get('outpoint_index')) is int and row['outpoint_index'] >= 0
                    and type(row.get('amount_sompi')) is int and row['amount_sompi'] > 0,
                    'invalid event reference or amount')
            seen.add(row['tx_id'])
        return
    require('address' in body and body['address'] is None and type(body.get('returned')) is int
            and body['returned'] == len(rows), 'wrong public event count or private lookup')
    previous = None
    for row in rows:
        require(type(row) is dict and type(row.get('id')) is int and row['id'] > 0
                and (previous is None or row['id'] < previous)
                and type(row.get('event_type')) is str and row['event_type'], 'invalid event ordering')
        previous = row['id']
    cursor = body.get('next_before_id')
    require(cursor is None or rows and cursor == str(previous), 'wrong event cursor')


def live_observation(action, backend, health, capture, frontend=None):
    """Assess independent read-only evidence. This helper performs no network operations."""
    require(type(backend) is str and re.fullmatch('[a-f0-9]{40}|[a-f0-9]{64}', backend),
            'invalid release revision')
    check_live_document('GET /health', health, backend)
    rules = contracts()
    require('api:'+action in rules, 'unknown indexed operation')
    if action in PUBLIC:
        require(type(capture) is dict and capture.keys() == {'method','path','status','body'}
                and capture['method'] == 'GET' and capture['path'] == '/api'+action.split(' ',1)[1]
                and type(capture['status']) is int and capture['status'] == 200,
                'wrong public response')
        public_document(action, capture['body'])
        return dict(action=action, status=capture['status'], build=True, document=True)
    page = rules['api:'+action]['cases']['live']['expected']['page']
    return visitor_observation(action, page, capture, frontend)


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('bundle', type=Path)
    cli.add_argument('directory', type=Path)
    args = cli.parse_args()
    scope = measure(args.bundle, args.directory, observe, contracts)
    print('Offline indexed checks:', len(scope['checked']))
    print('Scope SHA-256', digest(encode(scope)))
