// P2PK transfer between the test wallet's own addresses. usage: node transfer.mjs <fromIdx> <toIdx> <amountSompi> <test>
import * as S from './lib/spend.mjs'; import * as T from './lib/tx.mjs'; import { keyAt } from './lib/wallet.mjs'; import { kaspaApi } from './lib/api.mjs'; import * as L from './lib/ledger.mjs';
const [fi, ti, amt, test] = process.argv.slice(2); const from = keyAt(Number(fi)), to = keyAt(Number(ti)); const amount = BigInt(amt);
const fee = 300000n; L.assertRoom(fee);
const u = (await kaspaApi(`/addresses/${from.address}/utxos`)).body.sort((x, y) => Number(BigInt(y.utxoEntry.amount) - BigInt(x.utxoEntry.amount)));
const big = u[0]; const inAmt = BigInt(big.utxoEntry.amount);
if (inAmt < amount + fee + 100000000n) throw new Error('largest utxo too small');
const built = S.build({ inputs: [{ txid: big.outpoint.transactionId, index: big.outpoint.index, amount: inAmt, p2pk: Number(fi), sigOpCount: 1 }],
  outputs: [{ value: amount, spkHex: T.p2pkSpkHex(to.xonly) }, { value: inAmt - amount - fee, spkHex: T.p2pkSpkHex(from.xonly) }] });
const r = await S.broadcast(built); console.log(r.status, JSON.stringify(r.body).slice(0, 300));
const id = r.body.transactionId;
if (id) { L.add({ test, purpose: `internal transfer idx${fi} -> idx${ti} (same mnemonic, not an outflow)`, amount_sompi: String(amount), outflow_sompi: '0', fee_sompi: String(fee), txid: id, status: 'internal' }); console.log(JSON.stringify(await S.confirm(id))); }
