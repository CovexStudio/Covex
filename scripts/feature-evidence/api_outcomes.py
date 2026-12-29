"""Observe a subset of production API handlers in a private test subprocess.

The service never listens on a port. A fresh process with a closed connection
pool and synthetic files is used for each offline packet. No request goes to an
external host. The live boundary is a separate, read-only observation.
"""
import argparse
import base64
import json
from pathlib import Path
import re
import socket
import subprocess
from decimal import Decimal

from check import ROOT, digest, encode, require, unique
from public_routes import measure
from studio import binding


BACKEND = ROOT / 'backend'
SOURCE = BACKEND / 'src'
PROBE = SOURCE / 'api_probe.rs'
OBSERVER = Path(__file__)
TEST = 'api_probe::in_memory_outcomes'
UNSUPPORTED = dict(status=405, bytes=0)
ID = 'f1' * 32
LIMITS = dict(block_mass=500_000, storage_mass_limit=500_000, storage_mass_parameter='1000000000000',
              script_element_bytes=520, script_state_budget_bytes=307_200, redeem_bytes_max=19_966,
              compile_source_bytes_max=65_536, compile_slots_default=4, compile_slots_max=16,
              sigop_grams=1000, compute_budget_grams=100, compute_budget_per_sigop=10,
              compute_budget_max=65535, product_inputs_max=8, product_outputs_max=8, extra_inputs=True)
STORAGE = dict(EXPLORER=5_000_000, BUILDER=25_000_000, PRO=125_000_000, MAX=500_000_000)
# Only these endpoints have direct read-only observations. Everything else
# stops at the relevant public page with the protected API request blocked.
PUBLIC = {'GET /health', 'GET /protocol-limits', 'GET /external-crosscheck',
          'GET /covenant/catalog', 'GET /tiers'}
PAGE_MARKERS = {'/studio':'#ide-picker-title', '/explore':'.ev-directory',
                '/opcodes':'[data-testid="cookbook-opcodes"]'}


def refusal(status, code):
    return dict(status=status, body=dict(ok=False, error=code))


def prices(available):
    """Fixed KAS input fixture, recomputed independently in integer sompi."""
    amounts = ['0', '3.25', '14', '70.01']
    rows = []
    for (name, size), amount in zip(STORAGE.items(), amounts, strict=True):
        units = int(Decimal(amount) * 100_000_000)
        legacy = amount if '.' in amount else amount + '.0'
        rows.append(dict(name=name, storage_bytes=size,
                         price_sompi=units if available else None,
                         price_sompi_exact=str(units) if available else None,
                         price_kas=legacy if available else None,
                         price_kas_exact=amount if available else None,
                         reason=not available))
    return dict(on_sale=available, currency='KAS' if available else 'EUR', tiers=rows,
                rate='not_applicable' if available else 'unavailable', quote_valid_until=None)


