import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, Loader2 } from '../lib/routeIcons.js';
import { Button } from '../components/ui/Button';
import { useWallet, getCurrentNetwork } from '../components/WalletContext';
import { listJobs, MARKET_FEE_KAS } from '../lib/zkmarket/jobsApi';
import { formatKasExact, relativeAge, truncateMiddle } from '../lib/format.js';
import ZkMarketPost from '../components/ZkMarketPost';

// ZK Market (docs/ZK-MARKET.md): the open, non-custodial marketplace for
// zero-knowledge proofs. A player locks a bounty plus the fixed marketplace fee
// into an escrow covenant; independent provers compete; the first valid proof
// pays the prover AND releases the winner's funds in the same transaction
// (owner directive 2026-08-13: the winner never claims, the payout is automatic).
//
// HONESTY (binding, from the architecture doc):
// - The backend routes land at the owner's next gate-pass landing. Until then
//   listJobs() returns { available: false } and this page renders the
//   pre-open state. It NEVER fakes rows.
// - On mainnet the zk_market_escrow kind is consensus-gated (KIP-16 ceremony)
//   until the owner clears it; the market runs end to end on testnet first,
//   and this page says so in plain words.

const TABS = [
  { id: 'open', label: 'Open' },
  { id: 'proved', label: 'Proved' },
  { id: 'mine', label: 'Mine' },
];

function JobCard({ job }) {
  const bounty = Number(job.bounty_sompi || 0) / 1e8;
  return (
    <Link
      to={`/zk-market/job/${encodeURIComponent(job.id ?? job.job_id ?? '')}`}
      className="group relative flex flex-col rounded-xl border p-4 sm:p-5 transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-kaspa-green/60 bg-[var(--ds-surface)] border-white/[0.07] hover:border-white/15 hover:bg-white/[0.02] light:bg-white light:text-slate-900 light:border-slate-200 light:hover:border-slate-300 light:hover:bg-slate-50"
    >
      <div className="flex items-center justify-between gap-2 mb-3">
        <span className="inline-flex items-center rounded-md border px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider border-white/15 text-gray-300 light:border-slate-300 light:text-slate-600">
          {job.circuit_id || 'circuit'}
        </span>
        <span className="label-xs font-mono text-gray-500">{job.network || ''}</span>
      </div>
      <div className="flex items-end justify-between gap-3 mb-2">
        <div>
          <div className="label-xs text-gray-400 mb-1">Bounty</div>
          <div className="font-mono tabular-nums text-[22px] leading-none font-black tracking-tight text-white light:text-slate-900">
            {formatKasExact(bounty)} <span className="text-[11px] font-bold text-gray-400">KAS</span>
          </div>
        </div>
        <span className="label-xs text-gray-400">+ {MARKET_FEE_KAS} KAS fee locked</span>
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11px] text-gray-400">
        <span>{job.state || 'open'}</span>
        {job.deadline_daa != null && (
          <>
            
            <span className="tabular-nums">deadline DAA {job.deadline_daa}</span>
          </>
        )}
        {job.created_at != null && (
          <>
            
            <span className="tabular-nums">{relativeAge(job.created_at)}</span>
          </>
        )}
      </div>
      {job.origin_covenant_id && (
        <div className="mt-2 font-mono text-[11px] text-gray-500 truncate" title={job.origin_covenant_id}>
          origin {truncateMiddle(job.origin_covenant_id, 12, 6)}
        </div>
      )}
      <span className="mt-3 inline-flex items-center gap-1 font-semibold text-[12px] text-kaspa-green light:text-emerald-700">
        Open job <ChevronRight size={13} aria-hidden="true" />
      </span>
    </Link>
  );
}

// No icon field: the three step cards used to open with a decorative lucide glyph
// (coins / cpu / key). They were aria-hidden, carried no information the title did
// not already carry, and read as clip art over the DAG backdrop. Owner directive
// 2026-08-18, same pass that removed the About page's sparkle.
const STEPS = [
  { title: 'Post the job', body: `You set a bounty for whoever proves it, plus the fixed ${MARKET_FEE_KAS} KAS fee. Both are locked in a covenant. If nobody proves it in time, every coin comes back to you.` },
  { title: 'Provers compete', body: 'Anyone can take the job. The first valid proof wins the bounty, paid to the prover who produced it. You do not choose, wait on, or trust any of them.' },
  { title: 'You get paid, automatically', body: 'The winning proof releases your funds to your wallet in the same transaction that pays the prover. You do not sign again or claim anything.' },
];

