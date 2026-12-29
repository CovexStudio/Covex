"""Offline release checks for creator discovery and retired built-in routes.

The exact ignored Rust test runs in a fresh Unix-socket cluster provided by
api_more_indexed.isolated. No addresses, signatures, or active challenges
are obtained from any external service. No live operations are performed.
"""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import re
import subprocess

from api_more_indexed import isolated
from api_outcomes import BACKEND, SOURCE, UNSUPPORTED, check_live_document, visitor_observation
from check import ROOT, digest, encode, require, unique
from public_routes import measure
from studio import binding


PROBE = SOURCE/'api_probe/creator.rs'
OBSERVER = Path(__file__)
TEST = 'api_probe::creator::creator_outcomes'
CATALOG = ROOT/'shared/templates-catalog.json'
PUBLIC = frozenset({'GET /chess/tables', 'GET /events/templates', 'GET /events/listings',
                    'GET /games/kinds', 'GET /games/listings', 'GET /marketplace/templates'})
PIN = '1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f'
OWNER = 'kaspa:qrllllllllllllllllllllllllllllllllllllllllllllllllll7dwxzl23r'
HASH = '41'*32
CID = '42'*32
DIGEST = 'ab'*32
OPEN = '10'*32
KIND = '30'*32
LISTING = 'a1'*32
VAULT = hashlib.blake2b(b'\0', digest_size=32).hexdigest()


def parse(log):
    marker = 'COVEX_CREATOR '
    require(log.count(marker) == 1 and log.count('test result:') == 1
            and f'test {TEST} ... ' + marker in log
            and re.search(r'^test result: ok\. 1 passed; 0 failed; 0 ignored; 0 measured; \d+ filtered out;',
                          log, re.M), 'missing isolated creator result or unsuccessful test')
    value = json.loads(log.split(marker, 1)[1].splitlines()[0], object_pairs_hook=unique)
    require(type(value) is dict and value, 'no observed creator results')
    return value


def observe(_bundle):
    with isolated() as env:
        log = subprocess.check_output([
            'cargo','test','--locked','--offline','--jobs','1','--bin','covex-backend',
            TEST,'--','--ignored','--exact','--nocapture','--test-threads=1',
        ], cwd=BACKEND, env=env, timeout=600, text=True)
    return parse(log)


def identity(add):
    def challenge(message, **extra):
        return dict(message=message, other_owner=False, first=True, again=False, **extra)

    for path, entry, tag, field, value, intent, helper in [
        ('name', 'display_name', 'name', 'display_name', 'Field Notes', 'set:', 'display_name'),
        ('attest', 'attest', 'attest', 'kas_domain', 'field-notes.kas', 'claim:', 'attested_name'),
    ]:
        prefix = f'covex-{tag}:{OWNER}:{{nonce}}:'

        def expected(action, saved):
            return challenge(prefix+action, ok=True, intent=action, expires_in_secs=300, **{field:saved})

        add('GET /profile/'+path+'-challenge/:address', 'main', entry+'_challenge_handler',
            dict(set=expected(intent+value, value), clear=expected('clear', None)), dict(ok=False),
            'Canonical set and clear operations, invalid input, and one-use address binding.',
            deps=(helper,), page='/studio')
    add('GET /paid-status/renewal-prompt-challenge/:address', 'main',
        'renewal_prompt_challenge_handler',
        challenge('covex-renewal-prompt:'+OWNER+':{nonce}', expires_in_secs=300), UNSUPPORTED,
        'Two distinct nonces for an address preference. POST is unsupported.', page='/studio')
    add('GET /terminal-config-challenge/:covenant_id', 'main', 'terminal_config_challenge_handler',
        dict(legacy=challenge('covex-config:'+CID+':{nonce}', version=1),
             current=challenge('covex-config-v2:'+CID+':7:'+DIGEST+':{nonce}', version=2)),
        dict(invalid=[dict(status=400, success=False)]*4),
        'Legacy and digest-bound challenges. Both revision and digest are required for v2.',
        page='/studio')

    def blocked(status, code):
        return dict(status=status, body=dict(ok=False, code=code))

    def proof(route):
        return challenge('covex-claim'+route+':{nonce}', ok=True, ttl_secs=300)
    add('GET /claim/challenge/:hash', 'covenant_claim', 'challenge_handler',
        dict(proof=proof(':'+HASH), site=proof('-site:'+HASH+':'+DIGEST),
             output=proof('-output:'+HASH+':'+'9d'*32+':3')),
        dict(incomplete=blocked(400, 'bad_output'), extra=blocked(400, 'bad_output'),
             wrong=blocked(400, 'bad_digest')),
        'Site settings and named outputs bind distinct intents before any wallet request.',
        page='/studio')
    historical = dict(script_hash=HASH, source='contract FieldNotes() {}',
                      coin_at_claim=dict(value_sompi='9007199254740993'),
                      site=dict(name='Field notes', subtitle='', theme=''))
    known = dict(ok=True, key=HASH, covenant_id=CID, latest_script_hash=HASH, latest_script_hex=None,
                 live_status='unavailable', coins=[], balance_sompi=None, node_error=True, claim=historical)
    for path, entry in [(':hash','one_handler'), ('by-cid/:cid','by_cid_handler')]:
        add('GET /claims/'+path, 'covenant_claim', entry, known,
            dict(absent=blocked(404,'not_claimed'), malformed=blocked(400,'bad_target')),
            'Retain the public historical source without a proof signature or invented live balance.',
            deps=('genesis_record','chess_tables'), observer='ledger')


