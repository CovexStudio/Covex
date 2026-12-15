import { useState, useEffect, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { explorerTxUrl, explorerAddressUrl } from '@/lib/explorer';
import { apiUrl } from '../lib/apiBase';
import { isNodeBusy, NODE_CATCHING_UP, pacedFetch } from '../lib/edgeReadPace.js';
import { MAINNET_TREASURY_ADDRESS, MAINNET_TREASURY_P2PK_ADDRESS } from '../config/treasury.js';
import { tierKeyFor } from '../lib/tierPalette.js';
import { toast } from '../components/ToastContext';
import { ChainId } from '../components/ChainId.jsx';

const TREASURIES = {
  mainnet: MAINNET_TREASURY_ADDRESS,
};

const SECTIONS = [
  { id: 'address', n: 'Address' },
  { id: 'balance', n: 'Balance' },
  { id: 'ranking', n: 'Ranking' },
  { id: 'payments', n: 'Payments' },
];

function H2({ children }) {
  return (
    <h2 className="scroll-mt-28 h-page text-white">
      {children}
    </h2>
  );
}

function CopyAddress({ text }) {
  const [done, setDone] = useState(false);
  async function onCopy() {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable in this context.');
      await navigator.clipboard.writeText(text);
      setDone(true);
      setTimeout(() => setDone(false), 1200);
    } catch {
      toast.error('Could not copy. Select the text and copy it manually.', { title: 'Copy failed' });
    }
  }
  return (
    <button
      type="button"
      onClick={onCopy}
      className="inline-flex min-h-11 min-w-11 items-center text-[13px] font-semibold text-[#49eacb] hover:underline"
      aria-label="Copy treasury address"
    >
      {done ? 'Copied' : 'Copy'}
    </button>
  );
}

