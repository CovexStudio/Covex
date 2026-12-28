import { uint64 } from './exactUint.js';
import { readSpendJson } from './spendJson.js';
import { isCovenantWallet } from './covenantWalletOnly.js';
import { requireCurrentSite } from './siteUpdate.js';
import { walletReviewRequest } from './walletReviewRequest.js';
// ── Per-wallet SEND-payment adapters (pure; no React, no DOM, no provider) ──
//
// WHY THIS FILE EXISTS. sendPayment() used to call `provider.sendKaspa(recipient, amountSompi)`
// with a **BigInt** and treat whatever came back as a txid. Both halves are wrong against the
// wallets' OWN published code, and both broke the connected-wallet payment path outright:
//
//   1. AMOUNT TYPE. Every Kaspa wallet's sendKaspa takes a JS `number` (or a decimal string),
// never a BigInt, and each one hard-fails on a BigInt BEFORE the popup opens:
// - KasWare (kasware-wallet/extension, src/content-script/pageProvider/index.ts):
//          `_request` runs `const request = JSON.stringify(data, null, 2);` on EVERY call.
// JSON.stringify throws "TypeError: Do not know how to serialize a BigInt", so the
//          promise rejects and the user is told the wallet "could not complete the payment".
// Its documented signature is `sendKaspa(toAddress: string, sompi: number, options?)`.
// - Kastle (forbole/kastle, api/background/handlers/kaspa/sendSompi.ts):
// `sompi: z.number().min(Number(0.2 * 10 ** 8), "sompi must be greater than 0.2 KAS")`.
//          A BigInt fails z.number() and `sendSompiPayloadSchema.parse` throws in the page
//          context. Note the 0.2 KAS MINIMUM, which is Kastle-specific and enforced below.
// - Kasperia (jeanku/kasperia-extension, src/content-script/pageProvider/index.ts):
// `sendKaspa = async (toAddress: string, amount: string, options: any)` and it
//          validates `Number.isInteger(Number(amount)) && num > 0`. It wants a STRING.
//
//   2. RETURN SHAPE. KasWare's sendKaspa does NOT return a txid. In
//      src/background/controller/wallet.ts it pushes `transaction.serializeToSafeJSON()` and
// returns that string (`return txSeralizedJSONs[len > 0 ? len - 1 : 0];`) - its own docs
//      call it "Serialized transaction JSON with `id` field". Kastle and Kasperia DO return a
//      bare transaction id string. Passing the KasWare blob straight through meant the UI
//      rendered a multi-kilobyte JSON document as the "transaction id" and built a dead
//      explorer link out of it.
//
// Everything here is a pure function of its inputs so the contract is unit-testable with no
// extension installed (which is the only thing CI can prove; see the manual-test list in the PR).

function deepFreeze(obj) {
  for (const v of Object.values(obj)) {
    if (v && typeof v === 'object') deepFreeze(v);
  }
  return Object.freeze(obj);
}

// Number.MAX_SAFE_INTEGER as sompi (~90,071,992 KAS). Above this a JS number silently loses
// precision, so we refuse instead of sending a subtly wrong amount. Kaspa's entire supply is
// ~28.7e15 sompi, so a single payment above this bound is not a real user flow.
export const MAX_SAFE_SOMPI = BigInt(Number.MAX_SAFE_INTEGER);

// Kastle's own minimum, verified in forbole/kastle api/background/handlers/kaspa/sendSompi.ts.
export const KASTLE_MIN_SEND_SOMPI = 20_000_000n; // 0.2 KAS

