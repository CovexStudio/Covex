"""Check private, disposable service outcomes without a node or external API.

Run inside the existing loopback-only PG wrapper. The in-memory router and
the database are discarded at the end of every isolated invocation.
"""
import argparse
from decimal import Decimal
import json
from pathlib import Path
import re
import subprocess

from api_more_indexed import isolated
from api_outcomes import BACKEND, SOURCE, check_live_document, refusal, visitor_observation
from check import digest, encode, require, unique
from public_routes import measure
from studio import binding


PROBE = SOURCE/'api_probe/additional.rs'
OBSERVER = Path(__file__)
TEST = 'api_probe::additional::additional_outcomes'
CHALLENGE = 'api_probe::additional::additional_integrity'
PERSISTENCE = 'api_probe::additional::additional_persistence'
OWNER = 'kaspa:fixture00000000000000000000000000001'
OTHER = 'kaspa:fixture00000000000000000000000000002'
EVENT = '00000000-0000-4000-8000-000000000001'
INTENT = '00000000-0000-4000-8000-000000000002'
APPROVAL_FIXTURE = SOURCE/'pending_spend_fixture.json'
FIXTURE_DIGEST = '7a3a05cd6b87acc50fd2a5e50ae7f0bb757bed698fc44730140defdb53cc0dd1'
PUBLIC = {'GET /markets','GET /event-index','GET /events/attestor-monitor',
          'GET /stats','GET /analytics','GET /status','GET /csp-reports/summary'}
UNAVAILABLE = dict(http=503,ok=False,status='unavailable',reason=True,claims=[])
RACE = dict(retained=True, statuses=[200,409])
STORAGE = dict(initial_http=503,initial_ok=False,after_failure=404,retry_created=True,
               update_http=503,update_ok=False,prior_record_visible=True)


def parse(log, test=TEST):
    marker = 'COVEX_ADDITIONAL '
    require(test in (TEST, CHALLENGE, PERSISTENCE) and log.count(marker) == 1
            and log.count('test result:') == 1
            and re.search(r'^test ' + re.escape(test) + r' \.\.\. ' + marker, log, re.M)
            and re.search(r'^test result: ok\. 1 passed; 0 failed; 0 ignored; 0 measured; \d+ filtered out;',
                          log, re.M), 'missing isolated additional API result or unsuccessful test')
    value = json.loads(log.split(marker, 1)[1].splitlines()[0], object_pairs_hook=unique)
    require(type(value) is dict and value, 'no additional API observations')
    encode(value)  # Reject non-JSON values, including NaN and infinity.
    return value


def run(test):
    require(test in (TEST, CHALLENGE, PERSISTENCE), 'unknown isolated API test')
    with isolated() as env:
        result = subprocess.run([
            'cargo','test','--locked','--offline','--jobs','1','--bin','covex-backend',
            test,'--','--ignored','--exact','--nocapture','--test-threads=1',
        ], cwd=BACKEND, env=env, timeout=600, stdout=subprocess.PIPE, text=True)
    if result.returncode:
        # Keep the actual assertion failure in the offline test receipt.
        print(result.stdout)
        result.check_returncode()
    return parse(result.stdout, test)


def observe(_bundle):
    """All three independent tests must run. A normal handler run alone is insufficient."""
    integrity = run(CHALLENGE)
    require(encode(integrity) == encode(dict(concurrent=RACE,sub_sompi=400,
                                             partial=[],read_outages=[])),
            'incomplete concurrency, precision or unavailable service checks')
    persistence = run(PERSISTENCE)
    require(encode(persistence) == encode(STORAGE), 'approval storage did not preserve the prior state')
    rows = run(TEST)
    post = rows['api:POST /chess-table/:id']
    create = rows['api:POST /platform/pending']['negative']
    append = rows['api:POST /platform/pending/:id/signatures']['negative']
    require('concurrent' not in post['positive'] and 'sub_sompi_http' not in post['negative']
            and 'persistence' not in create and 'persistence' not in append, 'duplicate additional result')
    post['positive']['concurrent'] = integrity['concurrent']
    post['negative']['sub_sompi_http'] = integrity['sub_sompi']
    create['persistence'] = {k:v for k,v in persistence.items() if k.startswith('initial_')
                             or k in ('after_failure','retry_created')}
    append['persistence'] = {k:v for k,v in persistence.items() if k.startswith('update_')
                             or k == 'prior_record_visible'}
    return rows

