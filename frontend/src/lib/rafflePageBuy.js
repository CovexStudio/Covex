// Buy one raffle ticket from a Studio-published covenant page.
// The page supplies the live hop (after a previous ticket) and Covex Wallet signs
// the buyer coins. The covenant redeem stays on input 0.

import { decodeKaspaAddress, encodeKaspaAddress, ADDRESS_VERSION } from './multiparty/kaspaAddress.js';
import { pickContinuationOutput } from './liveP2shFollow.js';
import { bytesToHex } from './redeemer/covenantRedeemer.js';
import {
  buyBoard as luckyBuyBoard,
  decodeRaffleRedeem as decodeLucky,
  p2shScriptHex as luckySpk,
} from './luckyKaspian.js';
import {
  kitAddress as luckyAddress,
  planTicket10Buy as planLuckyBuy,
  publicKit as luckyPublicKit,
  restTransaction as luckyRest,
  signaturesFromWallet as luckySigs,
  walletTxJson as luckyWalletTx,
} from './luckyPlan.js';
import {
  buyBoard as tenBuyBoard,
  decodeRaffleRedeem as decodeTen,
  p2shScriptHex as tenSpk,
} from './ticket10.js';
import {
  kitAddress as tenAddress,
  planTicket10Buy as planTenBuy,
  publicKit as tenPublicKit,
  restTransaction as tenRest,
  signaturesFromWallet as tenSigs,
  walletTxJson as tenWalletTx,
} from './ticket10Plan.js';
import { kitTextFromPublished } from './covenantReuse.js';
import { dataPushesHex, redeemHexFromP2shSignatureScript } from './liveP2shFollow.js';
import { hexToBytes } from './redeemer/covenantRedeemer.js';
import { blake2b } from '@noble/hashes/blake2b';

function family(kind) {
  const base = String(kind || '').split(':')[0];
  if (base === 'raffle_lucky') return 'lucky';
  if (base === 'raffle_ten') return 'ten';
  return '';
}

function toolsFor(kind) {
  if (family(kind) === 'lucky') {
    return {
      decode: decodeLucky,
      buyBoard: luckyBuyBoard,
      kitAddress: luckyAddress,
      publicKit: luckyPublicKit,
      planBuy: planLuckyBuy,
      rest: luckyRest,
      sigs: luckySigs,
      walletTx: luckyWalletTx,
      spk: luckySpk,
    };
  }
  return {
    decode: decodeTen,
    buyBoard: tenBuyBoard,
    kitAddress: tenAddress,
    publicKit: tenPublicKit,
    planBuy: planTenBuy,
    rest: tenRest,
    sigs: tenSigs,
    walletTx: tenWalletTx,
    spk: tenSpk,
  };
}

function previewOwner(xonlyHex) {
  try {
    const addr = encodeKaspaAddress(hexToBytes(xonlyHex), { version: ADDRESS_VERSION.PUBKEY });
    if (addr.length <= 18) return addr;
    return `${addr.slice(0, 12)}...${addr.slice(-6)}`;
  } catch {
    return `${String(xonlyHex || '').slice(0, 8)}...`;
  }
}

function viewerXonly(address) {
  try {
    const { version, payload } = decodeKaspaAddress(address);
    if (version !== ADDRESS_VERSION.PUBKEY || !payload) return '';
    return bytesToHex(payload);
  } catch {
    return '';
  }
}

export function raffleBoardView(board, amountSompi, viewerAddress, ticketSompi) {
  const slots = Array.isArray(board?.slots) ? board.slots : [];
  const viewer = viewerXonly(viewerAddress);
  const seats = slots.map((slot, index) => {
    const owner = slot ? bytesToHex(slot.owner) : '';
    const yours = Boolean(viewer && owner && viewer === owner);
    return {
      index,
      sold: Boolean(slot),
      yours,
      preview: slot ? previewOwner(owner) : '',
    };
  });
  const filled = seats.filter((seat) => seat.sold).length;
  const yours = seats.filter((seat) => seat.yours).map((seat) => seat.index + 1);
  const ticketKas = Number(ticketSompi || 100000000n) / 1e8;
  return {
    tickets: seats.length,
    filled,
    open: seats.length - filled,
    ticketKas,
    prizeKas: ticketKas * Math.max(0, seats.length - 1),
    lockedKas: Number(amountSompi || 0n) / 1e8,
    yours,
    seats,
  };
}

