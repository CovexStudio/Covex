import { pendingChain } from '../wallet/core/pendingChain.js';
import { storageMass, MAX_STORAGE_MASS } from './storageMass.js';

function outpoint(coin) {
  const txid = String(coin?.txid ?? '').toLowerCase();
  const index = Number(coin?.index);
  if (!/^[\da-f]{64}$/.test(txid) || !/^\d+$/.test(String(coin?.index)) || !Number.isInteger(index) || index > 0xffffffff) {
    throw new Error('Invalid raffle coin. Refresh the draw and your wallet.');
  }
  return { txid, index, key: txid + ':' + index };
}

export function exactSompi(n) {
  if (!['bigint', 'string', 'number'].includes(typeof n) || (typeof n === 'number' && !Number.isSafeInteger(n)) ||
      !/^\d+$/.test(String(n)) || BigInt(n) < 1n || BigInt(n) > 0xffffffffffffffffn) {
    throw new Error('Invalid or imprecise raffle amount. Refresh your coins.');
  }
  return BigInt(n);
}

export function checkRaffleCoin(coin, scriptHex, value) {
  outpoint(coin);
  if (coin.amount !== value || coin.scriptHex?.toLowerCase() !== scriptHex) {
    throw new Error('The live coin does not match the ticket count or draw script. Refresh this draw.');
  }
}

export function fundingCoins(utxos, expectedScript, covenant) {
  const seen = new Set(covenant ? [outpoint(covenant).key] : []);
  const coins = [];
  for (const coin of utxos) {
    const { txid, index, key } = outpoint(coin);
    const scriptHex = String(coin.scriptHex || expectedScript).trim().toLowerCase().replace(/^0x/, '');
    if (scriptHex !== expectedScript || coin.covenantId || coin.isCoinbase || seen.has(key)) continue;
    seen.add(key);
    coins.push({ txid, index, scriptHex, amount: exactSompi(coin.amountSompi ?? coin.amount) });
  }
  return coins.sort((a, b) => a.amount === b.amount ? a.txid.localeCompare(b.txid) || a.index - b.index : (a.amount > b.amount ? -1 : 1));
}

export function checkRafflePlan(inputs, outputs, fee) {
  pendingChain.assertAvailable(inputs);
  const total = rows => rows.reduce((sum, row) => sum + exactSompi(row.amountSompi ?? row.valueSompi), 0n);
  if (total(inputs) !== total(outputs) + fee) throw new Error('Raffle inputs, payouts and network fee do not balance.');
  const mass = storageMass(inputs.map(i => ({ value: i.amountSompi, scriptHex: i.prevSpkHex })),
    outputs.map(o => ({ value: o.valueSompi, scriptHex: o.scriptHex })));
  if (mass > MAX_STORAGE_MASS) throw new Error('Raffle storage mass exceeds the network limit. Choose a larger funding coin to avoid tiny change.');
}
