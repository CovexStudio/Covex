"""Verify the documented extension calls with a recording transport and a refusal."""
import argparse
from pathlib import Path
from check import ROOT, digest, encode, require
from public_routes import measure_routes
from studio import binding

PROBE = Path(__file__).with_name('provider-probe.mjs')
SOURCE = ROOT/'frontend/src/wallet/ext/providerShape.js'
DOC = ROOT/'frontend/src/lib/developerApi.js'


def contracts():
    review = dict(reviewOnly=True)
    table = {
        'kaspa_requestAccounts': ('requestAccounts', {}, ['synthetic connected account']),
        'kaspa_getBalance': ('getBalance', {}, dict(available='123456789')),
        'getReceiveAddress': ('getReceiveAddress', {}, 'synthetic receiving address'),
        'kaspa_signMessage': ('signMessage', dict(message='Review this example'), review),
        'kaspa_sendTransaction': ('sendKaspa', dict(toAddress='synthetic receiving address', sompi='123456789'), review),
        'kaspa_signPskt': ('signPskt', dict(txJsonString='{"inputs":[]}', options=dict(signInputs=[])), review),
    }
    result = {}
    for key, (method, payload, answer) in table.items():
        require(key+": { method:'"+method+"'," in DOC.read_text(), 'undocumented call '+method)
        calls = [dict(type='covex.page.'+method, payload=payload)]
        result['wallet:'+key] = dict(
            version='covex.extension-provider.v1', owner='Extension interface',
            implementation=binding(SOURCE), entry=method+': ', documentation=binding(DOC),
            expectedSource='Public extension method names, transport envelopes, integer units and refusal propagation.',
            boundary=('Exercise the page interface with an isolated recording transport. The result only tests the '
                      'interface. Never open a wallet, sign or broadcast. Inspect the published documentation and '
                      'repeat the interface checks against the corresponding isolated release.'),
            liveMode='read-only',
            cases={name:dict(observer='native', test=binding(PROBE), expected=expected)
                   for name,expected in [('positive',dict(calls=calls,outcome=answer)),
                                         ('negative',dict(calls=calls,outcome='declined')),
                                         ('live',dict(documented=method,isolatedTransportMatched=True,liveWalletRequests=0))]})
    return result


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('bundle', type=Path)
    cli.add_argument('directory', type=Path)
    args = cli.parse_args()
    scope = measure_routes(args.bundle, args.directory, PROBE, contracts)
    print('Offline provider interface cases', len(scope['checked']))
    print('Scope SHA-256', digest(encode(scope)))