export default function ZkMarket() {
  const { address } = useWallet();
  const network = getCurrentNetwork();
  const [tab, setTab] = useState('open');
  const [feed, setFeed] = useState({ loading: true, available: null, jobs: [] });

  useEffect(() => {
    let mounted = true;
    const state = tab === 'mine' ? 'all' : tab;
    listJobs({ network, state, limit: 60 }).then((res) => {
      if (!mounted) return;
      if (!res.available) { setFeed({ loading: false, available: false, jobs: [] }); return; }
      let jobs = Array.isArray(res.jobs) ? res.jobs : [];
      if (tab === 'mine') jobs = jobs.filter((j) => address && (j.creator_addr === address || j.prover_addr === address));
      setFeed({ loading: false, available: true, jobs });
    });
    return () => { mounted = false; };
  }, [tab, network, address]);

  return (
    <div className="relative max-w-6xl mx-auto px-4 sm:px-6 py-10">
      <div className="covex-aurora" aria-hidden="true" style={{ top: 0, left: 0, right: 0, marginLeft: 'auto', marginRight: 'auto', width: 560, height: 280, maxWidth: '90vw' }} />

      {/* Hero: centered block, left-aligned text (the house hero rule). */}
      <div className="relative z-10 max-w-3xl mx-auto text-left mb-10">
        <h1 className="h-display text-balance text-white light:text-slate-900 mb-5">
          ZK <span className="text-kaspa-green light:text-teal-700">Market</span>
        </h1>
        <p className="lede max-w-2xl mb-3">
          Owe a proof to unlock your winnings? Post a bounty and independent provers generate it
          for you. The moment one of them succeeds, your funds land in your wallet automatically:
          no second signature, nothing to come back and claim.
        </p>
        <p className="text-[13px] text-white/55 light:text-slate-600 max-w-2xl">
          Proving it yourself stays free, always. Every job is a covenant on Kaspa, so the payouts
          are enforced by the network rather than by Covex.
        </p>
      </div>

      {/* How it works, in three steps. */}
      <div className="relative z-10 grid grid-cols-1 sm:grid-cols-3 gap-4 mb-10">
        {STEPS.map((s) => (
          <div key={s.title} className="glass-panel rounded-2xl border border-white/[0.07] light:border-slate-200 p-5">
            <h2 className="text-sm font-bold text-white light:text-slate-900 mb-1.5">{s.title}</h2>
              <p className="text-[12px] text-gray-300 light:text-slate-700 leading-relaxed">{s.body}</p>
          </div>
        ))}
      </div>

      <div className="relative z-10 max-w-xl mx-auto mb-2">
        <ZkMarketPost onPosted={() => setTab("open")} />
      </div>

      {/* The feed. */}
      <div className="relative z-10">
        <div role="tablist" aria-label="Job feed" className="flex items-stretch gap-1 border-b border-white/10 light:border-slate-200 mb-5">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setTab(t.id)}
              className={`relative flex items-center justify-center gap-2 px-3.5 py-2.5 -mb-px min-h-[44px] text-[13px] sm:text-sm font-semibold border-b-2 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-kaspa-green/60 ${
                tab === t.id
                  ? 'text-kaspa-green light:text-emerald-700 border-kaspa-green light:border-emerald-600'
                  : 'text-gray-400 light:text-slate-600 hover:text-white light:hover:text-slate-900 border-transparent'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {feed.loading && (
          <div className="flex items-center justify-center gap-2 py-16 text-gray-400" role="status" aria-busy="true">
            <Loader2 size={16} className="animate-spin" /> Loading jobs
          </div>
        )}

        {!feed.loading && feed.available === false && (
          /* THE PRE-OPEN STATE: the routes have not landed. Say it; fake nothing. */
          <div className="glass-panel rounded-2xl px-6 py-14 text-center">
            <p className="text-lg font-semibold text-white light:text-slate-900 mb-1.5">ZK Market</p>
            <p className="text-sm text-gray-300 light:text-slate-700 max-w-xl mx-auto mb-6">
              If this feed is empty, no jobs are locked yet. Post a Groth16 bounty
              here for a {MARKET_FEE_KAS} KAS fee plus a bounty. Toccata verifies the proof on-chain; your
              winnings paid out automatically the moment somebody proves it.
            </p>
            <Button asChild>
              <Link to="/sandbox">Build a covenant meanwhile</Link>
            </Button>
          </div>
        )}

        {!feed.loading && feed.available === true && feed.jobs.length === 0 && (
          <div className="glass-panel rounded-2xl px-6 py-14 text-center">
            <p className="text-lg font-semibold text-white light:text-slate-900 mb-1.5">
              {tab === 'mine' ? 'No jobs tied to your connected wallet yet.' : 'No jobs in this view yet.'}
            </p>
            <p className="text-sm text-gray-300 light:text-slate-600">
              {tab === 'mine' && !address ? 'Connect a wallet (top right) to see your jobs.' : 'New jobs appear here the moment they are created.'}
            </p>
          </div>
        )}

        {!feed.loading && feed.available === true && feed.jobs.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4">
            {feed.jobs.map((j, i) => <JobCard key={j.id ?? j.job_id ?? i} job={j} />)}
          </div>
        )}
      </div>
    </div>
  );
}