// ── The per-wallet send contract, each field read from that wallet's own source ──
//   method       the provider method we call
//   amountType   'number' | 'string' - how THAT wallet wants the sompi amount
//   minSompi     wallet-enforced minimum (0n when the wallet documents none)
//   returns      'txid' (a bare transaction id) | 'safeJsonTx' (a serialized transaction whose
//                `id` field carries the transaction id)
//   source       where the contract was read from
export const WALLET_SEND_CONTRACTS = deepFreeze({
  KasWare: {
    method: 'sendKaspa',
    amountType: 'number',
    minSompi: 0n,
    returns: 'safeJsonTx',
    source: 'kasware-wallet/extension src/content-script/pageProvider/index.ts + src/background/controller/wallet.ts',
  },
  Kastle: {
    method: 'sendKaspa',
    amountType: 'number',
    minSompi: KASTLE_MIN_SEND_SOMPI,
    returns: 'txid',
    source: 'forbole/kastle api/browser.ts + api/background/handlers/kaspa/sendSompi.ts',
  },
  Kasperia: {
    method: 'sendKaspa',
    amountType: 'string',
    minSompi: 0n,
    returns: 'txid',
    source: 'jeanku/kasperia-extension src/content-script/pageProvider/index.ts',
  },
  // OKX injects a KasWare-SHAPED window.okxwallet.kaspa that OKX does not document. We assume
  // the KasWare dialect (that is the shape it mimics) and normalize the result defensively:
  // extractTxId accepts a bare txid OR a serialized tx, so either return shape is handled.
  OKX: {
    method: 'sendKaspa',
    amountType: 'number',
    minSompi: 0n,
    returns: 'unknown',
    source: 'undocumented; KasWare-shaped provider, result normalized defensively',
  },
  // A mobile in-app browser's provider is resolved by shape, not by name; assume the common
  // number dialect and normalize the result defensively.
  InApp: {
    method: 'sendKaspa',
    amountType: 'number',
    minSompi: 0n,
    returns: 'unknown',
    source: 'shape-probed in-app provider; result normalized defensively',
  },
});

// The contract for a wallet id, or a safe default (number amount, defensive result parsing)
// for anything not in the table. Never throws.
export function sendContractFor(walletId) {
  return WALLET_SEND_CONTRACTS[walletId] || WALLET_SEND_CONTRACTS.InApp;
}

// Convert an amount in sompi (BigInt) into the argument THIS wallet's sendKaspa accepts.
// Throws a readable Error the UI can show verbatim when the amount is unusable, so the failure
// is explained BEFORE a popup opens rather than surfacing as a raw TypeError/ZodError.
//
// @param {string} walletId      - roster wallet id ('KasWare' | 'Kastle' | 'Kasperia' | 'OKX' | 'InApp')
// @param {bigint} amountSompi   - the amount in sompi
// @returns {number|string} the sompi argument in that wallet's own dialect
export function prepareSendAmount(walletId, amountSompi) {
  if (typeof amountSompi !== 'bigint') {
    throw new Error('prepareSendAmount: amountSompi must be a BigInt of sompi.');
  }
  if (amountSompi <= 0n) {
    throw new Error('The payment amount must be greater than zero.');
  }
  if (amountSompi > MAX_SAFE_SOMPI) {
    throw new Error(
      `That amount (${amountSompi} sompi) is too large to hand to a wallet extension without losing precision. Send a smaller amount.`
    );
  }
  const contract = sendContractFor(walletId);
  if (contract.minSompi > 0n && amountSompi < contract.minSompi) {
    const minKas = Number(contract.minSompi) / 1e8;
    throw new Error(
      `${walletId} refuses payments below ${minKas} KAS (its own minimum). Send at least ${minKas} KAS, or pay from a different wallet.`
    );
  }
  // A BigInt is never sent to a provider: KasWare JSON.stringifies every request (BigInt throws)
  // and Kastle zod-parses sompi as a number (BigInt throws). Kasperia wants a decimal string.
  return contract.amountType === 'string' ? amountSompi.toString() : Number(amountSompi);
}

// A Kaspa transaction id is a 32-byte hash rendered as 64 lowercase hex chars.
const TXID_RE = /^[0-9a-f]{64}$/;

// Is this string a real on-chain transaction id (and therefore safe to render as an explorer
// link)? Payment surfaces also carry SYNTHETIC local markers ('dev-tx-<timestamp>',
// 'pricing-dev-<timestamp>') to correlate a broadcast they are polling for; those are internal
// correlation ids, not transaction ids, and linking them to an explorer produces a dead link.
export function isRealTxId(value) {
  return typeof value === 'string' && TXID_RE.test(value.trim().toLowerCase());
}

