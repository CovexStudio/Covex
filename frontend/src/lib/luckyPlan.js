import { bytesToHex, hexToBytes } from './redeemer/covenantRedeemer.js';
import { outputScriptForAddress } from './redeemer/spendSighash.js';
import { decodeKaspaAddress, ADDRESS_VERSION } from './multiparty/kaspaAddress.js';
import { minStandardFeeForShape } from '../wallet/core/feeMass.js';
import {
  TICKET_SOMPI, TICKETS, SEED_SOMPI, WINNER_SOMPI, FEE_SOMPI,
  buyBoard, filledCount, p2shAddress, p2shScriptHex, p2pkScriptHex,
  redeemRaffle, signatureScript, buyWitness, refundWitness, drawWitness,
  covenantValue, emptyBoard, termsFrom, blake2b256,
} from './luckyKaspian.js';

export { restTransaction, signaturesFromWallet, walletTxJson } from './poolBuy.js';

const CHANGE_DUST = 10000n;
const P2PK_SIG_LEN = 66n;

function buyerScript(address) {
  const { version, payload } = decodeKaspaAddress(address);
  if (version !== ADDRESS_VERSION.PUBKEY) {
    throw new Error('Connect a schnorr Kaspa address. This payment is signed from that key.');
  }
  return { version: 0, scriptHex: `20${bytesToHex(payload)}ac`, xonly: payload };
}

export function planSeedSend({ utxos, fromAddress, toScriptHex, stakeSompi = SEED_SOMPI }) {
  const payer = buyerScript(fromAddress);
  const changeScript = outputScriptForAddress(fromAddress);
  const coins = [...utxos]
    .map((utxo) => ({
      txid: String(utxo.txid || '').toLowerCase(),
      index: Number(utxo.index),
      amount: BigInt(utxo.amountSompi),
      scriptHex: String(utxo.scriptHex || '').trim().toLowerCase().replace(/^0x/, ''),
    }))
    .filter((utxo) => utxo.amount > 0n)
    .sort((a, b) => (a.amount === b.amount ? a.txid.localeCompare(b.txid) : (a.amount > b.amount ? -1 : 1)));
  const quote = (selected, lens) => minStandardFeeForShape(
    selected.map(() => ({ sigScriptLen: P2PK_SIG_LEN, sigOps: 1n })),
    lens,
    0,
  );
  let selected = [];
  let total = 0n;
  let fee = 0n;
  let change = 0n;
  const stake = BigInt(stakeSompi);
  for (const coin of coins) {
    selected.push(coin);
    total += coin.amount;
    fee = quote(selected, [35n, 34n]);
    change = total - stake - fee;
    if (change < 0n) {
      fee = quote(selected, [35n]);
      change = total - stake - fee;
    }
    if (change >= 0n) break;
  }
  if (change < 0n) throw new Error('The wallet needs 2 KAS plus the network fee to open Lucky Kaspian.');
  if (change > 0n && change < CHANGE_DUST) {
    fee += change;
    change = 0n;
  }
  const outputs = [{ valueSompi: stake, scriptVersion: 0, scriptHex: toScriptHex }];
  if (change > 0n) {
    outputs.push({
      valueSompi: change,
      scriptVersion: changeScript.version,
      scriptHex: changeScript.scriptHex,
    });
  }
  const inputs = selected.map((coin) => ({
    transactionId: coin.txid,
    index: coin.index,
    amountSompi: coin.amount,
    sequence: 0n,
    sigOpCount: 1,
    prevSpkVersion: 0,
    prevSpkHex: coin.scriptHex || payer.scriptHex,
    signatureScriptHex: '',
  }));
  return {
    inputs,
    outputs,
    payloadHex: '',
    lockTime: 0n,
    fee,
    change,
    buyerIndexes: inputs.map((_, i) => i),
    xonlyHex: bytesToHex(payer.xonly),
  };
}

