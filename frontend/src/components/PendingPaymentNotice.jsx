import { useState, useLayoutEffect } from 'react';
import { ExternalLink, AlertTriangle, Clock, X, CheckCircle2 } from '../lib/routeIcons.js';
import { confirmedTierMarker, markerMatchesWallet } from '../lib/pendingTierPayment.js';
import { readSpendJson } from '../lib/spendJson.js';
import { ExplorerLink } from './ExplorerLink.jsx';
import { isRealTxId } from '../lib/walletSendAdapters.js';
import { getCurrentNetwork } from './WalletContext';

// A late poll or a dismissal belongs to exactly one session hint. A second
// payment in the same tab may already have replaced it.
function clearMarker(raw) {
  try {
    if (sessionStorage.getItem('payment_broadcast_tx') !== raw) return false;
    sessionStorage.removeItem('payment_broadcast_tx');
    return true;
  } catch { return false; }
}

const MAX_MARKER_AGE_MS = 15 * 60 * 1000;

/** Read the marker Pricing writes after the user approves an identified transaction. */
function readMarker() {
  try {
    const raw = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('payment_broadcast_tx') : null;
    if (!raw) return null;
    const parsed = readSpendJson(raw);
    if (!parsed || !parsed.txid) { clearMarker(raw); return null; }
    // No timestamp, or an old one: drop it rather than render a stale claim forever.
    const at = Number(parsed.broadcastAt);
    if (!Number.isFinite(at) || Date.now() - at > MAX_MARKER_AGE_MS) { clearMarker(raw); return null; }
    if (typeof parsed.txid !== 'string' || (parsed.tier != null && typeof parsed.tier !== 'string')) return null;
    return {...parsed,raw};
  } catch { return null; }
}

export default function PendingPaymentNotice({
  network,
  connectedAddress,
  connectedProvider,
  // Compatibility with older callers. A paid label can suppress the
  // banner, but cannot resolve an individual payment or erase a marker.
  tierGranted = false,
  // Called with the paid-status payload the moment the payment confirms, so a host
  // that keeps its own tier state can update without waiting for its next poll tick.
  onTierConfirmed,
}) {
  const net = network || getCurrentNetwork();
  const [pending, setPending] = useState(readMarker);
  const [timedOut, setTimedOut] = useState(false);
  const [credited, setCredited] = useState(null);

  const payer = pending?.reviewed?.payer || pending?.address;
  const matches = markerMatchesWallet(pending,connectedAddress,connectedProvider,net);
  const unrelated = Boolean((connectedAddress && payer && connectedAddress !== payer) ||
    (connectedProvider && pending?.provider && connectedProvider !== pending.provider));

  useLayoutEffect(() => {
    if (!pending?.txid) return undefined;
    if (tierGranted) return undefined;
    const storedAddress = pending.address;
    const addresses = [...new Set([storedAddress, connectedAddress].filter(Boolean))];
    if (addresses.length === 0) {
      const t = setTimeout(() => setTimedOut(true), 0);
      return () => clearTimeout(t);
    }
    const controller = new AbortController();
    const {signal} = controller;
    let running = false;
    const read = (url,options) => fetch(url,{...options,signal});
    const poll = async () => {
      if (!matches || running || signal.aborted) return;
      running = true;
      try {
        await Promise.all(addresses.map(async addr=>{
          try {
            const data = await confirmedTierMarker(pending,addr,read);
            if (!data || signal.aborted || !clearMarker(pending.raw)) return;
            controller.abort();
            setCredited({
              tier:data.highest_tier, day:data.expires_at_iso?.slice(0,10) || null,
              address:connectedAddress, provider:connectedProvider, net,
            });
            setPending(null);
            setTimedOut(false);
            if (addr === connectedAddress) onTierConfirmed?.(data);
          } catch { /* Missing evidence leaves the marker available for another read. */ }
        }));
      } finally { running = false; }
    };
    poll();
    const interval = matches ? setInterval(poll, 2000) : null;
    const remaining = Math.max(0, 75000 - (Date.now() - pending.broadcastAt));
    const timeoutId = setTimeout(() => { if (!signal.aborted) setTimedOut(true); }, remaining);
    return () => {
      controller.abort();
      clearInterval(interval);
      clearTimeout(timeoutId);
    };
  }, [pending,matches,net,connectedAddress,connectedProvider,tierGranted,onTierConfirmed]);

  if (credited && credited.address === connectedAddress && credited.provider === connectedProvider && credited.net === net) {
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
              The payment was credited to the selected placement address.
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (!pending || !pending.txid || tierGranted) return null;
  if (unrelated) return (
    <div role="status" className="mb-4 rounded-2xl border border-amber-500/25 bg-amber-500/10 p-4 text-sm">
      This payment used a different wallet. Reconnect the payer address with the original provider to check the receipt.
    </div>
  );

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
        onClick={() => { if (matches || (!pending.provider && !connectedProvider)) clearMarker(pending.raw); setPending(null); setTimedOut(false); }}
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
                ? 'Payment not credited yet?'
                : 'Payment approved'}
            </span>
            <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30 font-bold tracking-wide light:bg-amber-200 light:text-amber-800 light:border-amber-400/60">
              {timedOut ? 'CHECK RECEIPT' : 'WAITING ON KASPA'}
            </span>
          </div>
          <p className="text-xs text-gray-300 mt-1 leading-relaxed light:text-slate-700">
            {timedOut ? (
              <>
                We could not verify this receipt. This page cannot see the chain directly.
                Check it on the explorer and verify the placement address before paying again.
              </>
            ) : (
              <>
                You approved a payment for {pending.tier || 'paid'} placement.
                {matches ? ' We are checking the receipt and placement status.' :
                  ' Reconnect the original wallet to check the receipt.'}
                {' '}Check the transaction before paying again. This notice is informational and no tier is granted client side.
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

          </div>
        </div>
      </div>
    </div>
  );
}
