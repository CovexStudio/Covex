"""Check read-only document journeys and refusal paths on a packaged site."""
import argparse
from pathlib import Path

from check import digest, encode
from public_routes import measure_routes
from routes import ROUTER
from studio import binding

PROBE = Path(__file__).with_name('reading-probe.mjs')


def contracts():
    def contract(path, boundary, positive, negative, live=None):
        return {
            'version': 'covex.reading.v1',
            'owner': 'Public documentation and read-only tools',
            'implementation': binding(ROUTER),
            'entry': f'<Route path="{path}"',
            'expectedSource': 'Reviewed destinations, fixture values and refusal boundaries in reading.py',
            'liveMode': 'read-only',
            'boundary': boundary,
            'cases': {
                case: dict(test=binding(PROBE), observer='render',
                           expected=dict(value, writes=0, walletRequests=0, dialogs=0, foreignReads=0, accepted=None))
                for case, value in [('positive', positive), ('negative', negative), ('live', live or positive)]
            },
        }

    def article(path, title, destination, section='', **extra):
        page = dict(title=title, address=path+section)
        if section:
            page['section'] = section[1:]
        return contract(path, 'Read '+path+section+', follow the internal link to '+destination+' and return.',
                        dict(page, destination=destination, **extra),
                        dict(page, error='Page files unavailable', unavailable=True, fallback='/recover', leak=False))

    return {
        'route:/about': article('/about', 'Build and fund a covenant. Design and publish in Studio.',
                                '/studio', '#wallet'),
        'route:/readme': article('/readme', 'Money that follows its own rules.', '/recover', '#outlive', lookup=''),
        'route:/whitepaper': article('/whitepaper', 'Covenants on Kaspa', '/risk', '#limits'),
        'route:/kaspa': article('/kaspa', 'A BlockDAG that can hold a covenant', '/whitepaper',
                                model=True, privacy='noreferrer'),
        'route:/terms': article('/terms', 'Terms and Conditions', '/pricing'),
        'route:/privacy': article('/privacy', 'Privacy Policy', '/risk'),
        'route:/risk': article('/risk', 'Risk Disclosure', '/terms'),
        'route:/developers': contract(
            '/developers', 'Filter to GET /stats and inspect its fetch example. Leave Run untouched.',
            dict(reads=2, first=300.00000001, inflow=300.00000002, example=True),
            dict(disabled=True, reason='This page will not broadcast a signed transaction.', restored=True, before=0, reads=1),
            live=dict(example=True)),
        'route:/treasury': contract(
            '/treasury', 'Read address and balance labels. Do not copy the address or follow a transaction link.',
            dict(balance='123.45678901 KAS', inflow='300.00000001 KAS', amount='200.00000001 KAS',
                 receipt='bc'*32, when='2023-11-14T22:13:20.000Z', link=True),
            dict(balance='The node is catching up', inflow='Unavailable',
                 error='Payment history unavailable. Refresh to try again.', falseEmpty=0),
            live=dict(balanceLabel='Treasury balance', inflowLabel='Confirmed tier payments')),
        'route:/activity': contract(
            '/activity', 'Inspect the untouched device receipt control in an empty profile.',
            dict(concealed=True, hiddenAgain=True, preserved=True,
                 exported=dict(network='mainnet',transactionId='bc'*32,recordedAt=1700000000000)),
            dict(concealed=True, warning=True, preserved=True, empty=0, exports=0),
            live=dict(concealed=True, showDeviceReceipts=True)),
        'route:/recover': contract(
            '/recover', 'Inspect the empty lookup and kit input. Do not enter data or open a wallet.',
            dict(warning='This kit has no P2SH address. Verify the address, network and redeem script '
                         'against the original funding output. Check for unspent outputs with a node on that network.',
                 disabled=True),
            dict(error='Could not read that as JSON. Paste the full contents of your covex-recovery-*.json file.',
                 retained='{"network":', outputs=0),
            live=dict(lookup='', kit='', lookupDisabled=True)),
        'route:/address/:addr': contract(
            '/address/:addr', 'Read an approved public portfolio without an account. Inspect the estimate disclosure.',
            dict(rows=2, filtered='1.00000004 KAS', total='1.00000004 KAS', sompi='100000004 sompi'),
            dict(stale=True, preserved=True, old='1.00000004 KAS', empty=0, alerts=0,
                 total='1.00000005 KAS', sompi='100000005 sompi'),
            live=dict(title='Portfolio', disclosure=True)),
        'route:/embed/covenant/:id': contract(
            '/embed/covenant/:id', 'Inspect an approved public read-only widget without following its link.',
            dict(target='_blank', rel='noopener noreferrer', controls=0, title='North Pier',
                 address='https://covex.invalid/covenant/'+'bc'*32+'?network=mainnet',
                 state='UNVERIFIED', amount='Unknown'),
            dict(target='_blank', rel='noopener noreferrer', controls=0, message='Could not load the covenant',
                 address='https://covex.invalid/covenant/'+'bc'*32+'?network=mainnet', missing=0),
            live=dict(target='_blank', rel='noopener noreferrer', controls=0)),
        'route:/studio/my-covenants': contract(
            '/studio/my-covenants', 'Read the project tools in a clean, disconnected profile.',
            dict(amount='90,071,992.54740993 KAS', historical=True, names=['North','South'], preserved=True),
            dict(warning='Browser records unavailable. Check storage access before making changes.',
                 entries=0, empty=0, preserved=True),
            live=dict(title='My covenants', tools=True)),
        'route:/studio/manage': contract(
            '/studio/manage', 'Inspect the account disclosure without a wallet.',
            dict(state='none', events=0, open=True, explained=True, closed=True),
            dict(state='none', events=0, identifier=False, spends=0)),
        'route:/claim': contract(
            '/claim', 'Read the blank lookup only. Do not enter or submit an identifier.',
            dict(address='/build#claim', initial='', hint='That looks like a transaction id or a covenant id.',
                 disabled=True),
            dict(address='/build?claim=kaspatest%3Ainvalid#claim', initial='kaspatest:invalid',
                 error='Use a Kaspa mainnet covenant address.', cleared=True, disabled=True),
            live=dict(address='/build#claim', initial='', disabled=True)),
        'route:/sandbox': contract(
            '/sandbox', 'Open the legacy logic link with no project. Check the editor without changes.',
            dict(address='/build?phase=logic', view='script', disabled=True, editable=True, claims=0),
            dict(address='/build?claim=not-hex#claim', view='script', disabled=True,
                 error='Paste a covenant address (kaspa:p...), a transaction id, a covenant id, or the redeem script hex.')),
        'route:/studio/games': contract(
            '/studio/games', 'Visit the retired games picker from the guide and return.',
            dict(heading='Studio', address='/studio', back='/readme', action=True),
            dict(heading='Studio', address='/studio', back='/readme', modal=0, workflow=0, reload='/studio')),
        'route:/studio/publish': contract(
            '/studio/publish', 'Visit the bare publish link without a project, wallet or update reference.',
            dict(heading='My covenants', address='/studio/my-covenants', back='/readme', action='/studio?pick=1'),
            dict(heading='My covenants', address='/studio/my-covenants', back='/readme',
                 modal=0, workflow=0, reload='/studio/my-covenants')),
    }


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('bundle', type=Path)
    cli.add_argument('directory', type=Path)
    args = cli.parse_args()
    result = measure_routes(args.bundle, args.directory, PROBE, contracts)
    print('Offline reading checks:', len(result['checked']))
    print('Release coverage remains open. Missing contracts:', len(result['missingContracts']))
    print('Scope SHA-256', digest(encode(result)))