def chess(add):
    stakes = dict(stakeKas='10.00000001', feeBps=200)
    table = dict(stakes, hostTx='e8'*32, owner=OWNER, host=OWNER, joiner=OTHER, status='matched',
                 turn='w', moves=[], joinerFunded=False, redeemKind='channel')

    def invalid(reason):
        return dict(success=False,error=reason)

    bad_fee = invalid('chess table fee must stay at 200 basis points (2 percent)')
    add('GET /chess-table/:id', 'chess_table', 'get_table',
        dict(success=True, same_record=True, chess=table),
        dict(missing=invalid('No chess table is saved for this link.'),
             invalid=invalid('chess table id must be 64 hex characters')),
        'A normalized table identifier must read the persisted matched table and preserve the original stake.',
        observer='read-back')
    add('POST /chess-table/:id', 'chess_table', 'save_table',
        dict(stakes, created=True, matched=True, legacy_fee=200, decimal_fee=200,
             joiner=OTHER, to='matched', concurrent=RACE,
             **{'from':'seeking'}),
        dict(amount=invalid('the chess stakeKas cannot change'),
             other=invalid('the chess host cannot change'),
             backwards=invalid('the recorded chess joiner cannot change'),
             fee=bad_fee, still_absent=True,
             invalid_fees={key:bad_fee for key in ('below','above','fractional','quoted','null','boolean')},
             sub_sompi=invalid('chess stake must be a whole sompi amount from 1 to 1000 KAS'),
             sub_sompi_http=400),
        'Exactly one competing host can open the same table. Reject changes to a matched table and fractional sompi.',
        observer='storage')


def events(add):
    def event(action, entry, ok, refusal, basis):
        add(action,'parimutuel',entry+'_handler',ok,refusal,basis,
            deps=('parimutuel/ticket_checks',))

    closed = dict(ok=False,code='parimutuel_recovery_only',recovery_only=True)
    visible = dict(id=EVENT,event_id=EVENT,state='joining',question='Saved event',fee_bps=200,
                   attestor_status='pending',request_claimed=True,roster_funding_closed=True,
                   capability_code=closed['code'],has_locked_tickets=False,ticket_chain_status_verified=True)
    entry = dict(id=INTENT,state='intent',side=0,stake_sompi=1_000_000_001,chain_spent=None,deploy_tx_id=None)
    event('GET /markets','list',
          dict(ok=True,visible=1,record=visible),
          dict(ok=False,error='market list is temporarily unavailable'),
          'Exclude the unclaimed event. Report a failed catalogue read without claiming a successful empty list.')
    event('GET /markets/:id','get',
          dict(ok=True,record=visible,intent=entry,fee_sompi=1_234_567),
          dict(ok=False,error='no market with this id'),
          'The intent has an exact stake and fee but no locked output or spending history.')
    event('GET /event-index','event_index',
          dict(ok=True,count=1,same_record=True,event_id=EVENT,roster_funding_closed=True),
          dict(ok=False,events=[]),
          'The index and the published event must agree on identity and closed participation.')
    event('GET /events/attestor-monitor','attestor_monitor',
          dict(ok=True,alerts=[],counts=dict(invalid=0,overdue=0,pending=1,quarantined=0,
                                             settled=0,settlement_unverified=0,unavailable=0,usable=0)),
          UNAVAILABLE,
          'An unreadable catalogue cannot establish zero alerts. Recovery must restore the actual counts.')
    event('GET /markets/:id/bids/:bid_id/spec','bid_spec',
          closed, dict(ok=False,error='unknown ticket'),
          'Keep the funding document unavailable, even for an existing unconfirmed intent.')
    for action, handler, invalid in [
        ('GET /markets/create-challenge/:request_id','create_challenge',dict(status=405,bytes=0)),
        ('GET /markets/:id/join-challenge','join_challenge',dict(status=400,body=True)),
        ('GET /markets/:id/freeze-challenge','freeze_challenge',dict(status=400,body=True)),
        ('POST /markets','create',dict(status=422,body=True)),
        ('POST /markets/:id/join','join',dict(status=422,body=True)),
        ('POST /markets/:id/freeze','freeze',dict(status=422,body=True)),
    ]:
        event(action,handler,closed,invalid,
              'A legacy request must stop at the recovery notice. A malformed request cannot start an operation.')


