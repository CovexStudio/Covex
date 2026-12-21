#!/usr/bin/env python3
"""Read-only, local kaspad 2.3.0 inventory. See docs/native-inventory.md."""
import argparse
import json
import re
import sys
import time
from collections import defaultdict

import grpc
import messages_pb2 as wire
import messages_pb2_grpc as rpc
import rpc_pb2 as msg

MAX_U64 = 2**64 - 1
METHODS = frozenset({
    'GetServerInfo', 'GetBlockDagInfo', 'GetUtxosByAddressesV2',
    'GetUtxosByCovenantIds', 'GetTransactionsByAcceptingBlock',
})
DISCLAIMER = {'ownership': 'unknown', 'spendingRights': 'unknown', 'inspectionOnly': True}


class Incomplete(Exception):
    """No partial or unverified inventory may be emitted."""


def require(condition, reason):
    if not condition:
        raise Incomplete(reason)


def digest(value):
    return re.fullmatch('[a-f0-9]{64}', value) is not None


def rpc_reader(channel):
    client = rpc.RPCStub(channel)
    deadline = time.monotonic() + 30

    def read(method, **params):
        require(method in METHODS, 'Unsupported RPC method.')
        remaining = deadline - time.monotonic()
        require(remaining > 0, 'Scan deadline exceeded. Narrow the query.')
        field = method[0].lower() + method[1:]
        request = getattr(msg, method + 'RequestMessage')(**params)
        envelope = wire.KaspadRequest(id=1, **{field + 'Request': request})
        result = next(client.MessageStream(iter([envelope]), timeout=min(remaining, 5)), None)
        require(result is not None and result.id == envelope.id and result.HasField(field + 'Response'),
                method + ' unavailable. Check the node version and matching protobuf files.')
        response = getattr(result, field + 'Response')
        if response.HasField('error'):
            # No raw node error in output. It can contain user input or machine paths.
            raise Incomplete(method + ' failed. Check index flags, filters, sync and retained history.')
        return response

    return read


def anchor(read, network):
    server = read('GetServerInfo')
    require(server.networkId.removeprefix('kaspa-') == network, 'Wrong network.')
    require(server.serverVersion == '2.3.0', 'Use kaspad 2.3.0 with its matching protobuf files.')
    require(server.hasUtxoIndex and server.isSynced, 'UTXO index unavailable or node still syncing.')
    dag = read('GetBlockDagInfo')
    parents = sorted(dag.virtualParentHashes)
    require(dag.networkName.removeprefix('kaspa-') == network and digest(dag.sink)
            and parents and all(map(digest, parents)) and dag.virtualDaaScore == server.virtualDaaScore,
            'Node changed state or returned incomplete DAG data. Refresh and retry.')
    return {'network': network, 'version': server.serverVersion, 'sink': dag.sink,
            'virtualDaaScore': str(dag.virtualDaaScore), 'virtualParents': parents}