function liveRaffleFacts(seeded, amountSompi, viewerAddress, ticketSompi, extra = {}) {
  return {
    ...raffleBoardView(seeded.board, amountSompi, viewerAddress, ticketSompi),
    redeemHex: bytesToHex(seeded.redeem),
    scriptHex: seeded.scriptHex || extra.scriptHex || '',
    address: seeded.address || extra.address || '',
    hop: extra.hop || 0,
    refundAfter: String(seeded.terms?.refundAfter ?? extra.refundAfter ?? ''),
    creator: seeded.terms?.creator ? bytesToHex(seeded.terms.creator) : (extra.creator || ''),
    feeKey: seeded.terms?.feeKey ? bytesToHex(seeded.terms.feeKey) : (extra.feeKey || ''),
    commitment: seeded.terms?.commitment ? bytesToHex(seeded.terms.commitment) : (extra.commitment || ''),
  };
}

export function publishedRaffleKit(config) {
  const raw = config?.raffle_kit || config?.theme?.raffle_kit || config?.theme?.live_lock?.kit || null;
  const text = kitTextFromPublished(raw);
  if (!text) return null;
  try { return JSON.parse(text); } catch { return null; }
}

export function raffleTicketSompi(kind) {
  return family(kind) === 'lucky' ? 100000000n : 1000000000n;
}

/** Instant board from a Studio-published kit so the page paints seats before the hop walk. */
export function raffleViewFromPublished({ kind, config, viewerAddress, amountSompi } = {}) {
  if (!family(kind)) return null;
  const kit = publishedRaffleKit(config);
  if (!kit) return null;
  try {
    const t = toolsFor(kind);
    const seeded = t.kitAddress(kit);
    const amount = amountSompi != null && amountSompi !== '' ? BigInt(amountSompi) : seeded.value;
    return liveRaffleFacts(seeded, amount, viewerAddress, raffleTicketSompi(kind));
  } catch {
    return null;
  }
}

export function raffleKindSeatCount(kind) {
  if (family(kind) === 'lucky') return 50;
  if (family(kind) === 'ten') return 10;
  return 0;
}

export function normalizeP2shScriptHex(hex) {
  let h = String(hex || '').toLowerCase().replace(/^0x/, '').replace(/[^0-9a-f]/g, '');
  if (h.length > 4 && h.startsWith('0000') && /^(?:20|21|aa)/.test(h.slice(4))) h = h.slice(4);
  return h;
}

function coinFromRows(rows) {
  const list = Array.isArray(rows) ? rows : [];
  let total = 0n;
  let coin = null;
  for (const row of list) {
    try {
      const amount = BigInt(row.amountSompi || row.amount || 0);
      if (amount > 0n) {
        total += amount;
        if (!coin) coin = { ...row, amount };
      }
    } catch { /* skip */ }
  }
  return { total, coin };
}

function liveIfFunded(t, terms, board, address, txId, hop, viewerAddress, kind, rows) {
  const { total, coin } = coinFromRows(rows);
  if (!(total > 0n) || !coin) return null;
  const live = t.kitAddress(t.publicKit(terms, board));
  const lookup = String(address || '').trim();
  if (live.address && lookup && live.address !== lookup) return null;
  const script = normalizeP2shScriptHex(coin.scriptHex);
  if (script && script !== live.scriptHex) return null;
  const amount = BigInt(coin.amountSompi || coin.amount || total);
  return {
    hop,
    live,
    board,
    terms,
    view: liveRaffleFacts(live, amount, viewerAddress, raffleTicketSompi(kind), { address: live.address || lookup, hop }),
    coin: {
      txid: String(coin.txid || txId).toLowerCase(),
      index: Number(coin.index ?? 0),
      amount,
      scriptHex: script || live.scriptHex,
    },
    address: live.address || lookup,
    amountSompi: amount,
  };
}