def approvals(add):
    def pending(action, entry, positive, negative, basis):
        add(action,'pending_spend',entry+'_handler',positive,negative,basis,observer='storage')

    before = dict(ok=True,original=True,matching_slots=True,signed=1,lifetime_ms=3*3600*1000)
    after = dict(before,signed=2)
    pending('POST /platform/pending','create',
            dict(created=True,refused=0,stored=True,record=before),
            dict(unsigned=refusal(400,'refused'),mismatch=refusal(400,'bad_id'),
                 persistence=dict(initial_http=503,initial_ok=False,after_failure=404,retry_created=True)),
            'Only an existing, complete first approval can create the request. A failed save must leave no record.')
    pending('GET /platform/pending','list',
            dict(ok=True,same_record=True,signer_matches=True,
                 public=dict(project_id='p1',project='Escrow test',entry='release',slots=2,signed=1,size=2139)),
            dict(need_filter=refusal(400,'need_filter'),invalid=refusal(400,'bad_signer'),other=[]),
            'Match the same request by project and signer. Never include unsigned bytes or signatures in a listing.')
    pending('GET /platform/pending/:id','get',
            dict(before=before,after=after,same_expiry=True),
            dict(missing=refusal(404,'gone'),bad=refusal(400,'bad_id')),
            'Completing the approval must preserve the identity, exact unsigned bytes and original expiry.')
    pending('POST /platform/pending/:id/signatures','sigs',
            dict(added=1,refused=0,record=after,replay=dict(added=0,refused=0),persisted=True,idempotent=True),
            dict(malformed=refusal(400,'bad_id'),bad=dict(ok=True,added=0,refused=1),unchanged=True,
                 persistence=dict(update_http=503,update_ok=False,prior_record_visible=True)),
            'Use only the second approval in the pinned fixture. Refusals, replays and storage errors preserve the original record.')

def privacy(add):
    category = dict(report_disposition='enforce',effective_directive='img-src',
                    blocked='https://assets.invalid', document_path='/studio/c/:id')
    stored = [dict(category,body_kind=kind, source_origin='https://visitor.invalid', report_json='{}')
              for kind in ('report-to','report-uri')]
    add('POST /csp-report','csp_report','csp_report_handler',
        dict(accepted=[204,204],empty_body=True,stored=stored),
        dict(large=413,media_type=415,ignored=204,remaining=2),
        'Store only the page category and origins for both browser report formats. Discard samples, IDs, fragments and queries.',
        observer='storage')
    add('GET /csp-reports/summary','csp_report','csp_summary_handler',
        dict(summary=dict(ok=True,days=60,total_reports=2,distinct_rows=1,max_rows=200),
             min_days=1,group=dict(category,count=2)),
        dict(ok=False,error='summary unavailable'),
        'Group both active reports once. Bound the date range and omit expired reports and database errors.')


