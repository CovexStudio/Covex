"""Verify event discovery and publication delivery in a single offline router.

No port is opened. The public validators consume existing release observations,
make no requests and never persist project metadata or creator source.
"""
import argparse
import base64
import json
from pathlib import Path
import re
import socket
import subprocess

from api_outcomes import BACKEND, SOURCE, UNSUPPORTED, check_live_document, refusal, visitor_observation
from check import digest, encode, require, unique
from public_routes import measure
from studio import binding


PROBE = SOURCE/'api_probe/more.rs'
OBSERVER = Path(__file__)
TEST = 'api_probe::more::published_outcomes'
PUBLIC = frozenset({'GET /explore/bundle', 'GET /explore/covers', 'GET /explore/removed-pages',
                    'GET /platform/projects', 'GET /platform/kinds'})
ID = 'ab' * 32
CID = 'bc' * 32
OWNER = 'kaspasim:qry8uhmnekxharpajx55fsdqmdc4kh475hwh83nctgx72au8st2pv4u35glpl'
RECORD = '32a918414ef798f45359a68875a1afedb53ee10924b103da9759e26c124e5248'
NAME = 'North & South'
SUMMARY = 'Shared field notes'
HTML = b'<title>North & South</title>'
BINARY = bytes([0, 1, 2, 255])
COVER = (b'<svg xmlns="http://www.w3.org/2000/svg" width="640" height="320">'
         b'<rect width="640" height="320" fill="#222"/></svg>')
CARD = b'<p>North & South</p>'
SVG = 'image/svg+xml'
PLAIN = 'text/plain; charset=utf-8'
PROJECT = 'GET /platform/projects/:key/'


def delivery(payload, mime, policy, extra=None):
    return {'size': len(payload), 'sha256': digest(payload), 'content-type': mime,
            'x-content-type-options': 'nosniff', 'content-security-policy': policy, **(extra or {})}


def cover_key(rows):
    # The cache identity covers signed content AND its server revision.
    data = bytearray()
    for row in rows:
        cover = row.get('cover')
        if type(cover) is dict and cover.get('review') == 'passed':
            data.extend(f'{row["id"]}:{cover["sha256"]}:{cover["type"]}{row["digest"]}'.encode())
            data.extend(row['revision'].to_bytes(8, 'little') + b';')
    return digest(data)[:24]


def discovery(add):
    identity = dict(id=ID, digest=RECORD, listed_now=True, revision=3)
    listing = dict(id=ID, name=NAME, summary=SUMMARY, created_at=100, creator=OWNER)
    add('GET /platform/projects', 'platform', 'list_handler', identity, dict(ok=True, projects=[]),
        'Only the verified project remains after filtering. Its public list omits source and '
        'compiled code. A different owner has no projects.')
    add('GET /platform/kinds', 'platform', 'kinds_handler',
        dict(ok=True, kinds=[dict(kind=dict(slug='field-notes', title='Field notes'), name=NAME,
                                 owner_address=OWNER, project=ID, live_version=7)]),
        dict(ok=True, kinds=[]), 'A creator hide removes the kind from public discovery.')
    add('POST /platform/catalog', 'explore_bundle/catalog', 'handle',
        dict(ok=True, version=1, network='mainnet', items=[listing], next=None),
        dict(ok=False, error='invalid_filter'),
        'A case-insensitive search finds one public event. A 97-character search is refused.',
        page='/studio')
    instances = dict(ok=True, instances=[], project=ID)
    add(PROJECT+'instances', 'platform', 'instances_handler', instances, refusal(404, 'no_project'),
        'Distinguish a known contract without tracked instances from an unknown project.')
    add('GET /platform/by-claim/:hash', 'platform', 'by_claim_handler',
        dict(ok=True, project=ID), dict(ok=True, project=None),
        'The synthetic script hash and covenant id must resolve to the same owner-bound project.')
    add(PROJECT+'hide-check', 'platform', 'hide_check_handler',
        dict(ok=True, can_hide=False, checked=False, hidden=False, project=ID, outside_addresses=0,
             outside_sompi='0', outside_transactions=0, transactions_read=0,
             reason='The transaction that first funded this event is not in its history yet. '
                    'Try again in a minute.'), refusal(404, 'no_project'),
        'Missing funding history cannot authorize hiding an event.',
        sources=('creator_hide', 'site_history'), page='/studio')
    hint = dict(project_id=ID, contract='Review', covenant_id=CID, address=OWNER, value='650012345',
                txid='11'*32, index=3)
    add('GET /platform/coins/:cid', 'platform', 'coin_handler',
        dict(ok=True, coin=hint, unspent=None), refusal(404, 'unknown'),
        'A cached hint retains the exact amount. Without a node it cannot assert spendability.')
    partial = dict(success=True, complete=False, studio_complete=True, failed_reads=3,
                   kept_from_last_complete=0, removed=[])
    add('GET /explore/removed-pages', 'removed_pages', 'handler', partial, UNSUPPORTED,
        'Three unconfigured lookups prevent full coverage. The Studio subset has no tracked coins.')
    cover = dict(sha256=digest(COVER), type=SVG)
    key = cover_key([dict(identity, cover=dict(cover, review='passed'))])
    empty = cover_key([])
    tracked = dict(instances, children=dict(coins=[], complete=True, count=0, sompi='0'))
    add('GET /explore/bundle', 'explore_bundle', 'bundle_handler',
        dict(ok=True, projects=identity, instances={ID: tracked}, removed=partial, covers_key=key),
        dict(ok=True, projects=[], instances={}, removed=partial, covers_key=empty),
        'After hiding, the cached list, instance map and cover key must all change together.',
        sources=('child_coins', 'removed_pages', 'scale_cache'))
    add('GET /explore/covers', 'explore_bundle', 'covers_handler',
        dict(ok=True, covers_key=key, covers={ID: dict(cover, data=base64.b64encode(COVER).decode())}),
        dict(ok=True, covers_key=empty, covers={}),
        'The exact reviewed SVG follows its public key. Hiding drops both the key and its bytes.')
    redacted = dict(id=ID, listed_now=True, ui=dict(review='passed', version=7),
                    record=dict(name=NAME, summary=SUMMARY, contracts=[dict(name='Review')],
                                roots=[dict(contract='Review')]))
    add(PROJECT+'embed', 'platform', 'embed_handler',
        dict(ok=True, version=1, project=redacted), dict(status=404, bytes=0),
        'Embeds expose only a short record. A direct event link does not authorize an embed after hiding.',
        sources=('explore_bundle/catalog',))


