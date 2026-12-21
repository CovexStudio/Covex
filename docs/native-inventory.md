# Inspect public UTXOs through a local Kaspa node

[The read-only inventory script](../scripts/native_inventory.py) queries a local [kaspad 2.3.0 node](https://github.com/kaspanet/rusty-kaspa/releases/tag/v2.3.0) over gRPC. It works independently of the website, wallet and external explorers. It never signs, submits, changes wallet records or imports a project.

**Ownership and spending rights remain unknown.** A matching address, script or covenant ID cannot establish who controls a coin, reconstruct a missing redeem script or authorize a transaction. The result is a short-lived observation of one node. Keep the original [project and recovery records](external-projects.md). Use a fresh independent check for every financial decision.

## Run a lookup

Use Python 3.10 or later with `grpcio` and `grpcio-tools` in a separate environment. Use the same interpreter for generation and lookup. Set `KASPA_SOURCE` to the verified Rusty Kaspa v2.3.0 source directory. Generate the matching [gRPC bindings](https://github.com/kaspanet/rusty-kaspa/blob/v2.3.0/rpc/grpc/core/proto/rpc.proto) outside the checkout.

```bash
proto="$KASPA_SOURCE/rpc/grpc/core/proto"
bindings=$(mktemp -d)
python3 -m grpc_tools.protoc -I "$proto" --python_out="$bindings" \
  --grpc_python_out="$bindings" "$proto"/*.proto
```

The following examples use a synced local simnet node listening on port `29110`. Set `ADDRESS` to a public simnet address or `COVENANT_ID` to a 64-character lowercase hex identifier. The tool accepts only a port and always uses `127.0.0.1`. The expected network is mandatory.

```bash
PYTHONPATH="$bindings" python3 scripts/native_inventory.py \
  --network simnet --port 29110 --address "$ADDRESS" --page-size 100

PYTHONPATH="$bindings" python3 scripts/native_inventory.py \
  --network simnet --port 29110 --covenant-id "$COVENANT_ID" \
  --from-daa 1000 --to-daa 1100 --page-size 100
```

Repeat `--address` or `--covenant-id` to query several targets of the same kind. With covenant IDs, optionally pass `--script-key "0:$SCRIPT_HEX"` using the exact locking script and script version. DAA bounds are inclusive. They identify when currently unspent outputs were accepted. They do not reconstruct a balance at an earlier date.

| Read | Node requirement | Limits and behavior |
| --- | --- | --- |
| `getUtxosByAddressesV2` | `--utxoindex` | Page size limits rows. |
| `getUtxosByCovenantIds` | `--utxoindex --covenant-index` | Page size budgets database operations. A filtered page can be empty and still have a continuation cursor. |
| `getTransactionsByAcceptingBlock` | Retained accepting history | The script groups transaction IDs by the exact observed block DAA score and checks the corresponding outputs. |

A successful JSON response includes the observed DAG, exact outpoints, decimal strings for sompi and DAA scores, script versions and bytes, coinbase flags, and any covenant ID, authorizing input index and previous outpoint. The authorizing input refers to the transaction that created the output. It does not identify a future signer. An empty `outputs` array means no matching entries were observed in a completed scan.

The tool follows native cursors, repeats the entire scan and compares both results and DAG anchors. An advancing tip, reorganization, duplicate outpoint, repeated cursor, inconsistent binding, pruned transaction or unavailable index stops the scan without emitting a partial list. The command returns exit code 2 with a diagnostic on standard error. Narrow the request and retry from the beginning. A busy chain can advance too quickly for this strict check. Matching samples cannot guarantee finality or exclude a later spend.

Each scan allows up to 1,000 pages and 10,000 rows. Requests have a five-second timeout and the command allows 30 seconds for RPC work. If the optional covenant index is unavailable, you can separately inspect known addresses with the address index. This cannot find unknown addresses or substitute for a complete covenant lookup. Existing application lookups remain independent. Explorer results alone cannot validate a coin.

## Index preparation

On v2.3.0 the optional [covenant index backfills from the existing script-key store](https://github.com/kaspanet/rusty-kaspa/blob/v2.3.0/indexes/utxoindex/src/stores/store_manager.rs#L194-L205) when its tips are missing or out of date. Older UTXO databases may trigger a [mandatory rebuild prompt](https://github.com/kaspanet/rusty-kaspa/blob/v2.3.0/kaspad/src/daemon.rs#L651-L669). Approval deletes that index before rebuilding it. Avoid automatic approval. Keep the original node binary and a complete, consistent database backup together. Rehearse on isolated copies, measure available memory and disk headroom and verify synchronization before any change.

A local simnet migration rehearsal used a cleanly stopped v2.1.0 database after 128 blocks. A full copy produced the expected rebuild prompt, which was declined. A separate copy containing the chain data without the old UTXO index rebuilt under v2.3.0 with both index flags. A third, complete copy reopened with v2.1.0. All 127 outpoint, index and amount tuples matched in the two completed checks. This exercise cannot predict mainnet reindex time, database size or rollback readiness.

## Reproduce the isolated regression

Use Linux with unprivileged user and network namespaces, `ip`, Node 22.22.0, installed frontend dependencies and the Python environment above. Set `KASPAD` to the verified v2.3.0 executable and `KASPA_SOURCE` to its source. Run from the repository root.

```bash
PYTHON=python3 bash scripts/check-native-inventory.sh
```

The [test harness](../scripts/check-native-inventory.py) creates its own loopback-only simnet, mines synthetic coins and uses the existing interleaved-input spending fixture. It restarts two copies of the same stopped node, first with address indexing and then with optional covenant indexing. It checks three address pages, two covenant pages, DAA and script filters, the ordinary fee output and both covenant bindings, including authorizing input 2. Negative cases change copies of RPC replies to exercise stale state, missing history, duplicates and mismatched transaction data. A separate copied-response test covers integers beyond JavaScript's safe range.

Three local runs on this small fixture at DAA 1,028 with two remaining covenant outputs produced the following ranges.

| Mode | Apparent UTXO index bytes after shutdown | Peak node RSS in KiB | Start to synced local gRPC in ms |
| --- | ---: | ---: | ---: |
| Address index | 151,240 | 143,708–145,028 | 186–209 |
| Address and covenant indexes | 151,623 | 143,320–145,028 | 188–200 |

The additional index used 383 more apparent bytes in this specific fixture. Memory and startup ranges overlapped. Startup includes client initialization and retry timing. These measurements do not establish production capacity or a per-output storage cost.
