import DetailsSheet from '../components/details/DetailsSheet.jsx';
import { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useParams, useSearchParams } from 'react-router-dom';
import { ShieldCheck, ExternalLink, Cpu, Lock, Radio, FileText, ArrowUpRight } from '../lib/routeIcons.js';
import { formatKas } from '../lib/format.js';
import { hopAwareFunding, displayBalanceKas, deployTimeKas, FUNDED, EMPTY, UNVERIFIED } from '../lib/covenantFunding.js';
import { apiUrl } from '../lib/apiBase';
import { covenantDisplayName, creatorConfig, withStudioPageConfig } from '../lib/covenantName.js';
import { pageKitLockedKas, pageLockAddress } from '../lib/covenantReuse.js';
import { fetchAddressBalanceSompi, hasPublicApi, sompiToKas } from '../lib/kaspaPublicApi.js';

// Embeddable covenant widget. Designed to be dropped into ANY external website via an
// <iframe src="https://covex.studio/embed/covenant/:id">. It is deliberately READ-ONLY:
// it shows the live, on-chain covenant and a single call-to-action that opens the full
// covenant page ON COVEX in a new tab, where the visitor's own wallet signs. No wallet
// connection or signing ever happens inside the frame, so a hostile embedder cannot
// clickjack a transaction. The usage flows through Covex; the widget is just the doorway.

const REALITY = {
  'on-chain': { label: 'On-chain enforced', icon: Lock, dot: '#34d399', text: 'text-emerald-300', bg: 'rgba(52,211,153,0.12)', border: 'rgba(52,211,153,0.35)' },
  hybrid: { label: 'Hybrid proof', icon: Cpu, dot: '#60a5fa', text: 'text-blue-300', bg: 'rgba(96,165,250,0.12)', border: 'rgba(96,165,250,0.35)' },
  'oracle-attested': { label: 'Resolver-attested', icon: Radio, dot: '#fbbf24', text: 'text-amber-300', bg: 'rgba(251,191,36,0.12)', border: 'rgba(251,191,36,0.35)' },
  decorative: { label: 'Metadata', icon: FileText, dot: '#9ca3af', text: 'text-gray-300', bg: 'rgba(156,163,175,0.12)', border: 'rgba(156,163,175,0.30)' },
};
const realityOf = (r) => Object.hasOwn(REALITY,r) ? REALITY[r] : { ...REALITY.decorative, label:'Enforcement unverified' };

// VALUE LOCKED + count + short-hash formatting come from the shared lib/format.js
// so the embed reads the same real on-chain figure, the same compact K/M, and the
// same canonical ellipsis as the Explorer and the wallet pill.