def capabilities(add):
    add('GET /health', 'main', 'health_handler',
        dict(status='ok', network='mainnet', build=True, mainnet_ready=False, submit_ready=False,
             networks_configured=dict(mainnet=False), oracle_key_mode='removed',
             oracle_pubkey='removed', oracle_scheme='removed'), UNSUPPORTED,
        'docs/production-health.md and backend/tests/build_identity.rs. No network or node is configured.')
    add('GET /protocol-limits', 'main', 'protocol_limits_handler', LIMITS, UNSUPPORTED,
        'Fixed product input/output, compilation and execution limits used by the local tools.',
        sources=('protocol_limits',))
    add('GET /external-crosscheck', 'main', 'external_crosscheck_handler',
        dict(enabled=True, available=False, third_party=True, verdict='unavailable'), UNSUPPORTED,
        'An enabled third-party feed with no readings cannot assert agreement.',
        sources=('external_crosscheck',))
    add('GET /tiers', 'main', 'tiers_handler', prices(True), prices(False),
        'deploy/TIER-PRICING.md, decimal MB per wallet and 100000000 sompi per KAS. '
        'The fixture removes the pricing file after one quote.',
        sources=('covenant_types', 'wallet_storage', 'pricing'))

    def entries(names, allowed):
        return dict(network='mainnet', items={k: dict(available=allowed, reason=not allowed) for k in names})

    add('GET /covenant/catalog', 'covenant_catalog', 'catalog_handler',
        entries(['p2sh_timelock','p2sh_multisig','p2sh_hashlock','p2sh_htlc'], True),
        entries(['oracle_enforced','oracle_escrow','p2sh_timedecay',
                 'p2sh_zk_chess_event','p2sh_zk_market_escrow'], False),
        'Mainnet product availability policy. The deterministic primitives must be available '
        'and disabled kinds must carry a reason.')
    add('POST /script/disassemble', 'main', 'disassemble_handler',
        dict(ok=True, byte_len=3, opcode_count=3, toccata=True, error=None,
             tokens=[dict(offset=i, opcode=b, size=1) for i, b in enumerate(bytes.fromhex('515293'))]),
        dict(status=400, body=dict(ok=False, error='missing script_hex')),
        'Three single-byte opcodes at consecutive offsets. An empty hex prefix supplies no script.',
        sources=('disassembler',), page='/opcodes')
    add('POST /script/decompile', 'main', 'decompile_handler',
        dict(ok=True, commitment_match=None,
             decoded=dict(matched=False, kind='non-standard', verified=False, params=[], branches=[], byte_len=1)),
        dict(status=400, body=dict(ok=False, error='missing redeem_hex')),
        'An isolated truth opcode is not a verified template. Empty input must be rejected.',
        sources=('decompiler', 'disassembler'), page='/opcodes')


