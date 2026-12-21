"""Simnet-only regressions. Run via check-native-inventory.sh in an isolated namespace."""
import json
from pathlib import Path
import runpy
import subprocess
import sys
import time
import unittest

import grpc
import native_inventory as native

FIXTURE = Path('expected.json')
TARGET = '127.0.0.1:29110'


def seed():
    # Keep all existing v1 signing, interleaving, rejection and output assertions.
    sys.argv = ['check-spend-simnet.py', '--interleaved', '--native-inventory']
    state = runpy.run_path(sys.argv[0])
    plan = state['result']
    final = plan['txs'][-1]
    expected = {'addresses': final['outputs'], 'id': plan['id'], 'txid': final['txid'],
                'outputs': final['tx']['outputs'], 'inputs': [i['previousOutpoint'] for i in final['tx']['inputs']]}
    FIXTURE.write_text(json.dumps(expected))


class NativeInventory(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.fixture = json.loads(FIXTURE.read_text())
        cls.addresses = cls.fixture['addresses']
        cls.cid = cls.fixture['id']
        cls.channel = grpc.insecure_channel(TARGET, options=[
            ('grpc.enable_http_proxy', 0), ('grpc.initial_reconnect_backoff_ms', 40),
            ('grpc.min_reconnect_backoff_ms', 40), ('grpc.max_reconnect_backoff_ms', 40),
        ])
        cls.addClassCleanup(cls.channel.close)
        grpc.channel_ready_future(cls.channel).result(timeout=12)
        server = native.rpc_reader(cls.channel)('GetServerInfo')
        if server.networkId.removeprefix('kaspa-') != 'simnet' or not server.isSynced:
            raise RuntimeError('Expected synced isolated simnet')
        print(cls.mode, 'startup to synced gRPC in ms', (time.time_ns() - cls.start) // 1_000_000)

    def setUp(self):
        self.read = native.rpc_reader(self.channel)
        self.args = {'network': 'simnet', 'addresses': self.addresses, 'page_size': 1}

    def query(self, **args):
        return native.inventory(self.read, **{**self.args, **args})

    def test_address_pages_and_exact_outputs(self):
        result = self.query()
        self.assertEqual(result['pages'], 3)
        self.assertEqual(result['ownership'], 'unknown')
        self.assertEqual(result['spendingRights'], 'unknown')
        self.assertTrue(result['inspectionOnly'])
        self.assertEqual(len(result['outputs']), 3)
        for i, (row, expected) in enumerate(zip(result['outputs'], self.fixture['outputs'])):
            self.assertEqual((row['transactionId'], row['index']), (self.fixture['txid'], i))
            self.assertEqual(row['address'], self.addresses[i])
            self.assertEqual(row['amountSompi'], str(expected['amount']))
            self.assertEqual(row['scriptPublicKey'], expected['scriptPublicKey'])
            self.assertEqual(row['covenant'], expected.get('covenant'))
            if row['covenant']:
                self.assertEqual(row['authorizingOutpoint'],
                                 self.fixture['inputs'][row['covenant']['authorizingInput']])
            else:
                self.assertIsNone(row['authorizingOutpoint'])
            self.assertFalse(row['isCoinbase'])
        self.assertEqual(result['outputs'][1]['covenant']['authorizingInput'], 2)

    def test_covenant_index_filters_and_cli(self):
        args = {'addresses': [], 'covenant_ids': [self.cid]}
        cmd = [sys.executable, 'native_inventory.py', '--network', 'simnet', '--port', '29110',
               '--covenant-id', self.cid, '--page-size', '1']
        proc = subprocess.run(cmd, text=True, capture_output=True, timeout=12)
        if self.mode == 'address':
            with self.assertRaises(native.Incomplete):
                self.query(**args)
            self.assertEqual(proc.returncode, 2)
            self.assertFalse(proc.stdout)
            self.assertEqual(json.loads(proc.stderr)['status'], 'incomplete')
            return
        result = self.query(**args)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(json.loads(proc.stdout), result)
        self.assertEqual(result['pages'], 2)
        self.assertEqual(result['outputs'], self.query()['outputs'][:2])
        first = result['outputs'][0]
        spk = first['scriptPublicKey']
        score = int(first['blockDaaScore'])
        selected = self.query(**args, from_daa=score, to_daa=score,
                              scripts=[(spk['version'], spk['scriptPublicKey'])])
        self.assertEqual(selected['outputs'], [first])
        self.assertEqual(self.query(**args, to_daa=score-1)['outputs'], [])
        self.assertEqual(self.query(**args, from_daa=score+1)['outputs'], [])
        self.assertEqual(self.query(covenant_ids=['1'*64], addresses=[])['outputs'], [])

    def test_integer_precision_in_copied_replies(self):
        # Exercise 64-bit JSON boundaries without constructing an invalid transaction.
        original = self.read
        amount = 2 ** 53 + 1
        score = 2 ** 63 + 3

        def large(method, **params):
            if method == 'GetTransactionsByAcceptingBlock':
                params['daaScore'] = actual[0]
            reply = original(method, **params)
            if method in ('GetServerInfo', 'GetBlockDagInfo'):
                reply.virtualDaaScore = score + 1
            if method == 'GetUtxosByAddressesV2':
                for entry in reply.entries:
                    actual.append(entry.utxoEntry.blockDaaScore)
                    entry.utxoEntry.blockDaaScore = score
                    entry.utxoEntry.amount = amount
            if method == 'GetTransactionsByAcceptingBlock':
                for output in reply.transactions[0].outputs:
                    output.value = amount
            return reply

        actual = []
        self.read = large
        result = self.query()
        self.assertEqual(result['observation']['virtualDaaScore'], str(score + 1))
        self.assertEqual(result['outputs'][0]['amountSompi'], str(amount))
        self.assertEqual(result['outputs'][0]['blockDaaScore'], str(score))

    def test_refuse_unknown_network_or_invalid_filters(self):
        for error in [{'network': 'mainnet'}, {'to_daa': 2**64}, {'from_daa': 10, 'to_daa': 9},
                      {'page_size': 0}, {'addresses': self.addresses * 2}, {'scripts': [(0, '51')]}]:
            with self.subTest(error=error), self.assertRaises(native.Incomplete):
                self.query(**error)

    def test_incomplete_or_changing_reads_never_return_partial_inventory(self):
        # Alter copies of genuine node replies only. Never change the live simnet fixture.
        for change in ['duplicate', 'repeated cursor', 'tip', 'spent', 'unsynced', 'pruned',
                       'wrong binding', 'wrong amount', 'wrong script', 'wrong txid', 'index off',
                       'authorizer out of bounds', 'missing outpoint', 'missing binding']:
            with self.subTest(change=change):
                pages, dags = 0, 0
                first = None
                original = native.rpc_reader(self.channel)

                def changed(method, **params):
                    nonlocal pages, dags, first
                    response = original(method, **params)
                    if method == 'GetServerInfo':
                        if change == 'unsynced':
                            response.isSynced = False
                        if change == 'index off':
                            response.hasUtxoIndex = False
                    if method == 'GetBlockDagInfo':
                        dags += 1
                        if change == 'tip' and dags == 2:
                            response.sink = 'f' * 64
                    if method == 'GetUtxosByAddressesV2':
                        pages += 1
                        if pages == 1:
                            first = response
                        if change == 'duplicate' and pages == 2:
                            response.entries[0].CopyFrom(first.entries[0])
                        if change == 'repeated cursor' and pages == 2:
                            response.nextCursor.CopyFrom(first.nextCursor)
                        if change == 'spent' and pages == 4:
                            response.ClearField('entries')
                    if method == 'GetTransactionsByAcceptingBlock':
                        tx = response.transactions[0]
                        if change == 'wrong binding':
                            tx.outputs[0].covenant.covenant.covenant_id = 'e' * 64
                        if change == 'authorizer out of bounds':
                            tx.outputs[0].covenant.covenant.authorizing_input = len(tx.inputs)
                        if change == 'missing outpoint':
                            tx.inputs[0].ClearField('previousOutpoint')
                        if change == 'missing binding':
                            tx.outputs[0].ClearField('covenant')
                        if change == 'wrong amount':
                            tx.outputs[0].value += 1
                        if change == 'wrong script':
                            tx.outputs[0].scriptPublicKey.scriptPublicKey = '51'
                        if change == 'wrong txid':
                            tx.verboseData.transactionId = 'c' * 64
                        if change == 'pruned':
                            response.ClearField('transactions')
                    return response

                self.read = changed
                with self.assertRaises(native.Incomplete):
                    self.query()


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('Assertions must be enabled.')
    if sys.argv[1] == 'seed':
        seed()
    else:
        NativeInventory.mode = sys.argv[1]
        NativeInventory.start = int(sys.argv[2])
        unittest.main(argv=[sys.argv[0]], verbosity=2)
