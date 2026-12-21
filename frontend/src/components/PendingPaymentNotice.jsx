import { useState, useEffect } from 'react';
import { ExternalLink, AlertTriangle, Clock, X, CheckCircle2 } from '../lib/routeIcons.js';
import { apiUrl } from '../lib/apiBase';
import { ExplorerLink } from './ExplorerLink.jsx';
import { isRealTxId } from '../lib/walletSendAdapters.js';
import { getCurrentNetwork } from './WalletContext';

// THE BANNER THAT TELLS A PAYING CUSTOMER THEIR PAYMENT EXISTS.
//
// It used to live inside CovexTerminal, which is mounted in exactly one place: the
// creator-only Terminal tab of a covenant detail page. Meanwhile Pricing.jsx ends a
// successful tier payment with navigate('/premium'), and /premium is a redirect to
// /sandbox?paid=1. So the surface the payer actually landed on rendered no
// acknowledgement of any kind: no tier, no txid, no "awaiting confirmation", and the
// sessionStorage marker sat unread. A customer who had just broadcast a real
// transaction was shown the plain Build page.
//
// Extracting it makes the banner mountable wherever a payer can land, and keeps ONE
// implementation of the honesty rules the original carried:
//
//   1) Poll the STORED payer address, and the connected one when there is one. The user
//      may have swapped wallets between paying and arriving here, so the stored address
//      must keep being asked about; but a banner that only ever asks about a stale stored
//      address can never clear itself, which is exactly what production reported.
//   2) Pass the network explicitly. The paid-status lookup defaults to a testnet
//      server side, against which a mainnet payment never confirms.
//   3) Never outlive its usefulness. The marker expires by age on read, the banner can be
//      dismissed, and a marker with no address at all goes straight to the timed-out copy
//      instead of claiming a chain wait it cannot verify. Every one of those three is a
// separate report of this banner being stuck: for days, across a wallet change, and
//      finally with no wallet connected at all.
//   4) Time out visibly at 75s. A failed broadcast or a wrong-network tx must not
//      leave someone on an eternal spinner; after the timeout the copy switches to
//      "Payment not credited yet" and points at the explorer. The timeout is a LOCAL
// timer, so the copy states only what this page can know: it never claims the
// chain lacks the tx (the 2026-08-17 lesson: it said exactly that to a payer
//      whose tx had been final for over a minute, while the real fault was
//      server-side crediting).
//
// It says BROADCAST, never CONFIRMED. Tier access is decided only by the backend
// once the funding tx is in the DAG; nothing here grants anything.

function clearMarker() {
  try { sessionStorage.removeItem('payment_broadcast_tx'); } catch { /* non-fatal: sessionStorage unavailable (private mode) */ }
}

// A broadcast marker stops being news. After this long the tier status endpoint is the only
// thing worth believing, and a banner still saying "awaiting on-chain confirmation" is just
// wrong: a payment that has not credited in fifteen minutes is not waiting on a chain that
// produces ten blocks a second. Reported from production as a banner that survived days, a
// wallet change, and having no wallet connected at all.
const MAX_MARKER_AGE_MS = 15 * 60 * 1000;

/** Read the marker Pricing.jsx (and the terminal's own payment path) writes. */
function readMarker() {
  try {
    const raw = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('payment_broadcast_tx') : null;
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.txid) { clearMarker(); return null; }
    // No timestamp, or an old one: drop it rather than render a stale claim forever.
    const at = Number(parsed.broadcastAt);
    if (!Number.isFinite(at) || Date.now() - at > MAX_MARKER_AGE_MS) { clearMarker(); return null; }
    return parsed;
  } catch { return null; }
}