def publication(add):
    attachments = "default-src 'none'; frame-ancestors 'none'; sandbox"
    for name, mime, filename, data in [('asset', 'application/octet-stream', 'studio-asset.bin', BINARY),
                                        ('source', PLAIN, 'studio-source.txt', HTML)]:
        policy = delivery(data, mime, attachments,
                          {'content-disposition': f'attachment; filename="{filename}"'})
        add(PROJECT+name+'/:ver/*path', 'platform', name+'_handler', policy,
            dict(version=404, wrong_type=404, replaced=refusal(409, 'ui_changed')),
            'Only the reviewed revision and the matching file type can be downloaded. '
            'Compare bytes after corruption and restoration.', observer='file')
    bases = ' '.join(f'https://{host}/site-bundle/{ID}/7/'
                     for host in ('covex.studio/api', 'www.covex.studio/api', 'api.covex.studio'))
    sandbox = ("sandbox allow-scripts allow-forms allow-pointer-lock; default-src 'none'; "
               "script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; "
               "img-src 'self' data: blob:; font-src 'self' data: blob:; media-src 'self' data: blob:; "
               f"connect-src {bases} data: blob:; frame-src 'none'; worker-src blob:; child-src blob:; "
               "object-src 'none'; manifest-src 'none'; form-action 'none'; base-uri 'none'; "
               "frame-ancestors 'self' https://covex.studio https://www.covex.studio")
    frame = delivery(HTML, 'text/html; charset=utf-8', sandbox,
                     {'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin'})
    add('GET /site-bundle/:id/:ver/*path', 'platform', 'bundle_handler', frame,
        dict(standalone=403, changed=409),
        'Executable content loads only in the isolated event frame. Only its three reviewed version '
        'directories are allowed as network paths.', observer='file')
    note = dict(event=ID, note='Information for visitors only. It never settles the covenant.', sources={})
    add('GET /site-data/:id', 'site_data', 'all_handler', note,
        dict(note, problem='The event data file could not be verified. Reload the event.'),
        'An intentionally empty source list is different from an unreadable reviewed manifest.',
        observer='file')
    refusal_body = dict(status=404, body='not found')
    add(PROJECT+'cover', 'platform', 'cover_handler',
        delivery(COVER, SVG, "default-src 'none'; style-src 'unsafe-inline'; sandbox",
                 {'cross-origin-resource-policy': 'cross-origin'}), refusal_body,
        'Only the reviewed static SVG may load. A same-size replacement must disappear.',
        observer='file', page='/studio')
    add(PROJECT+'card', 'platform', 'card_code_handler',
        delivery(CARD, PLAIN, "default-src 'none'; sandbox"), refusal_body,
        'Creator card markup is plain text. A same-size replacement must disappear.',
        observer='file', page='/studio')
    preview_key = digest(encode([ID, NAME, SUMMARY, digest(COVER), None, 7]))[:24]
    noindex = dict(status=404, robots='noindex, nofollow')
    for suffix, cid, handler in [('', '', 'page_handler_one'), ('/:cid', '/'+CID, 'page_handler_two')]:
        metadata = dict(image=f'https://covex.studio/api/og-event/{ID}/card.png?v={preview_key}',
                        title='North &amp; South on Covex', summary=SUMMARY,
                        type='text/html; charset=utf-8', referrer='no-referrer',
                        url=f'https://covex.studio/studio/c/{ID}{cid}')
        add('GET /og/covenant/e/:id'+suffix, 'site_share', handler, metadata, noindex,
            'Only canonical event and covenant identifiers survive. The title must be escaped, '
            'without a speculative balance. Hiding revokes syndication.',
            sources=('site_config', 'explore_bundle/catalog'))
    add('GET /og-event/:id/:file', 'site_share', 'image_handler',
        dict(type='image/png', sniff='nosniff', width=1200, height=630), noindex,
        'Decode the image, verify dimensions, check painted pixels, warm the cache, then hide.',
        sources=('explore_bundle/catalog',), observer='render')