def catalog():
    value = json.loads(CATALOG.read_bytes(), object_pairs_hook=unique)
    rows = value['templates']
    require(type(value['total']) is int and value['total'] == len(rows) == 41
            and len({row['id'] for row in rows}) == len(rows)
            and all(row['official'] is True and type(row['price_kas']) is int and row['price_kas'] == 0
                    for row in rows), 'unexpected official catalog')
    counts = dict(Counter(row['reality'] for row in rows))
    require(counts == {'on-chain':24, 'oracle-attested':17}, 'review changed enforcement categories')
    raw = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',',':'), allow_nan=False)
    return dict(total=len(rows), unique=len(rows), reality=counts, digest=digest(raw.encode()))


def retired(add):
    add('GET /marketplace/templates', 'main','marketplace_templates_handler', catalog(), UNSUPPORTED,
        'Shared curated catalog with exact names, classification, source copy and enforcement.')
    malformed = dict(status=422, message=True)
    add('POST /marketplace/publish', 'main','marketplace_publish_handler',
        dict(status=501, success=False, unchanged=True), malformed,
        'Community publication is disabled. Official catalog bytes stay unchanged.', page='/studio')
    blocked = dict(status=410, body=dict(
        success=False, ok=False, error='retired',
        message='This built-in route is retired. New events are built in Studio; '
                'coins that already exist can still settle, refund and claim.'))
    for path, module, entry in [
        ('/events/templates/:kind/prepare-create','event_templates','create_handler'),
        ('/events/templates/:kind/instances','event_templates','record_handler'),
        ('/events/templates/:kind/prepare-join','event_templates','join_handler'),
        ('/events/templates/:kind/prepare-deposit','event_templates','deposit_handler'),
        ('/chess/table/:hash/prepare-open','chess_tables','prepare_open_handler'),
        ('/chess/table/:hash/prepare-join','event_templates','chess_join_handler'),
        ('/games/:kind/prepare-create','covex_games','create_handler'),
    ]:
        add('POST '+path, module, entry, blocked, malformed,
            'Built-in creation is retired. Check a full 410 response and separate malformed JSON refusal.',
            deps=('event_templates',), page='/studio')