def inventory(read, *, network, addresses=(), covenant_ids=(), from_daa=0,
              to_daa=MAX_U64, scripts=(), page_size=1000):
    """Return one bounded observation, or raise without publishing a partial result."""
    require(bool(addresses) != bool(covenant_ids), 'Choose addresses or covenant IDs.')
    targets = addresses or covenant_ids
    require(1 <= len(targets) <= 5000 and len(set(targets)) == len(targets)
            and all(map(digest, covenant_ids)), 'Invalid or duplicate targets.')
    require(0 <= from_daa <= to_daa <= MAX_U64 and 1 <= page_size <= 5000,
            'Invalid inclusive DAA bounds or page size.')
    require(not scripts or (covenant_ids and len(scripts) <= 5000), 'Script filters require covenant IDs.')
    start = anchor(read, network)
    query = {'fromDaaScore': from_daa, 'toDaaScore': to_daa}
    if covenant_ids:
        method = 'GetUtxosByCovenantIds'
        query.update(covenantIds=covenant_ids, budget=page_size,
                     scriptPublicKeys=[msg.RpcScriptPublicKey(version=v, scriptPublicKey=h) for v, h in scripts])
    else:
        method = 'GetUtxosByAddressesV2'
        query.update(addresses=addresses, limit=page_size)

    def scan():
        seen = set()
        rows = {}
        for page in range(1, 1001):
            response = read(method, **query)
            for entry in response.entries:
                point, coin = entry.outpoint, entry.utxoEntry
                key = (point.transactionId, point.index)
                spk = coin.scriptPublicKey
                script = (spk.version, spk.scriptPublicKey)
                require(entry.HasField('outpoint') and entry.HasField('utxoEntry')
                        and digest(point.transactionId) and coin.amount > 0
                        and coin.HasField('scriptPublicKey') and spk.version <= 65535
                        and re.fullmatch('(?:[a-f0-9]{2})*', script[1])
                        and (not coin.covenant_id or digest(coin.covenant_id)), 'Invalid UTXO.')
                require(key not in rows, 'Duplicate outpoint. Refresh the inventory.')
                require(len(rows) < 10000, 'Too many outputs. Narrow the query.')
                require(from_daa <= coin.blockDaaScore <= to_daa
                        and coin.blockDaaScore <= int(start['virtualDaaScore'])
                        and (not scripts or script in scripts)
                        and (coin.covenant_id in covenant_ids if covenant_ids else entry.address in addresses),
                        'UTXO outside the requested filters or newer than the observed DAG.')
                rows[key] = {'transactionId': point.transactionId, 'index': point.index,
                             'address': entry.address or None, 'amountSompi': str(coin.amount),
                             'blockDaaScore': str(coin.blockDaaScore), 'isCoinbase': coin.isCoinbase,
                             'scriptPublicKey': {'version': script[0], 'scriptPublicKey': script[1]},
                             'covenantId': coin.covenant_id or None}
            if not response.HasField('nextCursor'):
                query.pop('Cursor', None)
                return rows, page
            cursor = response.nextCursor
            token = cursor.SerializeToString(deterministic=True)
            require(token and token not in seen, 'Invalid or repeated cursor. Refresh the inventory.')
            seen.add(token)
            # The protobuf field has an uppercase C. Keep every cursor component verbatim.
            query['Cursor'] = cursor
        raise Incomplete('Too many pages. Narrow the query or increase the page budget.')

    rows, pages = scan()
    groups = defaultdict(lambda: defaultdict(list))
    for (txid, index), row in rows.items():
        groups[int(row['blockDaaScore'])][txid].append(index)
    bindings = {}
    authorizers = {}
    for score, transactions in groups.items():
        ids = list(transactions)
        for offset in range(0, len(ids), 128):
            batch = ids[offset:offset+128]
            found = read('GetTransactionsByAcceptingBlock', daaScore=score, transactionIds=batch).transactions
            require(len(found) == len(batch), 'Accepting transaction missing or pruned.')
            for txid, tx in zip(batch, found):
                require(tx.verboseData.transactionId == txid, 'Accepting transaction changed or unavailable.')
                for index in transactions[txid]:
                    row = rows[txid, index]
                    require(index < len(tx.outputs), 'Output missing in accepting transaction.')
                    output = tx.outputs[index]
                    require(output.HasField('value') and output.value == int(row['amountSompi'])
                            and output.HasField('scriptPublicKey')
                            and output.scriptPublicKey == msg.RpcScriptPublicKey(**row['scriptPublicKey']),
                            'Amount or script changed. Refresh the inventory.')
                    binding = output.covenant.covenant if output.covenant.HasField('covenant') else None
                    if binding is None:
                        require(row['covenantId'] is None, 'Missing covenant binding.')
                        bindings[txid, index] = None
                    else:
                        require(binding.covenant_id == row['covenantId'] and binding.authorizing_input < len(tx.inputs),
                                'Invalid or changed covenant binding.')
                        previous = tx.inputs[binding.authorizing_input].previousOutpoint
                        require(digest(previous.transactionId) and previous.HasField('index'),
                                'Missing authorizing input outpoint.')
                        bindings[txid, index] = {'covenantId': binding.covenant_id,
                                                 'authorizingInput': binding.authorizing_input}
                        authorizers[txid, index] = {'transactionId': previous.transactionId, 'index': previous.index}

    current, _ = scan()
    require(current == rows and anchor(read, network) == start, 'State changed. Discard this scan and retry.')
    return {**DISCLAIMER, 'observation': start, 'method': method, 'pages': pages,
            'outputs': [dict(row, covenant=bindings[k], authorizingOutpoint=authorizers.get(k))
                        for k, row in sorted(rows.items())]}


def script_filter(value):
    version, _, script = value.partition(':')
    if not re.fullmatch('[0-9]{1,5}', version) or int(version) > 65535 or not re.fullmatch('(?:[a-f0-9]{2})+', script):
        raise argparse.ArgumentTypeError('Expected script version and lowercase script hex, e.g. 0:51.')
    return int(version), script


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--network', required=True)
    parser.add_argument('--port', type=int, required=True, help='Local kaspad gRPC port on 127.0.0.1')
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--address', dest='addresses', action='append', default=[])
    group.add_argument('--covenant-id', dest='covenant_ids', action='append', default=[])
    parser.add_argument('--from-daa', type=int, default=0)
    parser.add_argument('--to-daa', type=int, default=MAX_U64)
    parser.add_argument('--script-key', dest='scripts', action='append', type=script_filter, default=[])
    parser.add_argument('--page-size', type=int, default=1000, help='Address row limit or covenant DB operation budget')
    args = vars(parser.parse_args())
    port = args.pop('port')
    if not 1 <= port <= 65535:
        parser.error('Invalid local gRPC port.')
    try:
        with grpc.insecure_channel(f'127.0.0.1:{port}', options=[('grpc.enable_http_proxy', 0)]) as channel:
            result = inventory(rpc_reader(channel), **args)
    except (Incomplete, grpc.RpcError) as error:
        reason = str(error) if isinstance(error, Incomplete) else 'Local RPC unavailable. Check version, sync and index flags.'
        print(json.dumps({**DISCLAIMER, 'status': 'incomplete', 'reason': reason}), file=sys.stderr)
        return 2
    print(json.dumps(result, indent=2))
    return 0


if __name__ == '__main__':
    sys.exit(main())