function txIdFromObject(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const candidate = obj.id ?? obj.transactionId ?? obj.transaction_id ?? obj.txId ?? obj.txid ?? null;
  if (typeof candidate === 'string') {
    const s = candidate.trim().toLowerCase();
    return TXID_RE.test(s) ? s : null;
  }
  // Some wallets nest the tx one level down ({ transaction: {...} } / { tx: {...} }).
  const nested = obj.transaction ?? obj.tx ?? null;
  return nested && nested !== obj ? txIdFromObject(nested) : null;
}

// Normalize whatever a wallet's send returned into a real transaction id, or null when the
// wallet reported no readable id. Handles the three real shapes:
//   - a bare 64-hex transaction id string   (Kastle, Kasperia)
// - a serialized-transaction JSON string (KasWare: transaction.serializeToSafeJSON())
//   - an object carrying id/transactionId/txId/txid (defensive; undocumented providers)
// Returns null rather than guessing, so a caller never renders a JSON blob as a txid or builds
// an explorer link that cannot resolve.
export function extractTxId(raw) {
  if (raw == null) return null;
  if (typeof raw === 'string') {
    const s = raw.trim();
    if (TXID_RE.test(s.toLowerCase())) return s.toLowerCase();
    if (s.startsWith('{') || s.startsWith('[')) {
      let parsed;
      try { parsed = JSON.parse(s); } catch { return null; }
      return Array.isArray(parsed) ? txIdFromObject(parsed[parsed.length - 1]) : txIdFromObject(parsed);
    }
    return null;
  }
  if (Array.isArray(raw)) return txIdFromObject(raw[raw.length - 1]);
  return txIdFromObject(raw);
}

function unknownReceipt() {
  const error = new Error('Payment status unknown. The wallet did not return a consistent transaction ID. Check wallet history before trying again.');
  error.outcomeUnknown = true;
  return error;
}

// Legacy wallets can return serialized transactions, structured receipts or no ID.
// Check explicit payment assertions without interpreting an arbitrary output as change.
function compatibleReceipt(raw, expected) {
  if (raw === false) throw unknownReceipt();
  if (typeof raw === 'string' && (raw.trim().startsWith('{') || raw.trim().startsWith('['))) raw = readSpendJson(raw);
  if (!raw || typeof raw !== 'object') return extractTxId(raw);
  const ids = new Set();
  const amountSompi = uint64(expected.amountSompi);
  const visit = (value, depth) => {
    if (!value || typeof value !== 'object') return;
    if (depth > 4) throw unknownReceipt();
    if (Array.isArray(value)) {
      if (value.length !== 1) throw unknownReceipt();
      visit(value[0], depth + 1);
      return;
    }
    const conflicts = (keys, accepts) => keys.some(key => Object.hasOwn(value, key) && !accepts(value[key]));
    if (value.error != null ||
        conflicts(['ok', 'success', 'accepted', 'sent', 'submitted'], flag => flag === true) ||
        conflicts(['status'], status => typeof status === 'string' &&
          /^(ok|success|accepted|sent|submitted|broadcast|confirmed)$/i.test(status)) ||
        conflicts(['outcomeUnknown', 'signatureOutcomeUnknown', 'cancelled', 'rejected'], flag => flag === false) ||
        conflicts(['network', 'networkId', 'network_id'], net => typeof net === 'string' &&
          /^(?:kaspa[-_ ]?)?main(?:net)?(?:[-_ ]1)?$/i.test(net.trim())) ||
        conflicts(['to', 'toAddress', 'recipient', 'to_address'], to => to === expected.recipient) ||
        (expected.payer && conflicts(['payer', 'from', 'fromAddress', 'from_address'], from => from === expected.payer)) ||
        conflicts(['amount', 'sompi', 'amountSompi', 'amount_sompi', 'amount_sompi_exact'], amount =>
          amountSompi !== null && uint64(amount) === amountSompi)) throw unknownReceipt();
    for (const key of ['id', 'transactionId', 'transaction_id', 'txId', 'txid']) {
      if (!Object.hasOwn(value, key)) continue;
      if (!isRealTxId(value[key])) throw unknownReceipt();
      ids.add(value[key].trim().toLowerCase());
    }
    for (const key of ['tx', 'transaction', 'result', 'data']) visit(value[key], depth + 1);
  };
  visit(raw, 0);
  if (ids.size > 1) throw unknownReceipt();
  return [...ids][0] ?? null;
}