def discovery(add):
    common = ('event_templates', 'chess_tables', 'event_listings', 'covex_games')

    def check(path, module, entry, known, refused, basis):
        add('GET '+path, module, entry, known, refused, basis, deps=common, observer='ledger')

    def unavailable(status):
        return dict(status=status, success=False)

    table = dict(name='Archive table', template_hash=OPEN, clock_initial_daa=6000, listed=False,
                 mux_template='11'*32, fee=None, route_templates=[
                     dict(role=f'worker-{i}', template_hash=f'{0x20+i:02x}'*32) for i in range(8)])
    summary = dict(success=True, table=table)
    check('/chess/tables','chess_tables','tables_handler',dict(summary, compiler_sha256=PIN),unavailable(503),
          'Eight-worker family installed, then the private table registry becomes unavailable.')
    check('/chess/table/:hash','chess_tables','table_handler',summary,unavailable(404),
          'Read the opening family by its own hash and reject an uninstalled table.')
    check('/chess/table/:hash/games','chess_tables','games_handler',
          dict(success=True, games=[], next_cursor=None), unavailable(503),
          'A measured empty game list differs from a game storage outage.')

    empty = dict(tvl_sompi=0, tvl_kas=0.0, instances_error=False)
    missing = dict(tvl_sompi=None, tvl_kas=None, instances_error=True)
    incomplete = dict(missing, instances_error=False)
    base = dict(listed=False, amount=empty, instances=dict(active=[], waiting=[], finished=[]),
                create=dict(open=False, retired=True, route=None))
    chess = dict(base, kind='chess', title=table['name'], contract='ChessOpen', template_hash=OPEN)
    game = dict(kind='checkers', title='Archive checkers', contract='Checkers', template_hash=KIND)
    checkers = dict(base, **game)

    def templates(*rows):
        return dict(success=True, registry_error=None, virtual_daa_score=None, templates=list(rows))
    check('/events/templates','event_templates','list_handler', templates(chess,checkers),
          templates(dict(chess, amount=missing),dict(checkers, amount=missing)),
          'Warm the registry cache, then close storage. Both kinds must report unknown totals.')
    check('/events/templates/:kind','event_templates','one_handler', templates(checkers),
          dict(unknown=unavailable(404), unreadable=missing),
          'Isolate one failed index. Verify immediate recovery without a cache refresh delay.')
    listing = dict(kind='checkers', listing_id_hex=LISTING, fee_bps=175, house=False, vault_hash_hex=VAULT,
                   listing_cid_hex='a2'*32, on_chain_close=True, legacy=False, title='Field notes')
    filtered = dict(success=True, listings=[])
    check('/events/listings','event_listings','list_handler',
          dict(listing=listing, amount=empty, status='unknown', source_sha256=None, source_verified=False,
               source_url='/api/events/listing/'+LISTING+'/source'),
          dict(filtered=filtered, interrupted=incomplete, closed=incomplete),
          'Owner filtering and unavailable amounts both during a single-table outage and after shutdown.')
    check('/events/listing/:lid/source','event_listings','source_get',
          dict(success=True, kind='checkers', listing_id_hex=LISTING, verified=False,
               constructor=dict(owner='ff'*32, listing_id=LISTING, fee_bps=175, closed=0)),
          unavailable(404), 'An unverified creator source remains distinct from a missing record.')
    check('/games/kinds','covex_games','kinds_handler',
          dict(success=True, kind=dict(game, entries=['play'],
               fee=dict(default_bps=175, fixed_bps=175, kept_on_draw=True),
               limits=dict(min_stake_sompi=1_000_000_000, move_fee_cap_sompi=100_000,
                           payout_fee_cap_sompi=5_000_000),
               vault=dict(hash_hex=VAULT, listing_id_hex=LISTING, house=False))),
          dict(success=True, kinds=[]), 'Only an installed and supported game may supply its limits.')
    check('/games/listings','covex_games','listings_handler',
          dict(success=True, house_fee_bps=200, publish_fee_range_bps=[100,200], listing=listing),
          filtered, 'Cross-check the listing identity against the locked vault and exclude a mismatch.')


def contracts():
    result = {}
    probe = binding(PROBE)
    source = binding(OBSERVER)
    router = binding(SOURCE/'main.rs')
    helpers = [binding(SOURCE/'api_probe.rs'),binding(OBSERVER.with_name('api_outcomes.py')),
               binding(OBSERVER.with_name('api_more_indexed.py'))]
    migrations = sorted((BACKEND/'migrations').glob('*.sql'))
    require(migrations, 'missing migrated fixtures')
    schema = digest(encode([binding(path) for path in migrations]))

    def add(action,module,entry,positive,negative,basis, *,deps=(), observer='native', page='/explore'):
        key = 'api:'+action
        require(key not in result, 'duplicate creator action')
        if action in PUBLIC:
            mode = 'read-back'
            live = dict(action=action, status=200, build=True, document=True)
            boundary = ('Validate the existing anonymous GET and backend identity. '
                        'Store no addresses, creator content or requests.')
        else:
            mode = 'policy'
            live = dict(action=action, page=page, requests=0, writes=0, walletRequests=0, build=True)
            boundary = ('Read '+page+' on the verified frontend without a wallet, individual lookup, '
                        'challenge or write. All API interactions are restricted to the isolated fixture.')
        paths = {i for i in ('db',*deps) if i != module}
        sources = helpers + [binding(SOURCE/(src+'.rs')) for src in sorted(paths)]
        if '/marketplace/' in action:
            sources.append(binding(CATALOG))
        result[key] = dict(
            version='covex.api-observation.v2', owner='API',
            implementation=binding(SOURCE/(module+'.rs')), entry='async fn '+entry+'(',
            router=router, sources=sources, migrations=schema, observer=source, expectedSource=basis,
            boundary=boundary, liveMode='read-only',
            cases=dict(positive=dict(test=probe, observer=observer, expected=positive),
                       negative=dict(test=probe, observer=observer, expected=negative),
                       live=dict(test=source, observer=mode, expected=live)))
    for group in (identity, retired, discovery):
        group(add)
    return result


