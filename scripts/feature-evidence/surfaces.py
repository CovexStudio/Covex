"""Measure request routing across the public API, operator console and unmounted modules."""
import argparse
import json
from pathlib import Path
import subprocess
import socket

from check import ROOT, digest, encode, minimum, require, unique
from public_routes import measure
from studio import binding

BACKEND = ROOT/'backend'
MAIN = BACKEND/'src/main.rs'
PROBE = BACKEND/'src/surface_tests.rs'
OPERATOR = ('GET /', 'GET /expiry', 'GET /healthz', 'GET /openapi.json',
            'GET /payments', 'GET /pipeline', 'GET /style.css', 'GET /subscriptions')
DORMANT = ('GET /zkmarket/circuit', 'GET /zkmarket/jobs', 'POST /zkmarket/jobs',
           'GET /zkmarket/jobs/:id', 'POST /zkmarket/jobs/:id/proof',
           'GET /zkmarket/jobs/:id/spend-plan', 'POST /zkmarket/prove', 'GET /zkmarket/provers')
SHARED = {'/': 'public status', '/openapi.json': 'public API'}


def contracts():
    test = binding(PROBE)
    public = binding(MAIN)
    sources = {name: binding(BACKEND/'src'/name) for name in ('console.rs', 'zkmarket.rs')}

    def rule(expected, observer='native'):
        return dict(observer=observer, test=test, expected=expected)

    def case(action, positive, negative, live, shared=False):
        method, path = action.split(' ')
        return dict(
            version='covex.service-routing.v1', owner='API',
            implementation=public, entry='fn app_router(', routers=sources,
            request=dict(method=method, path=path),
            expectedSource='Public status and API schema identities, private console and offline route tables.',
            boundary=('Exercise the actual routers in memory with a closed database. '
                      'On a live release read only the public GET response, including for a POST-only path. '
                      'Use a synthetic identifier. Never contact an operator listener or submit a request body.'),
            liveMode='read-only' if shared else 'absence',
            cases=dict(positive=rule(positive), negative=rule(negative), live=rule(live, 'read-back')))

    result = {}
    for surface, actions in [('operator', OPERATOR), ('unmounted', DORMANT)]:
        for action in actions:
            path = action.split(' ')[1]
            missing = dict(status=404, bytes=0)
            live = dict(method='GET', status=404, matched=False)
            if path in SHARED:
                status = dict(status=200, document=SHARED[path])
                live = dict(method='GET', **status)
                result['api:'+action] = case(action, status, dict(post=405), live, shared=True)
                missing = dict(post=405, **status)
            result[surface+':'+action] = case(action, dict(status=418, matched=path), missing, live)
    expected = {key for key in minimum() if key.startswith(('operator:', 'unmounted:'))}
    require(expected == {key for key in result if not key.startswith('api:')},
            'classify every nonpublic service route before proceeding')
    return result


def observe(_bundle):
    # This test invokes Tower in memory. An absent test must never produce a passing packet.
    require({name for _, name in socket.if_nameindex()} == {'lo'},
            'use the isolated loopback namespace')
    log = subprocess.check_output([
        'cargo', 'test', '--locked', '--offline', '--bin', 'covex-backend',
        'surface_tests::', '--', '--nocapture', '--test-threads=1',
    ], cwd=BACKEND, timeout=900, text=True)
    return parse(log)


def parse(log):
    marker = 'COVEX_SURFACE '
    require(log.count(marker) == 1 and 'test result: ok. 2 passed; 0 failed; 0 ignored;' in log
            and 'surface_tests::a_masked_match_is_not_an_absent_route ... ok' in log,
            'missing isolated router observations or masked-route control')
    return json.loads(log.split(marker, 1)[1].splitlines()[0], object_pairs_hook=unique)


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('bundle', type=Path)
    cli.add_argument('directory', type=Path)
    args = cli.parse_args()
    scope = measure(args.bundle, args.directory, observe, contracts)
    print('Offline routing checks:', len(scope['checked']))
    print('Scope SHA-256', digest(encode(scope)))