def contracts():
    result = {}
    probe = binding(PROBE)
    source = binding(OBSERVER)
    router = binding(SOURCE/'main.rs')
    helpers = [binding(SOURCE/'api_probe.rs'), binding(OBSERVER.with_name('api_outcomes.py'))]

    def add(action, module, entry, positive, negative, basis, *,
            sources=(), observer='native', page='/explore'):
        key = 'api:'+action
        require(key not in result, 'duplicate publication contract')
        if action in PUBLIC:
            mode = 'read-back'
            live = dict(action=action, status=200, build=True, document=True)
            boundary = ('Validate the existing anonymous GET, its handler response and the verified '
                        'backend identity. Never persist the creator payload.')
        else:
            mode = 'policy'
            live = dict(action=action, page=page, requests=0, writes=0, walletRequests=0, build=True)
            boundary = ('Visit '+page+' on the verified frontend without opening a creator event. '
                        'Stop before this operation. Replay both cases only on the isolated release.')
        paths = {i for i in ('platform', *sources) if i != module}
        result[key] = dict(
            version='covex.api-observation.v2', owner='API',
            implementation=binding(SOURCE/(module+'.rs')), entry='async fn '+entry+'(',
            router=router, sources=helpers+[binding(SOURCE/(src+'.rs')) for src in sorted(paths)],
            observer=source, expectedSource=basis, boundary=boundary, liveMode='read-only',
            cases=dict(positive=dict(test=probe, observer=observer, expected=positive),
                       negative=dict(test=probe, observer=observer, expected=negative),
                       live=dict(test=source, observer=mode, expected=live)))
    discovery(add)
    publication(add)
    return result


def is_id(value):
    return type(value) is str and bool(re.fullmatch('[a-f0-9]{64}', value))


def removed_status(state):
    require(type(state) is dict and state.get('success') is True
            and state.get('studio_complete') is True and state.get('complete') is True
            and type(state.get('failed_reads')) is int and state['failed_reads'] == 0
            and type(state.get('removed')) is list
            and all(type(row) is dict and type(row.get('ids')) is list and row['ids']
                    and all(type(item) is str and item for item in row['ids'])
                    for row in state['removed']), 'unverified removal coverage')


def media_metadata(cover):
    require(type(cover) is dict and is_id(cover.get('sha256'))
            and cover.get('type') in (SVG, 'image/gif', 'image/jpeg', 'image/png', 'image/webp'),
            'missing reviewed cover identity')


def catalog_rows(rows):
    require(type(rows) is list, 'missing project list')
    seen = set()
    for row in rows:
        require(type(row) is dict and is_id(row.get('id')) and row['id'] not in seen
                and row.get('listed_now') is True and row.get('creator_hidden_now') is False
                and is_id(row.get('digest')) and type(row.get('revision')) is int
                and 0 < row['revision'] < 2**64
                and type(row.get('ui')) is dict and row['ui'].get('review') == 'passed'
                and type(row['ui'].get('version')) is int and row['ui']['version'] > 0
                and type(row.get('owner_address')) is str and row['owner_address'].startswith('kaspa:'),
                'unlisted, duplicate or unreviewed project')
        seen.add(row['id'])
        record = row.get('record')
        require(type(record) is dict and type(record.get('name')) is str and record['name'].strip()
                and type(record.get('contracts')) is list and record['contracts']
                and all(type(c) is dict and 'source' not in c for c in record['contracts'])
                and type(row.get('compiled')) is dict and row['compiled']
                and all(type(c) is dict and not c.keys() & {'code_prefix_hex','code_suffix_hex','script_hex'}
                        for c in row['compiled'].values()), 'unexpected public project payload')
        cover = row.get('cover')
        if type(cover) is dict and cover.get('review') == 'passed':
            media_metadata(cover)


