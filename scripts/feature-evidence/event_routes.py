"""Measure trusted event inspection through creator, share and legacy game entry points."""
import argparse
from pathlib import Path

from check import ROOT, digest, encode
from public_routes import measure_routes
from routes import ROUTER
from studio import binding

PROBE = Path(__file__).with_name('event-probe.mjs')
BOARD = ROOT/'frontend/e2e/chessFixture.js'


def contracts():
    project, instance = '7'*64, 'b'*64
    canonical = '/studio/c/'+project
    board = '/studio/games/chess/'+'1'*64+'/'+'3'*64
    destinations = {
        '/c/:kind': canonical, '/c/:kind/:covenantId': canonical+'/'+instance,
        '/studio/c/:kind': canonical, '/studio/c/:kind/:covenantId': canonical+'/'+instance,
        '/covenant/e/:id': canonical, '/covenant/e/:id/:covenantId': canonical+'/'+instance,
        '/studio/games/chess/:hash/:gtx': board, '/c/chess/:hash/:gtx': board,
        '/studio/c/chess/:hash/:gtx': board,
    }
    result = {}
    for pattern, destination in destinations.items():
        common = dict(destination=destination, anchor=[12,12,44,44], stable=True, focus=True,
                      writes=0, walletRequests=0, dialogs=0)
        if destination == board:
            positive = dict(common, inspection='chess', clocks=2, absent=False)
            negative = dict(common, inspection='chess', clocks=0, absent=True)
        else:
            positive = dict(common, inspection='event', frames=1, absent=False)
            negative = dict(common, inspection='unavailable', frames=0, absent=True)
        live = dict(anchor=[12,12,44,44], stable=True, focus=True, writes=0, walletRequests=0, dialogs=0,
                    inspection=positive['inspection'])
        result['route:'+pattern] = dict(
            version='covex.event-details.v1', owner='Event inspection',
            implementation=binding(ROUTER), entry=f'<Route path="{pattern}"',
            expectedSource='Canonical event and game URLs, site kit ownership and fixed header geometry at 390 CSS pixels.',
            boundary=('Use isolated public fixtures for missing and populated records. On a deployed release, '
                      'inspect a verified published example without account access. Never start, join or move.'),
            liveMode='read-only', fixture=binding(BOARD),
            cases={key:dict(observer='render', test=binding(PROBE), expected=expected)
                   for key,expected in [('positive',positive), ('negative',negative), ('live',live)]})
    return result


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('bundle', type=Path)
    cli.add_argument('directory', type=Path)
    args = cli.parse_args()
    scope = measure_routes(args.bundle, args.directory, PROBE, contracts)
    print('Observed event routes', len(scope['checked']))
    print('Scope SHA-256', digest(encode(scope)))
