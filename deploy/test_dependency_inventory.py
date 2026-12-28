import json
from pathlib import Path
from unittest import TestCase, main

from dependency_inventory import cargo_entries, inventory, npm_entries


class InventoryTests(TestCase):
    def test_workspace_locks_and_privileged_packages(self):
        locks = inventory(Path(__file__).resolve().parents[1])['locks']
        self.assertEqual(len(locks), 3)
        rows = locks['frontend/package-lock.json']['packages']
        self.assertTrue(any(row['install_script'] for row in rows))
        self.assertTrue(any(row['bundled'] for row in rows))
        self.assertTrue(all(row['pin'] for row in rows))

    def test_unknown_sources_or_malformed_integrity_are_refused(self):
        for changed in [{'resolved':'https://user:test@registry.npmjs.org/foo'},
                        {'integrity':'sha512-QWE='}, {'inBundle':True}]:
            package = {'version':'1.0', 'resolved':'https://registry.npmjs.org/foo',
                       'integrity':'sha256-' + 'A'*43 + '=', **changed}
            with self.assertRaises(ValueError):
                list(npm_entries(json.dumps({'lockfileVersion':3, 'packages':{
                    '':{}, 'node_modules/foo':package}})))
        with self.assertRaises(ValueError):
            list(cargo_entries('[[package]]\nname="crate"\nversion="1"\nsource="git+https://example.invalid/repo"'))

    def test_duplicate_keys_cannot_replace_a_reviewed_package(self):
        with self.assertRaises(ValueError):
            list(npm_entries('{"lockfileVersion":3,"packages":{},"packages":{"":{}}}'))


if __name__ == '__main__':
    main()