def public_document(action, body):
    """Check a public GET in memory. Partial visibility must not certify a release."""
    require(action in PUBLIC and type(body) is dict, 'unexpected public response')
    if action == 'GET /explore/removed-pages':
        removed_status(body)
        return
    require(body.get('ok') is True, 'public response failed')
    if action == 'GET /platform/kinds':
        rows = body.get('kinds')
        require(type(rows) is list and all(
            type(row) is dict and is_id(row.get('project')) and type(row.get('kind')) is dict
            and type(row['kind'].get('slug')) is str and row['kind']['slug'].strip()
            and type(row.get('name')) is str and row['name'].strip()
            and type(row.get('owner_address')) is str and row['owner_address'].startswith('kaspa:')
            for row in rows), 'invalid public kind')
        require(len({row['project'] for row in rows}) == len(rows), 'duplicate kind')
        return
    if action == 'GET /explore/covers':
        covers = body.get('covers')
        require(type(covers) is dict and len(covers) <= 200 and type(body.get('covers_key')) is str
                and re.fullmatch('[a-f0-9]{24}', body['covers_key']), 'missing covers or key')
        for pid, row in covers.items():
            media_metadata(row)
            require(is_id(pid) and type(row.get('data')) is str and 0 < len(row['data']) <= 1_500_000
                    and digest(base64.b64decode(row['data'], validate=True)) == row['sha256'],
                    'wrong reviewed cover bytes')
        return
    catalog_rows(body.get('projects'))
    if action == 'GET /explore/bundle':
        removed_status(body.get('removed'))
        projects, instances = body['projects'], body.get('instances')
        require(body.get('covers_key') == cover_key(projects), 'stale cover key')
        require(type(instances) is dict and instances.keys() == {p['id'] for p in projects[:200]}
                and all(type(v) is dict and v.get('project') == k and v.get('ok') is True
                        and type(v.get('instances')) is list and v.get('node_read') is not False
                        for k, v in instances.items()), 'missing or stale instance map')


def live_observation(action, backend, health, capture, frontend=None):
    """Validate an independently collected, read-only record. Never start a live operation."""
    require(type(backend) is str and re.fullmatch('[a-f0-9]{40}|[a-f0-9]{64}', backend),
            'invalid release revision')
    check_live_document('GET /health', health, backend)
    rules = contracts()
    require('api:'+action in rules, 'unknown publication operation')
    if action in PUBLIC:
        require(type(capture) is dict and capture.keys() == {'method','path','status','body'}
                and capture['method'] == 'GET' and capture['path'] == '/api'+action.split(' ',1)[1]
                and type(capture['status']) is int and capture['status'] == 200,
                'wrong public response')
        public_document(action, capture['body'])
        return dict(action=action, status=capture['status'], build=True, document=True)
    page = rules['api:'+action]['cases']['live']['expected']['page']
    return visitor_observation(action, page, capture, frontend)


def parse(log):
    marker = 'COVEX_PUBLISHED '
    require(log.count(marker) == 1 and log.count('test result:') == 1
            and f'test {TEST} ... ' + marker in log
            and re.search(r'^test result: ok\. 1 passed; 0 failed; 0 ignored; 0 measured; \d+ filtered out;',
                          log, re.M), 'missing isolated publication result or unsuccessful test')
    value = json.loads(log.split(marker, 1)[1].splitlines()[0], object_pairs_hook=unique)
    require(type(value) is dict and value, 'no observed publication outcomes')
    return value


def observe(_bundle):
    require({name for _, name in socket.if_nameindex()} == {'lo'}, 'use the isolated loopback namespace')
    log = subprocess.check_output([
        'cargo', 'test', '--locked', '--offline', '--jobs', '1', '--bin', 'covex-backend',
        TEST, '--', '--exact', '--nocapture', '--test-threads=1',
    ], cwd=BACKEND, timeout=600, text=True)
    return parse(log)


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('bundle', type=Path)
    cli.add_argument('directory', type=Path)
    args = cli.parse_args()
    scope = measure(args.bundle, args.directory, observe, contracts)
    print('Offline publication checks:', len(scope['checked']))
    print('Scope SHA-256', digest(encode(scope)))
