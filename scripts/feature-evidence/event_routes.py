"""Measure trusted event inspection through creator, share and legacy game entry points."""
import argparse
from pathlib import Path

from check import ROOT, digest, encode
from public_routes import measure_routes
from routes import ROUTER
from studio import binding

PROBE = Path(__file__).with_name('event-probe.mjs')
BOARD = ROOT/'frontend/e2e/chessFixture.js'
HOST = ROOT/'frontend/src/sites/CreatorEventPage.jsx'
KIT = ROOT/'frontend/public/site-sdk/v1.js'
VALIDATOR = ROOT/'frontend/src/lib/platform/bridge.js'
LINKS = ROOT/'frontend/src/lib/platform/siteRoute.js'
DATA = ROOT/'frontend/src/lib/platform/siteData.js'


def page_contracts():
    project, instance = '7'*64, 'b'*64
    origin = 'https://covex.invalid'
    base = origin+'/covenant/e/'+project+'/'+instance
    event = origin+'/studio/c/'+project+'/'+instance
    card = dict(url=base+'?p.round=2', image=origin+'/api/og-event/'+project+'/card.png')
    fields = ['cover_url', 'cover_video_url', 'creator_address', 'id', 'instances', 'layout',
              'locked_sompi', 'name', 'url']
    identity = dict(id=project, name='North Ridge', url=event, fields=fields)
    refused = dict(rejected=True)
    current = dict(page='index.html', params=dict(round='2'))
    updated = dict(page='index.html', params=dict(round='3'))
    note = 'Information for visitors only. It never settles the covenant.'
    feeds = ['chain.locked', 'chain.output', 'chain.daa', 'chain.bps', 'chain.coins',
             'chain.activity', 'chain.balance:<address>']
    source = dict(name='round', ok=True, fields=dict(score=0), at=100, every=120, note=note)
    tests = {
        'chrome': (dict(reply=True, controls=1, reachable=True),
                   dict(reply=refused, controls=1, reachable=True), dict(controls=1, reachable=True)),
        'details': (dict(reply=True, sheets=1, expanded='true'),
                    dict(reply=refused, sheets=0, expanded='false'), dict(sheets=1, expanded='true')),
        'share': (dict(card=card, reads=0, copied=True, attempts=[card['url']]),
                  dict(card=card, reads=0, copied=False, attempts=[card['url']]), dict(reads=0)),
        'route': (dict(current, params=dict(round='2', table='blue')), current, dict(page='index.html')),
        'link': (dict(url=base+'?page=round&p.turn=White+move'), refused, dict(matchesPublicEvent=True)),
        'params': (dict(reply=dict(params=updated['params']), route=updated, round='3'),
                   dict(reply=refused, route=current, round='2'), dict(round='3')),
        'theme': (dict(fallback=False, radius='8px'), dict(fallback=True, radius='14px'), dict(readable=True)),
        'layout': (dict(reply='integrated', actual='integrated', controls=1),
                   dict(reply='plain', actual='plain', controls=1), dict(controls=1)),
        'info': (dict(identity, layout='integrated'), dict(identity, layout='plain'), dict(fields=fields)),
        'pages.list': (dict(items=[dict(path='index.html', title='Home'), dict(path='round.html', title='Round')], route=updated),
                       dict(items=[dict(path='index.html', title='North Ridge')], route=current), dict(publicPagesOnly=True)),
        'ui.qr': (dict(element='svg', width='224', height='224', label='North Ridge & round <2>', paths=2, executable=0),
                  refused, dict(element='svg', executable=0)),
        'ui.modal': (dict(decision=dict(ok=True), attribution='Message from North Ridge', modal='true', controls=1, route=updated),
                     dict(decision=dict(ok=False), attribution='Message from North Ridge', modal='true', controls=1, route=current),
                     dict(modal='true', controls=1)),
        'data.list': (dict(sources=[dict(name='round', every=120, fields=['score'])], chain=feeds, note=note),
                      dict(sources=[], chain=feeds, note=note), dict(note=note)),
        'data.get': (dict(value=0), dict(value=None), dict(publicOnly=True)),
        'data.watch': (dict(value=dict(source, stale=False), reads=2), dict(value=dict(source, stale=True), reads=2), dict(publicOnly=True)),
        'data.unwatch': (dict(stop=True, closed=True, extraReads=0), dict(stop=refused, closed=True, extraReads=0), dict(closed=True)),
    }
    results = {}
    for action, (positive, negative, live) in tests.items():
        name = action if '.' in action else 'page.'+action
        entry = "handlers['pages.list'] =" if name == 'pages.list' else "'"+name+"':"
        results['bridge:'+name] = dict(
            version='covex.event-page.v1', owner='Creator event host',
            implementation=binding(DATA if name.startswith('data.') else HOST), entry=entry, kit=binding(KIT),
            validator=binding(VALIDATOR), links=binding(LINKS),
            expectedSource='Site SDK page methods, public event identity, safe host actions and documented deep links.',
            boundary=('Exercise valid and refused calls inside an isolated creator frame. Only observe public '
                      'event controls and local navigation on a verified page in production. No clipboard write.'),
            liveMode='browser-local',
            cases={key:dict(observer='render' if action in ('chrome','details','layout','theme','ui.modal','ui.qr') else 'read-back',
                            test=binding(PROBE), expected=dict(value,writes=0,walletRequests=0,dialogs=0))
                   for key,value in [('positive',positive), ('negative',negative), ('live',live)]})
    return results