def hex_id(value):
    return type(value) is str and bool(re.fullmatch('[a-f0-9]{64}', value))


def amount(row):
    from decimal import Decimal
    raw = row.get('tvl_sompi')
    kas = row.get('tvl_kas')
    require(type(raw) in (str,int) and re.fullmatch('0|[1-9][0-9]{0,19}', str(raw))
            and int(raw) < 1 << 64 and (type(raw) is str or raw <= 9007199254740991)
            and type(kas) in (int,float,str) and row.get('instances_error') is None,
            'missing or imprecise live amount')
    require(type(kas) is not str or re.fullmatch(r'(0|[1-9][0-9]{0,11})(\.[0-9]{1,8})?',kas),
            'malformed KAS amount')
    require(Decimal(str(kas))*100_000_000 == int(raw), 'inconsistent KAS and sompi')


def public_document(action, body):
    """Check a live document in memory. Persist only the outcome."""
    require(action in PUBLIC and type(body) is dict and 'error' not in body, 'unexpected creator API document')
    if action == 'GET /marketplace/templates':
        require(encode(body) == encode(json.loads(CATALOG.read_bytes(), object_pairs_hook=unique)),
                'unapproved marketplace contents')
        return
    require(body.get('success') is True, 'failed public response')
    key = action.rsplit('/',1)[1]
    rows = body.get(key)
    require(type(rows) is list, 'missing public list')
    if action == 'GET /chess/tables':
        require(body.get('compiler_sha256') == PIN, 'wrong chess compiler')
    if action == 'GET /events/templates':
        require('registry_error' in body and body['registry_error'] is None, 'incomplete registry')
    if key == 'listings':
        require(encode(body.get('publish_fee_range_bps')) == encode([100,200]), 'unapproved fee range')
    seen = set()
    for row in rows:
        require(type(row) is dict, 'invalid catalog row')
        if key == 'listings':
            identity = row.get('listing_id_hex')
            require(hex_id(identity) and hex_id(row.get('vault_hash_hex')) and type(row.get('fee_bps')) is int
                    and 100 <= row['fee_bps'] <= 200 and type(row.get('legacy')) is bool
                    and type(row.get('house')) is bool,
                    'bad listing identity or rate')
            if action == 'GET /events/listings':
                amount(row)
                require(row.get('status') in ('legacy','open (no listing coin)','open','closed','unknown')
                        and type(row.get('source_verified')) is bool
                        and row['source_verified'] == (row['house'] or hex_id(row.get('source_sha256'))),
                        'ambiguous listing source or status')
        elif key == 'tables':
            identity = row.get('template_hash')
            workers = row.get('route_templates')
            require(hex_id(identity) and hex_id(row.get('mux_template')) and type(workers) is list
                    and len(workers) == 8 and all(type(w) is dict and hex_id(w.get('template_hash')) for w in workers)
                    and type(row.get('listed')) is bool and type(row.get('clock_initial_daa')) is int
                    and row['clock_initial_daa'] > 0, 'unrecognized chess table family')
        elif key == 'templates':
            kind = row.get('kind')
            template_hash = row.get('template_hash')
            require(type(kind) is str and kind and (hex_id(template_hash)
                    or template_hash is None and row.get('per_instance_template') is True),
                    'unknown template')
            identity = (kind,template_hash)
            amount(row)
            create = row.get('create')
            instances = row.get('instances')
            require(type(create) is dict and create.get('retired') is True and create.get('open') is False
                    and create.get('route') is None and type(instances) is dict
                    and all(type(instances.get(k)) is list for k in ('waiting','active','finished')),
                    'incomplete or reopened built-in template')
        else:
            identity = row.get('kind')
            fee = row.get('fee')
            require(identity in ('connect4','checkers','dead_switch') and type(fee) is dict
                    and type(fee.get('default_bps')) is int and 100 <= fee['default_bps'] <= 200
                    and type(row.get('entries')) is list, 'unapproved game type or fee')
        require(identity not in seen, 'duplicate public row')
        seen.add(identity)


def live_observation(action, backend, health, capture, frontend=None):
    """Assess independent read-only evidence. Never start a live operation."""
    require(type(backend) is str and re.fullmatch('[a-f0-9]{40}|[a-f0-9]{64}', backend),
            'invalid release revision')
    check_live_document('GET /health', health, backend)
    rules = contracts()
    require('api:'+action in rules, 'unknown creator operation')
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
    print('Offline creator checks:', len(scope['checked']))
    print('Scope SHA-256', digest(encode(scope)))
