import { siteNeedsReload, updateReason } from './siteUpdate.js';
import { lockedSompiFromKas, legacyKasDecimal } from './deployQuote.js';
// Pay a tier or a placement from a browser wallet extension.
//
// Payments only. A covenant is never signed here: covenant steps stay on Covex Wallet
// (WalletContext COVENANT_WALLET_IDS). This module sends one plain transfer of an exact amount
// to an exact address and hands back the transaction id, nothing else.
//
// Each wallet's calls, read from its own documentation:
// KasWare docs.kasware.xyz: window.kasware; requestAccounts() -> string[]; getNetwork() ->
// 'kaspa_mainnet'; getBalance() -> { total } in sompi strings; sendKaspa(to, sompi:number)
//            -> serialized transaction JSON whose `id` is the txid.
// Kastle docs.kastle.cc: window.kastle; connect() -> boolean; getAccount() -> { address };
//            getNetwork() -> 'mainnet'; getBalance() -> { balance } sompi string;
// sendKaspa(to, sompi:number) -> txid string; minimum 0.2 KAS.
//   OKX      window.okxwallet.kaspa. OKX publishes no Kaspa dApp reference; the provider follows
//            the KasWare shape, so it is called the same way and its result is read defensively.
import { extractTxId, prepareSendAmount } from './walletSendAdapters.js';

export const EXT_WALLETS = Object.freeze([
  { id: 'KasWare', name: 'KasWare', icon: '/wallets/kasware.png', find: (w) => w?.kasware, mainnet: ['kaspa_mainnet', 'mainnet'], docs: 'docs.kasware.xyz' },
  { id: 'Kastle', name: 'Kastle', icon: '/wallets/kastle.svg', find: (w) => w?.kastle, mainnet: ['mainnet', 'kaspa_mainnet'], docs: 'docs.kastle.cc' },
  { id: 'OKX', name: 'OKX Wallet', icon: '/wallets/okx.png', find: (w) => w?.okxwallet?.kaspa, mainnet: ['kaspa_mainnet', 'mainnet', 'livenet'], docs: 'none published' },
]);

/** Only the wallets this browser actually has. */
export function installedExtWallets(win = typeof window !== 'undefined' ? window : undefined) {
  return EXT_WALLETS.filter((w) => {
    const p = w.find(win);
    return !!p && typeof p.sendKaspa === 'function';
  });
}

/** Exact KAS decimal string to sompi, refusing anything that is not a plain amount. */
export function kasToSompiExact(kas) {
  const n = lockedSompiFromKas(typeof kas === 'number' ? legacyKasDecimal(kas) : kas);
  if (n === null) throw new Error('The amount to send is not a valid KAS amount.');
  return n;
}

function errorWords(e, name) {
  const raw = String(e?.message || e || '').trim();
  const code = e?.code;
  if (code === 4001 || /reject|denied|cancel|declin|user closed|closed by user/i.test(raw)) return { cancelled: true, error: 'Payment cancelled.' };
  if (/insufficient|not enough|balance/i.test(raw)) return { error: `${name} does not have enough KAS for this payment and its fee.` };
  if (/network/i.test(raw)) return { error: `${name} is on another network. Switch it to Kaspa mainnet and try again.` };
  return { error: raw ? `${name} could not send it: ${raw}` : `${name} could not send it.` };
}

async function addressOf(wallet, p) {
  if (wallet.id === 'Kastle') {
    const ok = await p.connect();
    if (ok === false) throw Object.assign(new Error('rejected'), { code: 4001 });
    const acc = await p.getAccount();
    return typeof acc === 'string' ? acc : acc?.address || '';
  }
  const list = await p.requestAccounts();
  return Array.isArray(list) ? list[0] || '' : '';
}

async function networkOf(p) {
  if (typeof p.getNetwork !== 'function') return null;
  const n = await p.getNetwork();
  return typeof n === 'string' ? n : n?.network || n?.networkId || null;
}

async function balanceOf(wallet, p) {
  if (typeof p.getBalance !== 'function') return null;
  try {
    const b = await p.getBalance();
    const v = wallet.id === 'Kastle' ? b?.balance : (b?.total ?? b?.confirmed);
    return v == null || v === '' ? null : BigInt(String(v).split('.')[0]);
  } catch { return null; }
}

// A generous fee allowance for a one-output transfer, so a short wallet is told before its popup.
const FEE_ROOM_SOMPI = 100000n;

/**
 * Send exactly `amountKas` to `to` from the named extension.
 * @returns {Promise<{txid?:string|null, sent?:boolean, from?:string, error?:string, cancelled?:boolean, stage:string}>}
 */
export async function payFromExtension({ walletId, to, amountKas, canApprove, win = typeof window !== 'undefined' ? window : undefined }) {
  const wallet = EXT_WALLETS.find((w) => w.id === walletId);
  const p = wallet?.find(win);
  if (!wallet || !p) return { error: `${wallet?.name || walletId} is not installed in this browser.`, stage: 'detect' };
  let sompi;
  try { sompi = kasToSompiExact(amountKas); } catch (e) { return { error: e.message, stage: 'amount' }; }
  let amount;
  try { amount = prepareSendAmount(wallet.id === 'OKX' ? 'OKX' : wallet.id, sompi); } catch (e) { return { error: e.message, stage: 'amount' }; }
  if (!/^kaspa:[a-z0-9]{40,}$/.test(String(to || ''))) return { error: 'The payment address is not a Kaspa mainnet address.', stage: 'address' };
  let from;
  try { from = await addressOf(wallet, p); } catch (e) { return { ...errorWords(e, wallet.name), stage: 'connect' }; }
  if (!from) return { error: `${wallet.name} did not share an address.`, stage: 'connect' };
  if (!String(from).startsWith('kaspa:')) return { error: `${wallet.name} is on another network. Switch it to Kaspa mainnet and try again.`, stage: 'network' };
  try {
    const net = await networkOf(p);
    if (net && !wallet.mainnet.includes(String(net))) return { error: `${wallet.name} is on ${net}. Switch it to Kaspa mainnet and try again.`, stage: 'network' };
  } catch { /* a wallet that cannot say its network is judged by its address prefix above */ }
  const bal = await balanceOf(wallet, p);
  if (bal != null && bal < sompi + FEE_ROOM_SOMPI) return { error: `${wallet.name} has too little KAS for this payment and its fee.`, stage: 'balance' };
  if (siteNeedsReload()) return { error:updateReason, stage:'review' };
  if (canApprove && !canApprove()) {
    return { error: 'The payment review changed. Check its status before continuing.', stage: 'review' };
  }
  let raw;
  try { raw = await p.sendKaspa(to, amount); } catch (e) { return { ...errorWords(e, wallet.name), stage: 'send' }; }
  return { sent: true, txid: extractTxId(raw), from, stage: 'sent' };
}

/** Ask the extension for its address (its own connect popup). */
export async function extensionAddress(walletId, win = typeof window !== 'undefined' ? window : undefined) {
  const wallet = EXT_WALLETS.find((w) => w.id === walletId);
  const p = wallet?.find(win);
  if (!p) return { error: `${wallet?.name || walletId} is not installed in this browser.` };
  try {
    const a = await addressOf(wallet, p);
    return a ? { address: a } : { error: `${wallet.name} did not share an address.` };
  } catch (e) { return errorWords(e, wallet.name); }
}
