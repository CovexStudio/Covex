"""Measure nonzero payment arguments, cancelled reviews and contradictory receipts without a wallet."""
import argparse
from pathlib import Path

from check import ROOT, digest, encode
from public_routes import measure_routes
from studio import binding

PROBE = Path(__file__).with_name('adapter-probe.mjs')
SOURCE = ROOT/'frontend/src/lib/walletSendAdapters.js'


def contracts():
    result = {}
    for name in ['KasWare','Kastle','Kasperia','InApp','OKX']:
        kind = 'string' if name == 'Kasperia' else 'number'
        address = 'kaspa:qpesnkr4hedyj4qedmkpjf8k9pamfywfa249a7ehz05ekhhvw8vfjazlu3q6m'
        positive = dict(calls=[dict(destination=address, amount=value, type=kind)
                               for value in ('123456789','9007199254740991')],
                        results=[dict(sent=True, txid='a1'*32)]*2)
        negative = dict(blocked=[True]*(4 if name == 'Kastle' else 3), afterInvalid=2,
                        uncertain=True, attempts=1, cancelled=[
                            dict(method=method, contacted=False, stopped=True)
                            for method in ('sendKaspa','sendTransaction','request')])
        result['adapter:'+name] = dict(
            version='covex.payment-adapters.v1', owner='Wallet integration',
            implementation=binding(SOURCE), entry='  '+name+': {',
            expectedSource='Provider amount and receipt formats, maximum safe integer, one-sompi discrepancy and withdrawal safety.',
            boundary=('Exercise a synthetic provider in isolation only. Verify the served application identity and '
                      'repeat these observations in an isolated copy. No real account, payments or signing.'),
            liveMode='read-only',
            cases={key:dict(observer='native', test=binding(PROBE), expected=expected)
                   for key,expected in [('positive',positive),('negative',negative),
                                        ('live',dict(servedModuleMatched=True,isolatedReplayMatched=True,liveWalletRequests=0))]})
    return result


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('bundle', type=Path)
    cli.add_argument('directory', type=Path)
    args = cli.parse_args()
    scope = measure_routes(args.bundle, args.directory, PROBE, contracts)
    print('Offline provider doubles', len(scope['checked']))
    print('Scope SHA-256', digest(encode(scope)))