export default function CovenantEmbed() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const theme = params.get('theme') === 'light' ? 'light' : 'dark';
  const network = params.get('network') || 'mainnet';
  const [cov, setCov] = useState(null);
  const [state, setState] = useState('loading'); // loading | ok | error
  const [lockLive, setLockLive] = useState(null);
  const [kitKas, setKitKas] = useState(null);

  useEffect(() => {
    let alive = true;
    const configId = String(id || '').split(':')[0];
    (async () => {
      try {
        const r = await fetch(apiUrl(`/covenants/${encodeURIComponent(id)}?network=${encodeURIComponent(network)}`));
        if (r.status === 404) {
          if (alive) setState('missing');
          return;
        }
        if (!r.ok) throw new Error('Lookup failed');
        const j = await r.json();
        const c = j.covenant || j;
        if (!c || !(c.tx_id || c.name)) throw new Error('not found');
        let next = c;
        try {
          const t = await fetch(apiUrl(`/terminal-config/${encodeURIComponent(configId)}`));
          if (t.ok) {
            const td = await t.json();
            const saved = td && td.config && typeof td.config === 'object' ? td.config : td;
            if (saved && typeof saved === 'object') next = withStudioPageConfig(c, saved);
          }
        } catch {
          /* Indexed row still paints. A missing page config keeps the typed identity. */
        }
        const hopAddr = pageLockAddress(next);
        if (hopAddr) next = { ...next, address: hopAddr };
        const kitFigure = pageKitLockedKas(next);
        let live = null;
        if (hopAddr && hasPublicApi(network)) {
          try {
            const sompi = await fetchAddressBalanceSompi(hopAddr, network, undefined, { fallback: false });
            live = { status: 'ok', sompi, kas: sompiToKas(sompi) };
          } catch {
            live = null;
          }
        }
        if (alive) {
          setKitKas(kitFigure);
          setLockLive(live);
          setCov(next);
          setState('ok');
        }
      } catch {
        if (alive) setState('error');
      }
    })();
    return () => { alive = false; };
  }, [id, network]);

  const dark = theme === 'dark';
  const covexUrl = `${window.location.origin}/covenant/${encodeURIComponent(id)}?network=${encodeURIComponent(network)}`;
  const shell = dark
    ? { bg: '#06070b', card: 'rgba(255,255,255,0.03)', cardBorder: 'rgba(255,255,255,0.08)', title: '#fff', sub: '#f3f5f8', faint: '#e8eef3' }
    : { bg: '#f6f8fb', card: '#ffffff', cardBorder: 'rgba(15,23,42,0.08)', title: '#0f172a', sub: '#475569', faint: '#94a3b8' };

  const rm = cov ? realityOf(cov.enforcement_reality) : null;
  const RIcon = rm ? rm.icon : ShieldCheck;
  const name = covenantDisplayName(cov);
  const pageDesc = String(creatorConfig(cov)?.description || '').trim();
  const desc = (pageDesc || cov?.description || cov?.full_logic_summary || 'A covenant on the Kaspa BlockDAG. Open it on Covex to connect your wallet and interact non-custodially.').slice(0, 160);
  // Hopped raffle / reuse pages keep the genesis row empty. The live lock address
  // and the published kit figure are the same sources Explore uses.
  const hop = hopAwareFunding({ cov, live: lockLive, kitKas });
  const fundState = hop.state;
  const knownDeposit = cov?.amount_kaspa != null && String(cov.amount_kaspa).trim() !== '' && Number.isFinite(Number(cov.amount_kaspa));

  // Portal to <body> so the full-bleed overlay escapes the app shell's `relative z-10`
  // stacking context (otherwise the fixed nav at z-40 renders ABOVE it and the embed is
  // not chrome-free). This makes the widget cover the whole frame on any external site.
  const standalone = window.self === window.top;
  return createPortal(
    <div className={`fixed inset-0 ${standalone ? 'z-50' : 'z-[2147483600]'} overflow-y-auto flex items-start justify-center p-3`} style={{ background: shell.bg, fontFamily: 'Inter, system-ui, sans-serif' }}>
      <div className="covex-aurora" aria-hidden="true" style={{ top: '20%', left: 0, right: 0, marginLeft: 'auto', marginRight: 'auto', width: 360, height: 200, maxWidth: '90vw', opacity: 0.5 }} />

      <div className="relative my-auto w-full max-w-[400px] min-h-[22rem] rounded-2xl border overflow-hidden" style={{ background: shell.card, borderColor: shell.cardBorder, boxShadow: dark ? '0 24px 60px -28px rgba(73,234,203,0.35)' : '0 18px 50px -24px rgba(15,23,42,0.14)' }}>
        {/* accent top edge */}
        <div aria-hidden="true" style={{ height: 3, background: 'linear-gradient(90deg, transparent, #49EACB, transparent)' }} />

        {standalone && <div className="flex items-center justify-between gap-3 px-5 pt-4">
          <span className="text-sm">Covenant preview</span>
          <DetailsSheet icon>
            <article className="cxd-reference">
              <h3>Read-only preview</h3>
              <p>{state === 'ok' ? 'This summary uses the public covenant record. Check the original spending conditions and the latest unspent output before relying on its balance.' : 'The public record is not available yet. An unavailable balance is unknown.'}</p>
              <a href={covexUrl} target="_blank" rel="noopener noreferrer">Inspect the full covenant</a>
            </article>
          </DetailsSheet>
        </div>}
        <div className="p-5">
          {state === 'loading' && (
            <div className="flex items-center justify-center py-14">
              <div className="w-7 h-7 rounded-full border-2 border-kaspa-green/30 border-t-kaspa-green animate-spin" />
            </div>
          )}

          {(state === 'missing' || state === 'error') && (
            <div className="py-10 text-center">
              <p className="text-sm font-semibold" style={{ color: shell.title }}>{state === 'missing' ? 'Covenant not found' : 'Could not load the covenant'}</p>
              <p className="text-xs mt-1" style={{ color: shell.sub }}>{state === 'missing' ? 'It may be on a different network or still awaiting indexing.' : 'The lookup failed. Try again shortly.'}</p>
              <a href={covexUrl} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-1.5 mt-4 text-xs font-semibold text-kaspa-green hover:underline">
                Open on Covex <ArrowUpRight size={13} />
              </a>
            </div>
          )}

          {state === 'ok' && cov && (
            <>
              {/* header */}
              <div className="flex items-start gap-3">
                <div className="shrink-0 w-11 h-11 rounded-xl flex items-center justify-center" style={{ background: 'rgba(73,234,203,0.10)', border: '1px solid rgba(73,234,203,0.25)' }}>
                  <RIcon size={20} className="text-kaspa-green" />
                </div>
                <div className="min-w-0 flex-1">
                  <h1 className="text-base font-extrabold leading-tight [overflow-wrap:anywhere]" style={{ color: shell.title }}>{name}</h1>
                  <div className="mt-1 flex items-center gap-1.5 flex-wrap">
                    <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded-full border" style={{ color: rm.dot, background: rm.bg, borderColor: rm.border }}>
                       {rm.label}
                    </span>
                    {(cov.verified_tier && cov.verified_tier !== 'FREE') && (
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded-full" style={{ color: '#0b0d14', background: '#49EACB' }}>
                        <ShieldCheck size={10} /> {cov.verified_tier}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <p className="mt-3 text-[12px] leading-relaxed" style={{ color: shell.sub }}>{desc}</p>

              {/* Value-locked hero. This block used to read cov.amount_kaspa and label it "Value
                  Locked", and to derive Active/Settled from cov.is_active. Neither column consults
                  the chain: amount_kaspa freezes at first sighting and is_active is a 30-day
                  archival timer. On an embed that is the worst place for it - the widget renders
                  inside someone else's site, where nobody can click through to a caveat, so
                  whatever number appears here IS the claim. It now shows the verified balance, or
                  says the covenant has not been verified. */}
              <div className="mt-3 flex flex-wrap items-end justify-between gap-3 rounded-xl px-3 py-2.5 border" style={{ background: dark ? 'rgba(73,234,203,0.05)' : 'rgba(73,234,203,0.07)', borderColor: dark ? 'rgba(73,234,203,0.18)' : 'rgba(73,234,203,0.25)' }}>
                <div className="min-w-0">
                  <div className="text-[10px] uppercase tracking-[0.16em] font-bold mb-0.5" style={{ color: shell.faint }}>
                    {fundState === UNVERIFIED ? 'Value at deploy' : 'Value locked'}
                  </div>
                  {fundState === UNVERIFIED && !knownDeposit ? <span style={{ color: shell.sub }}>Unknown</span> : (
                    <div className="flex flex-wrap items-baseline gap-1">
                      <span className="font-mono text-xl font-black leading-none tracking-tight" style={{ color: shell.title }}>
                        {formatKas(fundState === UNVERIFIED ? deployTimeKas(cov) : (hop.kas ?? (displayBalanceKas(cov) || 0)))}
                      </span>
                      <span className="text-[10px] font-bold" style={{ color: shell.sub }}>KAS</span>
                    </div>
                  )}
                </div>
                {/* Three states, three appearances. Only a covenant the chain says holds value gets
                    the live emerald pill; "unverified" is its own quiet state and is never painted
                    as either of the other two. */}
                <span className="shrink-0 inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wide border" style={fundState === FUNDED ? { color: '#34d399', background: 'rgba(52,211,153,0.12)', borderColor: 'rgba(52,211,153,0.30)' } : { color: shell.faint, background: dark ? 'rgba(255,255,255,0.04)' : 'rgba(15,23,42,0.05)', borderColor: shell.cardBorder }}>
                  
                  {fundState === FUNDED ? 'Active' : fundState === EMPTY ? 'Spent' : 'Unverified'}
                </span>
              </div>

              {cov.address && (
                <div className="mt-3 rounded-xl px-2.5 py-2 font-mono text-[10px] break-all" style={{ background: dark ? 'rgba(0,0,0,0.35)' : 'rgba(15,23,42,0.04)', color: shell.faint }}>
                  {cov.address}
                </div>
              )}

              {/* CTA - opens Covex in a NEW TAB; all wallet signing happens there, never in this frame */}
              <a
                href={covexUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-shimmer mt-4 w-full min-h-11 flex items-center justify-center text-center gap-2 px-2 py-3 rounded-xl font-bold text-sm"
                style={{ background: '#49EACB', color: '#06281f' }}
              >
                Open on Covex <ExternalLink size={15} />
              </a>
              <p className="mt-2 text-center text-[10px]" style={{ color: shell.faint }}>
                Connect your own Kaspa wallet on Covex. It is non-custodial. Keys never leave your wallet.
              </p>
            </>
          )}

          {/* Powered by Covex */}
          <a href={window.location.origin} target="_blank" rel="noopener noreferrer" className="mt-4 flex min-h-11 items-center justify-center gap-1.5 py-3 text-[10px] font-semibold tracking-wide hover:opacity-80 transition-opacity" style={{ color: shell.faint }}>
            Powered by COVEX
          </a>
        </div>
      </div>
    </div>,
    document.body
  );
}
