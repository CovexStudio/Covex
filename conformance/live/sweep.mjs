// Move every coin on idx1 back to idx0 (same mnemonic) so the owner's wallet shows the whole balance.
import * as S from './lib/spend.mjs'; import * as T from './lib/tx.mjs'; import { keyAt } from './lib/wallet.mjs'; import { kaspaApi } from './lib/api.mjs'; import * as L from './lib/ledger.mjs';
const from = keyAt(1), to = keyAt(0); const u = (await kaspaApi(`/addresses/${from.address}/utxos`)).body;
const fee = 1000000n; L.assertRoom(fee);
const total = u.reduce((s, x) => s + BigInt(x.utxoEntry.amount), 0n);
const built = S.build({ inputs: u.map((x) => ({ txid: x.outpoint.transactionId, index: x.outpoint.index, amount: BigInt(x.utxoEntry.amount), p2pk: 1, sigOpCount: 1 })), outputs: [{ value: total - fee, spkHex: T.p2pkSpkHex(to.xonly) }] });
const r = await S.broadcast(built); console.log(u.length, 'utxos', total.toString(), r.status, JSON.stringify(r.body).slice(0, 300));
const id = r.body.transactionId; if (id) { L.add({ test: 'end', purpose: 'internal sweep idx1 -> idx0 (same mnemonic, not an outflow)', amount_sompi: String(total - fee), outflow_sompi: '0', fee_sompi: String(fee), txid: id, status: 'internal' }); console.log(JSON.stringify(await S.confirm(id))); }
