import { useEffect, useState } from 'react';
import { useWallet } from './WalletContext';
import { apiUrl } from '../lib/apiBase';
import { headerTierMark, formatRemainingSpan } from '../lib/paidStatus';
import { TIER_PALETTE, TIER_CHIP, tierMarkFor } from '../lib/tierPalette.js';

// The connected wallet's paid tier. Words come from /api/paid-status for the
// address live in this tab. Disconnect drops the address, and this mark goes
// with it. Nothing here is stored. The header never owns this mark: it lives
// on the connected wallet pill (glance) and inside the account popover
// (Membership, next to Balance).
export default function HeaderTierMark({ variant = 'chip', className = '' }) {
  const { address, appNetwork } = useWallet();
  const [mark, setMark] = useState(null);
  const [remaining, setRemaining] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    setMark(null);
    setRemaining(null);
    if (!address) return () => controller.abort();
    const net = appNetwork || 'mainnet';
    fetch(apiUrl(`/paid-status?address=${encodeURIComponent(address)}&network=${encodeURIComponent(net)}`), {
      signal: controller.signal,
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((body) => {
        if (controller.signal.aborted) return;
        setMark(headerTierMark(body));
        setRemaining(formatRemainingSpan(body?.expires_in_secs));
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setMark(null);
          setRemaining(null);
        }
      });
    return () => controller.abort();
  }, [address, appNetwork]);

  if (!mark) return null;

  const Icon = TIER_PALETTE[mark.tier]?.icon;
  const chip = TIER_CHIP[mark.tier] || TIER_CHIP.MAX;
  const until = remaining ? `Until ${mark.day}, ${remaining}` : `Until ${mark.day}`;

  if (variant === 'panel') {
    return (
      <div
        data-header-tier={mark.token}
        className={`px-4 py-3 border-b border-white/[0.06] light:border-slate-100 ${className}`}
      >
        <p className="kicker mb-1.5">Membership</p>
        <div className="flex items-center gap-3">
          <div
            className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${chip}`}
            aria-hidden="true"
          >
            {Icon ? <Icon size={16} /> : null}
          </div>
          <div className="min-w-0">
            <p className={`text-sm font-black tracking-tight ${tierMarkFor(mark.tier)}`}>{mark.tier}</p>
            <p className="mt-0.5 text-[12px] leading-relaxed text-[#f7f8fa]/80 light:text-slate-600">
              {until}
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <span
      data-header-tier={mark.token}
      title={mark.label}
      aria-label={mark.label}
      className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-bold tracking-wide ${chip} ${className}`}
    >
      {Icon ? <Icon size={10} aria-hidden="true" /> : null}
      {mark.tier}
    </span>
  );
}
