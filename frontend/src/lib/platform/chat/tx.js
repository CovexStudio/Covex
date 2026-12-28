// chat/tx.js (chat stream). The chat key's own transactions: a message spends the chat key's coin
// back to the same chat key with the CVXC payload, so only the network fee leaves it; a sweep sends
// what is left to the player's wallet. The chat key signs only coins that pay to itself, so it can
// never spend the wallet, a stake or a covenant coin. Pure JS, no wasm.
import { schnorr } from '@noble/curves/secp256k1';
import { hexToBytes, bytesToHex, p2pkSpkHex } from '../codec.js';
import { signPsktWithKey } from '../../../wallet/ext/signPskt.js';
import { storageMass, txStorageMass, SAFE_STORAGE_MASS } from '../../storageMass.js';

export const NATIVE_SUBNETWORK = '00'.repeat(20);
/** A pay to key input in a version 1 transaction (the value every Covex funding input uses). */
export const P2PK_COMPUTE_BUDGET = 11;
const P2PK_COMPUTE_BUDGET_BIG = BigInt(P2PK_COMPUTE_BUDGET);
// Kaspa relay rule as the Covex backend pins it against the node (broadcast.rs node_compute_mass):
// 100 sompi per gram of max(compute mass, normalized transient mass); compute mass = serialized
// size + 10 per locking script byte (with its 2 byte version) + 100 per compute budget unit.
export const SOMPI_PER_GRAM = 100n;
export const GRAMS_PER_BUDGET_UNIT = 100n;
export const FEE_MARGIN_PCT = 15n;
/** Below this a chat key asks for a top up: the coin must stay well clear of the storage mass limit. */
export const MIN_CHAT_COIN_SOMPI = 3_000_000n;
/** Default one time funding: 0.2 KAS. */
export const DEFAULT_FUND_SOMPI = 20_000_000n;
export const MAX_CHAT_INPUTS = 8;
// One 60-byte message, including envelope, key, room, nonce and signature.
export const TYPICAL_PAYLOAD_BYTES = 39 + 64 + 32 + 6 + 32 + 12 + 2 + 64 + 16 + 64;

/** Mass of a transaction with n pay to key inputs, the given output script lengths and payload length. */
export function chatMass(nInputs, outputScriptLens, payloadLen) {
  let size = 2n + 8n + 8n + 8n + 20n + 8n + 32n + 8n + BigInt(payloadLen);
  size += BigInt(nInputs) * (36n + 8n + 66n + 8n + 2n);
  let spk = 0n;
  for (const l of outputScriptLens) { size += 8n + 2n + 8n + BigInt(l); spk += (2n + BigInt(l)) * 10n; }
  const compute = size + spk + BigInt(nInputs) * P2PK_COMPUTE_BUDGET_BIG * GRAMS_PER_BUDGET_UNIT;
  const transient = size * 2n;
  return { size, compute, transient, mass: compute > transient ? compute : transient };
}

/** { floor, fee }: the node's exact minimum and the fee Covex pays (15 percent over, rounded up to 1000 sompi). */
export function chatFee(nInputs, outputScriptLens, payloadLen) {
  const { mass } = chatMass(nInputs, outputScriptLens, payloadLen);
  const floor = mass * SOMPI_PER_GRAM;
  const withMargin = floor + (floor * FEE_MARGIN_PCT + 99n) / 100n;
  return { mass, floor, fee: ((withMargin + 999n) / 1000n) * 1000n };
}

const HEX32 = /^[0-9a-f]{64}$/;
/** Validate the entire reply before selecting a batch. Preserve any untouched coins. */
export function chatCoins(coins) {
  if (!Array.isArray(coins)) throw new Error('Chat balance unavailable.');
  let total = 0n;
  const seen = new Set();
  return coins.map(({txid, index, amount, daa = '0'}) => {
    if (typeof txid !== 'string' || !HEX32.test(txid) ||
        !Number.isInteger(index) || index < 0 || index > 0xffffffff ||
        typeof amount !== 'string' || !/^[1-9][0-9]{0,19}$/.test(amount) ||
        typeof daa !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(daa) || BigInt(daa) > 0xffffffffffffffffn) {
      throw new Error('Invalid chat balance. Refresh this event.');
    }
    const outpoint = txid + ':' + index;
    if (seen.has(outpoint)) throw new Error('Duplicate chat coin. Refresh this event.');
    seen.add(outpoint);
    total += BigInt(amount);
    if (total > 29_000_000_000n * 100_000_000n) throw new Error('Chat balance outside transaction limits.');
    return {txid, index, amount, daa};
  });
}

export function chatQuote(coins, payloadLen) {
  const valid = chatCoins(coins);
  if (!valid.length) throw new Error('This chat key holds no KAS. Top it up first.');
  if (valid.length > MAX_CHAT_INPUTS) {
    valid.sort((a,b) => a.amount === b.amount ? 0 : BigInt(a.amount) > BigInt(b.amount) ? -1 : 1);
  }
  const use = valid.slice(0, MAX_CHAT_INPUTS);
  const rest = valid.slice(MAX_CHAT_INPUTS);
  const sum = rows => rows.reduce((total,c) => total + BigInt(c.amount), 0n);
  const { fee, floor, mass } = chatFee(use.length, [34], payloadLen);
  const amount = sum(use) - fee;
  if (payloadLen && amount < MIN_CHAT_COIN_SOMPI) throw new Error('This chat key is nearly empty. Top it up to keep chatting.');
  if (amount <= 0n) throw new Error('This chat key holds less than the network fee.');
  // The actual transaction uses only 34-byte pay-to-key scripts. Check the
  // same storage constraint before either approval as well as before signing.
  const projected = storageMass(use.map(c=>({value:c.amount,scriptLen:34})),[{value:amount,scriptLen:34}]);
  if (!(projected <= SAFE_STORAGE_MASS)) throw new Error('The remaining output is too small for the network storage mass limit.');
  return { use, rest, fee, floor, mass, amount, balance:sum(valid), remaining:sum(rest) };
}