function VolumeSparkline({ upgrades }) {
  const BUCKETS = 24;
  const points = useMemo(() => {
    if (!upgrades || upgrades.length === 0) return null;
    const ts = upgrades.map((u) => u.timestamp).filter((t) => Number.isFinite(t));
    if (ts.length === 0) return null;
    const min = Math.min(...ts);
    const max = Math.max(...ts);
    const span = Math.max(1, max - min);
    const bins = new Array(BUCKETS).fill(0);
    for (const u of upgrades) {
      const t = u.timestamp;
      if (!Number.isFinite(t)) continue;
      const idx = Math.min(BUCKETS - 1, Math.floor(((t - min) / span) * BUCKETS));
      bins[idx] += Number(u.amount_kaspa) || 0;
    }
    const peak = Math.max(...bins, 0);
    return { bins, peak };
  }, [upgrades]);

  if (!points) return null;
  const { bins, peak } = points;
  const W = 320;
  const H = 40;
  const stepX = W / Math.max(1, bins.length - 1);
  const path = bins
    .map((v, i) => {
      const x = i * stepX;
      const y = peak === 0 ? H - 1 : H - 1 - (v / peak) * (H - 2);
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  const areaPath = `${path} L${W},${H} L0,${H} Z`;
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      className="mt-6 h-10 w-full text-[#49eacb]"
      aria-label="Payment volume over the events window"
      role="img"
    >
      <defs>
        <linearGradient id="cvx-spark-fill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="currentColor" stopOpacity="0.35" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={areaPath} fill="url(#cvx-spark-fill)" />
      <path d={path} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

export default function Treasury() {
  const network = localStorage.getItem('kaspaNetwork') || 'mainnet';
  const treasury = TREASURIES[network] || TREASURIES.mainnet;
  const [balance, setBalance] = useState(null);
  const [balanceErr, setBalanceErr] = useState(false);
  const [inflow, setInflow] = useState(undefined);
  const [upgrades, setUpgrades] = useState([]);

  useEffect(() => {
    pacedFetch(apiUrl(`/balance/${encodeURIComponent(treasury)}?network=${network}`), {}, { timeoutMs: 12000 })
      .then(async (r) => {
        const d = await r.json().catch(() => null);
        if (r.ok && typeof d?.balance === 'number') {
          setBalance(d.balance / 1e8);
          setBalanceErr(false);
        } else {
          setBalanceErr(isNodeBusy(r.status) ? 'catching' : true);
        }
      })
      .catch(() => setBalanceErr('catching'));
    pacedFetch(apiUrl('/stats'), {}, { timeoutMs: 12000 })
      .then((r) => r.json())
      .then((d) => {
        const n = d?.summary?.treasury_inflow_kas;
        setInflow(typeof n === 'number' && Number.isFinite(n) ? n : null);
      })
      .catch(() => setInflow(null));
    fetch(apiUrl(`/events?network=${network}&limit=100`))
      .then((r) => r.json())
      .then((d) => setUpgrades((d.events || []).filter((e) => e.event_type === 'tier_upgraded')))
      .catch(() => {});
  }, [treasury, network]);

  const explorerUrl = explorerAddressUrl(treasury, network);

  return (
    <div className="relative pb-24">
      <div className="mx-auto w-full max-w-5xl px-5 sm:px-8">
        <header className="max-w-3xl pt-10 sm:pt-14">
          <p className="mb-4 text-[11px] font-bold uppercase tracking-[0.22em] text-kaspa-green light:text-teal-700">Placement payments</p>
          <h1 className="h-display text-white light:text-slate-900">
            Where tier <span className="text-kaspa-green light:text-teal-700">payments</span> go.
          </h1>
          <p className="lede mt-5 max-w-2xl">
            A tier payment is a Kaspa transaction to this address. Explorer placement runs for the validity period on Pricing, then lapses.
          </p>
        </header>

        <div className="mt-10">


          <div className="cx-treasury mt-8 max-w-[44rem] lg:mt-0">
            <section id="address" className="scroll-mt-28">
              <H2 kicker="1.">Address</H2>
              <div className="cx-addr-well mt-5">
                <span className="cx-addr-well-tag">Tier payments</span>
                <p className="font-mono text-[15px] leading-relaxed text-[#f7f8fa] light:text-slate-800"><ChainId value={treasury} kind="address" copy={false} /></p>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1">
                <CopyAddress text={treasury} />
                <a
                  href={explorerUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-11 items-center text-[13px] font-semibold text-[#49eacb] hover:underline"
                >
                  Open in explorer
                </a>
              </div>
              <p className="mt-4 text-[15px] leading-relaxed text-[#c5cad3] light:text-slate-700">
                KIP-22 hidden-key receive. The public key stays behind this script hash until you spend. Spending still reveals it. Use a fresh address after a spend.
              </p>
              <p className="mt-6 text-[13px] text-[#8b919a] light:text-slate-500">P2PK address</p>
              <p className="mt-2 font-mono text-[13px] leading-relaxed text-[#c5cad3] light:text-slate-700"><ChainId value={MAINNET_TREASURY_P2PK_ADDRESS} kind="address" copy={false} /></p>
              <p className="mt-2 text-[15px] leading-relaxed text-[#c5cad3] light:text-slate-700">Covenant fees still pay this key. Tier payments use the address above.</p>
            </section>

            <section id="balance" className="mt-12 scroll-mt-28">
              <H2 kicker="2.">Balance</H2>
              <div className="cx-stat-grid mt-6">
                <div className="cx-stat">
                  <p className="text-[13px] text-[#8b919a] light:text-slate-500">Treasury balance</p>
                  {balanceErr
                    ? <p className="mt-2 text-[15px] text-[#8b919a]">{balanceErr === 'catching' ? NODE_CATCHING_UP : 'Unavailable'}</p>
                    : balance === null
                      ? <div className="skeleton mt-3 h-8 w-40" />
                      : <p className="mt-2 font-mono text-[1.65rem] font-semibold tabular-nums text-white light:text-slate-900">{`${balance.toLocaleString()} KAS`}</p>}
                </div>
                <div className="cx-stat">
                  <p className="text-[13px] text-[#8b919a] light:text-slate-500">Confirmed tier payments</p>
                  {typeof inflow === 'number'
                    ? <p className="mt-2 font-mono text-[1.65rem] font-semibold tabular-nums text-white light:text-slate-900">{`${inflow.toLocaleString()} KAS`}</p>
                    : inflow === null
                      ? <p className="mt-2 text-[15px] text-[#8b919a]">Unavailable</p>
                      : <div className="skeleton mt-3 h-8 w-40" />}
                </div>
              </div>
            </section>

            <section id="ranking" className="mt-12 scroll-mt-28">
              <H2 kicker="3.">Explore ranking</H2>
              <p className="mt-5 text-[15px] leading-relaxed text-[#c5cad3] light:text-slate-700">
                Explorer order is public. While a paid window is open, MAX stays above PRO, PRO stays above BUILDER, and BUILDER stays above everyone else. A higher amount locked never lifts a lower tier.
              </p>
              <ol className="cx-ladder mt-5" aria-label="Explorer order">
                <li data-rank="max"><b>MAX</b><span>Paid window open. More KAS locked now ranks first, then newest.</span></li>
                <li data-rank="pro"><b>PRO</b><span>Paid window open. More KAS locked now ranks first, then newest.</span></li>
                <li data-rank="builder"><b>BUILDER</b><span>Paid window open. More KAS locked now ranks first, then newest.</span></li>
                <li data-rank="rest"><b>Everyone else</b><span>No paid window. Ordered by KAS locked now, then newest.</span></li>
              </ol>
              <p className="mt-4 text-[15px] leading-relaxed text-[#c5cad3] light:text-slate-700">
                VERIFIED means a tier payment reached this address with 6 DAA confirmations.
              </p>
            </section>

            <section id="payments" className="mt-12 scroll-mt-28">
              <H2 kicker="4.">Recent tier payments</H2>
              <VolumeSparkline upgrades={upgrades} />
              {upgrades.length === 0 ? (
                <div className="cx-empty mt-5">
                  <p className="text-[15px] text-[#c5cad3] light:text-slate-600">No recent tier payments.</p>
                  <Link to="/pricing" className="cx-btn cx-btn-ghost mt-1 self-start">See the tiers</Link>
                </div>
              ) : (
                <ul className="mt-4 border-t border-white/10 light:border-slate-200">
                  {upgrades.slice(0, 20).map((u) => {
                    const txUrl = explorerTxUrl(u.covenant_id, u.network || network);
                    return (
                      <li key={u.id} className="border-b border-white/10 light:border-slate-200">
                        <a
                          href={txUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          title="View payment in explorer"
                          className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 py-2 text-[13px] hover:text-white"
                        >
                          <span className={`shrink-0 font-semibold tier-text-${tierKeyFor(u.detail)}`}>{u.detail}</span>
                          <span className="min-w-0 flex-1 truncate font-mono text-[#8b919a]">{u.covenant_id.slice(0, 24)}...</span>
                          <span className="shrink-0 font-mono tabular-nums text-white light:text-slate-900">{u.amount_kaspa} KAS</span>
                          <span className="w-full shrink-0 tabular-nums text-[#8b919a] sm:w-auto sm:text-right">{Number.isFinite(Number(u.timestamp)) && Number(u.timestamp) > 0 ? `${new Date(Number(u.timestamp) * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC` : ''}</span>
                        </a>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <p className="mt-10">
              <Link to="/pricing" className="inline-flex min-h-11 items-center gap-1.5 text-[13px] font-semibold text-[#49eacb] hover:underline">
                View tiers and pricing
              </Link>
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
