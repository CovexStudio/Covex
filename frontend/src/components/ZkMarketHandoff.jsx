import { useEffect, useRef, useState } from 'react';
import { Cpu, Send, X } from '../lib/routeIcons.js';
import { MARKET_FEE_KAS, listJobs, createJob } from '../lib/zkmarket/jobsApi';

// ZkMarketHandoff - the two paths a player chooses between the moment a
// covenant's proof comes due (docs/ZK-MARKET.md):
//
//   1. "Prove Myself (Free)" - the client-side proving flow. HONESTY: the
//      in-browser prover was removed 2026-08-12 (the circuit registry was
//      deleted), so until the registry is restored this button opens a plain
//      inline note saying proofs are generated outside the browser and pasted
//      on the job page. No dead spinner, no fake prover.
//   2. "Send to ZK Market (5 KAS)" - opens the job-creation modal,
//      auto-populated from the covenant's public state. The Create button
//      stays DISABLED with honest copy while the backend /api/zkmarket routes
//      do not exist yet; availability is probed ONCE via listJobs when the
//      modal first opens, never assumed.
//
// Mounted compact on the Build page aside and full-width on the covenant
// page's proof-due panel; drops into arena end screens unchanged when the
// deferred arena branch returns.

// Focus-trap selector parity with RecoveryKitModal / CovenantStudio's drawer
// trap: keep Tab cycling inside the modal subtree, restore focus on close.
const FOCUSABLE_SELECTOR = 'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

const SOMPI_PER_KAS = 100_000_000;