export default function PendingPaymentNotice({
  network,
  connectedAddress,
  // True when this surface already knows the payer holds a paid tier, so the
  // pending banner is stale the moment it would render.
  tierGranted = false,
  // Called with the paid-status payload the moment the payment confirms, so a host
  // that keeps its own tier state can update without waiting for its next poll tick.
  onTierConfirmed,
}) {
  const net = network || getCurrentNetwork();
  const [pending, setPending] = useState(readMarker);
  const [timedOut, setTimedOut] = useState(false);
  const [credited, setCredited] = useState(null);

  useEffect(() => {
    // Requires only what the RENDER requires. This used to demand pending.address as well,
    // and the two guards disagreeing is the whole defect: both writers set
    // `address: connectedAddress`, and JSON.stringify DROPS a key whose value is undefined,
    // so paying while no wallet was connected produced a marker with a txid and no address.
    // The effect then returned early (no poll, no timeout) while the render, which only
    // checks txid, kept showing "awaiting on-chain confirmation" indefinitely.
    if (!pending?.txid) return undefined;
    // Drop the banner the moment the host reports a real tier upgrade.
    if (tierGranted) {
      clearMarker();
      // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional state sync/reset inside this effect (external-event handler); React Compiler perf advisory, not a render-loop bug; tests cover the behavior
      setPending(null);
      setTimedOut(false);
      return undefined;
    }
    let cancelled = false;
    const storedAddress = pending.address;
    // ASK ABOUT BOTH ADDRESSES, not just the stored one.
    // Polling only the stored payer was right about one thing and wrong about another. Right:
    // a payer who swaps wallets still wants to know their payment landed, so the stored
    // address must keep being asked about. Wrong: if that stored address is stale or was
    // never the one that paid, NOTHING could ever clear this banner, and there was no way to
    // dismiss it either. Reported from production as "I changed a wallet and it has the same
    // thing there", on an account whose tier was in fact already active.
    //
    // A banner that tells a paid customer their payment is pending is simply false to the
    // person reading it, whichever address did the paying. So the connected wallet is asked
    // too, and either answer clears it.
    const addresses = [...new Set([storedAddress, connectedAddress].filter(Boolean))];
    // Nothing to ask about: no address was recorded and no wallet is connected. The banner
    // must not sit on "awaiting on-chain confirmation" when it cannot check anything, so it
    // goes straight to the copy that says it has not been credited and points at the explorer.
    if (addresses.length === 0) {
      const t = setTimeout(() => setTimedOut(true), 0);
      return () => clearTimeout(t);
    }
    const poll = () => {
      addresses.forEach((addr) => {
        fetch(apiUrl(`/paid-status?address=${encodeURIComponent(addr)}&network=${net}`))
          .then(r => (r.ok ? r.json() : null))
          .then(data => {
            if (cancelled || !data) return;
            if (data.highest_tier && data.highest_tier !== 'FREE') {
              // Only hand the payload up when this answer is about the CONNECTED wallet: a
              // host that adopted a stranger's tier status would show the wrong entitlement.
              if (onTierConfirmed && connectedAddress && addr === connectedAddress) onTierConfirmed(data);
              const iso = typeof data.expires_at_iso === 'string' ? data.expires_at_iso : '';
              setCredited({
                tier: data.highest_tier,
                day: iso.slice(0, 10) || null,
              });
              clearMarker();
              setPending(null);
              setTimedOut(false);
            }
          })
          .catch(() => {});
      });
    };
    poll();
    // Two seconds, not five. The backend sweep is the long pole and it is now four
    // seconds, so polling at five could add most of another sweep to the wait for no
    // reason. This is one small GET against our own API while a payment is pending, and it
    // stops the moment the tier lands.
    const interval = setInterval(poll, 2000);
    const broadcastAt = Number(pending.broadcastAt) || Date.now();
    const remaining = Math.max(0, 75000 - (Date.now() - broadcastAt));
    const timeoutId = setTimeout(() => { if (!cancelled) setTimedOut(true); }, remaining);
    return () => {
      cancelled = true;
      clearInterval(interval);
      clearTimeout(timeoutId);
    };
  }, [pending, net, connectedAddress, tierGranted, onTierConfirmed]);

  if (credited) {
    return (
      <div
        data-payment-approved="credited"
        className="relative mb-4 rounded-2xl border border-[#49eacb]/35 bg-[#49eacb]/10 p-5 shadow-ambient"
      >
        <button
          type="button"
          onClick={() => setCredited(null)}
          aria-label="Dismiss this payment notice"
          className="absolute right-3 top-3 flex h-9 w-9 items-center justify-center rounded-xl text-[#49eacb] hover:bg-[#49eacb]/15"
        >
          <X size={16} />
        </button>
        <div className="flex items-start gap-3.5">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#49eacb]/40 bg-[#49eacb]/15">
            <CheckCircle2 size={22} className="text-[#49eacb]" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-base font-bold text-white light:text-slate-900">Payment approved</p>
            <p className="mt-1 text-sm font-semibold text-[#49eacb]">
              {credited.tier} is active{credited.day ? ` until ${credited.day}` : ''}
            </p>
            <p className="mt-1 text-xs leading-relaxed text-[#f7f8fa]/80 light:text-slate-700">
              Kaspa included the payment. Placement for this address now follows that tier.
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (!pending || !pending.txid || tierGranted) return null;

  return (
    <div
      data-payment-approved="broadcast"
      className="relative mb-4 p-5 rounded-2xl bg-gradient-to-br from-amber-500/[0.10] to-amber-400/[0.04] border border-amber-500/30 shadow-ambient animate-[slide-up_0.4s_cubic-bezier(0.16,1,0.3,1)_both] light:from-amber-100 light:to-amber-50 light:border-amber-300/60"
    >
      {/* DISMISSABLE, because a marker that nothing can clear is a banner for life. The
          poll below clears this by itself the moment either address holds a tier; this is
          the escape hatch for the case where neither ever will, such as a broadcast that
          never made it to the DAG. It removes the marker, so it does not come back on the
          next render. */}
      <button
        type="button"
        onClick={() => { clearMarker(); setPending(null); setTimedOut(false); }}
        aria-label="Dismiss this payment notice"
        className="absolute top-3 right-3 flex items-center justify-center h-9 w-9 rounded-xl text-amber-300/80 light:text-amber-800 hover:text-white light:hover:text-amber-900 hover:bg-amber-500/15 transition-colors"
      >
        <X size={16} />
      </button>
      <div className="flex items-start gap-3.5">
        <div className="h-11 w-11 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center shrink-0 light:bg-amber-200/60 light:border-amber-400/60">
          {timedOut ? (
            <AlertTriangle size={22} className="text-amber-400 light:text-amber-700" />
          ) : (
            <Clock size={22} className="text-amber-400 light:text-amber-700" />
          )}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-base font-bold text-white light:text-slate-900">
              {timedOut
                ? 'Payment not credited yet'
                : 'Payment approved'}
            </span>
            <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30 font-bold tracking-wide light:bg-amber-200 light:text-amber-800 light:border-amber-400/60">
              {timedOut ? 'NOT CREDITED' : 'WAITING ON KASPA'}
            </span>
          </div>
          <p className="text-xs text-gray-300 mt-1 leading-relaxed light:text-slate-700">
            {timedOut ? (
              <>
                {/* HONESTY: this timeout is a local 75s timer, NOT a chain observation, so
                    this branch must never claim the tx is missing from the chain (see the
                    header comment). Only what is known here: broadcast happened, the credit
                    has not arrived, and the explorer is where the chain can be checked. */}
                75 seconds after broadcast, this payment has not been credited to the payer
                address. This page cannot see the chain from here: the transaction may already
                be confirmed, or the broadcast may have failed. Check it on the explorer; once
                it is on chain, the tier and priority placement activate for the payer address
                automatically, normally within a minute. If the explorer shows the transaction
                confirmed and this notice persists, the fault is on our side - contact{' '}
                <a href="mailto:covexstudio@gmail.com" className="underline underline-offset-2">covexstudio@gmail.com</a>
                {' '}with the txid, or{' '}
                <a href="https://github.com/CovexStudio/Covex/issues/new" target="_blank" rel="noreferrer" className="underline underline-offset-2">open an issue on GitHub</a>
                {' '}and include the txid.
              </>
            ) : (
              <>
                You approved this payment in Covex Wallet. Kaspa still has to include the
                transaction. {pending.tier || 'The paid'} placement for the payer address
                activates automatically once it is in the DAG. Every build feature is already
                free; no tier is granted client side.
              </>
            )}
          </p>
          <div className="flex flex-wrap items-center gap-2 mt-2.5">
            {/* Link only a REAL transaction id, never the synthetic local marker used
                to correlate a broadcast that reported no id. */}
            {isRealTxId(pending.txid) && (
              <ExplorerLink kind="txid" value={pending.txid} network={pending.network}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-amber-500/10 border border-amber-500/25 text-[11px] font-mono text-amber-300 hover:text-amber-200 hover:border-amber-500/50 transition-colors light:bg-amber-100 light:text-amber-800 light:border-amber-400/60 light:hover:text-amber-900">
                <ExternalLink size={12} /> {timedOut ? 'Check explorer' : 'View transaction'}: {String(pending.txid).slice(0, 12)} <span>{String(pending.txid).slice(-8)}</span>
              </ExplorerLink>
            )}
            {connectedAddress && pending.address && connectedAddress !== pending.address && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-white/[0.04] border border-white/10 text-[11px] text-gray-300 light:bg-slate-100 light:border-slate-200 light:text-slate-700">
                Paid from a different wallet than the one currently connected. The tier unlocks for the payer address.
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