def workspace(add):
    key = 'a7' * 32
    owner = 'fixture-owner'
    meta = dict(name='North', title='Field notes')
    project = dict(cid=key, owner=owner, meta=meta, rev=1, files={})
    first = b'<p>First</p>'
    second = b'<p>Second</p>'

    def manifest(content):
        return {'index.html': dict(size=len(content), sha256=digest(content))}

    saved = manifest(first)
    data = {'index.html': base64.b64encode(first).decode()}
    old = dict(n=1, rev=2, label='First version', data=data, files=saved, meta=meta)
    route = '/platform/studio/'
    endpoint = route + 'projects/:cid'
    missing = refusal(404, 'none')
    damaged = dict(status=409, ok=False, code='workspace_incomplete', message=True, partial=False)
    restored = {'index.html': base64.b64encode(second).decode()}

    # Reconstruct the expected result independently of the Rust service.
    # The third item for each rejection is a disk comparison of the whole
    # manifest and original index.html from a legacy hydrated workspace.
    conflicts = {}
    for status, code, names in [
        (428, 'revision_required', 'unguarded_put unguarded_file unguarded_snapshot unguarded_remove unguarded_delete'),
        (409, 'revision_conflict', 'stale_put stale_snapshot stale_file stale_remove stale_delete old_view duplicate_create'),
        (409, 'upload_changed', 'wrong_digest mixed_tabs other_path other_id other_total other_digest'),
        (400, 'bad_data', 'junk_after_padding offset_without_total'),
        (500, 'store', 'failed_file failed_remove failed_meta'),
    ]:
        conflicts.update({name: [status, code, True] for name in names.split()})

    def disk(text):
        return {'index.html': base64.b64encode(text.encode()).decode()} if text is not None else {}

    save = dict(
        committed=dict(rev=8, actual='BBBbbb', data=disk('BBBbbb'), staged=False, internal=False),
        delete=dict(metadata=dict(name='Revised'), old_upload=refusal(409, 'revision_conflict'),
                    before=disk('before'), after={}, rev=9, exists=False),
        writers=[200, 409],
        recovery=[
            dict(state='pre_commit', status=200, preview=409, rev=7, data=disk('before'), disk='before'),
            dict(state='pre_rename', status=200, preview=200, rev=8, data=disk('abc'), disk='abc'),
            dict(state='post_rename', status=200, preview=200, rev=8, data=disk('abc'), disk='abc'),
            dict(state='delete', status=200, preview=404, rev=8, data={}, disk=None),
            dict(state='post_delete', status=200, preview=404, rev=8, data={}, disk=None),
            dict(state='damaged', status=409, preview=409, rev=None, data=None, disk='before'),
        ],
    )

    def check(action, fn, positive, negative, observer='storage'):
        add(action, 'studio_ws', fn, positive, negative,
            'Two independent scratch owners, one expired session and an anonymous visitor. '
            'The first page is 12 bytes, the second is 13. Reopen the prior version after replacing the file. '
            'Compare each recovered byte with the original fixture and preserve the trash copy. '
            'Start two transfers, interrupt replacement, replay a legacy draft and move a reviewed file '
            'into a new folder. Verify both contents and each refused edit.',
            observer=observer, page='/studio')

    check('GET ' + route + 'challenge', 'challenge',
          dict(ok=True, message=True, unique=True, sessions=False), refusal(400, 'bad_address'), 'native')
    check('GET ' + route + 'me', 'whoami', dict(ok=True, address=owner),
          dict(expired=refusal(401, 'session_expired'), anonymous=refusal(401, 'no_session')), 'native')
    check('PUT ' + endpoint, 'put_project', dict(ok=True, revision=1, stored=project),
          dict(rejected=refusal(400, 'bad_meta'), unchanged=True,
               torn=dict(read=damaged, write=damaged, preserved=True)))
    check('POST ' + endpoint + '/file/*path', 'put_file',
          dict(part=dict(ok=True, next=3), final=dict(ok=True, rev=2),
               disk=first.decode(), manifest=saved, staged=False, staged_save=save),
          dict(rejected=refusal(409, 'bad_offset'), published=False, unchanged=True, staged='<p>', conflicts=conflicts))
    moved = 'pages/notes.html'
    original = b'before'
    home = b'home!!'
    files = {moved:original, 'index.html':home}
    stale = refusal(409, 'revision_conflict')
    changed = refusal(409, 'source_changed')
    check('POST ' + endpoint + '/rename', 'rename_file',
          dict(reply={'ok':True, 'rev':4, 'from':'draft.html', 'to':moved,
                      'size':len(original), 'sha256':digest(original)},
               same_view=True, rev=4, pending=False, old_file=False,
               old_preview=409, preview=original.decode(),
               data={name:base64.b64encode(b).decode() for name,b in files.items()},
               manifest={name:dict(size=len(b), sha256=digest(b)) for name,b in files.items()}),
          dict(other=missing, unguarded=refusal(428, 'revision_required'), stale=stale,
               generation=stale, changed=changed, size=changed, missing=changed,
               same=refusal(400, 'bad_path'), occupied=refusal(409, 'path_conflict'), repeat=stale),
          observer='reopen')
    check('GET ' + route + 'projects', 'list_projects',
          dict(ok=True, projects=[dict(cid=key, files=1, rev=2, **meta)]),
          dict(ok=True, projects=[]), 'read-back')
    check('GET ' + endpoint, 'get_project', dict(project, rev=2, files=saved, data=data),
          dict(other=missing, damaged=[damaged, damaged], restored=restored), 'reopen')
    check('GET ' + route + 'view/:view/:rev/*path', 'view_file',
          dict(status=200, html=first.decode(), type='text/html; charset=utf-8',
               sandbox=True, network=True, cached=False),
          dict(direct=dict(status=403, body='This draft opens only inside Covex Studio.'),
               retired=404, stale=409, damaged=[409, 409],
               recreated=dict(new=True, old=404, rev=2, active=second.decode())), 'native')
    check('POST ' + endpoint + '/snapshot', 'snapshot',
          dict(created=dict(ok=True, n=1, rev=2), same_view=True, stored=old),
          dict(rejected=missing, unchanged=True, versions=1, damaged=dict(responses=[damaged, damaged], versions=2)))
    check('GET ' + endpoint + '/versions', 'versions',
          dict(ok=True, versions=[dict(n=2, rev=3, label='Second', files=manifest(second)),
                                  dict(n=1, rev=2, label='First version', files=saved)]),
          dict(ok=True, versions=[]), 'read-back')
    check('GET ' + endpoint + '/versions/:n', 'one_version',
          dict(revision=old, current=second.decode(), preserved=True),
          dict(missing=missing, other=missing, damaged=dict(damaged, code='snapshot_incomplete')), 'reopen')
    check('DELETE ' + endpoint, 'delete_project',
          dict(ok=True, workspace=False, reopen=missing, retained=second.decode(), recoverable=True),
          dict(repeat=missing, unchanged=True))