export function planTicket10Buy({ board, terms, covenant, utxos, buyerAddress, secretHash }) {
  const filled = filledCount(board);
  if (filled >= TICKETS) throw new Error('the draw is full');
  const buyer = buyerScript(buyerAddress);
  const next = buyBoard(board, buyer.xonly, secretHash);
  const redeemNow = redeemRaffle(board, terms);
  const redeemNext = redeemRaffle(next, terms);
  const sig = signatureScript(redeemNow, buyWitness(buyer.xonly, secretHash));
  const payment = TICKET_SOMPI;
  const changeScript = outputScriptForAddress(buyerAddress);
  const coins = [...utxos]
    .map((utxo) => {
      const raw = utxo.amountSompi ?? utxo.amount;
      let amount = 0n;
      try {
        if (typeof raw === 'bigint') amount = raw;
        else if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0) amount = BigInt(raw);
        else if (typeof raw === 'string' && /^[0-9]+$/.test(raw.trim())) amount = BigInt(raw.trim());
      } catch {
        amount = 0n;
      }
      return {
        txid: String(utxo.txid || '').toLowerCase(),
        index: Number(utxo.index),
        amount,
        scriptHex: String(utxo.scriptHex || '').trim().toLowerCase().replace(/^0x/, ''),
      };
    })
    .filter((utxo) => utxo.amount > 0n && utxo.txid)
    .sort((a, b) => (a.amount === b.amount ? a.txid.localeCompare(b.txid) : (a.amount > b.amount ? -1 : 1)));

  const price = (selected) => {
    const inputs = [
      { sigScriptLen: BigInt(sig.length), sigOps: 1n },
      ...selected.map(() => ({ sigScriptLen: P2PK_SIG_LEN, sigOps: 1n })),
    ];
    const one = minStandardFeeForShape(inputs, [35n], 0);
    const two = minStandardFeeForShape(inputs, [35n, 34n], 0);
    return { one, two };
  };

  // The redeem only checks that the covenant coin plus 10 KAS lands on the next
  // lock. Buyer coins can be many small UTXOs; a single 10 KAS piece is not required.
  let selected = [];
  let total = 0n;
  let fee = 0n;
  let change = 0n;
  for (const coin of coins) {
    selected.push(coin);
    total += coin.amount;
    const quote = price(selected);
    fee = quote.two;
    change = total - payment - fee;
    if (change < 0n) {
      fee = quote.one;
      change = total - payment - fee;
    }
    if (change < 0n) continue;
    if (change > 0n && change < CHANGE_DUST) {
      fee += change;
      change = 0n;
    }
    if (total >= payment + fee) break;
  }
  if (!selected.length || total < payment + fee) {
    const kas = (n) => `${(Number(n) / 1e8).toFixed(2)} KAS`;
    throw new Error(`This ticket is ${kas(payment)}. The network fee for this script is about ${kas(fee || 0n)}. The connected wallet needs about ${kas(payment + (fee || 0n))}.`);
  }

  const outputs = [{
    valueSompi: covenant.amount + payment,
    scriptVersion: 0,
    scriptHex: p2shScriptHex(redeemNext),
  }];
  if (change > 0n) {
    outputs.push({
      valueSompi: change,
      scriptVersion: changeScript.version,
      scriptHex: changeScript.scriptHex,
    });
  }
  const inputs = [
    {
      transactionId: covenant.txid,
      index: covenant.index,
      amountSompi: covenant.amount,
      sequence: 0n,
      sigOpCount: 1,
      prevSpkVersion: 0,
      prevSpkHex: covenant.scriptHex,
      signatureScriptHex: bytesToHex(sig),
    },
    ...selected.map((coin) => ({
      transactionId: coin.txid,
      index: coin.index,
      amountSompi: coin.amount,
      sequence: 0n,
      sigOpCount: 1,
      prevSpkVersion: 0,
      prevSpkHex: coin.scriptHex || buyer.scriptHex,
      signatureScriptHex: '',
    })),
  ];
  return {
    inputs,
    outputs,
    payloadHex: '',
    lockTime: 0n,
    next,
    fee,
    change,
    buyerIndexes: inputs.map((_, i) => i).slice(1),
    nextAddress: p2shAddress(redeemNext),
    xonlyHex: bytesToHex(buyer.xonly),
  };
}

export function planTicket10Refund({ board, terms, covenant, utxos, payerAddress }) {
  const filled = filledCount(board);
  const redeem = redeemRaffle(board, terms);
  const sig = signatureScript(redeem, refundWitness());
  const outputs = [];
  for (let i = 0; i < filled; i += 1) {
    outputs.push({
      valueSompi: TICKET_SOMPI,
      scriptVersion: 0,
      scriptHex: p2pkScriptHex(board.slots[i].owner),
    });
  }
  outputs.push({
    valueSompi: terms.seedSompi,
    scriptVersion: 0,
    scriptHex: p2pkScriptHex(terms.creator),
  });
  return planFeeSpend({ covenant, utxos, payerAddress, outputs, signatureScript: sig, lockTime: terms.refundAfter });
}

export function planTicket10Draw({ board, terms, covenant, utxos, payerAddress, creatorSecret, ticketSecrets, winner }) {
  if (filledCount(board) !== TICKETS) throw new Error('the draw waits until every ticket is sold');
  const redeem = redeemRaffle(board, terms);
  const sig = signatureScript(redeem, drawWitness(creatorSecret, ticketSecrets));
  const outputs = [
    { valueSompi: WINNER_SOMPI, scriptVersion: 0, scriptHex: p2pkScriptHex(winner) },
    { valueSompi: FEE_SOMPI, scriptVersion: 0, scriptHex: p2pkScriptHex(terms.feeKey) },
    { valueSompi: terms.seedSompi, scriptVersion: 0, scriptHex: p2pkScriptHex(terms.creator) },
  ];
  return planFeeSpend({ covenant, utxos, payerAddress, outputs, signatureScript: sig, lockTime: 0n });
}