function covexReceiptRequired(provider, walletId) {
  return isCovenantWallet(walletId) || provider?.isCovex === true || provider?.isCovexHosted === true;
}

// The Covex worker and hosted journal return only the ID after submission.
// Snapshot the contract before the handoff so provider changes cannot downgrade it.
export function paymentReceipt(provider, raw, expected = {}) {
  if (expected.requireId || covexReceiptRequired(provider, expected.walletId)) {
    if (typeof raw !== 'string' || !TXID_RE.test(raw.toLowerCase())) throw unknownReceipt();
    return { sent: true, txid: raw.toLowerCase() };
  }
  try {
    return { sent: true, txid: compatibleReceipt(raw, expected) };
  } catch {
    // A parse error after dispatch can never authorize a second payment.
    throw unknownReceipt();
  }
}

// Send a payment through a connected provider, in THAT wallet's own dialect.
//
// CONTRACT: resolves { sent: true, txid } when the wallet accepted and broadcast the payment
// (txid can be null for a provider without a receipt contract). Refusal, failure
// and uncertain Covex receipts throw. The caller must never retry automatically.
//
// This "resolve = sent" rule matters: the previous code only treated the send as successful if
// a truthy txid came back, and otherwise fell through to a second send path (kasflow), which
// on a KasWare/OKX return shape it could not parse would have paid TWICE.
//
// @param {object} provider     - the connected wallet provider
// @param {string} walletId     - roster wallet id
// @param {string} recipient    - destination kaspa address
// @param {bigint} amountSompi  - amount in sompi
// @returns {Promise<{ sent: true, txid: string|null }>}
export async function sendWithProvider(provider, walletId, recipient, amountSompi, options = {}) {
  requireCurrentSite();
  if (!provider) throw new Error('No wallet connected.');
  const amount = prepareSendAmount(walletId, amountSompi);
  const expected = { recipient, amountSompi, payer: options?.payer, requireId: covexReceiptRequired(provider, walletId) };
  let raw;
  const note = typeof options?.note === 'string' ? options.note.trim() : '';
  if (note) {
    // PAYMENT NOTE: the note decides who a payment credits, so it is never
    // dropped. Only a wallet with sendKaspaWithNote (Covex Wallet) can carry it; any other
    // wallet refuses here, before anything is signed, and the caller offers the exact
    // amount path instead.
    if (typeof provider.sendKaspaWithNote !== 'function') {
      const error = new Error('This wallet cannot write a payment note. Pay the exact amount shown below instead.');
      error.noteUnsupported = true;
      throw error;
    }
    raw = await walletReviewRequest(options?.signal, () => provider.sendKaspaWithNote(recipient, amount, note));
    return paymentReceipt(provider, raw, expected);
  }
  if (typeof provider.sendKaspa === 'function') {
    raw = await walletReviewRequest(options?.signal, () => provider.sendKaspa(recipient, amount));
  } else if (typeof provider.sendTransaction === 'function') {
    raw = await walletReviewRequest(options?.signal, () => provider.sendTransaction({ to: recipient, amount }));
  } else if (typeof provider.request === 'function') {
    raw = await walletReviewRequest(options?.signal, () => provider.request({ method: 'sendTransaction', params: { to: recipient, amount } }));
  } else {
    throw new Error('This wallet does not expose a send method.');
  }
  return paymentReceipt(provider, raw, expected);
}