def metrics(add):
    # Display KAS has two decimals. Derive it directly from the independent
    # fixture amounts in sompi, without a binary floating-point aggregation.
    def display(amount):
        whole, frac = divmod((amount + 500_000)//1_000_000,100)
        return f'{whole}.{frac:02d}'.removesuffix('0')

    def figures(rows):
        funded = sum(current is not None and current > 0 for _, current in rows)
        return dict(total_covenants=len(rows), active_covenants=funded, funded_covenants=funded,
                    verified_empty_covenants=sum(current == 0 for _, current in rows),
                    unverified_covenants=sum(current is None for _, current in rows),
                    verified_covenants=0, verified_balance_kas=display(sum(c or 0 for _, c in rows)),
                    tvl_kas=display(sum(deployed for deployed, _ in rows)))

    own = [(650_012_345,123_999_999),(325_000_000,0)]
    summary = figures([*own,(150_000_001,None)])
    add('GET /status','main','status_handler',
        dict(figures=summary,indexed=3,network='mainnet',ready='ok',node_connected=False),
        UNAVAILABLE,
        'Count the checked, funded, empty and unverified records on the reported network without assuming node connectivity.',
        deps=('node_status',))
    add('GET /stats','main','platform_stats_handler',
        dict(summary=summary,network='mainnet',empty=figures([]),indexed=3,confirmed_payments=0),
        dict(http=503,sanitized=True,summary_exposed=False),
        'Calculate the display totals in sompi. Serve neither statistics nor internal database details after a failed query.')
    add('GET /analytics','main','analytics_handler',
        dict(overview=summary,owner=figures(own),network='mainnet',absent=figures([]),
             all_networks=figures([*own,(5_525_000_000,700_000_000)]),same_unfiltered=True),
        dict(owner=UNAVAILABLE,overview=UNAVAILABLE),
        'A missing creator has zero records only after a successful read. The all-network filter must match an unfiltered query.')


GROUPS = (chess,events,approvals,privacy,metrics)


def contracts():
    result = {}
    probe = binding(PROBE)
    source = binding(OBSERVER)
    router = binding(SOURCE/'main.rs')
    helpers = [binding(SOURCE/'api_probe.rs'), binding(OBSERVER.with_name('api_outcomes.py')),
               binding(OBSERVER.with_name('api_more_indexed.py'))]
    migrations = sorted((BACKEND/'migrations').glob('*.sql'))
    require(migrations, 'missing migrated fixtures')
    schema = digest(encode([binding(path) for path in migrations]))
    require(digest(APPROVAL_FIXTURE.read_bytes()) == FIXTURE_DIGEST, 'unknown approval fixture')
    files = {'main':router}

    def implementation(name):
        if name not in files:
            files[name] = binding(SOURCE/(name+'.rs'))
        return files[name]

    def add(action,module,entry,positive,negative,basis, *,deps=(), observer='native'):
        key = 'api:'+action
        require(key not in result, 'duplicate additional action')
        if action in PUBLIC:
            mode = 'read-back'
            live = dict(action=action,status=200,build=True,document=True)
            boundary = ('Validate the anonymous GET and backend identity. Keep only the result and never '
                        'retain event identifiers, reports or response bodies in this receipt.')
        else:
            mode = 'policy'
            live = dict(action=action,page='/explore',requests=0,writes=0,walletRequests=0,build=True)
            boundary = ('Read Explore without a wallet, individual lookup, challenge or write. '
                        'All record operations and writes are restricted to the isolated fixture.')
        sources = helpers + [implementation(src) for src in ('db',*deps)]
        if module == 'pending_spend':
            sources.append(binding(APPROVAL_FIXTURE))
        result[key] = dict(
            version='covex.api-observation.v2',owner='API',
            implementation=implementation(module),entry='async fn '+entry+'(',
            router=router,sources=sources,migrations=schema,observer=source,expectedSource=basis,
            boundary=boundary,liveMode='read-only',
            cases=dict(positive=dict(test=probe,observer=observer,expected=positive),
                       negative=dict(test=probe,observer=observer,expected=negative),
                       live=dict(test=source,observer=mode,expected=live)))
    for group in GROUPS:
        group(add)
    require({'api:'+action for action in PUBLIC} <= result.keys(), 'unbound public validator')
    return result

def count(value):
    return type(value) is int and 0 <= value <= (1 << 53)-1


def aggregate(action, body, backend):
    status = action == 'GET /status'
    stats = action == 'GET /stats'
    require(body.get('network') == ('mainnet' if status else 'all'), 'wrong aggregate network')
    if status:
        require(body.get('status') == 'ok' and body.get('git_commit_full') == backend
                and body.get('node_connected') is True, 'status lacks a connected, matching backend')
    summary = body.get('summary') if stats else body
    names = ('total_covenants','indexed_covenants','active_covenants','funded_covenants',
             'unverified_covenants','verified_empty_covenants','paid_covenants','verified_covenants')
    require(type(summary) is dict and all(count(summary.get(name)) for name in names),
            'missing or inexact aggregate counts')
    total, indexed, active, funded, unknown, empty, paid, verified = (summary[name] for name in names)
    require(total == indexed == funded + unknown + empty and active == funded and paid == verified <= total,
            'inconsistent balances, paid, indexed, or checked population')
    deploy_name = 'value_at_deploy_kas' if action == 'GET /analytics' else 'funded_at_deploy_kas'
    for name in (deploy_name,'tvl_kas','verified_balance_kas'):
        amount = summary.get(name)
        require(type(amount) in (float,int) and 0 <= amount <= (1 << 53)//100, 'invalid display amount')
        display = Decimal(str(amount))
        require(not display.is_signed() and display.as_tuple().exponent >= -2, 'invalid display precision or sign')
    require(summary['tvl_kas'] == summary[deploy_name], 'disagreeing deployment snapshots')
    if stats:
        require(count(summary.get('confirmed_payments'))
                and type(summary.get('treasury_inflow_sompi')) is str
                and re.fullmatch(r'0|[1-9]\d*',summary['treasury_inflow_sompi'],re.ASCII),
                'unavailable or imprecise treasury figures')


def recovery_catalogue(action, body):
    keys = ('markets','legacy_markets') if action == 'GET /markets' else ('events',)
    require(all(type(body.get(key)) is list for key in keys), 'incomplete recovery catalogue')
    seen = set()
    rows = [r for key in keys for r in body[key]]
    for item in [body,*rows]:
        require(type(item) is dict and item.get('roster_funding_closed') is True
                and item.get('capability_code') == 'parimutuel_recovery_only'
                and type(item.get('capability_reason')) is str and item['capability_reason'].strip(),
                'missing recovery notice')
    for key in keys:
        for row in body[key]:
            event = row.get('event_id')
            claimed = row.get('request_claimed')
            require(type(event) is str and event.strip() and event == row.get('id') and event not in seen
                    and type(claimed) is bool and (key == 'events' or claimed == (key == 'markets'))
                    and count(row.get('fee_bps')) and row['fee_bps'] <= 10000
                    and type(row.get('has_locked_tickets')) is bool
                    and type(row.get('ticket_chain_status_verified')) is bool,
                    'inconsistent or incomplete event')
            seen.add(event)


def monitoring(body):
    names = {'invalid','overdue','pending','quarantined','settled','settlement_unverified','unavailable','usable'}
    counts, alerts = body.get('counts'), body.get('alerts')
    require(type(counts) is dict and counts.keys() == names and all(count(n) for n in counts.values())
            and type(alerts) is list and len(alerts) <= sum(counts.values()), 'incomplete event monitor')
    seen = set()
    for alert in alerts:
        require(type(alert) is dict and type(alert.get('event_id')) is str and alert['event_id'].strip()
                and alert['event_id'] not in seen and alert.get('lifecycle') in (
                    'resolution_overdue','attestation_quarantined','attestation_invalid','unavailable'),
                'invalid or duplicate alert')
        seen.add(alert['event_id'])


def report_summary(body):
    paths = {'/','/tools/daa/index.html','/roadmap','/build','/design','/sandbox','/pricing','/activity',
             '/explore','/opcodes','/cosign','/recover','/developers','/readme','/studio','/address/:id',
             '/studio/c/:id','/studio/:id','/covenant/:id','/tools/:id','/other'}
    tokens = ('','inline','eval','wasm-eval','data','blob','self','about','trusted-types-policy','trusted-types-sink')
    keys = {'effective_directive','blocked','document_path','report_disposition','count','last_seen'}
    rows, total = body.get('rows'), body.get('total_reports')
    require(body.keys() <= {'ok','days','total_reports','distinct_rows','max_rows','rows','note'}
            and type(rows) is list and count(total) and count(body.get('distinct_rows'))
            and len(rows) == body['distinct_rows'] <= 200 and count(body.get('max_rows'))
            and body['max_rows'] == 200 and count(body.get('days')) and body['days'] == 7,
            'incomplete browser report summary')
    retained = 0
    for row in rows:
        require(type(row) is dict and row.keys() == keys
                and type(row['document_path']) is str and row['document_path'] in paths
                and type(row['effective_directive']) is str and re.fullmatch(r'[a-z0-9-]{1,64}',row['effective_directive'])
                and row['report_disposition'] in ('report','enforce')
                and type(row['blocked']) is str and (row['blocked'] in tokens
                    or re.fullmatch(r'https?://[a-z0-9.:-]{1,253}',row['blocked']))
                and count(row['count']) and row['count'] > 0 and count(row['last_seen']) and row['last_seen'] > 0,
                'unexpected report data, raw content or unknown page')
        retained += row['count']
    require(retained == total or len(rows) == 200 and retained < total, 'inconsistent browser report counts')


def public_document(action, body, backend):
    """Only validate captured documents. Do not fetch or persist response contents."""
    require(action in PUBLIC and type(body) is dict and 'error' not in body
            and body.get('status') != 'unavailable' and body.get('ok',True) is True,
            'failed or unrecognized public API response')
    if action in ('GET /status','GET /stats','GET /analytics'):
        return aggregate(action,body,backend)
    require(body.get('ok') is True,'incomplete public response')
    if action in ('GET /markets','GET /event-index'):
        return recovery_catalogue(action,body)
    if action == 'GET /events/attestor-monitor':
        return monitoring(body)
    require(action == 'GET /csp-reports/summary', 'unrecognized capture')
    report_summary(body)


def live_observation(action, backend, health, capture, frontend=None):
    """Interpret evidence from an independently verified deployment. No network calls."""
    require(type(backend) is str and re.fullmatch('[a-f0-9]{40}|[a-f0-9]{64}',backend),
            'invalid backend revision')
    check_live_document('GET /health',health,backend)
    if action in PUBLIC:
        require(type(capture) is dict and capture.keys() == {'method','path','status','body'}
                and capture['method'] == 'GET' and capture['path'] == '/api'+action.split(' ',1)[1]
                and type(capture['status']) is int and capture['status'] == 200, 'wrong public response')
        public_document(action,capture['body'],backend)
        return dict(action=action,status=200,document=True,build=True)
    known = set()
    for group in GROUPS:
        group(lambda name,*args,**kwargs: known.add(name))
    require(action in known, 'unrecognized protected operation')
    evidence = visitor_observation(action,'/explore',capture,frontend)
    for request in capture['requests']:
        require(not re.fullmatch(r'(?:/api)?/(?:platform/pending(?:/.*)?|markets/.+|chess-table/.+|csp-report/?)',
                                 request['path']), 'individual lookup or challenge attempted')
    return evidence


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    modes = cli.add_mutually_exclusive_group()
    modes.add_argument('--challenge',action='store_true',help='Only run the concurrency and service failure checks.')
    modes.add_argument('--persistence',action='store_true',help='Only run the interrupted storage checks.')
    cli.add_argument('bundle',type=Path,nargs='?')
    cli.add_argument('directory',type=Path,nargs='?')
    args = cli.parse_args()
    if args.challenge or args.persistence:
        if args.bundle or args.directory:
            cli.error('A diagnostic test does not write an evidence packet.')
        print(encode(run(CHALLENGE if args.challenge else PERSISTENCE)).decode())
        return
    if not args.bundle or not args.directory:
        cli.error('Provide the existing build directory and a new private evidence directory.')
    scope = measure(args.bundle,args.directory,observe,contracts)
    print('Offline additional checks:', len(scope['checked']))
    print('Scope SHA-256', digest(encode(scope)))


if __name__ == '__main__':
    main()
