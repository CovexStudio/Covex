"""Recheck one pinned offline packet and challenge its route observations."""
from copy import deepcopy
from pathlib import Path
import sys
import unittest

from check import minimum, pinned, verify, verify_action
from routes import assess, contracts, requests


class BookmarkChecks(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.scope = pinned(cls.folder/'scope.json', cls.pin)
        cls.catalog = pinned(cls.folder/'catalog.json', cls.scope['catalog'])
        cls.receipts = pinned(cls.folder/'receipts.json', cls.scope['receipts'])
        cls.observed = pinned(cls.folder/'observations.json', cls.scope['observations'])
        cls.files = pinned(cls.folder/'artifact.json', cls.scope['artifact'])
        cls.features = contracts()

    def test_current_policy_and_independent_declarations(self):
        declared = minimum()
        self.assertEqual(self.catalog, dict(declarations=declared, features=self.features))
        self.assertEqual(self.scope['stage'], 'OFFLINE')
        self.assertEqual(self.scope['checked'], sorted(self.features))
        self.assertEqual(self.scope['missingContracts'], sorted(declared.keys()-self.features.keys()))
        self.assertIn('index.html', self.files)
        self.assertIn('tools/cold-recovery/index.html', self.files)
        assess(self.observed, self.features)

    def test_every_bookmark_has_both_browser_outcomes(self):
        self.assertEqual(self.receipts.keys(), self.features.keys())
        for key, feature in self.features.items():
            pins = self.receipts[key]
            self.assertEqual(set(pins), {'positive','negative'})
            verify_action(key, feature, pins, self.folder, self.scope['artifact'], 'OFFLINE')
            for case, pin in pins.items():
                with self.subTest(key=key, case=case):
                    receipt = pinned(self.folder/(pin+'.json'), pin)
                    self.assertEqual(receipt['observed'], self.observed[key][case])
                    self.assertEqual(receipt['observed']['back'], '/readme')

    def test_missing_and_incomplete_bookmarks(self):
        for key in self.features:
            copy = self.observed.copy()
            del copy[key]
            with self.assertRaisesRegex(ValueError, 'missing or unexpected'):
                assess(copy, self.features)
            copy[key] = {'positive':self.observed[key]['positive']}
            with self.assertRaisesRegex(ValueError, 'both offline cases'):
                assess(copy, self.features)

    def test_nested_bookmarks_do_not_trust_stale_identifiers(self):
        for key in ['route:/markets/:id','route:/raffle/:id','route:/zk-market/job/:id']:
            pair = [job for job in requests(self.features) if job['key']==key]
            self.assertEqual(len(pair), 2)
            self.assertIn('/archived', pair[0]['url'])
            self.assertRegex(pair[1]['url'], r'/[a-f0-9]{64}\?claim=[a-f0-9]{64}&')
            self.assertFalse(self.observed[key]['negative']['staleReference'])

    def test_address_alone_cannot_pass(self):
        for key in self.features:
            copy = self.observed.copy()
            copy[key] = deepcopy(self.observed[key])
            copy[key]['negative']['afterReload']['screen'] = 'unknown'
            with self.assertRaisesRegex(ValueError, 'unmatched route observations'):
                assess(copy, self.features)

    def test_wrong_state_or_unexpected_wallet_request_fails(self):
        key = 'route:/deploy/paid'
        for change in [dict(writes=1), dict(walletRequests=1), dict(staleReference=True),
                       dict(dialogs=1), dict(back='/deploy/paid'), dict(afterReload=None)]:
            copy = self.observed.copy()
            copy[key] = deepcopy(self.observed[key])
            copy[key]['negative'].update(change)
            with self.assertRaisesRegex(ValueError, 'unmatched route observations'):
                assess(copy, self.features)

    def test_offline_results_cannot_approve_a_release(self):
        key = 'route:/vault'
        for stage in ['FINAL1', 'FINAL2', 'LIVE1', 'LIVE2']:
            with self.subTest(stage=stage), self.assertRaises(ValueError):
                verify_action(key, self.features[key], self.receipts[key], self.folder,
                              self.scope['artifact'], stage)
        with self.assertRaisesRegex(ValueError, 'missing feature contracts'):
            verify(self.catalog, self.receipts, self.folder, self.scope['artifact'], 'FINAL1', minimum())


if __name__ == '__main__':
    if len(sys.argv) != 3:
        raise SystemExit('Pass the private route packet directory and separately retained scope SHA-256')
    BookmarkChecks.pin = sys.argv.pop()
    BookmarkChecks.folder = Path(sys.argv.pop())
    unittest.main(verbosity=2)