def references(add):
    unresolved = dict(network='mainnet', resolved=False, address=None, covenant_id=None, kns=None, dotk=None)
    add('GET /resolve/:query', 'resolve', 'resolve_handler',
        dict(unresolved, query='d1'*32, type='txid'), dict(unresolved, query='field notes', type='keyword'),
        'A transaction-shaped query with no matching database record is not a resolved covenant. '
        'Plain search text is not an address or a remote name lookup.', page='/explore')
    add('POST /platform/digest', 'platform', 'digest_handler',
        dict(ok=True, name='Field notes', listed=True, featured=False, slot=False, digest=True,
             root=dict(txid='a1'*32, index=0, covenant_id='a2'*32, contract='A')),
        refusal(400, 'bad_record'), 'Only normalized record fields are bound. A project may not choose '
        'placement by setting slot or featured in its upload.', page='/studio')
    add('GET /platform/challenge', 'platform', 'challenge_handler',
        dict(ok=True, message=True, nonce=True, ttl=300), refusal(400, 'bad_target'),
        'The unsigned message binds the project purpose, target, digest and a fresh nonce. '
        'A short digest is invalid.', page='/studio')
    site = dict(name='Library', accent='#123456', description='', subtitle='', theme='', listed=False,
                entry_labels={'open':'Join'}, readout_labels={}, hidden_entries=[])
    add('POST /claim/site-digest', 'covenant_claim', 'site_digest_handler',
        dict(ok=True, site=site, digest=digest(encode(site))),
        dict(status=400, body=dict(ok=False, code='bad_site')),
        'Normalize a short title and entry labels, discard unknown keys and keep the default unlisted. '
        'Hash the canonical JSON independently.', page='/studio')
    claims = [dict(script_hash=tag*32, claimer_address=name, claimed_at=t,
                   site=dict(listed=True, name=name, subtitle='', theme=''))
              for tag, name, t in [('ea','Library',3),('cc','Field notes',1)]]
    add('GET /claims', 'covenant_claim', 'list_handler', dict(ok=True, claims=claims),
        dict(ok=True, claims=[]), 'The public index excludes unlisted entries even when the owner is selected. '
        'It omits source, constructor arguments, proof messages and redeem bytes.', page='/explore')


def records(add):
    missing = refusal(404, 'no_project')
    add('GET /platform/projects/:key', 'platform', 'one_handler',
        dict(ok=True, project=dict(id=ID, record=dict(name='Field notes'), listed_now=False,
                                  creator_hidden_now=False, live_flagged=False,
                                  ui=dict(review='passed', version=1))), missing,
        'A stored record is distinguishable from a missing one. Passing UI review alone cannot list it.',
        page='/explore')
    add('GET /platform/projects/:key/history', 'platform', 'history_handler',
        dict(ok=True, project=ID, history=[dict(at=10, event='publish', rev=1),
                                          dict(at=13, event='upload', version=1, review='passed')]),
        missing, 'docs/event-inspection.md. Only events from the selected project and approved public '
        'history fields may be returned.', page='/explore')
    for path in ['/platform/site-digest', '/platform/projects/:key/site',
                 '/platform/projects/:key/site/live', '/platform/projects/:key/unlist']:
        unlist = path.endswith('/unlist')
        add('POST '+path, 'platform', 'unlist_handler' if unlist else 'gone_handler',
            refusal(410, 'unlist_removed' if unlist else 'retired'),
            dict(get=UNSUPPORTED, projects=True, history=True),
            'Retired creator endpoints must refuse an obsolete request and preserve both the '
            'stored event and its append-only log. GET is unsupported.', observer='storage', page='/studio')
    room = dict(ok=True, room='north', binds=[dict(room='north')], items=[dict(seq=3, room='north')], next=3)
    totals = dict(ok=True, messages=4, rooms=2, links=3)
    for suffix, fn, value in [('', 'read_handler', room), ('/summary', 'summary_handler', totals)]:
        add('GET /platform/chat/:id'+suffix, 'chat', fn, value,
            dict(failed=refusal(503, 'index_unavailable'), retry=value),
            'Select one item strictly after sequence one in the north room. Count distinct rooms '
            'separately from bindings. A broken index must not become an empty conversation. '
            'Restore the original copy and read it again.', observer='read-back', page='/explore')


