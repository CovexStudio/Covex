"""Challenge the isolated authoring packet, including an inert clipboard that reports success."""
import argparse
from copy import deepcopy
import json
from pathlib import Path
import subprocess
import unittest

from audit import inspect_packet
from author import PROBE, contracts
from check import digest, encode, minimum, pinned, require, unique
from routes import assess
from studio import manifest


class AuthorTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.policy = contracts()
        artifact = digest(encode(manifest(cls.bundle)))
        group, _, _ = inspect_packet(cls.packet, cls.pin, artifact, minimum(), {'author': cls.policy})
        require(group == 'author', 'wrong packet')
        scope = pinned(cls.packet / 'scope.json', cls.pin)
        cls.raw = pinned(cls.packet / 'observations.json', scope['observations'])

    def test_false_observations(self):
        for action, good, bad in [
            ('insert opcode', dict(reopened='51'), dict(preserved='514c0176')),
            ('insert template', dict(bytecode=''), dict(compile=True)),
            ('compile', dict(redeemHex='5176935387'), dict(review=True)),
            ('simulate', dict(result='rejected'), dict(result='accepted')),
            ('copy redeem hex', dict(writes=[]), dict(staleSuccess=1)),
            ('open Recover link', dict(path='/'), dict(draft='')),
            ('construct spend', dict(fee='0.00656200 KAS'), dict(lowReviews=1)),
        ]:
            for case, edit in [('positive', good), ('negative', bad)]:
                with self.subTest(action=action, case=case):
                    altered = deepcopy(self.raw)
                    altered['author:'+action][case].update(edit)
                    with self.assertRaisesRegex(ValueError, 'unmatched route observations'):
                        assess(altered, self.policy)

    def test_changed_transaction(self):
        for field in ('check_only', 'amount', 'recipient'):
            with self.subTest(field=field):
                altered = deepcopy(self.raw)
                body = altered['author:construct spend']['positive']['body']
                output = body['transaction']['outputs'][0]
                if field == 'check_only':
                    body['check_only'] = False
                elif field == 'amount':
                    output['amount'] = str(int(output['amount']) + 1)
                else:
                    output['scriptPublicKey']['scriptPublicKey'] = '20' + '11' * 32 + 'ac'
                with self.assertRaisesRegex(ValueError, 'author:construct spend positive'):
                    assess(altered, self.policy)

    def test_success_without_copy(self):
        # Alter the disposable sink in memory. Leave the UI untouched so the actual
        # success message still appears. The rest of the observations must agree.
        source = PROBE.read_text()
        self.assertEqual(source.count('window.writes.push(text);'), 1)
        inert = source.replace('window.writes.push(text);', 'return;')
        raw = subprocess.check_output(
            ['node', '--input-type=module', '--eval', inert, '--', 'inert', self.bundle.resolve()],
            cwd=PROBE.parent, timeout=180)
        observed = json.loads(raw, object_pairs_hook=unique)
        self.assertEqual(observed['author:copy redeem hex']['positive']['writes'], [])
        with self.assertRaisesRegex(ValueError, 'author:copy redeem hex positive'):
            assess(observed, self.policy)
        observed['author:copy redeem hex'] = self.raw['author:copy redeem hex']
        assess(observed, self.policy)


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('bundle', type=Path)
    cli.add_argument('packet', type=Path)
    cli.add_argument('pin')
    args = cli.parse_args()
    AuthorTests.bundle, AuthorTests.packet, AuthorTests.pin = args.bundle, args.packet, args.pin
    unittest.main(argv=['author_test.py'], verbosity=2)