export default function ZkMarketHandoff({
  circuitId,
  publicInputs = [],
  originCovenantId = null,
  compact = false,
  // SSR/test seams. This repo's component tests render with react-dom/server
  // in the default node environment (no jsdom), so the open states must be
  // reachable without a click - the same pattern RecoveryKitModal's tests use
  // (open through a prop, interaction pinned against the source).
  initialProveOpen = false,
  initialMarketOpen = false,
}) {
  const [proveOpen, setProveOpen] = useState(Boolean(initialProveOpen));
  const [marketOpen, setMarketOpen] = useState(Boolean(initialMarketOpen));
  // Honest default: unavailable. The /api/zkmarket routes 404 in production
  // until the owner's next gate-pass landing (rollout step 2); the probe below
  // flips this to true only when listJobs actually answers.
  const [available, setAvailable] = useState(false);
  const [bounty, setBounty] = useState('');
  const [deadline, setDeadline] = useState('');
  const [status, setStatus] = useState(null);
  const probedRef = useRef(false);
  const dialogRef = useRef(null);
  const previouslyFocusedRef = useRef(null);
  const titleId = 'zk-market-job-title';

  // Probe availability ONCE per mount, on first modal open. listJobs resolves
  // { available: false } (never throws) while the routes are absent.
  useEffect(() => {
    if (!marketOpen || probedRef.current) return undefined;
    probedRef.current = true;
    let cancelled = false;
    (async () => {
      const res = await listJobs({ limit: 1 });
      if (!cancelled && res && res.available === true) setAvailable(true);
    })();
    return () => { cancelled = true; };
  }, [marketOpen]);

  // Escape closes + Tab-cycle focus trap; autofocus the first focusable on
  // open, restore focus on close. Same a11y contract as RecoveryKitModal.
  useEffect(() => {
    if (!marketOpen) return undefined;
    previouslyFocusedRef.current = typeof document !== 'undefined' ? document.activeElement : null;
    const root = dialogRef.current;
    const focusables = () => (root
      ? Array.from(root.querySelectorAll(FOCUSABLE_SELECTOR)).filter((el) => el.offsetParent !== null || el === document.activeElement)
      : []);
    const first = focusables()[0];
    if (first && typeof first.focus === 'function') {
      first.focus();
    } else if (root && root.tabIndex < 0) {
      root.setAttribute('tabindex', '-1');
      root.focus();
    }
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); setMarketOpen(false); return; }
      if (e.key !== 'Tab' || !root) return;
      const items = focusables();
      if (items.length === 0) { e.preventDefault(); return; }
      const firstEl = items[0];
      const lastEl = items[items.length - 1];
      const activeEl = document.activeElement;
      if (e.shiftKey) {
        if (activeEl === firstEl || !root.contains(activeEl)) { e.preventDefault(); lastEl.focus(); }
      } else if (activeEl === lastEl) {
        e.preventDefault(); firstEl.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      const prev = previouslyFocusedRef.current;
      if (prev && typeof prev.focus === 'function') {
        try { prev.focus(); } catch { /* no-op */ }
      }
    };
  }, [marketOpen]);

  const bountyNum = Number.parseFloat(bounty);
  const bountyOk = Number.isFinite(bountyNum) && bountyNum > 0;
  const deadlineNum = Number.parseInt(deadline, 10);
  const deadlineOk = Number.isInteger(deadlineNum) && deadlineNum > 0;
  // Trim float noise so 0.1 + 5 renders as 5.1, not 5.100000000000001.
  const totalKas = Number(((bountyOk ? bountyNum : 0) + MARKET_FEE_KAS).toFixed(8));

  const submit = async () => {
    if (!available || !bountyOk || !deadlineOk) return;
    setStatus({ kind: 'busy', text: 'Handing the job to the market...' });
    // The enforced flow deploys the zk_market_escrow FIRST (non-custodial p2sh
    // prepare/submit) and the backend verifies the deploy tx on-node before a
    // job row exists; that deploy step wires in with the backend landing, and
    // jobsApi owns the final body shape. Until then createJob answers
    // { available: false } and this button never enables.
    const res = await createJob({
      circuit_id: circuitId,
      public_inputs_hex: publicInputs,
      bounty_sompi: Math.round(bountyNum * SOMPI_PER_KAS),
      deadline_daa: deadlineNum,
      origin_covenant_id: originCovenantId,
    });
    if (!res || res.available === false) {
      setAvailable(false);
      setStatus(null);
      return;
    }
    if (res.ok === false) {
      // Routes exist but this call was refused (jobsApi contract: non-2xx that
      // is not a 404 keeps available: true and carries ok/status/error).
      setStatus({ kind: 'error', text: res.error ? String(res.error) : `The market refused the job (status ${res.status}).` });
      return;
    }
    setStatus({ kind: 'ok', text: 'Job created. Track it on the ZK Market page.' });
  };

  const labelCls = 'block text-[10px] uppercase tracking-wider text-gray-500 light:text-slate-600 mb-1';
  const readOnlyCls = 'rounded-lg border border-white/10 light:border-slate-200 bg-black/30 light:bg-slate-50 px-3 py-2 font-mono text-[11.5px] text-white light:text-slate-900 break-all';
  const inputCls = 'w-full h-11 px-3 rounded-lg border border-white/10 light:border-slate-200 bg-black/30 light:bg-white font-mono text-[12px] text-white light:text-slate-900 placeholder:text-gray-600 light:placeholder:text-slate-500 outline-none focus-visible:ring-2 focus-visible:ring-kaspa-green/50';

  return (
    <section className={`rounded-2xl border border-white/10 light:border-slate-200 bg-white/[0.02] light:bg-white ${compact ? 'p-4' : 'p-4 sm:p-5'}`}>
      <h2 className="text-sm font-bold text-white light:text-slate-900 mb-1.5">Proof due? Two ways to settle</h2>
      <p className="text-[12px] text-gray-400 light:text-slate-600 leading-relaxed">
        Generate the proof yourself for free, or lock a bounty and let independent
        provers compete to generate it for you. Either way the proof is public data
        once submitted, and the escrow stays non-custodial.
      </p>

      <div className={`mt-3 flex gap-2 ${compact ? 'flex-col' : 'flex-col sm:flex-row'}`}>
        <button
          type="button"
          onClick={() => setProveOpen((v) => !v)}
          className="flex-1 min-h-[44px] px-4 rounded-xl border border-white/15 light:border-slate-300 bg-white/[0.04] light:bg-white text-white light:text-slate-900 hover:border-kaspa-green/40 hover:text-kaspa-green light:hover:text-emerald-700 text-[13px] font-bold inline-flex items-center justify-center gap-2 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-kaspa-green/60"
        >
          <Cpu size={15} className="shrink-0" /> Prove Myself (Free)
        </button>
        <button
          type="button"
          onClick={() => setMarketOpen(true)}
          className="flex-1 min-h-[44px] px-4 rounded-xl bg-kaspa-green/15 border border-kaspa-green/40 text-kaspa-green light:text-emerald-700 hover:bg-kaspa-green/25 text-[13px] font-bold inline-flex items-center justify-center gap-2 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-kaspa-green/60"
        >
          <Send size={15} className="shrink-0" /> Send to ZK Market ({MARKET_FEE_KAS} KAS)
        </button>
      </div>

      {proveOpen && (
        <div className="mt-3 rounded-xl border border-amber-500/20 light:border-amber-500/40 bg-amber-500/[0.05] light:bg-amber-50 p-3 text-[11.5px] leading-relaxed text-amber-300/90 light:text-amber-700">
          In-browser proving is not switched on yet. For now a proof for this
          circuit is generated with your own tools and pasted onto the job page.
          Proving it yourself is always free.
        </div>
      )}

      {marketOpen && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={() => setMarketOpen(false)} />
          <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            className="relative w-full max-w-lg glass-panel rounded-2xl border border-white/10 light:border-slate-300 p-5 sm:p-6 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-start justify-between gap-3 mb-4">
              <div>
                <h2 id={titleId} className="text-base font-bold text-white light:text-slate-900 leading-tight">Send to ZK Market</h2>
                <p className="text-[11px] text-gray-400 light:text-slate-600 mt-0.5">
                  Bounty and fee lock together in a non-custodial escrow; the first
                  valid proof pays the prover. No proof by the deadline and the whole
                  lock refunds to you.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setMarketOpen(false)}
                aria-label="Close"
                className="shrink-0 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg text-gray-400 hover:text-white light:hover:text-slate-900 hover:bg-white/10 light:hover:bg-slate-100 transition-colors"
              >
                <X size={18} />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <span className={labelCls}>Circuit (read-only)</span>
                <div className={readOnlyCls}>{String(circuitId || 'custom')}</div>
              </div>

              <div>
                <span className={labelCls}>Public inputs (read-only)</span>
                {publicInputs.length > 0 ? (
                  <ol className="space-y-1">
                    {publicInputs.map((v, i) => (
                      <li key={i} className={readOnlyCls}>{String(v)}</li>
                    ))}
                  </ol>
                ) : (
                  <div className={readOnlyCls}>none declared yet - they bind when the origin covenant settles</div>
                )}
              </div>

              {originCovenantId != null && (
                <div>
                  <span className={labelCls}>Origin covenant</span>
                  <div className={readOnlyCls}>{String(originCovenantId)}</div>
                </div>
              )}

              <div>
                <label htmlFor="zkm-bounty" className={labelCls}>Bounty (KAS)</label>
                <input
                  id="zkm-bounty"
                  type="text"
                  inputMode="decimal"
                  value={bounty}
                  onChange={(e) => setBounty(e.target.value)}
                  placeholder="what the winning prover earns"
                  spellCheck={false}
                  autoComplete="off"
                  className={inputCls}
                />
                <p className="mt-1 text-[11px] text-gray-500 light:text-slate-600">
                  The escrow locks your bounty plus the fixed {MARKET_FEE_KAS} KAS marketplace fee.
                </p>
              </div>

              <div>
                <label htmlFor="zkm-deadline" className={labelCls}>Deadline (DAA blocks)</label>
                <input
                  id="zkm-deadline"
                  type="text"
                  inputMode="numeric"
                  value={deadline}
                  onChange={(e) => setDeadline(e.target.value)}
                  placeholder="relative DAA blocks until the refund path unlocks"
                  spellCheck={false}
                  autoComplete="off"
                  className={inputCls}
                />
              </div>

              <div className="rounded-xl border border-white/10 light:border-slate-200 bg-white/[0.03] light:bg-slate-50 px-3 py-2.5 text-[12px] text-gray-300 light:text-slate-700">
                <span className="font-semibold text-white light:text-slate-900">Total to lock: </span>
                {bountyOk ? `${totalKas} KAS` : `bounty + ${MARKET_FEE_KAS} KAS fee`}
              </div>

              <p className="text-[11px] text-gray-500 light:text-slate-600 leading-relaxed">
                Covex does not take a ZK market escrow. Proof settlement is not offered here.
              </p>

              <button
                type="button"
                onClick={submit}
                disabled={!available || !bountyOk || !deadlineOk}
                className="w-full min-h-[44px] rounded-xl bg-kaspa-green/15 border border-kaspa-green/40 text-kaspa-green light:text-emerald-700 enabled:hover:bg-kaspa-green/25 disabled:opacity-50 disabled:cursor-not-allowed text-[13px] font-bold transition-colors outline-none focus-visible:ring-2 focus-visible:ring-kaspa-green/60"
              >Create job</button>

              {!available && (
                <p className="text-center text-[11px] text-amber-300/90 light:text-amber-700">
                  ZK Market is not taking jobs yet.
                </p>
              )}

              {status && (
                <p className={`text-center text-[11px] ${status.kind === 'error' ? 'text-red-400 light:text-red-600' : 'text-gray-400 light:text-slate-600'}`}>
                  {status.text}
                </p>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