function inputOf(c, spk) {
  if (!HEX32.test(String(c.txid))) throw new Error('A chat coin needs its transaction id.');
  return { transactionId: c.txid, index: Number(c.index), sequence: '0', sigOpCount: 0, computeBudget: P2PK_COMPUTE_BUDGET, signatureScript: '', utxo: { address: null, amount: String(c.amount), scriptPublicKey: `0000${spk}`, blockDaaScore: String(c.daa ?? '0'), isCoinbase: false, covenantId: null } };
}

function signAndBody(tx, privHex) {
  const txJsonString = JSON.stringify(tx);
  const priv = hexToBytes(privHex);
  let signed;
  try {
    signed = signPsktWithKey({ txJsonString, options: { signInputs: tx.inputs.map((_, index) => ({ index, sighashType: 1 })) }, privateKey: priv });
  } finally { priv.fill(0); }
  const sigs = new Map(signed.signatures.map((s) => [Number(s.index), String(s.signatureHex).toLowerCase()]));
  const inputs = tx.inputs.map((inp, i) => {
    const sg = sigs.get(i);
    if (!sg || !/^[0-9a-f]{128}$/.test(sg)) throw new Error('The chat key did not sign every input.');
    return { previousOutpoint: { transactionId: inp.transactionId, index: inp.index }, signatureScript: `41${sg}01`, sequence: 0, sigOpCount: 0, computeBudget: P2PK_COMPUTE_BUDGET };
  });
  const outputs = tx.outputs.map((o) => ({ amount: String(o.value), scriptPublicKey: { version: 0, scriptPublicKey: o.scriptPublicKey.slice(4) } }));
  return { network: 'mainnet', transaction: { version: 1, inputs, outputs, lockTime: 0, subnetworkId: NATIVE_SUBNETWORK, payload: tx.payload } };
}

/**
 * A chat message transaction: every chat coin in, one coin back to the chat key, payload attached.
 * Returns { body, fee, floor, mass, change: { index 0 value } }.
 */
export function messageTx({ coins, chatPriv, payloadHex }) {
  const me = bytesToHex(schnorr.getPublicKey(hexToBytes(chatPriv)));
  const spk = p2pkSpkHex(me);
  if (typeof payloadHex !== 'string' || !/^(?:[a-f0-9]{2})+$/i.test(payloadHex)) throw new Error('Invalid chat payload.');
  const { use, amount:back, fee, floor, mass } = chatQuote(coins, payloadHex.length / 2);
  const tx = { version: 1, inputs: use.map((c) => inputOf(c, spk)), outputs: [{ value: back.toString(), scriptPublicKey: `0000${spk}` }], subnetworkId: NATIVE_SUBNETWORK, lockTime: '0', gas: '0', payload: String(payloadHex).toLowerCase() };
  const sm = txStorageMass(tx);
  if (!(sm <= SAFE_STORAGE_MASS)) throw new Error('This chat key is too low for the network to accept a message. Top it up.');
  return { body: signAndBody(tx, chatPriv), fee, floor, mass, storageMass: sm, change: { index: 0, amount: back, script: spk } };
}

/** Sends everything the chat key holds to the player's wallet key, less the fee. No payload. */
export function sweepTx({ coins, chatPriv, toXonly }) {
  const me = bytesToHex(schnorr.getPublicKey(hexToBytes(chatPriv)));
  const spk = p2pkSpkHex(me);
  const { use, amount:out, fee } = chatQuote(coins, 0);
  const tx = { version: 1, inputs: use.map((c) => inputOf(c, spk)), outputs: [{ value: out.toString(), scriptPublicKey: `0000${p2pkSpkHex(String(toXonly).toLowerCase())}` }], subnetworkId: NATIVE_SUBNETWORK, lockTime: '0', gas: '0', payload: '' };
  const sm = txStorageMass(tx);
  if (!(sm <= SAFE_STORAGE_MASS)) throw new Error('What is left is too small for the network to move on its own.');
  return { body: signAndBody(tx, chatPriv), fee, amount: out };
}

/** About how many messages a balance pays for, at a typical message size. */
export function messagesLeft(balanceSompi, payloadLen = TYPICAL_PAYLOAD_BYTES) {
  const { fee } = chatFee(1, [34], payloadLen);
  const b = BigInt(balanceSompi || 0);
  if (b <= MIN_CHAT_COIN_SOMPI) return 0;
  return Number((b - MIN_CHAT_COIN_SOMPI) / fee);
}

// A first message spends a batch. Later messages can spend the single
// change output. An accepted but unconfirmed change is not yet available.
export function chatCapacity(coins, payloadLen = TYPICAL_PAYLOAD_BYTES) {
  if (!coins.length || coins.some(c=>c.daa==='0')) return 0;
  try {
    const {amount}=chatQuote(coins,payloadLen);
    return 1+messagesLeft(amount,payloadLen);
  } catch { return 0; }
}