def history(add):
    source = ('Two exact journal records plus one contradictory fee and a duplicate. '
              'The launch spends 240009506 and returns 40000003, depositing 200000003. '
              'The closing output is 199989502. Fees are the integer differences. '
              'Amounts from a contradictory journal row are excluded from totals.')
    deposited = 200_000_003
    received = 199_989_502
    first = 1_735_689_600_000
    def item(tag, fee):
        return dict(txid=tag*32, fee=None if fee is None else str(fee),
                    amounts_complete=fee is not None)
    add('GET /site-history/:id', 'site_history', 'list_handler',
        dict(total=3, excluded=1, first=[item('b3', None), item('b2', deposited-received)],
             next=f'{first+1000}-'+('b2'*32), second=[item('b1', 240_009_506-40_000_003-deposited)],
             cursor=None), dict(total=3, items=[], next=None), source, observer='ledger', page='/explore')
    north = dict(rank=1, address='North', value=str(deposited), deposited=str(deposited), received='0',
                 spent=str(240_009_506-40_000_003), moves=1, first_time=first, last_time=first)
    east = dict(rank=1, address='East', value=str(received), deposited='0', received=str(received),
                spent='0', moves=0, first_time=first+1000, last_time=first+1000)
    add('GET /site-history/:id/leaderboard', 'site_history', 'board_handler',
        dict(deposited=[north], received=[east]),
        dict(status=400, body=dict(error='by is received, deposited, moves or spent.')),
        source, observer='ledger', page='/explore')
    totals = dict(txs=3, deposited=str(deposited), received=str(received))
    add('GET /site-history/:id/stats', 'site_history', 'stats_handler',
        dict(totals, players=1, excluded_amounts=1, first_time=first, last_time=first+2000,
             first_daa='90001', last_daa='90003', per_day=[dict(totals, day='2025-01-01')]),
        dict(status=404, body=dict(error='No such event.')), source, observer='ledger', page='/explore')


def contracts():
    result = {}
    probe = binding(PROBE)
    observer_source = binding(OBSERVER)
    router = binding(SOURCE/'main.rs')

    def add(action, module, entry, positive, negative, source, *,
            sources=(), observer='native', page=None):
        key = 'api:' + action
        require(key not in result, 'duplicate API contract')
        require((action in PUBLIC) == (page is None), 'review the live boundary for '+action)
        if page:
            boundary = ('Visit '+page+' without a wallet. Stop before requesting this API. '
                        'Use the independently verified backend identity and replay both cases '
                        'against the promoted code only in isolation.')
            live = dict(page=page, action=action, requests=0, writes=0, walletRequests=0, build=True)
        else:
            boundary = ('Read only the public GET response, paired with the independently verified '
                        'backend identity. Do not start a wallet session or payment.')
            live = dict(action=action, status=200, build=True, document=True)
        result[key] = dict(
            version='covex.api-observation.v2', owner='API',
            implementation=binding(SOURCE/(module+'.rs')), entry='async fn '+entry+'(',
            router=router, sources=[binding(SOURCE/(src+'.rs')) for src in sources],
            observer=observer_source, expectedSource=source, boundary=boundary, liveMode='read-only',
            cases=dict(positive=dict(test=probe, observer=observer, expected=positive),
                       negative=dict(test=probe, observer=observer, expected=negative),
                       live=dict(test=observer_source, observer='read-back' if not page else 'policy',
                                 expected=live)))
    for group in (capabilities, workspace, references, records, history):
        group(add)
    return result