def contracts():
    project, instance = '7'*64, 'b'*64
    canonical = '/studio/c/'+project
    board = '/studio/games/chess/'+'1'*64+'/'+'3'*64
    destinations = {
        '/c/:kind': canonical, '/c/:kind/:covenantId': canonical+'/'+instance,
        '/studio/c/:kind': canonical, '/studio/c/:kind/:covenantId': canonical+'/'+instance,
        '/covenant/e/:id': canonical, '/covenant/e/:id/:covenantId': canonical+'/'+instance,
        '/studio/p/:key': canonical, '/studio/s/:hash': canonical,
        '/studio/games/chess/:hash/:gtx': board, '/c/chess/:hash/:gtx': board,
        '/studio/c/chess/:hash/:gtx': board,
    }
    result = {}
    for pattern, destination in destinations.items():
        common = dict(destination=destination, writes=0, walletRequests=0, dialogs=0)
        present = dict(common, controls=1, anchor=[12,12,44,44], stable=True, focus=True)
        missing = dict(common, controls=0, absent=True)
        if destination == board:
            positive = dict(present, inspection='chess', clocks=2, absent=False)
            negative = dict(missing, clocks=0)
        else:
            positive = dict(present, inspection='event', frames=1, absent=False)
            negative = dict(missing, frames=0)
        live = dict(controls=1, anchor=[12,12,44,44], stable=True, focus=True, writes=0, walletRequests=0, dialogs=0,
                    inspection=positive['inspection'])
        result['route:'+pattern] = dict(
            version='covex.event-details.v2', owner='Event inspection',
            implementation=binding(ROUTER), entry=f'<Route path="{pattern}"',
            expectedSource='Canonical event and game URLs, site kit ownership and fixed header geometry at 390 CSS pixels.',
            boundary=('Use isolated public fixtures for missing and populated records. On a deployed release, '
                      'inspect a verified published example without account access. Never start, join or move.'),
            liveMode='read-only', fixture=binding(BOARD),
            cases={key:dict(observer='render', test=binding(PROBE), expected=expected)
                   for key,expected in [('positive',positive), ('negative',negative), ('live',live)]})
    result.update(page_contracts())
    return result


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('bundle', type=Path)
    cli.add_argument('directory', type=Path)
    args = cli.parse_args()
    scope = measure_routes(args.bundle, args.directory, PROBE, contracts)
    print('Observed event routes and page methods', len(scope['checked']))
    print('Scope SHA-256', digest(encode(scope)))
