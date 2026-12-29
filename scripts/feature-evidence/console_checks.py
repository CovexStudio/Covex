"""Measure the Developers console against independent request and refusal expectations."""
import argparse
from pathlib import Path

from check import ROOT, digest, encode
from public_routes import measure_routes
from studio import binding

PROBE = Path(__file__).with_name('console-probe.mjs')
API = ROOT / 'frontend/src/lib/developerApi.js'
READS = {
    '/status': '/status',
    '/stats': '/stats',
    '/tiers': '/tiers',
    '/openapi.json': '/openapi.json',
    '/covenants': '/covenants?limit=5',
    '/covenants/{covenant_id}': '/covenants/fixture',
    '/events': '/events?limit=10',
    '/analytics': '/analytics',
    '/address/{addr}': '/address/fixture',
    '/address/{addr}/balance': '/address/fixture/balance',
    '/address/{addr}/utxos': '/address/fixture/utxos',
    '/address/balances': '/address/balances?addresses=fixture',
    '/balance/{addr}': '/balance/fixture',
    '/resolve/{query}': '/resolve/fixture',
    '/profile/{address}/names': '/profile/fixture/names',
    '/profile/name-challenge/{address}': '/profile/name-challenge/fixture?display_name=June+Lake',
    '/profile/attest-challenge/{address}': '/profile/attest-challenge/fixture?kas_domain=june-lake.kas',
}


def contracts():
    result = {}

    def add(name, positive, negative, hidden=False):
        result['docs:'+name] = {
            'version': 'covex.developer-examples.v1',
            'owner': 'Developer console',
            'implementation': binding(API),
            'entry': "id: '"+name+"'",
            'expectedSource': 'Request examples and browser control policy in console_checks.py',
            'liveMode': 'absence' if hidden else 'read-only',
            'boundary': 'Only inspect the available documentation links. Never run or select a request.',
            'cases': {
                case: dict(test=binding(PROBE), observer='render', expected=value)
                for case, value in [('positive', positive), ('negative', negative),
                                    ('live', dict(selection=name, visible=not hidden))]
            },
        }

    failure = dict(calls=2, stale=False, failure=1)
    for endpoint, target in READS.items():
        denied = failure
        if '-challenge/' in endpoint:
            # Empty name requests a separate challenge to clear the profile. Never sign it.
            denied = dict(failure, clear=dict(method='GET', path=target.split('?')[0], body=None))
        add('GET '+endpoint, dict(method='GET', path=target, body=None, exact=True, curl=True, fetch=True), denied)
    add('POST /compile', dict(method='POST', path='/compile', body=dict(source='contract Fixture() {}'),
                              exact=True, curl=True, fetch=True), failure)
    for endpoint in ['/profile/display-name', '/profile/attested-name', '/broadcast']:
        reason = ('This page will not broadcast a signed transaction.' if endpoint == '/broadcast' else
                  'Profile changes require a signature on the matching challenge and its one-use nonce.')
        add('POST '+endpoint, dict(disabled=True, requests=0, example=True), dict(denied=reason, requests=0))
    for entry in ['GET /csp-reports/summary', 'POST /csp-report']:
        add(entry, dict(count=0), dict(empty=True, requests=0), hidden=True)
    return result


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('bundle', type=Path)
    cli.add_argument('directory', type=Path)
    args = cli.parse_args()
    scope = measure_routes(args.bundle, args.directory, PROBE, contracts)
    print('Offline example checks:', len(scope['checked']))
    print('Scope SHA-256', digest(encode(scope)))