def check_live_document(action, body, backend):
    """Validate a captured public document without trusting a supplied success flag."""
    require(type(body) is dict, 'expected a JSON document')
    if action == 'GET /health':
        require(body.get('status') == 'ok' and body.get('network') == 'mainnet'
                and body.get('git_commit_full') == backend
                and body.get('mainnet_ready') is True and body.get('submit_ready') is True
                and body.get('oracle_key_mode') == 'removed', 'unexpected backend identity or readiness')
    elif action == 'GET /protocol-limits':
        require(encode(body) == encode(LIMITS), 'different product limits')
    elif action == 'GET /external-crosscheck':
        require(body.get('third_party') is True and type(body.get('enabled')) is bool
                and type(body.get('verdict')) is str and body['verdict']
                and not body.get('verified_by_covex'), 'third-party data must remain distinct')
        if not body['enabled']:
            require(body['verdict'] == 'disabled', 'disabled check cannot claim a result')
        elif body.get('available') is False:
            require(body['verdict'] == 'unavailable', 'missing reading cannot imply agreement')
    elif action == 'GET /covenant/catalog':
        require(body.get('network') == 'mainnet' and type(body.get('catalog')) is list,
                'missing mainnet catalog')
        expected = contracts()['api:'+action]['cases']
        for case in ('positive','negative'):
            for name, state in expected[case]['expected']['items'].items():
                matches = [row for row in body['catalog'] if row.get('id') == name]
                require(len(matches) == 1 and matches[0].get('available') is state['available']
                        and bool(str(matches[0].get('gated_reason') or '').strip()) is state['reason'],
                        'unexpected capability status for '+name)
    elif action == 'GET /tiers':
        require(type(body.get('on_sale')) is bool and body.get('currency') in ('KAS', 'EUR')
                and type(body.get('tiers')) is list and all(type(row) is dict for row in body['tiers'])
                and [row.get('name') for row in body['tiers']] == list(STORAGE),
                'unexpected plans or currency')
        for row in body['tiers']:
            require(row.get('storage_bytes') == STORAGE[row['name']]
                    and 'price_sompi_exact' in row and 'price_kas_exact' in row, 'missing tier fields')
            sompi, kas = row['price_sompi_exact'], row['price_kas_exact']
            if sompi is None:
                require(kas is None and type(row.get('unavailable_reason')) is str
                        and row['unavailable_reason'].strip()
                        and row.get('price_sompi') is None and row.get('price_kas') is None,
                        'ambiguous unavailable price')
                continue
            require(body['on_sale'] and type(sompi) is str and type(kas) is str
                    and re.fullmatch(r'0|[1-9][0-9]{0,19}', sompi)
                    and re.fullmatch(r'(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,8})?', kas)
                    and int(sompi) < 2**64 and Decimal(kas)*100_000_000 == int(sompi)
                    and (row['name'] == 'EXPLORER') == (int(sompi) == 0),
                    'quote units or free plan disagree')
            require(row.get('unavailable_reason') is None, 'price marked unavailable')
            # The service withholds lossy legacy numbers. If present they
            # must represent the very same amount as the exact strings.
            legacy = row.get('price_sompi')
            require(legacy is None or
                    (type(legacy) is int and legacy == int(sompi) <= 2**53-1),
                    'legacy sompi disagree')
            legacy_kas = row.get('price_kas')
            if legacy_kas is not None:
                require(legacy is not None and type(legacy_kas) in (str,int,float)
                        and re.fullmatch(r'(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,8})?(?:e-0?[1-8])?',str(legacy_kas))
                        and Decimal(str(legacy_kas)) == Decimal(kas), 'legacy KAS disagree')
    else:
        raise ValueError('not an approved public document')


