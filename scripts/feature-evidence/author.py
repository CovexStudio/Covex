"""Measure the seven authoring actions on their active Build, Design and Spend controls."""
import argparse
from hashlib import blake2b
from pathlib import Path

from check import ROOT, digest, encode
from public_routes import measure_routes
from studio import binding

PROBE = Path(__file__).with_name('author-probe.mjs')
ENGINE = '4830bb811788d228350db8b74dea79ad4732f6019377f0d54520491c0269e390'
COMPILER = '1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f'
SAMPLE = 'Op1 OpDup OpAdd Op2 OpEqual'
SOURCE = ('pragma silverscript ^0.1.0;\ncontract Pine() {\n    entry spend(int limit) {\n'
          '        require(limit > 5);\n    }\n}')
TEMPLATE = SOURCE.replace('    }', '        require(this.ageDaa >= 123);\n    }')


def execution(number):
    # The fixture doubles one and compares with the final integer. Derive
    # the output lock independently of the editor and the native replay.
    script = bytes([0x51, 0x76, 0x93, 0x50 + number, 0x87])
    result = 'accepted' if 1 + 1 == number else 'rejected'
    return dict(result=result, redeem=script.hex(), value=str(100_000_000 - 1_000_000),
                output='aa20' + blake2b(script, digest_size=32).hexdigest() + '87',
                rendered='Selected path, ' + result, engine=ENGINE)


def spend():
    # Version 1, one two-byte witness, one unbound 34-byte output, no payload.
    # Each coin occupies one storage unit. Challenge the fee one sompi above
    # the relay floor and reject the body one sompi below in the same editor.
    size = 94 + 54 + 2 + 18 + 34
    mass = max(2 * size, size + 60 * 100 + (2 + 34) * 10)
    incoming, fee = 100_000_000, mass * 100 + 1
    outgoing = incoming - fee
    storage = 10**12 // outgoing - 10**12 // incoming
    rendered = f'{fee // 100_000_000}.{fee % 100_000_000:08d} KAS'
    source = dict(previousOutpoint=dict(transactionId='42' * 32, index=2),
                  signatureScript='0151', sequence=0, sigOpCount=0, computeBudget=60)
    # The public destination is the fixed address vector from kaspa-wasm.
    lock = '2079be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798ac'
    destination = dict(amount=str(outgoing), scriptPublicKey=dict(version=0, scriptPublicKey=lock))
    tx = dict(version=1, inputs=[source], outputs=[destination], lockTime=0,
              subnetworkId='00' * 20, payload='')
    return dict(body=dict(network='mainnet', check_only=True, transaction=tx),
                fee=rendered, estimate=rendered, payee=1,
                mass=f'Mainnet v1\nEstimated relay mass {mass}\nStorage mass {storage}')


def contracts():
    result = {}

    def add(name, module, entry, observer, positive, negative, boundary, live, local=False):
        result['author:' + name] = dict(
            version='covex.author.v1', owner='Covenant authoring',
            implementation=binding(ROOT / 'frontend/src' / (module + '.jsx')), entry=entry,
            expectedSource='Independent editor, native replay and exact spend vectors in author.py',
            boundary=boundary, liveMode='browser-local' if local else 'read-only',
            cases={key: dict(test=binding(PROBE), observer=mode, expected=value)
                   for key, mode, value in [('positive', observer, positive), ('negative', observer, negative),
                                            ('live', 'render', live)]})

    editor = 'components/SilverTerminal'
    studio = 'pages/LogicStudio'
    add('insert opcode', editor, 'const insertOpcode = (row)', 'reopen',
        dict(stored='5176', reopened='5176'), dict(stored='514c01', preserved='514c01'),
        'Use an empty disposable tab. Append OpDup to 51 and reload the tab. Never fund.',
        dict(reopened='5176'), local=True)
    add('insert template', 'pages/Sandbox', 'const addRule = (fn, values)', 'native',
        dict(source=TEMPLATE, compile=True, compiler=COMPILER,
             bytecode='7604f0c7626f8763757682599f69757655a069017b7600050000000001a569b17551676a68'),
        dict(compile=False, restored=SOURCE),
        'Insert and remove a 123 DAA rule in a disposable draft. Do not send source to the service.',
        dict(source=TEMPLATE, restored=SOURCE), local=True)
    add('compile', editor, 'const accepted = acceptKaspaScript(code)', 'storage',
        dict(source=SAMPLE, redeemHex='5176935287'),
        dict(source='514c01', review=False, output=False, last=False),
        'Assemble the public arithmetic sample in a new raw editor. Do not proceed to funding.',
        dict(redeemHex='5176935287'), local=True)
    add('simulate', studio, 'async function simulate()', 'native', execution(2), execution(3),
        'Only inspect the scenario control. Run native fixtures on the isolated replica.',
        dict(label='Run scenarios', enabled=True))
    add('copy redeem hex', studio, 'navigator.clipboard.writeText(view.redeem)', 'read-back',
        dict(writes=['5176935287']), dict(writes=['5176935287'], selectable='5176935287', staleSuccess=0),
        'Inspect the script preview and Copy control in a disposable draft. Leave the clipboard untouched.',
        dict(selectable='5176935287', label='Copy script'), local=True)
    add('open Recover link', studio, '<Link to="/recover">Recovery</Link>', 'reopen',
        dict(path='/recover', editable=True, empty='', load=False),
        dict(rejection='Could not read that as JSON. Paste the full contents of your covex-recovery-*.json file.',
             message='Leave without saving your changes? Stay here to save a draft first.',
             path='/design', draft=SAMPLE),
        'Follow Recovery from a clean editor and reload. Never load a file or enter an address.',
        dict(path='/recover', editable=True, empty='', load=False))
    add('construct spend', 'pages/Spend', 'prepare(guidedPlan(coin,form))', 'file', spend(),
        dict(error='Allocate the output in sompi and leave enough for fees.', reviews=0,
             lowFee='The fee is too low for the final witnesses. Rebuild the spend with enough fee funding.',
             lowReviews=0),
        'Open Spend with a clean profile. Do not enter a reference, look up outputs, check or submit.',
        dict(reference='', redeem='', reviews=0))
    return result


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('bundle', type=Path)
    cli.add_argument('directory', type=Path)
    args = cli.parse_args()
    scope = measure_routes(args.bundle, args.directory, PROBE, contracts)
    print('Offline authoring checks:', len(scope['checked']))
    print('Scope SHA-256', digest(encode(scope)))