function planFeeSpend({ covenant, utxos, payerAddress, outputs, signatureScript: sig, lockTime }) {
  const payer = buyerScript(payerAddress);
  const changeScript = outputScriptForAddress(payerAddress);
  const scriptLen = BigInt(sig.length);
  const coins = [...utxos]
    .map((utxo) => ({
      txid: String(utxo.txid || '').toLowerCase(),
      index: Number(utxo.index),
      amount: BigInt(utxo.amountSompi),
      scriptHex: String(utxo.scriptHex || '').trim().toLowerCase().replace(/^0x/, ''),
    }))
    .filter((utxo) => utxo.amount > 0n)
    .sort((a, b) => (a.amount === b.amount ? a.txid.localeCompare(b.txid) : (a.amount > b.amount ? -1 : 1)));
  const quote = (selected, lens) => {
    const inputs = [
      { sigScriptLen: scriptLen, sigOps: 1n },
      ...selected.map(() => ({ sigScriptLen: P2PK_SIG_LEN, sigOps: 1n })),
    ];
    return minStandardFeeForShape(inputs, lens, 0);
  };
  let selected = [];
  let total = 0n;
  let fee = 0n;
  let change = 0n;
  for (const coin of coins) {
    selected.push(coin);
    total += coin.amount;
    const withChange = [...outputs.map((o) => BigInt(o.scriptHex.length / 2)), 34n];
    fee = quote(selected, withChange);
    change = total - fee;
    if (change < 0n) {
      fee = quote(selected, outputs.map((o) => BigInt(o.scriptHex.length / 2)));
      change = total - fee;
    }
    if (change >= 0n) break;
  }
  if (!selected.length || change < 0n) throw new Error('The wallet needs a little KAS for the network fee.');
  if (change > 0n && change < CHANGE_DUST) {
    fee += change;
    change = 0n;
  }
  const spent = [...outputs];
  if (change > 0n) {
    spent.push({
      valueSompi: change,
      scriptVersion: changeScript.version,
      scriptHex: changeScript.scriptHex,
    });
  }
  const inputs = [
    {
      transactionId: covenant.txid,
      index: covenant.index,
      amountSompi: covenant.amount,
      sequence: 0n,
      sigOpCount: 1,
      prevSpkVersion: 0,
      prevSpkHex: covenant.scriptHex,
      signatureScriptHex: bytesToHex(sig),
    },
    ...selected.map((coin) => ({
      transactionId: coin.txid,
      index: coin.index,
      amountSompi: coin.amount,
      sequence: 0n,
      sigOpCount: 1,
      prevSpkVersion: 0,
      prevSpkHex: coin.scriptHex || payer.scriptHex,
      signatureScriptHex: '',
    })),
  ];
  return {
    inputs,
    outputs: spent,
    payloadHex: '',
    lockTime: BigInt(lockTime),
    fee,
    change,
    buyerIndexes: inputs.map((_, i) => i).slice(1),
    xonlyHex: bytesToHex(payer.xonly),
  };
}

export function nextRoundKit(terms, tipDaa, creatorSecret) {
  const raw = creatorSecret instanceof Uint8Array
    ? creatorSecret
    : new TextEncoder().encode(String(creatorSecret || ''));
  if (!raw.length) throw new Error('The next round needs a new creator secret.');
  const tip = BigInt(tipDaa);
  if (tip <= 0n) throw new Error('Wait for the live DAA tip, then lock the next seed.');
  const nextTerms = termsFrom(
    terms.creator,
    terms.feeKey,
    blake2b256(raw),
    tip + 100000n,
    terms.seedSompi || SEED_SOMPI,
  );
  return publicKit(nextTerms, emptyBoard());
}

export function publicKit(terms, board) {
  return {
    creator: bytesToHex(terms.creator),
    feeKey: bytesToHex(terms.feeKey),
    commitment: bytesToHex(terms.commitment),
    refundAfter: String(terms.refundAfter),
    seedSompi: String(terms.seedSompi),
    slots: board.slots.map((slot) => (slot ? {
      owner: bytesToHex(slot.owner),
      secretHash: bytesToHex(slot.secretHash),
    } : null)),
  };
}

export function kitAddress(kit) {
  const terms = {
    creator: hexTo(kit.creator),
    feeKey: hexTo(kit.feeKey),
    commitment: hexTo(kit.commitment),
    refundAfter: BigInt(kit.refundAfter),
    seedSompi: BigInt(kit.seedSompi || SEED_SOMPI),
  };
  const board = {
    slots: (kit.slots || []).map((slot) => (slot ? {
      owner: hexTo(slot.owner),
      secretHash: hexTo(slot.secretHash),
    } : null)),
  };
  while (board.slots.length < TICKETS) board.slots.push(null);
  const redeem = redeemRaffle(board, terms);
  return {
    terms,
    board,
    redeem,
    address: p2shAddress(redeem),
    scriptHex: p2shScriptHex(redeem),
    value: covenantValue(filledCount(board), terms.seedSompi),
  };
}

function hexTo(h) {
  return hexToBytes(h);
}