def live_observation(action, backend, health, capture, frontend=None):
    """Read an independently retained, redacted observation. Never send a request.

    The approved release record supplies backend. The browser recorder supplies
    unencoded, query-free same-origin paths after validation by its network guard.
    For a visitor check, supply the independently pinned frontend revision,
    entry asset path and SHA-256. The recorder must read the deployed revision
    and hash the asset response actually loaded by the visible document.
    """
    require(re.fullmatch('[a-f0-9]{40}|[a-f0-9]{64}', backend), 'invalid release revision')
    check_live_document('GET /health', health, backend)
    rules = contracts()
    require('api:'+action in rules, 'unknown API operation')
    if action in PUBLIC:
        require(capture.keys() == {'method','path','status','body'} and capture['method'] == 'GET'
                and capture['path'] == '/api'+action.split(' ',1)[1] and capture['status'] == 200,
                'wrong public response')
        check_live_document(action, capture['body'], backend)
        return dict(action=action, status=capture['status'], build=True, document=True)
    expected_page = rules['api:'+action]['cases']['live']['expected']['page']
    return visitor_observation(action, expected_page, capture, frontend)


def visitor_observation(action, expected_page, capture, frontend):
    """Validate a visitor trace after checking the release and looking up the reviewed action."""
    require(type(capture) is dict and capture.keys() == {'page','requests','walletRequests','document'}
            and type(capture['requests']) is list
            and capture['requests'] and type(capture['walletRequests']) is int
            and capture['walletRequests'] == 0, 'missing visitor observation or wallet activity')
    route = action.split(' ',1)[1]
    # A caller may use the website proxy or the API host directly. Treat
    # either path (including a trailing slash) as an attempted request.
    pattern = '(?:/api)?' + '/'.join('[^/]+' if part.startswith(':') else
                                      '.+' if part.startswith('*') else re.escape(part)
                                      for part in route.split('/')) + '/?'
    calls = []
    for request in capture['requests']:
        require(type(request) is dict and request.keys() == {'method','path'} and request['method'] == 'GET',
                'write or incomplete request')
        path = request['path']
        require(type(path) is str and re.fullmatch(r'/[A-Za-z0-9./_:-]*', path)
                and '//' not in path and not {'.','..'}.intersection(path.split('/')),
                'expected a canonical path')
        calls.append(path)
    require(capture['page'] == expected_page and expected_page in calls, 'wrong public page')
    require(type(frontend) is dict and frontend.keys() == {'revision','asset','sha256'}
            and all(type(v) is str for v in frontend.values())
            and re.fullmatch(r'[a-f0-9]{40}|[a-f0-9]{64}',frontend['revision'])
            and re.fullmatch(r'/assets/index-[A-Za-z0-9_-]+\.js',frontend['asset'])
            and re.fullmatch(r'[a-f0-9]{64}',frontend['sha256']), 'missing approved frontend')
    marker = PAGE_MARKERS.get(expected_page)
    require(marker and frontend['asset'] in calls and
            encode(capture['document']) == encode(dict(status=200, url=expected_page, marker=marker,
                                                       visible=True, release=frontend)),
            'page failed to render on the approved release')
    count = sum(bool(re.fullmatch(pattern, path)) for path in calls)
    require(count == 0, 'protected operation attempted')
    return dict(page=capture['page'], action=action, requests=count, writes=0,
                walletRequests=capture['walletRequests'], build=True)


def parse(log):
    marker = 'COVEX_API '
    require(log.count(marker) == 1 and log.count('test result:') == 1
            and f'test {TEST} ... ' + marker in log
            and re.search(r'^test result: ok\. 1 passed; 0 failed; 0 ignored; 0 measured; \d+ filtered out;',
                          log, re.M), 'missing isolated API result or unsuccessful test')
    value = json.loads(log.split(marker, 1)[1].splitlines()[0], object_pairs_hook=unique)
    require(type(value) is dict and value, 'no observed API outcomes')
    return value


def observe(_bundle):
    require({name for _, name in socket.if_nameindex()} == {'lo'},
            'use the isolated loopback namespace')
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
    print('Offline API checks:', len(scope['checked']))
    print('Scope SHA-256', digest(encode(scope)))
