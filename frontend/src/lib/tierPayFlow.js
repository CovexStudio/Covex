// One tap Covex Wallet payment from the pay sheet.
//
// The main button on the first screen pays the plain tier price with Covex Wallet, which writes
// the payment note naming the Placement for address (tier_intent.rs parse_tier_note). There is no
// intermediate step:
//   connected      the wallet window is raised inside the click, the permanent intent for the
//                  address is fetched, and the send request with the note goes to the wallet,
//                  which shows its approval at once.
//   not connected  the click starts the Covex Wallet connect (the window opens inside the click),
//                  and once it is connected the same send follows with no further click.
// An empty Placement for field means the connected wallet's own address. A typed address always
// wins, so paying for someone else is the same one tap.
//
// Pure apart from the callbacks it is given, so the order of every step is pinned by unit tests
// (the repository has no jsdom).
import { checkPlacementAddress, tierPaymentNote, validTierAmounts } from './tierIntent.js';

export const WINDOW_BLOCKED =
  'Your browser blocked the Covex Wallet window. Allow pop-ups for covex.studio and press the button again, or pay from another wallet below.';

/** The main button's words. */
export function covexPayLabel({ covexConnected, priceKas }) {
  if (!covexConnected) return 'Connect Covex Wallet to pay';
  return priceKas ? `Pay ${priceKas} KAS with Covex Wallet` : 'Pay with Covex Wallet';
}

/** The address a payment would be for, or null with the reason. */
export function payBeneficiary(typed, walletAddress) {
  const raw = String(typed ?? '').trim();
  if (raw) {
    const c = checkPlacementAddress(raw);
    return c.ok ? { ok: true, value: c.value } : { ok: false, error: c.error };
  }
  if (walletAddress) {
    const c = checkPlacementAddress(walletAddress);
    if (c.ok) return { ok: true, value: c.value };
  }
  return { ok: false, error: 'Type the Kaspa address the placement is for.' };
}

/**
 * @param {object} a
 * @param {string} a.typed            what the Placement for field holds (may be empty)
 * @param {string|null} a.covexAddress the connected Covex Wallet address, or null
 * @param {() => Promise<{success:boolean,address?:string,error?:string}>} a.connect
 * @param {() => (boolean|{ok:boolean,error?:string})} [a.prepareWindow] raises the hosted wallet window
 * @param {(beneficiary:string) => Promise<object>} a.ensureIntent the permanent intent for it
 * @param {(p:{priceKas:string,note:string,intent:object},payer:string) => Promise<{txid?:string,error?:string}>} a.send
 * @param {(stage:string) => void} [a.onStage] 'connecting' | 'preparing' | 'approving'
 */
export async function payWithCovexWallet({ typed, covexAddress, connect, prepareWindow, ensureIntent, send, onStage }) {
  const stage = (s) => { if (typeof onStage === 'function') onStage(s); };
  // A typed address that is not valid stops here, before any window opens.
  const typedRaw = String(typed ?? '').trim();
  if (typedRaw) {
    const c = checkPlacementAddress(typedRaw);
    if (!c.ok) return { error: c.error, stage: 'address' };
  }
  // EVERYTHING UP TO THE FIRST AWAIT RUNS INSIDE THE CLICK: a browser lets a page open or raise
  // the wallet window only while the click is live.
  let joining = null;
  if (covexAddress) {
    if (typeof prepareWindow === 'function') {
      // Takes a boolean or Pricing's paymentWindowGate shape { ok, error }.
      const gate = prepareWindow();
      const ok = gate && typeof gate === 'object' ? gate.ok === true : gate !== false;
      if (!ok) return { error: (gate && typeof gate === 'object' && gate.error) || WINDOW_BLOCKED, stage: 'window' };
    }
  } else {
    if (typeof connect !== 'function') return { error: 'Covex Wallet is not available here. Pay from another wallet below.', stage: 'connect' };
    stage('connecting');
    try {
      joining = connect();
    } catch (e) {
      return { error: e?.message || 'Covex Wallet did not connect.', stage: 'connect' };
    }
  }
  let payer = covexAddress;
  if (joining) {
    let joined;
    try { joined = await joining; } catch (e) { joined = { success: false, error: e?.message }; }
    if (!joined?.success || !joined.address) {
      return { error: joined?.error || 'Covex Wallet did not connect. Try again, or pay from another wallet below.', stage: 'connect' };
    }
    payer = joined.address;
  }
  const who = payBeneficiary(typedRaw, payer);
  if (!who.ok) return { error: who.error, stage: 'address', connectedAs: payer };
  stage('preparing');
  let intent;
  try {
    intent = await ensureIntent(who.value);
  } catch (e) {
    return { error: e?.message || 'Could not start the payment right now. Try again in a minute.', stage: 'intent', connectedAs: payer };
  }
  const note = tierPaymentNote(intent?.tier, intent?.beneficiary);
  if (!note || intent?.beneficiary !== who.value || !validTierAmounts(intent)) return { error: 'Start the payment again.', stage: 'intent', intent, connectedAs: payer };
  stage('approving');
  let r;
  try {
    r = await send({ priceKas: intent.price_kas, note, intent }, payer);
  } catch (e) {
    r = { error: e?.message || 'The wallet did not send the payment.' };
  }
  return { ...(r || {}), stage: r?.txid ? 'sent' : (r?.error ? 'send' : 'sent'), intent, connectedAs: payer };
}