export async function walkRaffleLive({
  kind,
  originTxId,
  originAddress,
  originRedeemHex,
  publishedKit,
  fetchUtxos,
  fetchTxs,
  fetchTx,
  viewerAddress,
} = {}) {
  if (!family(kind)) throw new Error('This page is not a ticket board.');
  const t = toolsFor(kind);
  const pullUtxos = async (addr) => (typeof fetchUtxos === 'function' && addr ? fetchUtxos(addr) : []);

  if (publishedKit) {
    try {
      const seeded = t.kitAddress(publishedKit);
      const hit = liveIfFunded(
        t, seeded.terms, seeded.board, seeded.address, originTxId, 0, viewerAddress, kind,
        await pullUtxos(seeded.address),
      );
      if (hit) return hit;
    } catch { /* origin walk next */ }
  }

  let terms = null;
  let board = null;
  const originHex = String(originRedeemHex || '').toLowerCase().replace(/^0x/, '');
  if (originHex) {
    try {
      const decoded = t.decode(originHex);
      terms = decoded.terms;
      board = decoded.board;
    } catch { /* published kit next */ }
  }
  let address = String(originAddress || '').trim();
  let txId = String(originTxId || '').split(':')[0].toLowerCase();
  if ((!terms || !board) && publishedKit) {
    const seeded = t.kitAddress(publishedKit);
    terms = seeded.terms;
    board = seeded.board;
    address = seeded.address || address;
  }
  if (!terms || !board) throw new Error('This board has no live kit yet.');
  let hop = 0;
  for (let step = 0; step < 64; step += 1) {
    const hit = liveIfFunded(
      t, terms, board, address, txId, hop, viewerAddress, kind,
      await pullUtxos(address),
    );
    if (hit) return hit;
    if (typeof fetchTxs !== 'function') break;
    const txs = await fetchTxs(address);
    let next = null;
    let spendTx = null;
    for (const tx of (Array.isArray(txs) ? txs : [])) {
      const hopOut = pickContinuationOutput(tx, txId);
      if (hopOut) {
        next = hopOut;
        spendTx = tx;
        break;
      }
    }
    if (!next) break;
    let sig = spendTx?.inputs?.[0]?.signature_script || spendTx?.inputs?.[0]?.signatureScript || '';
    if (!sig && typeof fetchTx === 'function') {
      const detail = await fetchTx(next.txId);
      sig = detail?.inputs?.[0]?.signature_script || detail?.inputs?.[0]?.signatureScript || '';
    }
    const pushes = dataPushesHex(sig);
    if (pushes[0]?.length === 64 && pushes[1]?.length === 64) {
      board = t.buyBoard(board, hexToBytes(pushes[0]), hexToBytes(pushes[1]));
    }
    txId = next.txId;
    address = next.address;
    hop += 1;
  }
  throw new Error('Kaspa does not list a coin on this board yet. Wait a few seconds and press Buy again.');
}

export async function liveRaffleCoin(opts) {
  return walkRaffleLive(opts);
}

export async function buyPublishedRaffleTicket({
  kind,
  publishedKit,
  originRedeemHex,
  originTxId,
  originAddress,
  payerAddress,
  fetchUtxos,
  fetchTxs,
  fetchTx,
  signTransactionInputs,
  broadcastTransaction,
} = {}) {
  if (!family(kind)) throw new Error('This page is not a ticket board.');
  const { version } = decodeKaspaAddress(payerAddress);
  if (version !== ADDRESS_VERSION.PUBKEY) {
    throw new Error('Connect a schnorr Kaspa address.');
  }
  const t = toolsFor(kind);
  const walked = await walkRaffleLive({
    kind,
    originTxId,
    originAddress,
    originRedeemHex,
    publishedKit,
    fetchUtxos,
    fetchTxs,
    fetchTx,
    viewerAddress: payerAddress,
  });
  const { live, coin } = walked;
  const nowScript = normalizeP2shScriptHex(live.scriptHex);
  const utxoScript = normalizeP2shScriptHex(coin.scriptHex);
  if (nowScript && utxoScript && nowScript !== utxoScript) {
    throw new Error('This page reconstructed a different lock than the coin on Kaspa. Refresh and buy again.');
  }
  const buyerUtxos = await fetchUtxos(payerAddress);
  const secretHash = blake2b(crypto.getRandomValues(new Uint8Array(16)), { dkLen: 32 });
  const plan = t.planBuy({
    board: live.board,
    terms: live.terms,
    covenant: { ...coin, scriptHex: utxoScript || nowScript },
    utxos: buyerUtxos,
    buyerAddress: payerAddress,
    secretHash,
  });
  const signed = await signTransactionInputs(t.walletTx(plan), plan.buyerIndexes);
  const signatures = t.sigs(signed, plan);
  const id = await broadcastTransaction(t.rest(plan, signatures));
  return { id, nextKit: t.publicKit(live.terms, plan.next), nextAddress: plan.nextAddress };
}
